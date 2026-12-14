package runtime_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/deployhelper"
	"github.com/ACaccel/lcm/internal/execx"
	"github.com/ACaccel/lcm/internal/model"
	rt "github.com/ACaccel/lcm/internal/runtime"
)

func readOutput(t *testing.T, f *execx.Fake, opts rt.Options, name string, s model.Runtime, instance string, lines int) (rt.Output, error) {
	t.Helper()
	return rt.NewRegistry(f, opts).Output(context.Background(), rt.OutputRequest{Name: name, Runtime: s, Instance: instance, Lines: lines})
}

func argvOf(f *execx.Fake) [][]string {
	var out [][]string
	for _, c := range f.Calls() {
		out = append(out, c.Argv)
	}
	return out
}

func TestOutputUserUnit(t *testing.T) {
	s := svc(t, "type: systemd\n    unit: app.service\n    scope: user")
	f := (&execx.Fake{}).Reply("journalctl", "2026-01-01T00:00:00+0000 host app[1]: up\n2026-01-01T00:00:01+0000 host app[1]: \x1b[31mdown\x1b[0m\n", 0)
	out, err := readOutput(t, f, rt.Options{}, "app", s, "", 200)
	if err != nil {
		t.Fatal(err)
	}
	want := rt.Output{Source: "journal", Lines: []string{"2026-01-01T00:00:00+0000 host app[1]: up", "2026-01-01T00:00:01+0000 host app[1]: down"}}
	if !reflect.DeepEqual(out, want) {
		t.Fatalf("output %+v", out)
	}
	wantArgv := [][]string{{"journalctl", "--user", "-u", "app.service", "-n", "200", "-o", "short-iso", "--no-pager"}}
	if got := argvOf(f); !reflect.DeepEqual(got, wantArgv) {
		t.Fatalf("argv %q", got)
	}
	if c := f.Calls()[0]; c.Timeout <= 0 || c.MaxOutput <= 0 || c.Shell != "" {
		t.Fatalf("command %+v is not bounded or runs a shell", c)
	}

	// An empty journal is no lines, and the number of lines is the cap.
	f = (&execx.Fake{}).Reply("journalctl", "-- No entries --\n", 0)
	if out, err = readOutput(t, f, rt.Options{}, "app", s, "", 5); err != nil || out.Lines == nil || len(out.Lines) != 0 {
		t.Fatalf("empty: %+v %v", out, err)
	}
	f = (&execx.Fake{}).Reply("journalctl", "1\n2\n3\n4\n", 0)
	if out, err = readOutput(t, f, rt.Options{}, "app", s, "", 2); err != nil || !reflect.DeepEqual(out.Lines, []string{"3", "4"}) || !out.Truncated {
		t.Fatalf("cap: %+v %v", out, err)
	}
	// A failing read reports the exit status but not what was printed.
	f = (&execx.Fake{}).Reply("journalctl", "Failed: password=hunter2\n", 1)
	if _, err = readOutput(t, f, rt.Options{}, "app", s, "", 5); err == nil || strings.Contains(err.Error(), "hunter2") || !strings.Contains(err.Error(), "exit status 1") {
		t.Fatalf("failure: %v", err)
	}
}

func TestOutputSystemUnitThroughTheHelper(t *testing.T) {
	s := svc(t, "type: systemd\n    unit: nginx.service")
	h := &fakeHelper{Fake: deployhelper.Fake{Handle: func(req deployhelper.Request) (deployhelper.Response, error) {
		resp := reply(req)
		resp.Output = &deployhelper.OutputResult{Source: deployhelper.SourceJournal, Lines: []string{"a", "b", "c"}, Truncated: true}
		return resp, nil
	}}}
	f := &execx.Fake{}
	out, err := readOutput(t, f, rt.Options{Deploy: h}, "web", s, "", 2)
	if err != nil || !reflect.DeepEqual(out, rt.Output{Source: "journal", Lines: []string{"b", "c"}, Truncated: true}) {
		t.Fatalf("output %+v %v", out, err)
	}
	reqs := h.Requests()
	if len(reqs) != 1 || reqs[0].Op != deployhelper.OpOutput || reqs[0].Unit != "nginx.service" || reqs[0].Service != "" || reqs[0].Lines != 2 {
		t.Fatalf("requests %+v", reqs)
	}
	if len(f.Calls()) != 0 {
		t.Fatalf("a system unit was read without the helper: %q", argvOf(f))
	}

	// Without the helper there is nothing to ask.
	if _, err = readOutput(t, f, rt.Options{}, "web", s, "", 5); !errors.Is(err, rt.ErrHelperUnavailable) {
		t.Fatalf("no helper: %v", err)
	}
	// A unit the host does not list is refused with what to do.
	denied := &fakeHelper{Fake: deployhelper.Fake{Handle: func(req deployhelper.Request) (deployhelper.Response, error) {
		resp := reply(req)
		resp.Code, resp.Message = deployhelper.CodeRefused, "nginx.service is not in components.journal; run sudo bin/lcm host journal nginx.service"
		return resp, &deployhelper.Error{Code: resp.Code, Message: resp.Message}
	}}}
	_, err = readOutput(t, f, rt.Options{Deploy: denied}, "web", s, "", 5)
	var he *rt.HelperError
	if !errors.As(err, &he) || he.Code != deployhelper.CodeRefused || !strings.Contains(err.Error(), "host journal nginx.service") {
		t.Fatalf("refused: %v", err)
	}
	if _, err = readOutput(t, f, rt.Options{Deploy: h}, "web", s, "a", 5); !errors.Is(err, rt.ErrUnsupported) {
		t.Fatalf("instance of a plain unit: %v", err)
	}
}

func TestOutputManaged(t *testing.T) {
	h := &fakeHelper{Fake: deployhelper.Fake{Handle: func(req deployhelper.Request) (deployhelper.Response, error) {
		resp := reply(req)
		resp.Output = &deployhelper.OutputResult{Source: deployhelper.SourceJournal, Lines: []string{"x"}}
		return resp, nil
	}}}
	out, err := readOutput(t, &execx.Fake{}, rt.Options{Deploy: h}, "web", managedRuntime, "", 200)
	if err != nil || out.Source != "journal" || !reflect.DeepEqual(out.Lines, []string{"x"}) {
		t.Fatalf("output %+v %v", out, err)
	}
	if reqs := h.Requests(); len(reqs) != 1 || reqs[0].Service != "web" || reqs[0].Unit != "" || reqs[0].Instance != "" {
		t.Fatalf("requests %+v", reqs)
	}

	inst := model.Runtime{Type: model.RuntimeManaged, Service: "web", Instances: []string{"a", "b"}}
	if _, err = readOutput(t, &execx.Fake{}, rt.Options{Deploy: h}, "web", inst, "b", 10); err != nil {
		t.Fatal(err)
	}
	if reqs := h.Requests(); reqs[len(reqs)-1].Instance != "b" {
		t.Fatalf("requests %+v", reqs)
	}
	if _, err = readOutput(t, &execx.Fake{}, rt.Options{Deploy: h}, "web", inst, "z", 10); !errors.Is(err, rt.ErrUnsupported) {
		t.Fatalf("unknown instance: %v", err)
	}
	static := model.Runtime{Type: model.RuntimeManaged, Service: "web"}
	if _, err = readOutput(t, &execx.Fake{}, rt.Options{Deploy: h}, "web", static, "", 10); !errors.Is(err, rt.ErrUnsupported) {
		t.Fatalf("static: %v", err)
	}
	if _, err = readOutput(t, &execx.Fake{}, rt.Options{}, "web", managedRuntime, "", 10); !errors.Is(err, rt.ErrHelperUnavailable) {
		t.Fatalf("no helper: %v", err)
	}
}

func TestOutputDocker(t *testing.T) {
	s := svc(t, "type: docker\n    container: app-1")
	f := (&execx.Fake{}).Reply("docker logs", "2026-01-01T00:00:00.000000000Z first\n2026-01-01T00:00:01.000000000Z \x1b[1msecond\x1b[0m\n", 0)
	out, err := readOutput(t, f, rt.Options{}, "app", s, "", 100)
	if err != nil || out.Source != "docker" || !reflect.DeepEqual(out.Lines, []string{"2026-01-01T00:00:00.000000000Z first", "2026-01-01T00:00:01.000000000Z second"}) {
		t.Fatalf("output %+v %v", out, err)
	}
	if got, want := argvOf(f), [][]string{{"docker", "logs", "--tail", "100", "--timestamps", "app-1"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("argv %q", got)
	}
	f = (&execx.Fake{}).Reply("docker logs", "Error response from daemon: No such container: app-1\n", 1)
	if _, err = readOutput(t, f, rt.Options{}, "app", s, "", 100); !errors.Is(err, rt.ErrNotFound) {
		t.Fatalf("missing container: %v", err)
	}
	if _, err = readOutput(t, f, rt.Options{}, "app", s, "x", 100); !errors.Is(err, rt.ErrUnsupported) {
		t.Fatalf("instance: %v", err)
	}
}

func TestOutputCompose(t *testing.T) {
	s := svc(t, "type: compose\n    project: proj\n    file: /srv/proj/compose.yaml")
	f := (&execx.Fake{}).Reply("compose", "web-1  | 2026-01-01T00:00:00Z hello\ndb-1  | 2026-01-01T00:00:01Z ready\n", 0)
	out, err := readOutput(t, f, rt.Options{}, "app", s, "", 50)
	if err != nil || out.Source != "compose" || len(out.Lines) != 2 {
		t.Fatalf("output %+v %v", out, err)
	}
	want := [][]string{{"docker", "compose", "-p", "proj", "-f", "/srv/proj/compose.yaml", "logs", "--no-color", "--tail", "50", "--timestamps"}}
	if got := argvOf(f); !reflect.DeepEqual(got, want) {
		t.Fatalf("argv %q", got)
	}
}

func TestOutputRefusals(t *testing.T) {
	f := &execx.Fake{}
	for name, s := range map[string]model.Runtime{
		"command":  svc(t, "type: command\n    start: ./up\n    stop: ./down"),
		"external": svc(t, "type: external"),
	} {
		if rt.CanReadOutput(s) {
			t.Errorf("%s: CanReadOutput", name)
		}
		if _, err := readOutput(t, f, rt.Options{}, "app", s, "", 10); !errors.Is(err, rt.ErrUnsupported) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if len(f.Calls()) != 0 {
		t.Fatalf("commands ran: %q", argvOf(f))
	}
	s := svc(t, "type: docker\n    container: c")
	for _, n := range []int{0, -1, deployhelper.MaxOutputLines + 1} {
		if _, err := readOutput(t, f, rt.Options{}, "app", s, "", n); !errors.Is(err, rt.ErrOutputLines) {
			t.Errorf("%d lines: %v", n, err)
		}
	}
	if len(f.Calls()) != 0 {
		t.Fatalf("commands ran: %q", argvOf(f))
	}
	for _, ok := range []string{"type: systemd\n    unit: a.service", "type: docker\n    container: c", "type: compose\n    project: p\n    file: /f.yaml"} {
		if !rt.CanReadOutput(svc(t, ok)) {
			t.Errorf("CanReadOutput(%q) = false", ok)
		}
	}
}
