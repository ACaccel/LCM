package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/agent"
	lcmapp "github.com/ACaccel/lcm/internal/app"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/model"
)

const remoteMachine = "apiVersion: lcm/v2\nkind: Resource\nmetadata: { name: gate }\nspec: { type: machine, adapter: agent, config: { units: [app.service] } }\n"

var joinCode = regexp.MustCompile(`echo (lcm_join_[A-Za-z0-9_-]{43}) \| sudo sh -c '`)

// agentServer is a test server that serves a small file as the agent
// binary.
func agentServer(t *testing.T) *server {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "lcm")
	if err := os.WriteFile(bin, []byte("fake lcm"), 0o600); err != nil {
		t.Fatal(err)
	}
	return newServer(t, lcmapp.WithAgentExecutable(bin))
}

func TestEnrollAnAgentWithoutRoot(t *testing.T) {
	s := agentServer(t)
	dir := t.TempDir()
	s.cli("", "apply", "-f", writeFile(t, dir, "gate.yaml", remoteMachine)).want(t, 0)

	r := s.cli("", "resource", "enroll", "gate", "--security", "--server-url", s.url).want(t, 0, "Run this once as root on the machine gate", "| sudo sh -c '", "host join --server "+s.url+" --security'")
	m := joinCode.FindStringSubmatch(r.stdout)
	if m == nil {
		t.Fatalf("no code in:\n%s", r.stdout)
	}
	code := m[1]

	state := filepath.Join(dir, "state")
	if err := os.Mkdir(state, 0o700); err != nil {
		t.Fatal(err)
	}
	conf, cred, token := filepath.Join(dir, "agent.json"), filepath.Join(dir, "credential"), filepath.Join(dir, "relay-token")
	enrollArgs := []string{"agent", "enroll", "--server", s.url, "--config", conf, "--credential-file", cred, "--state-dir", state}
	stdin := code + "\n"

	// Flags are checked before the code is spent; the code comes on
	// standard input only.
	s.cli(stdin, append(slices.Clone(enrollArgs), "--security")...).want(t, 2)
	s.cli(stdin, append(slices.Clone(enrollArgs), "--relay-token-file", token)...).want(t, 2)
	s.cli(stdin, append(slices.Clone(enrollArgs), "--code", code)...).want(t, 2)
	if r := s.cli("", enrollArgs...); r.code != 1 || !strings.Contains(r.stderr, "no join code on standard input") {
		t.Fatalf("no code: %+v", r)
	}
	writeFile(t, dir, "credential", "keep")
	if r := s.cli(stdin, enrollArgs...); r.code != 1 || !strings.Contains(r.stderr, "never overwrites") {
		t.Fatalf("existing credential file: %+v", r)
	}
	if err := os.Remove(cred); err != nil {
		t.Fatal(err)
	}

	s.cli(stdin, append(slices.Clone(enrollArgs), "--security", "--relay-token-file", token)...).want(t, 0, `Enrolled as machine "gate"`, "--relay-token-file "+token)
	for _, f := range []string{conf, cred, token} {
		st, err := os.Stat(f)
		if err != nil || st.Mode().Perm() != 0o600 {
			t.Fatalf("%s: %v %v", f, st, err)
		}
	}
	c, err := agent.LoadConfig(conf)
	if err != nil {
		t.Fatal(err)
	}
	if c.Server != s.url || c.Machine != "gate" || c.Relay != filepath.Join(state, "relay.sock") || !slices.Equal(c.Grants, []string{"monitor", "security"}) {
		t.Fatalf("config = %+v", c)
	}
	if secret, err := agent.ReadSecret(cred); err != nil || !strings.HasPrefix(secret, "lcm_agent_") {
		t.Fatalf("credential %q: %v", secret, err)
	}
	var cached machine.AgentConfig
	if err := readJSONFile(filepath.Join(state, "config.json"), &cached); err != nil || cached.DocumentVersion != 1 {
		t.Fatalf("cached config %+v: %v", cached, err)
	}

	// The code works once.
	other := t.TempDir()
	if r := s.cli(stdin, "agent", "enroll", "--server", s.url, "--config", filepath.Join(other, "a.json"),
		"--credential-file", filepath.Join(other, "c"), "--state-dir", other); r.code != 1 || !strings.Contains(r.stderr, "join") {
		t.Fatalf("second use: %+v", r)
	}

	s.cli("", "resource", "agent", "gate").want(t, 0, `"credential"`, `"platform": "linux-`)
	s.cli("", "resource", "revoke-agent", "gate", "--reason", "test").want(t, 2)
	s.cli("", "resource", "revoke-agent", "gate", "--reason", "test", "--confirm", "gate").want(t, 0, `"credentialId"`)
	s.cli("", "resource", "agent", "gate").want(t, 0, `"revokedAt"`)
	s.cli("", "resource", "observe", "gate", "--security").want(t, 2)
}

func TestAgentCommandsRefuseBadInput(t *testing.T) {
	a, out, errb, _ := newApp(t, "")
	cli := func(args ...string) result { return runCLI(t, a, out, errb, args...) }
	dir := t.TempDir()
	for _, args := range [][]string{{"agent"}, {"agent", "bogus"}, {"agent", "run", "extra"}, {"agent", "enroll"}, {"agent", "status", "x"}} {
		if r := cli(args...); r.code != 2 {
			t.Errorf("%v: %+v", args, r)
		}
	}
	a.stdin = strings.NewReader("nope\n")
	if r := cli("agent", "enroll", "--server", "http://127.0.0.1:1", "--config", filepath.Join(dir, "a"), "--credential-file", filepath.Join(dir, "c"), "--state-dir", dir); r.code != 1 || !strings.Contains(r.stderr, "join code on standard input is not valid") {
		t.Errorf("bad code: %+v", r)
	}
	if r := cli("agent", "status", "--state-dir", dir); r.code != 1 || !strings.Contains(r.stderr, "no agent status") {
		t.Errorf("status without a status file: %+v", r)
	}

	conf := agent.Config{Server: "https://lcm.example.net", MachineID: "m1", Machine: "gate", Grants: []string{"monitor"}}
	confPath := writeFile(t, dir, "agent.json", string(conf.Marshal()))
	if r := cli("agent", "run", "--config", confPath, "--credential-file", filepath.Join(dir, "missing"), "--state-dir", dir); r.code != 1 || !strings.Contains(r.stderr, "credential") {
		t.Errorf("missing credential: %+v", r)
	}
	writeFile(t, dir, "bad.json", `{"server":"http://lcm.example.net","machineId":"m1","grants":[]}`)
	if r := cli("agent", "run", "--config", filepath.Join(dir, "bad.json")); r.code != 1 || !strings.Contains(r.stderr, "https") {
		t.Errorf("plain http server: %+v", r)
	}
}

func TestAgentDefaultsFollowSystemd(t *testing.T) {
	a, _, _, _ := newApp(t, "")
	env := map[string]string{}
	a.getenv = func(k string) string { return env[k] }
	if got := a.secretDefault(agent.CredentialName); got != "/etc/lcm-agent/credential" {
		t.Errorf("credential default = %s", got)
	}
	if got := a.stateDefault(); got != agent.DefaultStateDir {
		t.Errorf("state default = %s", got)
	}
	env["CREDENTIALS_DIRECTORY"], env["STATE_DIRECTORY"] = "/run/credentials/lcm-agent.service", "/var/lib/lcm-agent"
	if got := a.secretDefault(agent.RelayTokenName); got != "/run/credentials/lcm-agent.service/relay-token" {
		t.Errorf("relay token default = %s", got)
	}
}

func TestHostJoinFlags(t *testing.T) {
	a, _, cli := testHostRoot(t)
	code := "lcm_join_" + strings.Repeat("A", 43)
	// The code is never an argument.
	for _, args := range [][]string{{"host", "join"}, {"host", "join", "x"}, {"host", "join", "--server", "https://lcm.example.net", "--code", code}} {
		if r := cli(args...); r.code != 2 {
			t.Errorf("%v: %+v", args, r)
		}
	}
	if r := cli("host", "join", "--server", "https://lcm.example.net"); r.code != 1 || !strings.Contains(r.stderr, "no join code on standard input") {
		t.Errorf("no code: %+v", r)
	}
	a.stdin = strings.NewReader(code + "\n")
	if r := cli("host", "join", "--server", "https://lcm.example.net"); r.code != 1 || !strings.Contains(r.stderr, "must run as root") {
		t.Errorf("unprivileged: %+v", r)
	}
}

func readJSONFile(path string, v any) error {
	raw, err := os.ReadFile(path) //nolint:gosec // a file of the test's temporary directory
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, v)
}

func TestAddRemoteMachinePrintsTheJoinCommand(t *testing.T) {
	s := agentServer(t)
	s.cli("", "add", "machine", "nas", "--remote", "--watch-unit", "smbd.service", "--with", "power", "--yes").want(t, 3, "not an optional item of a remote machine")
	s.cli("", "add", "machine", "nas", "--server-url", "https://lcm.example.net").want(t, 2)
	r := s.cli("", "add", "machine", "nas", "--remote", "--watch-unit", "smbd.service", "--with", "security", "--server-url", s.url, "--yes").want(t, 0,
		"adapter: agent", "monitor      waiting for the machine (create a join code", "created resource/nas",
		"Run this once as root on the machine nas", "--security", "lcm resource agent nas")
	if joinCode.FindString(r.stdout) == "" {
		t.Fatalf("no join command:\n%s", r.stdout)
	}
	s.cli("", "resource", "agent", "nas").want(t, 0, `"state": "pending"`)
	// The wait follows the agent; nobody joins here.
	s.cli("", "add", "machine", "nas2", "--remote", "--server-url", s.url, "--yes", "--wait", "--wait-timeout", "30ms").want(t, 3, "monitor: waiting for the machine")
}

// idleObserver observes nothing; the relay tests never get that far.
type idleObserver struct{}

func (idleObserver) Observe(context.Context, model.MachineConfig) (machine.Snapshot, error) {
	return machine.Snapshot{}, errors.New("idle")
}

func (idleObserver) ReadJournal(context.Context, model.MachineConfig, string, time.Time) (machine.JournalBatch, error) {
	return machine.JournalBatch{}, errors.New("idle")
}

type downTransport struct{}

func (downTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("connection refused")
}

func TestAgentRelayFailuresAreNotFatal(t *testing.T) {
	base, err := os.MkdirTemp("", "lcmr")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	if len(base) > 80 {
		t.Skipf("%s is too long for a socket path", base)
	}
	a, _, _, _ := newApp(t, "")
	cred := enroll.CredentialPrefix + strings.Repeat("A", 43)
	token := writeFile(t, base, "relay-token", strings.Repeat("t", 43)+"\n")
	run := func(path, tokenFile string) agent.Status {
		t.Helper()
		state := t.TempDir()
		conf := agent.Config{Server: "https://lcm.example.net", MachineID: "m1", Machine: "gate", Relay: path, Grants: []string{"monitor", "security"}}
		hc := &http.Client{Transport: downTransport{}}
		ag, err := agent.New(agent.Options{Config: conf, Credential: cred, StateDir: state, Observer: idleObserver{}, Clock: clock.NewFake(time.Unix(1e9, 0)),
			HTTP: hc, Version: "1.0.0", Platform: "linux-amd64"})
		if err != nil {
			t.Fatal(err)
		}
		client, err := agent.NewClient(conf.Server, cred, hc, "1.0.0")
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		done := a.startRelay(ctx, path, tokenFile, client, ag, slog.New(slog.DiscardHandler))
		ag.Step(ctx)
		cancel()
		<-done
		st, err := agent.ReadStatus(state)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	private := filepath.Join(base, "private")
	if err := os.Mkdir(private, 0o700); err != nil {
		t.Fatal(err)
	}
	shared := filepath.Join(base, "shared")
	if err := os.Mkdir(shared, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(shared, 0o755); err != nil { //nolint:gosec // a directory others can enter is what the test refuses
		t.Fatal(err)
	}
	for name, tc := range map[string]struct {
		path, token, state, reason string
	}{
		"listening":     {filepath.Join(private, "relay.sock"), token, agent.RelayListening, ""},
		"missing token": {filepath.Join(private, "relay.sock"), filepath.Join(base, "missing"), agent.RelayUnavailable, "relay token"},
		"shared dir":    {filepath.Join(shared, "relay.sock"), token, agent.RelayUnavailable, "systemd passed no relay socket"},
	} {
		st := run(tc.path, tc.token)
		if st.Relay != tc.state || !strings.Contains(st.RelayError, tc.reason) || st.LastAttemptAt.IsZero() {
			t.Errorf("%s: status = %+v", name, st)
		}
	}
}
