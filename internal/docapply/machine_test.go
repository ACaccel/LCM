package docapply_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/docapply"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/maintenance"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/resource"
)

const machineDoc = "apiVersion: lcm/v2\nkind: Resource\nmetadata: {name: workstation}\nspec: {type: machine, adapter: local}\n"

// machineDocWith returns machineDoc with a config.
func machineDocWith(config string) string {
	return strings.Replace(machineDoc, "adapter: local}", "adapter: local, config: "+config+"}", 1)
}

type syntheticObserver struct{}

func (syntheticObserver) Observe(context.Context, model.MachineConfig) (machine.Snapshot, error) {
	return machine.Snapshot{DeviceHash: "synthetic-device", BootID: "synthetic-boot", Init: "systemd", CPUTotal: 100, CPUIdle: 90, CPUCount: 1, MemoryTotal: 100, MemoryAvailable: 90}, nil
}
func (syntheticObserver) ReadJournal(context.Context, model.MachineConfig, string, time.Time) (machine.JournalBatch, error) {
	return machine.JournalBatch{}, nil
}

type machineEnv struct {
	*env
	machines *machine.Manager
	gate     *maintenance.Gate
}

func newMachineEnv(t *testing.T) *machineEnv {
	t.Helper()
	e := &machineEnv{env: newEnv(t)}
	e.gate = maintenance.New(e.db)
	var err error
	e.res, err = resource.New(resource.Config{DB: e.db, Audit: e.audit, Clock: e.clk, Gate: e.gate})
	if err != nil {
		t.Fatal(err)
	}
	e.machines, err = machine.New(machine.Config{DB: e.db, Audit: e.audit, Clock: e.clk, Gate: e.gate, Resources: e.res, Observer: syntheticObserver{}})
	if err != nil {
		t.Fatal(err)
	}
	e.res.RegisterHooks(model.ResourceMachine, e.machines.Hooks())
	e.applier, err = docapply.New(docapply.Config{Audit: e.audit, Resources: e.res, Modules: e.mods, Engine: e.eng, Gate: e.gate})
	if err != nil {
		t.Fatal(err)
	}
	return e
}

func TestMachineRoundTripIgnoresObservation(t *testing.T) {
	e := newMachineEnv(t)
	rep := e.apply(docapply.Options{}, machineDoc, serviceYAML("web", ""))
	wantAction(t, rep, "Resource/workstation", docapply.ActionCreate)
	original, err := e.machines.Get(e.ctx, "workstation")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		e.clk.Advance(30 * time.Second)
		if _, err := e.machines.Observe(e.ctx, "workstation"); err != nil {
			t.Fatal(err)
		}
	}
	exported, err := e.applier.Export(e.ctx, docapply.Selector{})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(exported), "type: machine") || strings.Contains(string(exported), "synthetic-device") || strings.Contains(string(exported), "\nstatus:") {
		t.Fatalf("export leaked state: %s", exported)
	}
	results, err := e.applier.Apply(e.ctx, docapply.SplitDocuments("export.yaml", exported), docapply.Options{})
	if err != nil {
		t.Fatal(err)
	}
	for _, result := range results {
		if result.Action != docapply.ActionUnchanged {
			t.Fatalf("roundtrip: %+v", result)
		}
	}
	current, _ := e.machines.Get(e.ctx, "workstation")
	if current.Version != original.Version || current.ID != original.ID {
		t.Fatalf("roundtrip changed record: %+v", current)
	}
	vs, err := e.res.Versions(e.ctx, "web")
	if err != nil || len(vs) != 1 {
		t.Fatalf("service churn: %v %v", vs, err)
	}
}

func TestConfigWritesRespectMachineGate(t *testing.T) {
	e := newMachineEnv(t)
	e.apply(docapply.Options{}, machineDoc)
	if _, err := e.machines.EnterMaintenance(machine.DirectRequest(e.ctx), "workstation", "synthetic maintenance", 1, ""); err != nil {
		t.Fatal(err)
	}
	for label, doc := range map[string]string{"apply machine": machineDoc, "apply service": serviceYAML("blocked", "")} {
		if _, err := e.applier.Apply(e.ctx, docs("doc.yaml", doc), docapply.Options{}); !errors.Is(err, maintenance.ErrActive) {
			t.Errorf("%s: %v", label, err)
		}
	}
	if _, err := e.applier.Apply(e.ctx, docs("machine.yaml", machineDoc), docapply.Options{DryRun: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.applier.Export(e.ctx, docapply.Selector{}); err != nil {
		t.Fatal(err)
	}
}

type gateCheck struct {
	gate *maintenance.Gate
	held bool
}

func (c *gateCheck) ValidateChecks([]model.Check, string) model.Issues {
	c.held = errors.Is(c.gate.Exclusive(context.Background(), func(*sql.Tx) error { return nil }), maintenance.ErrActive)
	return nil
}

func TestConfigApplyHoldsAndPreservesGateLease(t *testing.T) {
	e := newMachineEnv(t)
	check := &gateCheck{gate: e.gate}
	s, err := docapply.New(docapply.Config{Audit: e.audit, Resources: e.res, Modules: e.mods, Engine: e.eng, Gate: e.gate, Checks: check})
	if err != nil {
		t.Fatal(err)
	}
	results, err := s.Apply(e.ctx, docs("all.yaml", serviceYAML("web", ""), machineDoc), docapply.Options{})
	if err != nil {
		t.Fatal(err)
	}
	wantAction(t, results, "Resource/workstation", docapply.ActionCreate)
	wantAction(t, results, "Resource/web", docapply.ActionCreate)
	if !check.held {
		t.Fatal("docapply did not acquire the gate before validation")
	}
	ctx, release, err := e.gate.Acquire(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	results, err = s.Apply(ctx, docs("all.yaml", strings.Replace(serviceYAML("web", ""), "web-status", "web-status-updated", 1), machineDocWith("{interval: 40s}")), docapply.Options{})
	if err != nil {
		t.Fatal(err)
	}
	wantAction(t, results, "Resource/workstation", docapply.ActionUpdate)
	wantAction(t, results, "Resource/web", docapply.ActionUpdate)
	if !check.held {
		t.Fatal("docapply did not hold the gate during validation")
	}
	if err := e.gate.Exclusive(e.ctx, func(*sql.Tx) error { return nil }); !errors.Is(err, maintenance.ErrActive) {
		t.Fatalf("nested apply released caller lease: %v", err)
	}
	release()
	if err := e.gate.Exclusive(e.ctx, func(*sql.Tx) error { return nil }); err != nil {
		t.Fatalf("lease leaked: %v", err)
	}
}
