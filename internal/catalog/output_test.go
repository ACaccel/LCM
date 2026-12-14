package catalog_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/catalog"
	rt "github.com/ACaccel/lcm/internal/runtime"
)

func TestReadOutput(t *testing.T) {
	e := newEnv(t)
	e.put(svcDoc("app", ""), 0)
	e.runtime.adapter("app").set(func(a *fakeAdapter) {
		a.output = rt.Output{Source: "journal", Lines: []string{"2026-03-01T12:00:00+0000 host app[1]: password=hunter2", "second"}, Truncated: true}
	})
	out, err := e.mgr.ReadOutput(e.ctx, "app", "", 200)
	if err != nil || out.Source != "journal" || len(out.Lines) != 2 || !out.Truncated {
		t.Fatalf("output %+v %v", out, err)
	}
	reqs := e.runtime.adapter("app").outputReqs
	if len(reqs) != 1 || reqs[0].Name != "app" || reqs[0].Runtime.Unit != "app.service" || reqs[0].Lines != 200 || reqs[0].Instance != "" {
		t.Fatalf("requests %+v", reqs)
	}

	entries, _ := e.audit.List(context.Background(), 0, 0)
	var read *audit.Entry
	for i := range entries {
		if entries[i].Action == "service.output" {
			read = &entries[i]
		}
	}
	if read == nil || read.Target != "app" || read.Actor != alice || read.Outcome != audit.OutcomeOK ||
		read.Details["lines"] != float64(2) && read.Details["lines"] != 2 || read.Details["requested"] == nil || read.Details["source"] != "journal" {
		t.Fatalf("audit entry %+v", read)
	}
	for _, en := range entries {
		for k, v := range en.Details {
			if s, ok := v.(string); ok && strings.Contains(s, "hunter2") {
				t.Fatalf("the output reached the audit detail %s", k)
			}
		}
	}
}

func TestReadOutputRefusals(t *testing.T) {
	e := newEnv(t)
	if _, err := e.mgr.ReadOutput(e.ctx, "nope", "", 10); !errors.Is(err, catalog.ErrNotFound) {
		t.Fatalf("unknown: %v", err)
	}
	e.put(svcDoc("app", ""), 0)
	if _, err := e.mgr.ReadOutput(context.Background(), "app", "", 10); err == nil {
		t.Fatal("an actor is required")
	}
	if _, err := e.mgr.ReadOutput(auth.WithActor(context.Background(), bob), "app", "x", 10); !errors.Is(err, catalog.ErrUnknownInstance) {
		t.Fatalf("instance: %v", err)
	}
	e.put(serviceDoc("cmd", "command", "    start: ./up\n    stop: ./down\n", ""), 0)
	if _, err := e.mgr.ReadOutput(e.ctx, "cmd", "", 10); !errors.Is(err, catalog.ErrUnsupported) {
		t.Fatalf("command runtime: %v", err)
	}
	e.put(serviceDoc("ext", "external", "", ""), 0)
	if _, err := e.mgr.ReadOutput(e.ctx, "ext", "", 10); !errors.Is(err, catalog.ErrUnsupported) {
		t.Fatalf("external runtime: %v", err)
	}
	if n := len(e.runtime.adapter("cmd").outputReqs) + len(e.runtime.adapter("ext").outputReqs); n != 0 {
		t.Fatalf("%d reads reached a runtime without output", n)
	}

	// The runtime's refusals become preconditions; a failed read is audited
	// as an error without its text.
	for _, tc := range []struct {
		err  error
		want error
	}{
		{rt.ErrUnsupported, catalog.ErrUnsupported},
		{rt.ErrHelperUnavailable, catalog.ErrHelperUnavailable},
		{rt.ErrNotFound, catalog.ErrPrecondition},
	} {
		e.runtime.adapter("app").set(func(a *fakeAdapter) { a.outputErr = tc.err })
		if _, err := e.mgr.ReadOutput(e.ctx, "app", "", 10); !errors.Is(err, tc.want) {
			t.Errorf("%v became %v, want %v", tc.err, err, tc.want)
		}
	}
	entries, _ := e.audit.List(context.Background(), 0, 0)
	if entries[0].Action != "service.output" || entries[0].Outcome != audit.OutcomeError {
		t.Fatalf("last audit entry %+v", entries[0])
	}
}
