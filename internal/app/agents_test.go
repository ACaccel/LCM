package app_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/agent"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/security"
)

// remoteObserver stands for the Linux probes of one remote machine.
type remoteObserver struct {
	mu     sync.Mutex
	os     string
	device string
	reads  int
}

func (o *remoteObserver) Observe(context.Context, model.MachineConfig) (machine.Snapshot, error) {
	return machine.Snapshot{BootID: "b00f", OS: o.os, Init: "systemd", CPUTotal: 100, CPUIdle: 90, CPUCount: 2,
		MemoryTotal: 100, MemoryAvailable: 80, DeviceHash: o.device, Units: map[string]string{"app.service": "active"}}, nil
}

func (o *remoteObserver) ReadJournal(context.Context, model.MachineConfig, string, time.Time) (machine.JournalBatch, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.reads++
	key := fmt.Sprintf("%s-%d", o.device[:4], o.reads)
	return machine.JournalBatch{Cursor: key, Coverage: machine.Coverage{State: "available"},
		Events: []machine.Event{{Key: key, Kind: "machine.journal.unit", Severity: "warning", Unit: "app.service", Reason: "failed", OccurredAt: epoch}}}, nil
}

// remote is one joined machine: its agent, relay and credential.
type remote struct {
	name, id   string
	credential string
	agent      *agent.Agent
	relay      agent.Relay
	dir        string
}

// TestRemoteMachineAgents runs two real agents against the real API: both
// join with one-time codes, report observations and relay security events
// and traffic; each is bound to its own machine, and the revoked one is
// refused while the other keeps reporting.
func TestRemoteMachineAgents(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "lcm")
	if err := os.WriteFile(bin, []byte("agent binary"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := newHarness(t, func(o *testOpts) {
		o.agentExecutable = bin
		o.configure = func(c *config.Config) {
			c.SecurityEnabled = true
			c.SecurityMachineID = "local-machine"
		}
	})
	srv := httptest.NewServer(h.app.Handler())
	defer srv.Close()
	_, admin, err := h.app.Auth.CreateToken(h.ctx, "operator", auth.ScopeAdmin)
	if err != nil {
		t.Fatal(err)
	}
	httpClient := agent.NewHTTPClient()
	// Keep-alives would leave connection goroutines behind for goleak.
	httpClient.Transport.(*http.Transport).DisableKeepAlives = true

	call := func(method, path, token string, body any, want int) []byte {
		t.Helper()
		var rd io.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			rd = bytes.NewReader(raw)
		}
		req, _ := http.NewRequestWithContext(h.ctx, method, srv.URL+"/api/v1"+path, rd)
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		out, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != want {
			t.Fatalf("%s %s: %d, want %d: %s", method, path, resp.StatusCode, want, out)
		}
		return out
	}

	join := func(name string, obs *remoteObserver) *remote {
		t.Helper()
		doc := `{"apiVersion":"lcm/v2","kind":"Resource","metadata":{"name":"` + name + `"},"spec":{"type":"machine","adapter":"agent","config":{"units":["app.service"],"journal":true}}}`
		if _, err := h.app.Resources.Put(h.ctx, []byte(doc), 0); err != nil {
			t.Fatal(err)
		}
		var en struct {
			Code    string `json:"code"`
			Command string `json:"command"`
		}
		if err := json.Unmarshal(call("POST", "/resources/"+name+"/enrollments", admin, map[string]any{"serverUrl": srv.URL, "security": true}, 201), &en); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(en.Command, "--security") {
			t.Fatalf("command: %s", en.Command)
		}
		info := enroll.AgentInfo{Version: "test", Platform: "linux-amd64", Grants: []string{"monitor", "security"}}
		c, err := agent.NewClient(srv.URL, "", httpClient, "test")
		if err != nil {
			t.Fatal(err)
		}
		joined, err := c.Join(h.ctx, en.Code, info)
		if err != nil {
			t.Fatal(err)
		}
		r := &remote{name: name, id: joined.MachineID, credential: joined.Credential, dir: t.TempDir()}
		conf := agent.Config{Server: srv.URL, MachineID: joined.MachineID, Machine: joined.Machine, Relay: agent.DefaultRelay, Grants: info.Grants}
		r.agent, err = agent.New(agent.Options{Config: conf, Credential: joined.Credential, StateDir: r.dir, Observer: obs,
			Clock: h.clk, HTTP: httpClient, Log: testLogger(t), Version: "test", Platform: "linux-amd64"})
		if err != nil {
			t.Fatal(err)
		}
		rc, err := agent.NewClient(srv.URL, joined.Credential, httpClient, "test")
		if err != nil {
			t.Fatal(err)
		}
		r.relay = agent.Relay{Token: "relay-token-" + name, Client: rc, Log: testLogger(t)}
		return r
	}
	a := join("edge-a", &remoteObserver{os: "debian 13", device: strings.Repeat("a", 64)})
	b := join("edge-b", &remoteObserver{os: "ubuntu 24.04", device: strings.Repeat("b", 64)})
	if a.id == b.id || a.credential == b.credential {
		t.Fatal("two machines share an identity")
	}

	// The first step fetches the configuration, the next one reports.
	for _, r := range []*remote{a, b} {
		r.agent.Step(h.ctx)
		r.agent.Step(h.ctx)
	}
	status := func(name string) (snapshotOS, identity string) {
		var res struct {
			Machine struct {
				Status struct {
					Snapshot *struct {
						OS string `json:"os"`
					} `json:"snapshot"`
					Identity string `json:"identity"`
				} `json:"status"`
			} `json:"machine"`
		}
		if err := json.Unmarshal(call("GET", "/resources/"+name, admin, nil, 200), &res); err != nil {
			t.Fatal(err)
		}
		if res.Machine.Status.Snapshot == nil {
			return "", res.Machine.Status.Identity
		}
		return res.Machine.Status.Snapshot.OS, res.Machine.Status.Identity
	}
	if os, _ := status("edge-a"); os != "debian 13" {
		t.Fatalf("edge-a snapshot OS = %q", os)
	}
	if os, _ := status("edge-b"); os != "ubuntu 24.04" {
		t.Fatalf("edge-b snapshot OS = %q", os)
	}
	if ev := string(call("GET", "/resources/edge-a/events?limit=10", admin, nil, 200)); !strings.Contains(ev, `"source":"journal","kind":"machine.journal.unit"`) {
		t.Fatalf("edge-a journal events missing: %s", ev)
	}

	// Security events and traffic go through each machine's relay.
	relay := func(r *remote, path string, body any) int {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest("POST", path, bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+r.relay.Token)
		w := httptest.NewRecorder()
		r.relay.ServeHTTP(w, req)
		return w.Code
	}
	event := func(machineID, id string) security.Event {
		return security.Event{EventID: id, MachineID: machineID, Source: "auditd", Fingerprint: "sudoers-write", Status: "firing",
			Severity: "critical", Summary: "Synthetic protected configuration change", ObservedAt: h.clk.Now()}
	}
	traffic := func(machineID string) security.Traffic {
		return security.Traffic{MachineID: machineID, WindowStart: h.clk.Now().Add(-time.Minute), WindowEnd: h.clk.Now(), Category: "auth", Requests: 3, RequestTimeSumMs: 30, RequestTimeMaxMs: 20}
	}
	for _, r := range []*remote{a, b} {
		if code := relay(r, "/api/v1/hooks/security", event(r.id, "ev-"+r.name)); code != http.StatusAccepted {
			t.Fatalf("%s event: %d", r.name, code)
		}
		if code := relay(r, "/api/v1/hooks/security/traffic", traffic(r.id)); code != http.StatusAccepted {
			t.Fatalf("%s traffic: %d", r.name, code)
		}
		if !strings.Contains(string(call("GET", "/security/incidents?machineId="+r.id, admin, nil, 200)), r.id) {
			t.Fatalf("%s incident missing", r.name)
		}
		if !strings.Contains(string(call("GET", "/security/traffic/series?machineId="+r.id, admin, nil, 200)), `"requests":3`) {
			t.Fatalf("%s traffic missing", r.name)
		}
	}
	// B cannot speak for A, through its relay or directly.
	if code := relay(b, "/api/v1/hooks/security", event(a.id, "ev-forged")); code != http.StatusServiceUnavailable {
		t.Fatalf("forged event through the relay: %d", code)
	}
	call("POST", "/agent/security/events", b.credential, event(a.id, "ev-forged"), 403)
	call("POST", "/agent/security/traffic", b.credential, traffic(a.id), 403)
	// A machine credential reaches nothing but the agent routes, and the
	// local collector's endpoint does not take it either.
	call("GET", "/resources", a.credential, nil, 401)
	call("POST", "/hooks/security", a.credential, event(a.id, "ev-local"), 401)

	// Revoking B refuses its reports and relayed events; A goes on.
	call("POST", "/resources/edge-b/agent/revoke", admin, map[string]any{"reason": "decommissioned"}, 200)
	h.clk.Advance(time.Minute)
	for _, r := range []*remote{a, b} {
		r.agent.Step(h.ctx)
	}
	stA, err := agent.ReadStatus(a.dir)
	if err != nil {
		t.Fatal(err)
	}
	stB, err := agent.ReadStatus(b.dir)
	if err != nil {
		t.Fatal(err)
	}
	if stA.LastError != "" || !stA.LastReportAt.Equal(h.clk.Now()) {
		t.Fatalf("edge-a after the revoke: %+v", stA)
	}
	if !stB.Rejected || !strings.Contains(stB.LastError, "401") || !stB.NextAttemptAt.Equal(h.clk.Now().Add(5*time.Minute)) {
		t.Fatalf("edge-b after the revoke: %+v", stB)
	}
	if code := relay(b, "/api/v1/hooks/security", event(b.id, "ev-after-revoke")); code != http.StatusServiceUnavailable {
		t.Fatalf("relayed event after the revoke: %d", code)
	}
	call("POST", "/agent/report", b.credential, map[string]any{}, 401)
	var state struct {
		State string `json:"state"`
	}
	if err := json.Unmarshal(call("GET", "/resources/edge-b/agent", admin, nil, 200), &state); err != nil || state.State != "revoked" {
		t.Fatalf("edge-b state %q: %v", state.State, err)
	}
}
