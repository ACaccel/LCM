package deployhelper

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/execx"
	"github.com/ACaccel/lcm/internal/hostsetup"
)

// journalCalls returns the argument vectors of the journalctl runs.
func journalCalls(e *env) [][]string {
	var out [][]string
	for _, c := range e.h.Runner.(*execx.Fake).Calls() {
		if c.Argv[0] == journalctl {
			out = append(out, c.Argv)
		}
	}
	return out
}

func TestOutputOfAService(t *testing.T) {
	e := newEnv(t)
	e.deploy(commit1)
	before, _ := os.ReadDir(e.real("/var/lib/lcm-deploy/ops"))
	recorded := len(before)
	e.journal = func(execx.Cmd) (string, int) {
		return "2026-11-09T12:00:00+0000 host web[1]: started\n2026-11-09T12:00:01+0000 host web[1]: \x1b[31mfailed\x1b[0m\x07\n", 0
	}
	resp := e.ok(Request{Op: OpOutput, Service: "web", Lines: 50})
	if resp.State != "" || resp.Output == nil || resp.Output.Source != SourceJournal || resp.Output.Truncated {
		t.Fatalf("reply %+v", resp)
	}
	want := []string{"2026-11-09T12:00:00+0000 host web[1]: started", "2026-11-09T12:00:01+0000 host web[1]: failed?"}
	if !slices.Equal(resp.Output.Lines, want) {
		t.Fatalf("lines %q", resp.Output.Lines)
	}
	if got := journalCalls(e); len(got) != 1 || !slices.Equal(got[0], []string{journalctl, "-u", "web.service", "-n", "50", "-o", "short-iso", "--no-pager"}) {
		t.Fatalf("journalctl %q", got)
	}
	if c := e.h.Runner.(*execx.Fake).Calls(); c[len(c)-1].Dir != "/" || !slices.Contains(c[len(c)-1].Env, "LC_ALL=C") || c[len(c)-1].Timeout != journalTimeout {
		t.Fatalf("command %+v", c[len(c)-1])
	}
	if after, _ := os.ReadDir(e.real("/var/lib/lcm-deploy/ops")); len(after) != recorded {
		t.Error("output wrote a ledger record")
	}

	t.Run("no entries is no lines", func(t *testing.T) {
		e.journal = nil
		resp := e.ok(Request{Op: OpOutput, Service: "web", Lines: 10})
		if resp.Output == nil || resp.Output.Lines == nil || len(resp.Output.Lines) != 0 || resp.Output.Truncated {
			t.Fatalf("reply %+v", resp.Output)
		}
		raw, _ := json.Marshal(resp)
		if !strings.Contains(string(raw), `"lines":[]`) {
			t.Errorf("an empty list must stay a list: %s", raw)
		}
	})
	t.Run("bounds", func(t *testing.T) {
		e.journal = func(execx.Cmd) (string, int) {
			var b strings.Builder
			for i := range 300 {
				fmt.Fprintf(&b, "line %d %s\n", i, strings.Repeat("x", 600))
			}
			return b.String(), 0
		}
		out := e.ok(Request{Op: OpOutput, Service: "web", Lines: MaxOutputLines}).Output
		total := 0
		for _, l := range out.Lines {
			total += len(l) + 1
		}
		if !out.Truncated || total > MaxOutputBytes || !strings.HasSuffix(out.Lines[len(out.Lines)-1], "xxx") || !strings.HasPrefix(out.Lines[len(out.Lines)-1], "line 299 ") {
			t.Fatalf("%d lines, %d bytes, truncated %v", len(out.Lines), total, out.Truncated)
		}
		long := func(execx.Cmd) (string, int) { return "a" + strings.Repeat("b", 5000) + "\n", 0 }
		e.journal = long
		out = e.ok(Request{Op: OpOutput, Service: "web", Lines: 5}).Output
		if len(out.Lines) != 1 || len(out.Lines[0]) > MaxOutputLine || !out.Truncated {
			t.Fatalf("long line: %d bytes, truncated %v", len(out.Lines[0]), out.Truncated)
		}
	})
	t.Run("failure keeps the text out of the reply", func(t *testing.T) {
		e.journal = func(execx.Cmd) (string, int) { return "SECRET=hunter2\n", 1 }
		resp := e.refused(Request{Op: OpOutput, Service: "web", Lines: 5}, CodeFailed, "journalctl exited with status 1")
		if resp.Output != nil || strings.Contains(resp.Message+resp.Log, "hunter2") {
			t.Fatalf("reply %+v", resp)
		}
	})
}

func TestOutputRefusals(t *testing.T) {
	e := newEnv(t)
	e.refused(Request{Op: OpOutput, Service: "web", Lines: 5}, CodeNotFound, "has no unit yet")
	e.deploy(commit1)
	e.refused(Request{Op: OpOutput, Service: "other", Lines: 5}, CodeRefused, "is not in the services")
	e.refused(Request{Op: OpOutput, Service: "web", Instance: "a", Lines: 5}, CodeRefused, "has no instances")
	e.cfg.Services["web"] = hostsetup.ServiceGrant{Port: 3200, External: true, Route: &hostsetup.RouteGrant{Prefix: "/"}}
	e.refused(Request{Op: OpOutput, Service: "web", Lines: 5}, CodeRefused, "is external")
	if got := journalCalls(e); len(got) != 0 {
		t.Fatalf("journalctl ran: %q", got)
	}
}

func TestOutputRequestForm(t *testing.T) {
	id := "00000000-0000-4000-8000-000000000001"
	for name, tc := range map[string]struct {
		req  Request
		want string
	}{
		"no lines":        {Request{Service: "web"}, "lines must be between"},
		"too many lines":  {Request{Service: "web", Lines: MaxOutputLines + 1}, "lines must be between"},
		"nothing named":   {Request{Lines: 5}, "either a service or a unit"},
		"both named":      {Request{Service: "web", Unit: "a.service", Lines: 5}, "either a service or a unit"},
		"unit with inst":  {Request{Unit: "a.service", Instance: "x", Lines: 5}, "a unit has no instance"},
		"option as unit":  {Request{Unit: "-f.service", Lines: 5}, "not a systemd unit name"},
		"not a unit":      {Request{Unit: "a.conf", Lines: 5}, "not a systemd unit name"},
		"lcm itself":      {Request{Unit: "lcm.service", Lines: 5}, "not a systemd unit name"},
		"bad service":     {Request{Service: "Web", Lines: 5}, "service"},
		"bad instance":    {Request{Service: "web", Instance: "A", Lines: 5}, "instance is not an instance name"},
		"foreign field":   {Request{Service: "web", Lines: 5, Commit: commit1}, "output does not take commit"},
		"lines elsewhere": {Request{Op: OpStatus, Service: "web", Lines: 5}, "status does not take lines"},
		"unit elsewhere":  {Request{Op: OpStatus, Service: "web", Unit: "a.service"}, "status does not take unit"},
	} {
		t.Run(name, func(t *testing.T) {
			req := tc.req
			req.Version, req.OperationID = Version, id
			if req.Op == "" {
				req.Op = OpOutput
			}
			if err := req.Validate(); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("Validate: %v, want %q", err, tc.want)
			}
		})
	}
	ok := Request{Version: Version, Op: OpOutput, OperationID: id, Service: "web", Instance: "a", Lines: 200}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	ok = Request{Version: Version, Op: OpOutput, OperationID: id, Unit: "nginx.service", Lines: 1}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	if OpOutput.Changes() {
		t.Error("output must not be a changing operation")
	}
}

func TestOutputOfAUnit(t *testing.T) {
	e := newEnv(t)
	e.refused(Request{Op: OpOutput, Unit: "nginx.service", Lines: 5}, CodeRefused, "is not in components.journal")
	e.cfg.Components.Journal = []string{"nginx.service"}
	e.journal = func(execx.Cmd) (string, int) { return "2026-11-09T12:00:00+0000 host nginx[1]: ok\n", 0 }
	out := e.ok(Request{Op: OpOutput, Unit: "nginx.service", Lines: 7}).Output
	if out == nil || len(out.Lines) != 1 || out.Source != SourceJournal {
		t.Fatalf("output %+v", out)
	}
	if got := journalCalls(e); len(got) != 1 || !slices.Equal(got[0], []string{journalctl, "-u", "nginx.service", "-n", "7", "-o", "short-iso", "--no-pager"}) {
		t.Fatalf("journalctl %q", got)
	}
	e.refused(Request{Op: OpOutput, Unit: "sshd.service", Lines: 7}, CodeRefused, "sudo bin/lcm host journal sshd.service")
	if n := len(journalCalls(e)); n != 1 {
		t.Fatalf("%d journalctl runs", n)
	}
}

func TestOutputOfInstances(t *testing.T) {
	e, _ := instancesEnv(t)
	rel := e.installed(commit1)
	e.ok(activateInstances(rel, instances("a", "b")))
	e.journal = func(execx.Cmd) (string, int) { return "2026-11-09T12:00:00+0000 host web[1]: hi\n", 0 }
	e.ok(Request{Op: OpOutput, Service: "web", Lines: 20})
	e.ok(Request{Op: OpOutput, Service: "web", Instance: "b", Lines: 20})
	got := journalCalls(e)
	if len(got) != 2 ||
		!slices.Equal(got[0], []string{journalctl, "-u", "web@a.service", "-u", "web@b.service", "-n", "20", "-o", "short-iso", "--no-pager"}) ||
		!slices.Equal(got[1], []string{journalctl, "-u", "web@b.service", "-n", "20", "-o", "short-iso", "--no-pager"}) {
		t.Fatalf("journalctl %q", got)
	}
	e.refused(Request{Op: OpOutput, Service: "web", Instance: "z", Lines: 20}, CodeRefused, "not granted")
	e.refused(Request{Op: OpOutput, Service: "web", Instance: "c", Lines: 20}, CodeNotFound, "has no unit yet")
}
