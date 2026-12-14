package api_test

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/app"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/security"
)

const remoteMachineDoc = "apiVersion: lcm/v2\nkind: Resource\nmetadata: {name: NAME}\nspec: {type: machine, adapter: agent, config: {units: [app.service], journal: true}}"

var agentInfo = enroll.AgentInfo{Version: "1.0.0", Commit: strings.Repeat("ab", 20), Platform: "linux-amd64", Grants: []string{"monitor", "security"}}

// newAgentSite serves a small fake executable as the agent binary.
func newAgentSite(t *testing.T, configure ...func(*config.Config)) (*site, []byte) {
	t.Helper()
	bin := []byte("#!fake lcm binary\n")
	path := filepath.Join(t.TempDir(), "lcm")
	if err := os.WriteFile(path, bin, 0o600); err != nil {
		t.Fatal(err)
	}
	configure = append([]func(*config.Config){func(c *config.Config) {
		c.SecurityEnabled = true
		c.SecurityMachineID = "local-machine"
	}}, configure...)
	return newSiteWith(t, []app.Option{app.WithAgentExecutable(path), app.WithCommit(agentInfo.Commit)}, configure...), bin
}

func (x *site) remoteMachine(name string) string {
	x.t.Helper()
	x.call("POST", v1+"/resources", strings.ReplaceAll(remoteMachineDoc, "NAME", name), yamlBody()).want(http.StatusCreated)
	var rec struct {
		ID string `json:"id"`
	}
	x.call("GET", v1+"/resources/"+name, nil).want(http.StatusOK).decode(&rec)
	return rec.ID
}

type enrolled struct {
	Code    string `json:"code"`
	Command string `json:"command"`
	Binary  struct {
		SHA256 string `json:"sha256"`
	} `json:"binary"`
}

func (x *site) enroll(name string) enrolled {
	x.t.Helper()
	var out enrolled
	x.call("POST", v1+"/resources/"+name+"/enrollments", map[string]any{"serverUrl": "https://lcm.tail1234.ts.net:9443"}).want(http.StatusCreated).decode(&out)
	return out
}

type joined struct {
	Credential      string `json:"credential"`
	MachineID       string `json:"machineId"`
	Machine         string `json:"machine"`
	DocumentVersion int    `json:"documentVersion"`
}

func (x *site) join(code string) joined {
	x.t.Helper()
	var out joined
	x.anon("POST", v1+"/agent/join", map[string]any{"code": code, "agent": agentInfo}).want(http.StatusCreated).decode(&out)
	return out
}

func agentReport(at time.Time, version int) map[string]any {
	return map[string]any{"agent": agentInfo, "report": machine.AgentReport{
		DocumentVersion: version, DeviceHash: strings.Repeat("a", 64),
		Snapshot: machine.Snapshot{
			ObservedAt: at, BootID: "0f0e", OS: "debian 13", Init: "systemd", CPUTotal: 100, CPUIdle: 50, CPUCount: 2,
			MemoryTotal: 100, MemoryAvailable: 80, Filesystems: []machine.Filesystem{{Path: "/", Total: 100, Available: 90}},
			Units:    map[string]string{"app.service": "active"},
			Coverage: map[string]machine.Coverage{"cpu": {State: "available"}},
		},
		Journal: &machine.AgentJournal{Coverage: machine.Coverage{State: "available"}, Events: []machine.AgentEvent{
			{Key: "s=1;i=2", Kind: "machine.journal.unit", Severity: "warning", OccurredAt: at, Unit: "app.service", Reason: "failed"},
		}},
	}}
}

func TestAgentEnrollJoinReportRevoke(t *testing.T) {
	x, bin := newAgentSite(t)
	id := x.remoteMachine("edge")

	// The join command names the server, the binary hash and the code.
	first := x.enroll("edge")
	sum := sha256.Sum256(bin)
	if first.Binary.SHA256 != hex.EncodeToString(sum[:]) || !strings.Contains(first.Command, first.Code) ||
		!strings.Contains(first.Command, "https://lcm.tail1234.ts.net:9443/api/v1/agent/binary/") || !strings.Contains(first.Command, first.Binary.SHA256) {
		t.Fatalf("enrollment = %+v", first)
	}
	// A new code cancels the open one.
	second := x.enroll("edge")
	x.anon("POST", v1+"/agent/join", map[string]any{"code": first.Code, "agent": agentInfo}).wantError(http.StatusUnauthorized, "unauthenticated")
	j := x.join(second.Code)
	if j.MachineID != id || j.Machine != "edge" || j.DocumentVersion != 1 || !enroll.ValidCredential(j.Credential) {
		t.Fatalf("join = %+v", j)
	}
	// Single use, and no second credential while one is active.
	x.anon("POST", v1+"/agent/join", map[string]any{"code": second.Code, "agent": agentInfo}).wantError(http.StatusUnauthorized, "unauthenticated")
	x.call("POST", v1+"/resources/edge/enrollments", map[string]any{"serverUrl": "https://lcm.example"}).wantError(http.StatusConflict, "precondition_failed")

	now := x.clk.Now()
	x.call("POST", v1+"/agent/report", agentReport(now, 1), bearer(j.Credential)).want(http.StatusOK)
	var status struct {
		Machine struct {
			Status struct {
				Snapshot struct {
					OS string `json:"os"`
				} `json:"snapshot"`
			} `json:"status"`
		} `json:"machine"`
	}
	x.call("GET", v1+"/resources/edge", nil).want(http.StatusOK).decode(&status)
	if status.Machine.Status.Snapshot.OS != "debian 13" {
		t.Fatalf("stored status = %s", x.call("GET", v1+"/resources/edge", nil).String())
	}
	// The same observation again is stale; an outdated document gets the
	// current configuration back.
	d := x.call("POST", v1+"/agent/report", agentReport(now, 1), bearer(j.Credential)).wantError(http.StatusConflict, "conflict")
	if d["documentVersion"] != float64(1) || d["config"] == nil {
		t.Fatalf("stale details = %v", d)
	}
	d = x.call("POST", v1+"/agent/report", agentReport(now.Add(time.Second), 7), bearer(j.Credential)).wantError(http.StatusConflict, "version_conflict")
	if d["documentVersion"] != float64(1) {
		t.Fatalf("version details = %v", d)
	}
	// Control actions stay refused for a remote machine.
	x.call("POST", v1+"/resources/edge/observe", nil).wantError(http.StatusConflict, "precondition_failed")

	var st struct {
		State          string `json:"state"`
		VersionMatches *bool  `json:"versionMatches"`
		Server         struct {
			Commit string `json:"commit"`
		} `json:"server"`
		Credential struct {
			LastSeenAt *time.Time       `json:"lastSeenAt"`
			Agent      enroll.AgentInfo `json:"agent"`
		} `json:"credential"`
	}
	x.call("GET", v1+"/resources/edge/agent", nil).want(http.StatusOK).decode(&st)
	if st.State != "active" || st.Credential.Agent.Version != "1.0.0" || len(st.Credential.Agent.Grants) != 2 ||
		st.VersionMatches == nil || !*st.VersionMatches || st.Server.Commit != agentInfo.Commit {
		t.Fatalf("agent state = %+v", st)
	}

	// Revocation ends the credential at once.
	x.call("POST", v1+"/resources/edge/agent/revoke", map[string]any{"reason": "decommissioned"}).want(http.StatusOK)
	x.call("POST", v1+"/agent/report", agentReport(now.Add(2*time.Second), 1), bearer(j.Credential)).wantError(http.StatusUnauthorized, "unauthenticated")
	x.call("POST", v1+"/resources/edge/agent/revoke", nil).wantError(http.StatusConflict, "precondition_failed")
	x.call("GET", v1+"/resources/edge/agent", nil).want(http.StatusOK).decode(&st)
	if st.State != "revoked" {
		t.Fatalf("state after revoke = %s", st.State)
	}

	// Every change is audited, without codes or credentials.
	audit := x.call("GET", v1+"/audit?limit=100", nil).want(http.StatusOK).String()
	for _, action := range []string{"machine.enrollment.create", "machine.enrollment.use", "machine.credential.revoke"} {
		if !strings.Contains(audit, action) {
			t.Errorf("audit lacks %s", action)
		}
	}
	for _, secret := range []string{first.Code, second.Code, j.Credential} {
		if strings.Contains(audit, secret) {
			t.Error("audit contains a secret")
		}
	}
}

func TestAgentCredentialsStayOnAgentRoutes(t *testing.T) {
	x, _ := newAgentSite(t)
	x.remoteMachine("edge")
	j := x.join(x.enroll("edge").Code)

	// A machine credential authenticates nowhere else.
	for _, route := range []string{"GET " + v1 + "/resources", "GET " + v1 + "/auth/me", "POST " + v1 + "/hooks/security"} {
		method, path, _ := strings.Cut(route, " ")
		x.call(method, path, "{}", bearer(j.Credential)).wantError(http.StatusUnauthorized, "unauthenticated")
	}
	// API tokens and sessions are refused on the agent routes.
	for _, tok := range []string{x.admin, x.ingest} {
		x.call("POST", v1+"/agent/report", agentReport(x.clk.Now(), 1), bearer(tok)).wantError(http.StatusUnauthorized, "unauthenticated")
	}
	x.call("POST", v1+"/agent/report", agentReport(x.clk.Now(), 1), bearer(""), withSession(x.login())).wantError(http.StatusUnauthorized, "unauthenticated")
	x.call("POST", v1+"/agent/report", agentReport(x.clk.Now(), 1), bearer(enroll.CredentialPrefix+strings.Repeat("A", 43))).wantError(http.StatusUnauthorized, "unauthenticated")
}

func TestAgentSecurityIsBoundToItsMachine(t *testing.T) {
	x, _ := newAgentSite(t)
	a := x.remoteMachine("edge-a")
	b := x.remoteMachine("edge-b")
	ja := x.join(x.enroll("edge-a").Code)
	jb := x.join(x.enroll("edge-b").Code)
	now := x.clk.Now()
	event := func(id, machineID string) security.Event {
		return security.Event{EventID: id, MachineID: machineID, Source: "auditd", Fingerprint: "sudoers-write", Status: "firing", Severity: "critical", Summary: "Synthetic change", ObservedAt: now}
	}
	x.call("POST", v1+"/agent/security/events", event("ev-a", a), bearer(ja.Credential)).want(http.StatusAccepted)
	// Machine A cannot send for machine B, nor for the local machine.
	x.call("POST", v1+"/agent/security/events", event("ev-forged", b), bearer(ja.Credential)).wantError(http.StatusForbidden, "forbidden")
	x.call("POST", v1+"/agent/security/events", event("ev-local", "local-machine"), bearer(ja.Credential)).wantError(http.StatusForbidden, "forbidden")
	// An event without a machine is the credential's machine.
	x.call("POST", v1+"/agent/security/events", event("ev-b", ""), bearer(jb.Credential)).want(http.StatusAccepted)
	// The local hook cannot speak for a remote machine either.
	x.call("POST", v1+"/hooks/security", event("ev-hook", a), bearer(x.ingest)).wantError(http.StatusForbidden, "forbidden")

	traffic := func(machineID string) security.Traffic {
		return security.Traffic{MachineID: machineID, WindowStart: now.Add(-time.Minute), WindowEnd: now, Category: "auth", Requests: 3, RequestTimeSumMs: 30, RequestTimeMaxMs: 20}
	}
	x.call("POST", v1+"/agent/security/traffic", traffic(a), bearer(ja.Credential)).want(http.StatusAccepted)
	x.call("POST", v1+"/agent/security/traffic", traffic(b), bearer(ja.Credential)).wantError(http.StatusForbidden, "forbidden")

	var incidents struct {
		Items []struct {
			MachineID string `json:"machineId"`
		} `json:"items"`
	}
	x.call("GET", v1+"/security/incidents", nil).want(http.StatusOK).decode(&incidents)
	machines := map[string]bool{}
	for _, i := range incidents.Items {
		machines[i.MachineID] = true
	}
	if len(machines) != 2 || !machines[a] || !machines[b] {
		t.Fatalf("incident machines = %v", machines)
	}
}

func TestAgentEnrollmentRefusals(t *testing.T) {
	x, _ := newAgentSite(t)
	x.call("POST", v1+"/resources", "apiVersion: lcm/v2\nkind: Resource\nmetadata: {name: here}\nspec: {type: machine, adapter: local}", yamlBody()).want(http.StatusCreated)
	x.call("POST", v1+"/resources/here/enrollments", map[string]any{"serverUrl": "https://lcm.example"}).wantError(http.StatusConflict, "precondition_failed")
	x.remoteMachine("edge")
	for _, url := range []string{"http://lcm.example", "https://lcm.example/path", "https://user@lcm.example", "https://lcm.example;id"} {
		x.call("POST", v1+"/resources/edge/enrollments", map[string]any{"serverUrl": url}).wantError(http.StatusUnprocessableEntity, "validation_failed")
	}
	// Without serverUrl or LCM_AGENT_URL the request's address is used,
	// and plain http is refused unless it is loopback.
	x.call("POST", v1+"/resources/edge/enrollments", nil).wantError(http.StatusUnprocessableEntity, "validation_failed")
	var out struct {
		ServerURL string `json:"serverUrl"`
	}
	// Review finding 6: a loopback address is never derived from the
	// request, which an administrator may send through an SSH tunnel. An
	// explicit address still can be loopback, for tests and previews.
	for _, host := range []string{"127.0.0.1:7950", "[::1]:7950", "localhost:7950", "app.localhost:7950"} {
		x.call("POST", v1+"/resources/edge/enrollments", nil, func(r *http.Request) { r.Host = host }, header("X-Forwarded-Proto", "https")).wantError(http.StatusUnprocessableEntity, "validation_failed")
		x.call("POST", v1+"/resources/edge/enrollments", nil, func(r *http.Request) { r.Host = host }).wantError(http.StatusUnprocessableEntity, "validation_failed")
	}
	x.call("POST", v1+"/resources/edge/enrollments", map[string]any{"serverUrl": "http://127.0.0.1:7950"}, func(r *http.Request) { r.Host = "127.0.0.1:7950" }).want(http.StatusCreated).decode(&out)
	if out.ServerURL != "http://127.0.0.1:7950" {
		t.Fatalf("server url = %s", out.ServerURL)
	}
	// Agent info is bounded.
	code := x.enroll("edge").Code
	bad := agentInfo
	bad.Grants = []string{"root"}
	x.anon("POST", v1+"/agent/join", map[string]any{"code": code, "agent": bad}).wantError(http.StatusUnprocessableEntity, "validation_failed")
	x.join(code)
}

func TestAgentEnrollmentURLFromProxyAndConfig(t *testing.T) {
	x, _ := newAgentSite(t, func(c *config.Config) { c.TrustedProxies = []string{"192.0.2.1"} })
	x.remoteMachine("edge")
	var out struct {
		ServerURL string `json:"serverUrl"`
	}
	x.call("POST", v1+"/resources/edge/enrollments", nil, header("X-Forwarded-Proto", "https"), func(r *http.Request) { r.Host = "LCM.tail1234.ts.net:9443" }).
		want(http.StatusCreated).decode(&out)
	if out.ServerURL != "https://lcm.tail1234.ts.net:9443" {
		t.Fatalf("server url = %s", out.ServerURL)
	}

	y, _ := newAgentSite(t, func(c *config.Config) {
		c.AgentURL = "https://lcm.example:9443"
		c.TrustedProxies = []string{"127.0.0.1/32"}
	})
	y.remoteMachine("edge")
	y.call("POST", v1+"/resources/edge/enrollments", nil).want(http.StatusCreated).decode(&out)
	if out.ServerURL != "https://lcm.example:9443" {
		t.Fatalf("configured server url = %s", out.ServerURL)
	}
}

func TestAgentJoinIsRateLimited(t *testing.T) {
	x, _ := newAgentSite(t)
	x.remoteMachine("edge")
	code := x.enroll("edge").Code
	wrong := enroll.CodePrefix + strings.Repeat("B", 43)
	for range 20 {
		x.anon("POST", v1+"/agent/join", map[string]any{"code": wrong, "agent": agentInfo}).wantError(http.StatusUnauthorized, "unauthenticated")
	}
	x.anon("POST", v1+"/agent/join", map[string]any{"code": code, "agent": agentInfo}).wantError(http.StatusTooManyRequests, "rate_limited")
	x.clk.Advance(11 * time.Minute)
	x.join(code)
}

func TestAgentUnmanagedMachineLosesItsCredential(t *testing.T) {
	x, _ := newAgentSite(t)
	x.remoteMachine("edge")
	j := x.join(x.enroll("edge").Code)
	x.call("POST", v1+"/resources/edge/phase", map[string]any{"phase": "retired", "version": 1}).want(http.StatusOK)
	x.call("POST", v1+"/resources/edge/phase", map[string]any{"phase": "unmanaged", "version": 1}).want(http.StatusOK)
	x.call("POST", v1+"/agent/report", agentReport(x.clk.Now(), 1), bearer(j.Credential)).wantError(http.StatusUnauthorized, "unauthenticated")
}

func TestAgentBinaryServedToAgentNetworksOnly(t *testing.T) {
	get := func(x *site, path string, opts ...opt) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		for _, o := range opts {
			o(r)
		}
		w := httptest.NewRecorder()
		x.handler.ServeHTTP(w, r)
		return w
	}
	from := func(addr string) opt { return func(r *http.Request) { r.RemoteAddr = addr } }
	platform := enroll.Platform("linux", "amd64")
	path := v1 + "/agent/binary/" + platform

	// The default networks are the tailnet; a direct tailnet peer gets the
	// binary, anything else 403.
	x, bin := newAgentSite(t)
	if w := get(x, path, from("100.101.102.103:5555")); w.Code != http.StatusOK || w.Body.String() != string(bin) || w.Header().Get("Content-Type") != "application/octet-stream" {
		t.Fatalf("tailnet peer: %d %q", w.Code, w.Body.String())
	}
	for _, o := range []opt{from("192.0.2.1:5555"), from("127.0.0.1:5555"), func(r *http.Request) {
		r.RemoteAddr = "127.0.0.1:5555"
		r.Header.Set("X-Forwarded-For", "100.101.102.103")
	}} {
		if w := get(x, path, o); w.Code != http.StatusForbidden {
			t.Fatalf("outside client: %d", w.Code)
		}
	}
	if w := get(x, v1+"/agent/binary/linux-mips", from("100.101.102.103:5555")); w.Code != http.StatusNotFound {
		t.Fatalf("other platform: %d", w.Code)
	}

	// Behind a trusted local proxy, the forwarded tailnet address counts.
	y, _ := newAgentSite(t, func(c *config.Config) { c.TrustedProxies = []string{"127.0.0.1"} })
	if w := get(y, path, from("127.0.0.1:5555"), header("X-Forwarded-For", "100.101.102.103")); w.Code != http.StatusOK {
		t.Fatalf("proxied tailnet client: %d", w.Code)
	}
	if w := get(y, path, from("127.0.0.1:5555"), header("X-Forwarded-For", "203.0.113.9")); w.Code != http.StatusForbidden {
		t.Fatalf("proxied outside client: %d", w.Code)
	}
}

func TestAgentMachineGrantsFollowTheAgent(t *testing.T) {
	x, _ := newAgentSite(t)
	x.remoteMachine("nas")
	items := func() map[string]string {
		var g struct {
			Items []struct {
				Key    string `json:"key"`
				State  string `json:"state"`
				Via    string `json:"via"`
				Detail *struct {
					Code string `json:"code"`
				} `json:"detail"`
			} `json:"items"`
		}
		x.call("GET", v1+"/resources/nas/grants", nil).want(http.StatusOK).decode(&g)
		out := map[string]string{}
		for _, it := range g.Items {
			if it.Via != "join" {
				t.Fatalf("%s via %s", it.Key, it.Via)
			}
			out[it.Key] = it.State
			if it.Detail != nil {
				out[it.Key] += " " + it.Detail.Code
			}
		}
		return out
	}
	if got := items(); got["monitor"] != "waiting onboard.agent.notEnrolled" || got["security"] != "off" {
		t.Fatalf("before enrollment: %v", got)
	}
	e := x.enroll("nas")
	if got := items(); got["monitor"] != "waiting onboard.agent.pending" {
		t.Fatalf("pending: %v", got)
	}
	j := x.join(e.Code)
	if got := items(); got["monitor"] != "waiting onboard.agent.noReport" {
		t.Fatalf("joined: %v", got)
	}
	x.call("POST", v1+"/agent/report", agentReport(x.clk.Now(), 1), bearer(j.Credential)).want(http.StatusOK)
	// The agent reports both grants; security was not asked for.
	if got := items(); got["monitor"] != "granted" || got["security"] != "unused" {
		t.Fatalf("reported: %v", got)
	}
	x.call("POST", v1+"/resources/nas/agent/revoke", map[string]any{"reason": "retired disk"}).want(http.StatusOK)
	if got := items(); got["monitor"] != "waiting onboard.agent.revoked" {
		t.Fatalf("revoked: %v", got)
	}
}

// Review finding 2 and 1 at the API: a credential that reports or sends
// security items faster than its limit gets 429 with Retry-After, and a
// report closer to the stored one than the reporting gap is refused for good.
func TestAgentRoutesAreRateLimitedPerCredential(t *testing.T) {
	x, _ := newAgentSite(t)
	x.remoteMachine("edge-a")
	x.remoteMachine("edge-b")
	ja := x.join(x.enroll("edge-a").Code)
	jb := x.join(x.enroll("edge-b").Code)
	now := x.clk.Now()

	x.call("POST", v1+"/agent/report", agentReport(now, 1), bearer(ja.Credential)).want(http.StatusOK)
	x.clk.Advance(time.Second)
	x.call("POST", v1+"/agent/report", agentReport(now.Add(time.Second), 1), bearer(ja.Credential)).wantError(http.StatusConflict, "conflict")

	// Security items: a burst, then 429 for this credential only.
	item := func(i int) security.Traffic {
		end := x.clk.Now().Add(-time.Duration(i) * time.Minute)
		return security.Traffic{Category: "auth", WindowStart: end.Add(-time.Minute), WindowEnd: end, Requests: 1}
	}
	limited := 0
	for i := range 130 {
		w := x.call("POST", v1+"/agent/security/traffic", item(i), bearer(ja.Credential))
		if w.Code == http.StatusTooManyRequests {
			limited++
			if w.Head.Get("Retry-After") == "" {
				t.Fatal("429 without Retry-After")
			}
			continue
		}
		w.want(http.StatusAccepted)
	}
	if limited != 10 {
		t.Fatalf("%d of 130 items limited, want 10 beyond the burst of 120", limited)
	}
	x.call("POST", v1+"/agent/security/traffic", item(0), bearer(jb.Credential)).want(http.StatusAccepted)
	x.clk.Advance(time.Second)
	x.call("POST", v1+"/agent/security/traffic", item(200), bearer(ja.Credential)).want(http.StatusAccepted)
}

// A boot ID that changes twice within a minute is answered 429 with
// Retry-After, so the agent keeps the report and retries.
func TestAgentBootIDFlappingIsRateLimited(t *testing.T) {
	x, _ := newAgentSite(t)
	x.remoteMachine("edge")
	j := x.join(x.enroll("edge").Code)
	withBoot := func(boot string) map[string]any {
		body := agentReport(x.clk.Now(), 1)
		rep := body["report"].(machine.AgentReport)
		rep.Snapshot.BootID = boot
		body["report"] = rep
		return body
	}
	x.call("POST", v1+"/agent/report", withBoot("aaaa"), bearer(j.Credential)).want(http.StatusOK)
	x.clk.Advance(20 * time.Second)
	x.call("POST", v1+"/agent/report", withBoot("bbbb"), bearer(j.Credential)).want(http.StatusOK)
	x.clk.Advance(20 * time.Second)
	w := x.call("POST", v1+"/agent/report", withBoot("aaaa"), bearer(j.Credential))
	w.wantError(http.StatusTooManyRequests, "rate_limited")
	if w.Head.Get("Retry-After") == "" {
		t.Fatal("429 without Retry-After")
	}
}
