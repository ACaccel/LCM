package hostsetup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/agent"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/machine"
)

var (
	joinCode       = enroll.CodePrefix + strings.Repeat("J", 43)
	joinCredential = enroll.CredentialPrefix + strings.Repeat("K", 43)
)

const joinServer = "https://lcm.tail1234.ts.net:9443"

// joinHost is a test host that is not an LCM host, with an exchange that
// records what it was given.
type joinHost struct {
	*testHost
	exchanged []enroll.AgentInfo
	refuse    bool
}

func newJoinHost(t *testing.T) *joinHost {
	t.Helper()
	th := newTestHost(t)
	th.fs.remove(ConfigPath)
	th.fs.remove(EtcDir)
	th.fs.dir("/usr/local/lib", 0o755, 0, 0)
	return &joinHost{testHost: th}
}

func (jh *joinHost) exchange(_ context.Context, server, code string, info enroll.AgentInfo) (agent.Joined, error) {
	if server != joinServer || code != joinCode {
		return agent.Joined{}, errors.New("unexpected exchange")
	}
	jh.exchanged = append(jh.exchanged, info)
	if jh.refuse {
		return agent.Joined{}, agent.Response{Status: http.StatusUnauthorized, Code: "unauthenticated", Message: "used"}
	}
	return agent.Joined{Credential: joinCredential, MachineID: "m-7", Machine: "edge", AgentConfig: machine.AgentConfig{DocumentVersion: 1}}, nil
}

// reported writes the agent's status as a running agent would after
// LCM took its first report, with its relay listening.
func (jh *joinHost) reported() {
	jh.reportedWith(agent.Status{LastReportAt: jh.clock.Now(), Relay: agent.RelayListening})
}

func (jh *joinHost) reportedWith(st agent.Status) {
	raw, _ := json.Marshal(st)
	jh.fs.mkdirAll(agent.DefaultStateDir)
	jh.fs.file(AgentStatus, string(raw), 0o600, 61000, 61000)
}

func (jh *joinHost) join(o JoinOptions) (Result, string, error) {
	jh.t.Helper()
	var out bytes.Buffer
	o.Out = &out
	if o.Server == "" {
		o.Server = joinServer
	}
	if o.Code == "" {
		o.Code = joinCode
	}
	o.Version, o.Platform = "1.4.0", "linux-amd64"
	o.Exchange = jh.exchange
	res, err := Join(context.Background(), jh.host, o)
	return res, out.String(), err
}

func TestJoinInstallsTheAgent(t *testing.T) {
	jh := newJoinHost(t)
	jh.reported()
	_, out, err := jh.join(JoinOptions{})
	if err != nil {
		t.Fatalf("join: %v\n%s", err, out)
	}
	for p, want := range map[string]struct {
		perm     uint32
		contains string
	}{
		AgentCredential: {0o600, joinCredential + "\n"},
		AgentConfig:     {0o644, `"machineId": "m-7"`},
		AgentBinary:     {0o755, exeData},
		AgentUnit:       {0o644, "DynamicUser=yes"},
	} {
		n := jh.fs.get(p)
		if n == nil || n.uid != 0 || n.gid != 0 || uint32(n.mode.Perm()) != want.perm || !strings.Contains(string(n.data), want.contains) {
			t.Errorf("%s = %+v", p, n)
		}
	}
	for _, d := range []string{AgentDir, AgentLibDir} {
		if n := jh.fs.get(d); n == nil || !n.mode.IsDir() || n.uid != 0 || n.mode.Perm() != 0o755 {
			t.Errorf("%s = %+v", d, n)
		}
	}
	unit := jh.fs.content(AgentUnit)
	for _, line := range []string{"ExecStart=" + AgentBinary + " agent run --config " + AgentConfig, "LoadCredential=credential:" + AgentCredential,
		"SupplementaryGroups=systemd-journal", "NoNewPrivileges=yes", "ProtectSystem=strict"} {
		if !strings.Contains(unit, line+"\n") {
			t.Errorf("unit lacks %q", line)
		}
	}
	if strings.Contains(unit, "relay-token") || strings.Contains(unit, "Sockets=") || jh.fs.get(AgentRelayToken) != nil || jh.fs.get(AgentSocket) != nil {
		t.Error("a relay token or socket without --security")
	}
	var cfg agent.Config
	if err := json.Unmarshal([]byte(jh.fs.content(AgentConfig)), &cfg); err != nil || cfg.Validate() != nil ||
		cfg.Server != joinServer || cfg.Machine != "edge" || strings.Join(cfg.Grants, ",") != "monitor" || cfg.Relay != "" {
		t.Fatalf("agent.json = %+v, %v", cfg, err)
	}
	if got := strings.Join(jh.r.called("systemctl"), "|"); got != "systemctl daemon-reload|systemctl enable lcm-agent.service|systemctl restart lcm-agent.service" {
		t.Fatalf("systemctl calls = %s", got)
	}
	if len(jh.r.called("systemd-analyze verify "+AgentUnit)) != 1 {
		t.Fatal("unit not verified")
	}
	if len(jh.exchanged) != 1 || jh.exchanged[0].Version != "1.4.0" || strings.Join(jh.exchanged[0].Grants, ",") != "monitor" {
		t.Fatalf("exchange info = %+v", jh.exchanged)
	}
	if len(jh.r.sec.actions) != 0 {
		t.Fatal("security installer ran without --security")
	}
}

func TestJoinWithSecurityUsesTheRelay(t *testing.T) {
	jh := newJoinHost(t)
	jh.reported()
	if _, out, err := jh.join(JoinOptions{Security: true}); err != nil {
		t.Fatalf("join: %v\n%s", err, out)
	}
	tok := jh.fs.get(AgentRelayToken)
	if tok == nil || tok.uid != 0 || tok.mode.Perm() != 0o600 || len(strings.TrimSpace(string(tok.data))) < 32 {
		t.Fatalf("relay token = %+v", tok)
	}
	if got := strings.Join(jh.r.sec.actions, ","); got != "plan,apply" {
		t.Fatalf("installer actions = %s", got)
	}
	in := jh.r.sec.inputs[1]
	if in.MachineID != "m-7" || in.Endpoint != "unix:/run/lcm-agent/relay.sock" || len(in.Services) != 0 ||
		in.Token != strings.TrimSpace(string(tok.data)) || strings.Join(in.Watch["deploy"], ",") != AgentDir+","+AgentLibDir {
		t.Fatalf("installer input = %+v", in)
	}
	if jh.r.sec.inputs[0].Token != "" {
		t.Fatal("the plan got the token")
	}
	unit := jh.fs.content(AgentUnit)
	if !strings.Contains(unit, "LoadCredential=relay-token:"+AgentRelayToken+"\n") || !strings.Contains(unit, "Sockets=lcm-agent.socket\n") {
		t.Fatal("unit does not load the relay token or the socket")
	}
	if strings.Contains(unit, "RuntimeDirectory") {
		t.Fatal("the agent must not own the socket's directory")
	}
	// The socket: created by systemd under /run, root and the collector's
	// group only, passed to the agent by name.
	sock := jh.fs.get(AgentSocket)
	if sock == nil || sock.uid != 0 || sock.gid != 0 || sock.mode.Perm() != 0o644 {
		t.Fatalf("socket unit = %+v", sock)
	}
	for _, line := range []string{"ListenStream=/run/lcm-agent/relay.sock", "FileDescriptorName=relay", "Service=lcm-agent.service",
		"SocketUser=root", "SocketGroup=workstation-security", "SocketMode=0660", "DirectoryMode=0755", "WantedBy=sockets.target"} {
		if !strings.Contains(string(sock.data), line+"\n") {
			t.Errorf("socket unit lacks %q", line)
		}
	}
	if len(jh.r.called("systemd-analyze verify "+AgentUnit+" "+AgentSocket)) != 1 {
		t.Fatalf("units not verified together: %v", jh.r.called("systemd-analyze"))
	}
	// The security installer, which creates the socket's group, runs
	// before the socket starts; the agent is stopped while the socket
	// restarts.
	if got := strings.Join(jh.r.called("systemctl"), "|"); got != "systemctl daemon-reload|systemctl enable lcm-agent.socket lcm-agent.service|"+
		"systemctl stop lcm-agent.service|systemctl restart lcm-agent.socket|systemctl start lcm-agent.service" {
		t.Fatalf("systemctl calls = %s", got)
	}
	var cfg agent.Config
	_ = json.Unmarshal([]byte(jh.fs.content(AgentConfig)), &cfg)
	if cfg.Relay != agent.DefaultRelay || strings.Join(cfg.Grants, ",") != "monitor,security" {
		t.Fatalf("agent.json = %+v", cfg)
	}
	// No sudo rule and no LCM settings on a joined machine.
	for _, p := range []string{SecuritySudoers, SecurityEnvFile, SecurityDropIn} {
		if jh.fs.get(p) != nil {
			t.Errorf("%s installed", p)
		}
	}

	// Rerunning converges: the used code resumes with the installed
	// credential and keeps the relay token.
	jh.refuse = true
	jh.fs.resetOps()
	jh.reported()
	before := string(tok.data)
	if _, out, err := jh.join(JoinOptions{Security: true}); err != nil || !strings.Contains(out, "resuming") {
		t.Fatalf("rerun: %v\n%s", err, out)
	}
	if string(jh.fs.get(AgentRelayToken).data) != before || jh.fs.content(AgentCredential) != joinCredential+"\n" {
		t.Fatal("rerun replaced the token or the credential")
	}
}

func TestJoinPreflightChangesNothing(t *testing.T) {
	for name, tc := range map[string]struct {
		setup func(*joinHost)
		o     JoinOptions
		want  string
	}{
		"not root":      {func(jh *joinHost) { jh.host.Privileged = false }, JoinOptions{}, "must run as root"},
		"lcm host":      {func(jh *joinHost) { jh.writeConfig(jh.cfg) }, JoinOptions{}, "runs LCM itself"},
		"plain http":    {nil, JoinOptions{Server: "http://lcm.example"}, "--server"},
		"bad code":      {nil, JoinOptions{Code: "lcm_join_x; rm -rf /"}, "not an enrollment code"},
		"no systemd":    {func(jh *joinHost) { jh.r.missingTools["systemd-analyze"] = true }, JoinOptions{}, "systemd-analyze"},
		"no python":     {func(jh *joinHost) { jh.fs.remove(python3) }, JoinOptions{Security: true}, "python3"},
		"unsafe dir":    {func(jh *joinHost) { jh.fs.dir("/usr/local/lib", 0o777, 0, 0) }, JoinOptions{}, "writable"},
		"foreign dir":   {func(jh *joinHost) { jh.fs.dir(AgentDir, 0o755, aliceUID, aliceUID) }, JoinOptions{}, "not owned by root"},
		"linked unit":   {func(jh *joinHost) { jh.fs.link(AgentUnit, "/tmp/x", 0, 0) }, JoinOptions{}, "not a regular file"},
		"linked socket": {func(jh *joinHost) { jh.fs.link(AgentSocket, "/tmp/x", 0, 0) }, JoinOptions{Security: true}, "not a regular file"},
		"other server":  {func(jh *joinHost) { jh.installedFor("https://other.example") }, JoinOptions{}, "already reports to https://other.example"},
	} {
		t.Run(name, func(t *testing.T) {
			jh := newJoinHost(t)
			if tc.setup != nil {
				tc.setup(jh)
			}
			jh.fs.resetOps()
			_, out, err := jh.join(tc.o)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want %q\n%s", err, tc.want, out)
			}
			if w := jh.fs.writes(); len(w) > 0 || len(jh.exchanged) > 0 {
				t.Fatalf("wrote %v, exchanged %d", w, len(jh.exchanged))
			}
		})
	}
}

func (jh *joinHost) installedFor(server string) {
	jh.fs.dir(AgentDir, 0o755, 0, 0)
	jh.fs.file(AgentConfig, string(agent.Config{Server: server, MachineID: "m-1", Machine: "old", Grants: []string{"monitor"}}.Marshal()), 0o644, 0, 0)
	jh.fs.file(AgentCredential, joinCredential+"\n", 0o600, 0, 0)
}

func TestJoinWithAUsedCodeAndNothingInstalledFails(t *testing.T) {
	jh := newJoinHost(t)
	jh.refuse = true
	_, _, err := jh.join(JoinOptions{})
	if err == nil || !strings.Contains(err.Error(), "create a new one") {
		t.Fatalf("err = %v", err)
	}
	if w := jh.fs.writes(); len(w) > 0 {
		t.Fatalf("wrote %v", w)
	}
}

func TestJoinPutsBackAUnitThatDoesNotVerify(t *testing.T) {
	jh := newJoinHost(t)
	jh.r.failAnalyze = true
	_, _, err := jh.join(JoinOptions{})
	if err == nil || !strings.Contains(err.Error(), "does not verify") {
		t.Fatalf("err = %v", err)
	}
	if jh.fs.get(AgentUnit) != nil || len(jh.r.called("systemctl")) != 0 {
		t.Fatal("an unverified unit stayed or the service started")
	}
}

func TestJoinWaitsForTheFirstReport(t *testing.T) {
	jh := newJoinHost(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// Advance the fake clock whenever join waits.
	go func() {
		for ctx.Err() == nil {
			if jh.clock.WaitForTimers(ctx, 1) == nil {
				jh.clock.Advance(2 * time.Second)
			}
		}
	}()
	jh.fs.mkdirAll(agent.DefaultStateDir)
	raw, _ := json.Marshal(agent.Status{LastError: "LCM unreachable: connection refused"})
	jh.fs.file(AgentStatus, string(raw), 0o600, 61000, 61000)
	_, _, err := jh.join(JoinOptions{})
	if err == nil || !strings.Contains(err.Error(), "connection refused") || !strings.Contains(err.Error(), "journalctl -u lcm-agent.service") {
		t.Fatalf("err = %v", err)
	}
}

func TestJoinKeepsTheAgentWhenTheRelayFails(t *testing.T) {
	// The socket does not start: the agent still starts and reports, and
	// join says why the relay is missing.
	jh := newJoinHost(t)
	jh.reportedWith(agent.Status{LastReportAt: jh.clock.Now(), Relay: agent.RelayUnavailable, RelayError: "systemd passed no relay socket"})
	jh.r.failLines = map[string]bool{"systemctl restart lcm-agent.socket": true}
	_, out, err := jh.join(JoinOptions{Security: true})
	if err == nil || !strings.Contains(err.Error(), "relay socket did not start") {
		t.Fatalf("err = %v\n%s", err, out)
	}
	if len(jh.r.called("systemctl start lcm-agent.service")) != 1 {
		t.Fatal("the agent was not started again")
	}

	// The socket starts but the agent says its relay is unavailable.
	jh = newJoinHost(t)
	jh.reportedWith(agent.Status{LastReportAt: jh.clock.Now(), Relay: agent.RelayUnavailable, RelayError: "relay token: missing"})
	if _, out, err := jh.join(JoinOptions{Security: true}); err == nil || !strings.Contains(err.Error(), "security relay is unavailable (relay token: missing)") {
		t.Fatalf("err = %v\n%s", err, out)
	}
}

func TestJoinWithoutSecurityRemovesAnEarlierRelaySocket(t *testing.T) {
	jh := newJoinHost(t)
	jh.reported()
	if _, out, err := jh.join(JoinOptions{Security: true}); err != nil {
		t.Fatalf("join: %v\n%s", err, out)
	}
	jh.refuse = true
	jh.reported()
	jh.r.resetCalls()
	if _, out, err := jh.join(JoinOptions{}); err != nil {
		t.Fatalf("rejoin: %v\n%s", err, out)
	}
	if jh.fs.get(AgentSocket) != nil || strings.Contains(jh.fs.content(AgentUnit), "Sockets=") {
		t.Fatal("the relay socket stayed")
	}
	if i, j := jh.r.index("systemctl disable --now lcm-agent.socket"), jh.r.index("systemctl daemon-reload"); i < 0 || j < i {
		t.Fatalf("socket not stopped before the reload: %v", jh.r.called("systemctl"))
	}
}

func TestJoinPutsBackUnitsThatDoNotVerify(t *testing.T) {
	jh := newJoinHost(t)
	jh.r.failAnalyze = true
	_, _, err := jh.join(JoinOptions{Security: true})
	if err == nil || !strings.Contains(err.Error(), "does not verify") {
		t.Fatalf("err = %v", err)
	}
	if jh.fs.get(AgentUnit) != nil || jh.fs.get(AgentSocket) != nil || len(jh.r.called("systemctl")) != 0 || len(jh.r.sec.actions) != 0 {
		t.Fatal("an unverified unit stayed, the service started or the installer ran")
	}
}
