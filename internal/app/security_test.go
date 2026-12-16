package app_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/app"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/security"
)

func TestSecurityHTTPKonataRestartIntegration(t *testing.T) {
	t.Setenv("LCM_SECRET_KONATA_NOTIFY_KEY", "synthetic-relay-key")
	var mu sync.Mutex
	var paths []string
	fail := true
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Method != "PUT" || r.Header.Get("Authorization") != "Bearer synthetic-relay-key" {
			t.Errorf("invalid relay request")
		}
		paths = append(paths, r.URL.Path)
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if body["description"] == nil || body["fields"] == nil || body["occurredAt"] == nil {
			t.Error("missing sanitized incident context")
		}
		if fail {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"created":false,"messageId":"one"}`)
	}))
	defer relay.Close()
	machineID := "configured-identity"
	configure := func(c *config.Config) {
		c.SecurityEnabled = true
		c.SecurityMachineID = machineID
		c.SecurityKonataURL = relay.URL + "/notifications/security-alerts"
		c.SecurityTokenSecret = "konata-notify-key"
	}
	h := newHarness(t, func(o *testOpts) { o.configure = configure })
	_, err := h.app.Resources.Put(h.ctx, []byte(`{"apiVersion":"lcm/v2","kind":"Resource","metadata":{"name":"workstation"},"spec":{"type":"machine","adapter":"local"}}`), 0)
	if err != nil {
		t.Fatal(err)
	}
	record, err := h.app.Machines.Get(h.ctx, "workstation")
	if err != nil {
		t.Fatal(err)
	}
	// The local collector speaks for the configured machine only; restart
	// with the registered machine's ID, as an operator would.
	if err = h.app.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	machineID = record.ID
	h.app = h.open(testOpts{dir: h.dir, clk: h.clk, runner: h.runner, configure: configure})
	_, token, err := h.app.Auth.CreateToken(h.ctx, "collector", auth.ScopeIngest)
	if err != nil {
		t.Fatal(err)
	}
	_, admin, err := h.app.Auth.CreateToken(h.ctx, "operator", auth.ScopeAdmin)
	if err != nil {
		t.Fatal(err)
	}
	request := func(method, path, body, tok string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		h.app.Handler().ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: %d want%d: %s", path, w.Code, want, w.Body.String())
		}
		return w
	}
	event := security.Event{EventID: "integration-event", MachineID: record.ID, Source: "auditd", Fingerprint: "sudoers-write", Status: "firing", Severity: "critical", Summary: "Synthetic protected configuration modification", ObservedAt: h.clk.Now()}
	raw, _ := json.Marshal(event)
	w := request("POST", "/hooks/security", string(raw), token, 202)
	var receipt security.Receipt
	if err = json.Unmarshal(w.Body.Bytes(), &receipt); err != nil {
		t.Fatal(err)
	}
	request("GET", "/security/status", "", token, 403)
	request("GET", "/security/incidents", "", token, 403)
	request("GET", "/security/status", "", admin, 200)
	traffic := security.Traffic{MachineID: record.ID, WindowStart: h.clk.Now().Add(-time.Minute), WindowEnd: h.clk.Now(), Category: "auth", Requests: 2, RequestTimeSumMs: 20, RequestTimeMaxMs: 15}
	trafficRaw, _ := json.Marshal(traffic)
	request("POST", "/hooks/security/traffic", string(trafficRaw), token, 202)
	request("GET", "/security/traffic/series", "", token, 403)
	tw := request("GET", "/security/traffic/series", "", admin, 200)
	if !strings.Contains(tw.Body.String(), `"requests":2`) {
		t.Fatal("missing typed traffic readback")
	}

	request("POST", "/hooks/security", `{"unknown":"field"}`, token, 400)
	request("POST", "/hooks/security", strings.Repeat("a", security.MaxBodyBytes+1), token, 400)
	request("POST", "/hooks/security", `{"summary":"`+strings.Repeat("a", security.MaxBodyBytes)+`"}`, token, 413)
	if err = h.app.Security.Deliver(h.ctx); err != nil {
		t.Fatal(err)
	}
	// Close the database and HTTP components, then reopen the actual file.
	if err = h.app.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	h.clk.Advance(time.Minute)
	h.app = h.open(testOpts{dir: h.dir, clk: h.clk, runner: h.runner, configure: configure})
	mu.Lock()
	fail = false
	mu.Unlock()
	if err = h.app.Security.Deliver(h.ctx); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if len(paths) != 2 || paths[0] != paths[1] || !strings.HasSuffix(paths[0], receipt.IncidentID) {
		t.Errorf("unstable relay identity: %v", paths)
	}
	mu.Unlock()
	event.EventID = "integration-recovery"
	event.Status = "resolved"
	event.Severity = "info"
	event.ObservedAt = h.clk.Now()
	raw, _ = json.Marshal(event)
	request("POST", "/hooks/security", string(raw), token, 202)
	if err = h.app.Security.Deliver(h.ctx); err != nil {
		t.Fatal(err)
	}
	w = request("GET", "/security/incidents?limit=1", "", admin, 200)
	if !strings.Contains(w.Body.String(), `"state":"resolved"`) || !strings.Contains(w.Body.String(), `"delivery":"sent"`) {
		t.Fatalf("missing recovery: %s", w.Body.String())
	}
	request("GET", "/security/incidents?cursor=invalid", "", admin, 400)
}

func TestSecurityChannelsFanOutAndSettings(t *testing.T) {
	t.Setenv("LCM_SECRET_KONATA_NOTIFY_KEY", "synthetic-relay-key")
	t.Setenv("LCM_SECRET_SECURITY_HOOK_TOKEN", "synthetic-hook-token")
	var mu sync.Mutex
	hookFail := true
	var hookKeys, relayPaths []string
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		relayPaths = append(relayPaths, r.URL.Path)
		mu.Unlock()
		_, _ = io.WriteString(w, `{}`)
	}))
	defer relay.Close()
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer synthetic-hook-token" {
			t.Errorf("invalid webhook request")
		}
		hookKeys = append(hookKeys, r.Header.Get("Idempotency-Key"))
		if hookFail {
			w.WriteHeader(502)
		}
	}))
	defer hook.Close()
	t.Setenv("LCM_SECRET_SECURITY_HOOK_URL", hook.URL+"/synthetic-path-token")
	h := newHarness(t, func(o *testOpts) {
		o.configure = func(c *config.Config) {
			c.SecurityEnabled = true
			c.SecurityMachineID = "configured-identity"
			c.SecurityKonataURL = relay.URL + "/notifications/security-alerts"
			c.SecurityTokenSecret = "konata-notify-key"
			c.SecurityWebhookURLSecret = "security-hook-url"
			c.SecurityWebhookTokenSecret = "security-hook-token"
		}
	})
	if got := h.app.Security.ChannelKinds(); strings.Join(got, ",") != "konata,webhook" {
		t.Fatalf("channels: %v", got)
	}
	settings, err := h.app.Security.Settings(h.ctx)
	if err != nil || !settings.NotificationConfigured || len(settings.NotificationChannels) != 2 {
		t.Fatalf("settings: %+v %v", settings, err)
	}
	if _, err = h.app.Resources.Put(h.ctx, []byte(`{"apiVersion":"lcm/v2","kind":"Resource","metadata":{"name":"workstation"},"spec":{"type":"machine","adapter":"local"}}`), 0); err != nil {
		t.Fatal(err)
	}
	record, err := h.app.Machines.Get(h.ctx, "workstation")
	if err != nil {
		t.Fatal(err)
	}
	if err = h.app.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	configure := func(c *config.Config) {
		c.SecurityEnabled = true
		c.SecurityMachineID = record.ID
		c.SecurityKonataURL = relay.URL + "/notifications/security-alerts"
		c.SecurityTokenSecret = "konata-notify-key"
		c.SecurityWebhookURLSecret = "security-hook-url"
		c.SecurityWebhookTokenSecret = "security-hook-token"
	}
	h.app = h.open(testOpts{dir: h.dir, clk: h.clk, runner: h.runner, configure: configure})
	receipt, err := h.app.Security.Ingest(h.ctx, security.Event{EventID: "fan-out", MachineID: record.ID, Source: "auditd", Fingerprint: "sudoers-write", Status: "firing", Severity: "critical", Summary: "Synthetic protected configuration modification", ObservedAt: h.clk.Now()})
	if err != nil {
		t.Fatal(err)
	}
	if err = h.app.Security.Deliver(h.ctx); err != nil {
		t.Fatal(err)
	}
	status, err := h.app.Security.Status(h.ctx)
	if err != nil || status.Pending != 1 || status.LastError != "Delivery failed on webhook; retry scheduled" {
		t.Fatalf("a failing webhook must keep the item due: %+v %v", status, err)
	}
	mu.Lock()
	hookFail = false
	mu.Unlock()
	h.clk.Advance(5 * time.Minute)
	if err = h.app.Security.Deliver(h.ctx); err != nil {
		t.Fatal(err)
	}
	if status, err = h.app.Security.Status(h.ctx); err != nil || status.Pending != 0 || status.Failed != 0 {
		t.Fatalf("both channels accepted: %+v %v", status, err)
	}
	mu.Lock()
	defer mu.Unlock()
	wantKey := receipt.IncidentID + ":1"
	if len(hookKeys) != 2 || hookKeys[0] != wantKey || hookKeys[1] != wantKey || len(relayPaths) != 2 {
		t.Fatalf("webhook keys %v relay paths %v", hookKeys, relayPaths)
	}
}

func TestSecurityWebhookSecretFailsStartup(t *testing.T) {
	h := newHarness(t)
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	cfg.Listen = "127.0.0.1:0"
	cfg.Systemctl, cfg.Docker, cfg.Git = "systemctl", "docker", "git"
	cfg.SystemctlPrivilege = config.NoPrivilege
	cfg.SecurityEnabled = true
	cfg.SecurityMachineID = "configured-identity"
	cfg.SecurityWebhookURLSecret = "missing-security-hook"
	a, err := app.New(h.ctx, cfg, app.WithClock(h.clk), app.WithRunner(h.runner), app.WithLogger(testLogger(t)))
	if err == nil {
		_ = a.Close(h.ctx)
		t.Fatal("a missing webhook URL secret started the app")
	}
}

// The actual Machine manager resolves unprefixed strings as names, not IDs.
func TestSecurityPollUsesRegisteredMachineIdentity(t *testing.T) {
	h := newHarness(t)
	_, err := h.app.Resources.Put(h.ctx, []byte(`{"apiVersion":"lcm/v2","kind":"Resource","metadata":{"name":"workstation"},"spec":{"type":"machine","adapter":"local"}}`), 0)
	if err != nil {
		t.Fatal(err)
	}
	record, err := h.app.Machines.Get(h.ctx, "workstation")
	if err != nil {
		t.Fatal(err)
	}
	if record.ID == record.Name {
		t.Fatal("fixture must distinguish Machine name from ID")
	}
	if err = h.app.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	configure := func(c *config.Config) { c.SecurityEnabled = true; c.SecurityMachineID = record.ID }
	h.app = h.open(testOpts{dir: h.dir, clk: h.clk, runner: h.runner, configure: configure})
	for range 2 {
		if err = h.app.Security.Poll(h.ctx, h.app.Machines); err != nil {
			t.Fatal(err)
		}
		status, statusErr := h.app.Security.Status(h.ctx)
		if statusErr != nil {
			t.Fatal(statusErr)
		}
		if status.LastPollAt == nil || status.LastError != "" {
			t.Fatalf("native poll did not advance: %+v", status)
		}
		h.clk.Advance(time.Minute)
	}
}
