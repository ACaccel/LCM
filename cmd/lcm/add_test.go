package main

import (
	"bytes"
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	lcmapp "github.com/ACaccel/lcm/internal/app"
	"github.com/ACaccel/lcm/internal/hostsetup"
)

func addHost() hostsetup.Config {
	return hostsetup.Config{
		Operator: "alice", Repository: "https://github.com/ACaccel/LCM.git",
		Toolchains: hostsetup.Toolchains{Go: "/home/alice/.local/go", Node: "/home/alice/.local/node"},
		Tailscale:  &hostsetup.Tailscale{Port: 9443},
		Components: hostsetup.Components{Deploy: true},
		Runtimes:   map[string]string{"node24": "/home/alice/.local/node"},
		Services:   map[string]hostsetup.ServiceGrant{},
	}
}

var managedFlags = []string{
	"add", "managed", "web", "--repo", "https://github.com/acme/web.git", "--build", "npm ci && npm run build",
	"--start", "server/main.mjs", "--artifact", "dist/", "--runtime", "node24", "--port", "3200",
}

func TestAddDryRunShowsThePlanAndCreatesNothing(t *testing.T) {
	cfg := addHost()
	s := newServer(t, lcmapp.WithHostConfig(func() (hostsetup.Config, error) { return cfg, nil }))
	r := s.cli("", append(managedFlags, "--dry-run")...).want(t, 0,
		"adapter: managed", "run          waiting for the host", "sudo bin/lcm host allow web --port 3200 --runtime node24")
	if strings.Contains(r.stdout, "created") {
		t.Errorf("a dry run creates nothing:\n%s", r.stdout)
	}
	s.cli("", "get", "resources", "web").want(t, 1)
}

func TestAddNeedsAnAnswerBeforeCreating(t *testing.T) {
	s := newServer(t, lcmapp.WithHostConfig(func() (hostsetup.Config, error) { return addHost(), nil }))
	r := s.cli("", managedFlags...)
	if r.code != 2 || !strings.Contains(r.stderr, "--yes") {
		t.Fatalf("%+v", r)
	}
	s.cli("", "get", "resources", "web").want(t, 1)
	s.cli("", append(managedFlags, "--yes")...).want(t, 0, "created resource/web", "Waiting for the host")
	s.cli("", "get", "resources", "web", "-o", "yaml").want(t, 0, "lcm.dev/host-grant", "adapter: managed")
	// A second add of the name is a problem of the plan, not a half-made resource.
	s.cli("", append(managedFlags, "--yes")...).want(t, 3, "already exists")
}

func TestAddReportsProblemsAndStops(t *testing.T) {
	s := newServer(t, lcmapp.WithHostConfig(func() (hostsetup.Config, error) { return addHost(), nil }))
	r := s.cli("", "add", "managed", "web", "--yes", "--port", "3200").want(t, 3, "problem: draft.repository", "problem: draft.build")
	if strings.Contains(r.stdout, "created") {
		t.Error("nothing is created while the plan has problems")
	}
	s.cli("", "add").want(t, 2)
	s.cli("", "add", "managed", "web", "--port", "x").want(t, 2)
}

func TestAddWaitsUntilTheHostGrants(t *testing.T) {
	var reads atomic.Int32
	s := newServer(t, lcmapp.WithHostConfig(func() (hostsetup.Config, error) {
		cfg := addHost()
		// The plan reads the file twice; the administrator runs the command
		// while the wait polls.
		if reads.Add(1) >= 6 {
			cfg.Services["web"] = hostsetup.ServiceGrant{Port: 3200, Runtimes: []string{"node24"}}
		}
		return cfg, nil
	}))
	s.cli("", append(managedFlags, "--yes", "--wait")...).want(t, 0, "created resource/web", "run: waiting for the host", "run: granted", "every item is granted")
}

func TestAddWaitTimesOut(t *testing.T) {
	s := newServer(t, lcmapp.WithHostConfig(func() (hostsetup.Config, error) { return addHost(), nil }))
	s.cli("", append(managedFlags, "--yes", "--wait", "--wait-timeout", "30ms")...).want(t, 3)
}

func TestAddAsksForMissingFieldsOnATerminal(t *testing.T) {
	s := newServer(t, lcmapp.WithHostConfig(func() (hostsetup.Config, error) { return addHost(), nil }))
	var out, errb bytes.Buffer
	vars := map[string]string{"LCM_SERVER": s.url, "LCM_TOKEN": s.token}
	a := &app{
		// Kind 3 (external), the name, the URL to check, no route, then yes.
		stdin: strings.NewReader("3\napi\nhttp://127.0.0.1:9000/health\n\ny\n"), stdout: &out, stderr: &errb,
		getenv: func(k string) string { return vars[k] }, poll: time.Millisecond, terminal: func() bool { return true },
	}
	if code := a.run(context.Background(), []string{"add"}); code != 0 {
		t.Fatalf("exit %d\n%s\n%s", code, out.String(), errb.String())
	}
	for _, want := range []string{"What do you want to add?", "HTTP URL to check", "Create resource api?"} {
		if !strings.Contains(errb.String(), want) {
			t.Errorf("prompt %q missing:\n%s", want, errb.String())
		}
	}
	if !strings.Contains(out.String(), "created resource/api") {
		t.Errorf("stdout:\n%s", out.String())
	}
	s.cli("", "get", "resources", "api").want(t, 0)
}

func TestAddRouterShowsTheConnectionSteps(t *testing.T) {
	s := newServer(t, lcmapp.WithHostConfig(func() (hostsetup.Config, error) { return addHost(), nil }))
	r := s.cli("", "add", "router", "gateway", "--connection", "home", "--address", "http://192.168.31.1", "--with", "reboot", "--dry-run").want(t, 3,
		"problem: spec.connection", "passwordSecret: home-password", "allowActions: [reboot]", "umask 077", "sudo systemctl restart lcm")
	if strings.Contains(r.stdout, "password=") {
		t.Errorf("no secret value is ever printed:\n%s", r.stdout)
	}
}
