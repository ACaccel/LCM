package machine

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/monitor"
	"github.com/ACaccel/lcm/internal/resource"
)

const remoteDoc = "apiVersion: lcm/v2\nkind: Resource\nmetadata: {name: edge}\nspec: {type: machine, adapter: agent, config: {units: [app.service], journal: true, thresholds: {consecutive: 1}}}"

var hashA = strings.Repeat("a", 64)

func (e *testEnv) remote(t *testing.T) Record {
	t.Helper()
	e.put(t, remoteDoc, 0)
	r, err := e.m.Get(e.ctx, "edge")
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func report(at time.Time, version int) AgentReport {
	return AgentReport{
		DocumentVersion: version, DeviceHash: hashA,
		Snapshot: Snapshot{
			ObservedAt: at, BootID: "0f0e", OS: "debian 13", Init: "systemd", CPUTotal: 100, CPUIdle: 50, CPUCount: 2,
			MemoryTotal: 100, MemoryAvailable: 80, Filesystems: []Filesystem{{Path: "/", Total: 100, Available: 90}},
			Units:    map[string]string{"app.service": "active"},
			Coverage: map[string]Coverage{"identity": {State: "available"}, "cpu": {State: "available"}, "memory": {State: "available"}},
		},
		Journal: &AgentJournal{Coverage: Coverage{State: "available"}, Events: []AgentEvent{{Key: "s=1;i=2", Kind: "machine.journal.unit", Severity: "info", OccurredAt: at, Unit: "app.service"}}},
	}
}

func TestRemoteReportsShareStorageAndHealth(t *testing.T) {
	e := newEnv(t)
	r := e.remote(t)
	now := e.clk.Now()
	cfg, err := e.m.Report(e.ctx, r.ID, report(now, 1))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DocumentVersion != 1 || !cfg.Config.Journal {
		t.Fatalf("config = %+v", cfg)
	}
	e.clk.Advance(30 * time.Second)
	next := report(e.clk.Now(), 1)
	next.Snapshot.CPUTotal, next.Snapshot.CPUIdle = 200, 60
	next.Journal.Events[0].Key = "s=1;i=3"
	if _, err := e.m.Report(e.ctx, r.ID, next); err != nil {
		t.Fatal(err)
	}
	got, err := e.m.Get(e.ctx, "edge")
	if err != nil {
		t.Fatal(err)
	}
	snap := got.Status.Snapshot
	if !got.Status.Fresh || got.Status.Identity != "verified" || snap.CPUPercent == nil || *snap.CPUPercent != 90 {
		t.Fatalf("status = %+v snapshot %+v", got.Status, snap)
	}
	if got.Status.Health != "degraded" || !strings.Contains(strings.Join(got.Status.Reasons, ","), "cpu") {
		t.Fatalf("health %s %v, want the CPU threshold", got.Status.Health, got.Status.Reasons)
	}
	history, err := e.m.History(e.ctx, "edge", 0, 10)
	if err != nil || len(history) != 2 {
		t.Fatalf("history %d %v", len(history), err)
	}
	events, err := e.m.Events(e.ctx, "edge", 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	var journal int
	for _, ev := range events {
		if ev.Source == "journal" {
			journal++
		}
	}
	if journal != 2 {
		t.Fatalf("journal events %d in %+v", journal, events)
	}
	// The machine goes stale when the agent stops reporting.
	e.clk.Advance(91 * time.Second)
	got, _ = e.m.Get(e.ctx, "edge")
	if got.Status.Fresh {
		t.Fatal("still fresh after staleAfter")
	}
}

func TestRemoteReportRefusals(t *testing.T) {
	e := newEnv(t)
	r := e.remote(t)
	now := e.clk.Now()
	if _, err := e.m.Report(e.ctx, r.ID, report(now, 1)); err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.Report(e.ctx, r.ID, report(now, 1)); !errors.Is(err, ErrStale) {
		t.Fatalf("repeated report: %v, want ErrStale", err)
	}
	if _, err := e.m.Report(e.ctx, r.ID, report(now.Add(time.Second), 2)); !errors.Is(err, ErrConflict) {
		t.Fatalf("other version: %v, want ErrConflict", err)
	}
	cases := map[string]func(*AgentReport){
		"unselected filesystem": func(a *AgentReport) {
			a.Snapshot.Filesystems = append(a.Snapshot.Filesystems, Filesystem{Path: "/home"})
		},
		"unselected unit":     func(a *AgentReport) { a.Snapshot.Units["ssh.service"] = "active" },
		"bad device hash":     func(a *AgentReport) { a.DeviceHash = "machine-id" },
		"future":              func(a *AgentReport) { a.Snapshot.ObservedAt = now.Add(10 * time.Minute) },
		"too old":             func(a *AgentReport) { a.Snapshot.ObservedAt = now.Add(-25 * time.Hour) },
		"inconsistent memory": func(a *AgentReport) { a.Snapshot.MemoryAvailable = 1000 },
		"control text":        func(a *AgentReport) { a.Snapshot.OS = "debian\x1b[31m" },
		"journal kind":        func(a *AgentReport) { a.Journal.Events[0].Kind = "machine.power.accepted" },
		"journal reason":      func(a *AgentReport) { a.Journal.Events[0].Reason = "bad\x00reason" },
		"bad coverage":        func(a *AgentReport) { a.Snapshot.Coverage["cpu"] = Coverage{State: "great"} },
	}
	for name, change := range cases {
		rep := report(now.Add(2*time.Second), 1)
		change(&rep)
		var is model.Issues
		if _, err := e.m.Report(e.ctx, r.ID, rep); !errors.As(err, &is) {
			t.Errorf("%s: %v, want validation issues", name, err)
		}
	}
	// A local machine cannot be reported for.
	e.put(t, testDoc, 0)
	local, _ := e.m.Get(e.ctx, "workstation")
	if _, err := e.m.Report(e.ctx, local.ID, report(now.Add(3*time.Second), 1)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("report for the local machine: %v", err)
	}
}

func TestRemoteReportOfDroppedReportsRecordsAGap(t *testing.T) {
	e := newEnv(t)
	r := e.remote(t)
	rep := report(e.clk.Now(), 1)
	rep.Lost = 7
	if _, err := e.m.Report(e.ctx, r.ID, rep); err != nil {
		t.Fatal(err)
	}
	events, _ := e.m.Events(e.ctx, "edge", 0, 50)
	for _, ev := range events {
		if ev.Kind == "machine.collector.gap" && ev.Reason == resource.ReasonAgentBuffer {
			return
		}
	}
	t.Fatalf("no agent buffer gap in %+v", events)
}

func TestRemoteMachineRefusesControls(t *testing.T) {
	e := newEnv(t)
	e.remote(t)
	ctx := DirectRequest(e.ctx)
	if _, err := e.m.Observe(ctx, "edge"); !errors.Is(err, ErrUnsupported) {
		t.Errorf("observe: %v", err)
	}
	if _, err := e.m.EnterMaintenance(ctx, "edge", "patch", 1, ""); !errors.Is(err, ErrUnsupported) {
		t.Errorf("maintenance: %v", err)
	}
	if _, err := e.m.Submit(ctx, "edge", resource.OperationRequest{Action: "reboot", Key: "k1", Reason: "r", Confirm: "edge", Version: 1}); !errors.Is(err, ErrUnsupported) {
		t.Errorf("reboot: %v", err)
	}
	if _, err := e.m.RebindIdentity(ctx, "edge", 1, "moved", "edge"); !errors.Is(err, ErrUnsupported) {
		t.Errorf("rebind: %v", err)
	}
	rec, _ := e.store.Get(e.ctx, "edge")
	for _, a := range e.m.Type().Actions(e.ctx, rec) {
		switch a.Name {
		case "observe", "maintenance-enter", "rebind-identity", "reboot", "graceful-shutdown":
			if a.Available || a.Reason != resource.RemoteObservationOnly {
				t.Errorf("%s available=%v reason=%q", a.Name, a.Available, a.Reason)
			}
		case "retire":
			if !a.Available {
				t.Errorf("retire unavailable: %s", a.Reason)
			}
		}
	}
}

func TestUnmanagingARemoteMachineRunsTheHook(t *testing.T) {
	e := newEnv(t)
	var revoked []string
	e.cfg.Unmanaged = func(_ context.Context, _ *sql.Tx, id string) error {
		revoked = append(revoked, id)
		return nil
	}
	var err error
	if e.m, err = New(e.cfg); err != nil {
		t.Fatal(err)
	}
	e.store.RegisterHooks(model.ResourceMachine, e.m.Hooks())
	r := e.remote(t)
	e.setPhase(t, "edge", resource.PhaseRetired, 1)
	if len(revoked) != 0 {
		t.Fatal("retire must not revoke")
	}
	if _, err := e.m.Report(e.ctx, r.ID, report(e.clk.Now(), 1)); err == nil {
		t.Fatal("a retired machine accepted a report")
	}
	e.setPhase(t, "edge", resource.PhaseUnmanaged, 1)
	if len(revoked) != 1 || revoked[0] != r.ID {
		t.Fatalf("hook calls %v", revoked)
	}
}

func TestRunDoesNotPollRemoteMachines(t *testing.T) {
	e := newEnv(t)
	e.remote(t)
	calls := 0
	e.probe.hook = func() { calls++ }
	ctx, cancel := context.WithCancel(e.ctx)
	done := make(chan struct{})
	go func() { e.m.Run(ctx); close(done) }()
	if err := e.clk.WaitForTimers(ctx, 1); err != nil {
		t.Fatal(err)
	}
	cancel()
	<-done
	if calls != 0 {
		t.Fatalf("observer called %d times for a remote machine", calls)
	}
	if last := e.native.last(); last.resource != "edge" || last.health != monitor.HealthUnknown {
		t.Fatalf("native health %+v, want edge unknown before any report", last)
	}
}
