package app_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/agent"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/hostsetup"
)

// TestAgentChannel starts LCM with the agent channel on a loopback port and
// runs the join and a report of a real agent through it, trusting only the
// CA that the join command's pin names. The console routes do not exist on
// that listener.
func TestAgentChannel(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "lcm")
	if err := os.WriteFile(bin, []byte("agent binary"), 0o600); err != nil {
		t.Fatal(err)
	}
	// TLS checks certificates against the real time, so the fake clock
	// starts there.
	h := newHarness(t, func(o *testOpts) {
		o.clk = clock.NewFake(time.Now())
		o.agentExecutable = bin
		o.configure = func(c *config.Config) {
			c.AgentListen = "127.0.0.1:0"
			c.AgentURL = "https://127.0.0.1:7950"
		}
	})
	stop := h.run()
	defer func() {
		if err := stop(); err != nil {
			t.Errorf("Run: %v", err)
		}
	}()
	addr := h.app.AgentAddr()
	if addr == nil || h.app.AgentHandler() == nil || h.app.AgentCAPEM() == nil {
		t.Fatal("the agent channel is not set up")
	}
	channel := "https://" + addr.String()
	for _, p := range []string{"ca.pem", "ca.key"} {
		if fi, err := os.Stat(filepath.Join(h.dir, "agent-ca", p)); err != nil || fi.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v", p, fi, err)
		}
	}

	console := httptest.NewServer(h.app.Handler())
	defer console.Close()
	_, admin, err := h.app.Auth.CreateToken(h.ctx, "operator", auth.ScopeAdmin)
	if err != nil {
		t.Fatal(err)
	}
	do := func(base, method, path, token string, body any, hc *http.Client) (int, []byte) {
		t.Helper()
		var rd io.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			rd = bytes.NewReader(raw)
		}
		req, _ := http.NewRequestWithContext(h.ctx, method, base+path, rd)
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := hc.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		out, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, out
	}
	plain := agent.NewHTTPClient()
	plain.Transport.(*http.Transport).DisableKeepAlives = true

	doc := `{"apiVersion":"lcm/v2","kind":"Resource","metadata":{"name":"edge"},"spec":{"type":"machine","adapter":"agent","config":{"units":["app.service"]}}}`
	if _, err := h.app.Resources.Put(h.ctx, []byte(doc), 0); err != nil {
		t.Fatal(err)
	}

	// The command always names LCM_AGENT_URL and carries the pin.
	var en struct {
		Code      string `json:"code"`
		Command   string `json:"command"`
		ServerURL string `json:"serverUrl"`
	}
	status, raw := do(console.URL, "POST", "/api/v1/resources/edge/enrollments", admin, map[string]any{}, plain)
	if status != http.StatusCreated {
		t.Fatalf("enrollment: %d %s", status, raw)
	}
	if err := json.Unmarshal(raw, &en); err != nil {
		t.Fatal(err)
	}
	pin := "sha256:" + strings.TrimPrefix(en.Command[strings.Index(en.Command, "--ca-cert-hash sha256:")+len("--ca-cert-hash sha256:"):], "")[:64]
	if en.ServerURL != "https://127.0.0.1:7950" || !strings.Contains(en.Command, "--insecure") ||
		!strings.Contains(en.Command, "host join --server https://127.0.0.1:7950 --ca-cert-hash sha256:") || len(pin) != len("sha256:")+64 {
		t.Fatalf("command %q (server %s)", en.Command, en.ServerURL)
	}
	// Another address would not present this CA's certificate.
	status, raw = do(console.URL, "POST", "/api/v1/resources/edge/enrollments", admin, map[string]any{"serverUrl": "https://lcm.tail1234.ts.net:9443"}, plain)
	if status != http.StatusUnprocessableEntity || !strings.Contains(string(raw), "LCM_AGENT_URL") {
		t.Fatalf("another serverUrl: %d %s", status, raw)
	}
	if status, _ = do(console.URL, "POST", "/api/v1/resources/edge/enrollments", admin, map[string]any{"serverUrl": "https://127.0.0.1:7950"}, plain); status != http.StatusCreated {
		t.Fatalf("the channel's own address: %d", status)
	}
	// The second request replaced the first code.
	_, raw = do(console.URL, "POST", "/api/v1/resources/edge/enrollments", admin, map[string]any{}, plain)
	if err := json.Unmarshal(raw, &en); err != nil {
		t.Fatal(err)
	}

	// The wrong pin never gets the code to the server.
	info := enroll.AgentInfo{Version: "test", Platform: "linux-amd64", Grants: []string{"monitor"}}
	if _, _, err := hostsetup.ExchangeHTTPPinned(h.ctx, channel, "sha256:"+strings.Repeat("0", 64), en.Code, info); err == nil {
		t.Fatal("a wrong pin was accepted")
	}
	joined, caPEM, err := hostsetup.ExchangeHTTPPinned(h.ctx, channel, pin, en.Code, info)
	if err != nil {
		t.Fatalf("join through the channel: %v", err)
	}
	if string(caPEM) != string(h.app.AgentCAPEM()) {
		t.Fatal("the CA seen in the handshake is not LCM's")
	}

	// The agent trusts exactly that CA.
	caFile := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(caFile, caPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	conf := agent.Config{Server: channel, MachineID: joined.MachineID, Machine: joined.Machine, Grants: info.Grants, CAFile: caFile}
	hc, err := agent.NewHTTPClientFor(conf)
	if err != nil {
		t.Fatal(err)
	}
	hc.Transport.(*http.Transport).DisableKeepAlives = true
	ag, err := agent.New(agent.Options{
		Config: conf, Credential: joined.Credential, StateDir: t.TempDir(),
		Observer: &remoteObserver{os: "debian 13", device: strings.Repeat("a", 64)},
		Clock:    h.clk, HTTP: hc, Log: testLogger(t), Version: "test", Platform: "linux-amd64",
	})
	if err != nil {
		t.Fatal(err)
	}
	ag.Step(h.ctx)
	ag.Step(h.ctx)
	_, raw = do(console.URL, "GET", "/api/v1/resources/edge", admin, nil, plain)
	if !strings.Contains(string(raw), `"os":"debian 13"`) {
		t.Fatalf("no report arrived through the channel: %s", raw)
	}
	// Without the CA the system's authorities refuse the channel.
	if _, err := plain.Get(channel + "/api/v1/health"); err == nil { //nolint:noctx,bodyclose // fails before a response
		t.Fatal("the system roots accepted the channel")
	}

	// Only the agent routes exist on the channel.
	for _, p := range []string{"/api/v1/health", "/api/v1/resources", "/api/v1/openapi.yaml", "/api/v1/auth/login", "/", "/index.html"} {
		if status, _ := do(channel, "GET", p, admin, nil, hc); status != http.StatusNotFound {
			t.Errorf("GET %s on the channel: %d, want 404", p, status)
		}
	}
	if status, _ := do(channel, "GET", "/api/v1/agent/report", "", nil, hc); status != http.StatusMethodNotAllowed {
		t.Errorf("GET /agent/report: %d", status)
	}
	// An administrator's token is no machine credential.
	if status, _ := do(channel, "POST", "/api/v1/agent/report", admin, map[string]any{}, hc); status != http.StatusUnauthorized {
		t.Errorf("an API token on the agent route: %d", status)
	}

	// The binary: the channel serves it to every client by default (this one
	// is loopback), the main listener only to the tailnet.
	platform := enroll.Platform("linux", "amd64")
	if platform == "" {
		platform = "linux-arm64"
	}
	if status, _ := do(channel, "GET", "/api/v1/agent/binary/"+platform, "", nil, hc); status != http.StatusOK && status != http.StatusNotFound {
		t.Errorf("binary on the channel: %d", status)
	}
	if status, _ := do(console.URL, "GET", "/api/v1/agent/binary/"+platform, "", nil, plain); status != http.StatusForbidden {
		t.Errorf("binary on the main listener from a loopback client: %d, want 403", status)
	}
	_ = context.Background
}
