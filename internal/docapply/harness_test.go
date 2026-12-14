package docapply_test

import (
	"context"
	"testing"
	"time"

	"go.uber.org/goleak"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/docapply"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/modules"
	"github.com/ACaccel/lcm/internal/node"
	"github.com/ACaccel/lcm/internal/nodes/core"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/store"
	"github.com/ACaccel/lcm/internal/store/storetest"
)

func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

var epoch = time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)

// env wires a Applier to real components on a temp SQLite file.
type env struct {
	t       *testing.T
	db      *store.DB
	clk     *clock.Fake
	res     *resource.Store
	mods    *modules.Store
	eng     *engine.Engine
	audit   *audit.Log
	applier *docapply.Applier
	// beforeDeploy, when set, runs once the next time the engine resolves a
	// module, which a deploy does before it writes: a test uses it to
	// change a policy concurrently with the sync.
	beforeDeploy func()
	// ctx carries a human operator.
	ctx context.Context
}

func newEnv(t *testing.T) *env {
	t.Helper()
	e := &env{t: t, db: storetest.Open(t), clk: clock.NewFake(epoch)}
	e.ctx = auth.WithActor(context.Background(), auth.Actor{Kind: auth.KindUser, ID: "1", Name: "alice"})
	e.audit = audit.New(e.db, audit.WithClock(e.clk.Now))
	var err error
	if e.res, err = resource.New(resource.Config{DB: e.db, Audit: e.audit, Clock: e.clk}); err != nil {
		t.Fatal(err)
	}
	if e.mods, err = modules.New(e.db, e.audit, e.clk); err != nil {
		t.Fatal(err)
	}
	reg := node.NewRegistry()
	core.Register(reg)
	if e.eng, err = engine.New(engine.Config{DB: e.db, Registry: reg, Modules: hookedModules{e}, Workers: 2, Clock: e.clk, Audit: e.audit}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := e.eng.Close(ctx); err != nil {
			t.Errorf("engine close: %v", err)
		}
	})
	e.applier, err = docapply.New(docapply.Config{
		Audit: e.audit, Resources: e.res, Modules: e.mods, Engine: e.eng,
	})
	if err != nil {
		t.Fatal(err)
	}
	return e
}

// hookedModules is the engine's module resolver: the module store, after
// the env's beforeDeploy hook.
type hookedModules struct{ e *env }

func (h hookedModules) ResolveModule(ctx context.Context, name string) (*model.Module, error) {
	if f := h.e.beforeDeploy; f != nil {
		h.e.beforeDeploy = nil
		f()
	}
	return h.e.mods.ResolveModule(ctx, name)
}

func serviceYAML(name, extra string) string {
	return "apiVersion: lcm/v2\nkind: Resource\nmetadata: { name: " + name + " }\nspec:\n  type: service\n  adapter: command\n" +
		"  config: { start: " + name + "-start, stop: " + name + "-stop, restart: " + name + "-restart, status: " + name + "-status }\n" + extra
}

const echoNodes = `    - { id: start, type: trigger.manual, next: { out: [echo] } }
    - { id: echo, type: data.set, props: { values: { got: "x" } } }
`

func policyYAML(name, nodes string) string {
	return "apiVersion: lcm/v2\nkind: Policy\nmetadata: { name: " + name + " }\nspec:\n  nodes:\n" + nodes
}

func moduleYAML(name, value string) string {
	return "apiVersion: lcm/v2\nkind: Module\nmetadata: { name: " + name + " }\nspec:\n  nodes:\n" +
		"    - { id: in, type: module.input, next: { out: [set] } }\n" +
		"    - { id: set, type: data.set, props: { values: { v: " + value + " } }, next: { out: [out] } }\n" +
		"    - { id: out, type: module.output, props: { port: out } }\n"
}

func docs(path string, texts ...string) []docapply.Document {
	out := make([]docapply.Document, len(texts))
	for i, t := range texts {
		out[i] = docapply.Document{Path: path, Data: []byte(t)}
	}
	return out
}

// apply runs a manual apply and fails the test on a call error.
func (e *env) apply(opts docapply.Options, texts ...string) []docapply.Result {
	e.t.Helper()
	res, err := e.applier.Apply(e.ctx, docs("test.yaml", texts...), opts)
	if err != nil {
		e.t.Fatalf("Apply: %v", err)
	}
	return res
}

func byRef(res []docapply.Result) map[string]docapply.Result {
	m := map[string]docapply.Result{}
	for _, r := range res {
		if _, dup := m[r.Ref().String()]; !dup {
			m[r.Ref().String()] = r
		}
	}
	return m
}

func wantAction(t *testing.T, res []docapply.Result, ref string, want docapply.Action) docapply.Result {
	t.Helper()
	r, ok := byRef(res)[ref]
	if !ok {
		t.Fatalf("no result for %s in %+v", ref, res)
	}
	if r.Action != want {
		t.Fatalf("%s: action = %s (%s %v), want %s", ref, r.Action, r.Reason, r.Issues, want)
	}
	return r
}
