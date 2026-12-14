package app_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/app"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/catalog"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/monitor"
)

// hookRecorder is the webhook the system notifications are delivered to.
type hookRecorder struct {
	srv    *httptest.Server
	mu     sync.Mutex
	bodies []map[string]any
}

func newHookRecorder(t *testing.T) *hookRecorder {
	t.Helper()
	r := &hookRecorder{}
	r.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		raw, _ := io.ReadAll(req.Body)
		var body map[string]any
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Errorf("webhook body: %v", err)
		}
		r.mu.Lock()
		r.bodies = append(r.bodies, body)
		r.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(r.srv.Close)
	t.Setenv("LCM_SECRET_SYS_HOOK", r.srv.URL+"/hook/PRIVATE-TOKEN")
	return r
}

func (r *hookRecorder) all() []map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]map[string]any(nil), r.bodies...)
}

func (r *hookRecorder) text() string {
	raw, _ := json.Marshal(r.all())
	return string(raw)
}

func withSystemHook(o *testOpts) {
	o.configure = func(c *config.Config) { c.SecurityWebhookURLSecret = "sys-hook" }
}

// settleNotices delivers what the policies queued for the system channels.
func (h *harness) settleNotices() {
	h.t.Helper()
	h.clk.Advance(time.Minute)
	h.sweepNotices()
}

// sweepNotices is settleNotices without moving the clock, for tests whose
// service checks must not see a jump in time.
func (h *harness) sweepNotices() {
	h.t.Helper()
	if err := h.app.SysNotify.Deliver(h.ctx); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) startRun(policy string) engine.RunView {
	h.t.Helper()
	id, err := h.app.Engine.Start(h.ctx, policy, "t", map[string]any{}, engine.ModeLive)
	if err != nil {
		h.t.Fatal(err)
	}
	h.events.WaitFor(h.t, "finished run of "+policy, func(e engine.Event) bool {
		return e.Kind == engine.EventRunFinished && e.RunID == id
	})
	view, err := h.app.Engine.Run(h.ctx, id)
	if err != nil {
		h.t.Fatal(err)
	}
	return view
}

// A policy without a notify step sends nothing when it fails: the server does
// not step in for it.
func TestFailedRunWithoutANotifyStepSendsNothing(t *testing.T) {
	hook := newHookRecorder(t)
	h := newHarness(t, withSystemHook)
	h.deploy(`
apiVersion: lcm/v2
kind: Policy
metadata: { name: breaks }
spec:
  nodes:
    - { id: t, type: trigger.manual, next: { out: [boom] } }
    - { id: boom, type: lifecycle.restart, props: { resource: missing } }
`)
	if view := h.startRun("breaks"); view.Status != engine.RunFailed {
		t.Fatalf("run = %s", view.Status)
	}
	h.settleNotices()
	h.settleNotices()
	if got := hook.all(); len(got) != 0 {
		t.Fatalf("a failed run without a notify step sent %s", hook.text())
	}
	st, err := h.app.SysNotify.Status(h.ctx)
	if err != nil || !st.Configured || len(st.Channels) != 1 || st.Pending != 0 {
		t.Fatalf("status = %+v, %v", st, err)
	}
}

func TestPolicyThatNotifiesThroughTheSystemTargetIsReportedOnce(t *testing.T) {
	hook := newHookRecorder(t)
	h := newHarness(t, withSystemHook)
	h.settleNotices()
	h.deploy(`
apiVersion: lcm/v2
kind: Policy
metadata: { name: tells }
spec:
  nodes:
    - { id: t, type: trigger.manual, next: { out: [boom] } }
    - { id: boom, type: lifecycle.restart, props: { resource: missing }, next: { error: [tell] } }
    - { id: tell, type: notify, props: { target: system, title: "tells failed", message: "restart failed" } }
`)
	if view := h.startRun("tells"); view.Status != engine.RunSucceeded && view.Status != engine.RunFailed {
		t.Fatalf("run = %s", view.Status)
	}
	h.settleNotices()
	h.settleNotices()
	got := hook.all()
	if len(got) != 1 {
		t.Fatalf("one failure must produce one message, got %s", hook.text())
	}
	if got[0]["type"] != "system.notice" {
		t.Fatalf("webhook = %v", got[0])
	}
	if text := hook.text(); strings.Contains(text, "PRIVATE-TOKEN") || !strings.Contains(text, "tells") {
		t.Fatalf("webhook text = %s", text)
	}
	st, err := h.app.SysNotify.Status(h.ctx)
	if err != nil || st.LastSentAt == nil {
		t.Fatalf("status = %+v, %v", st, err)
	}
}

// A notify step with no destination, or an empty secret, sends nothing and
// never reaches the system channels.
func TestNotifyWithoutADestinationDoesNotUseTheSystemChannels(t *testing.T) {
	hook := newHookRecorder(t)
	h := newHarness(t, withSystemHook)
	h.settleNotices()
	h.deploy(`
apiVersion: lcm/v2
kind: Policy
metadata: { name: silent }
spec:
  nodes:
    - { id: t, type: trigger.manual, next: { out: [none, empty] } }
    - { id: none, type: notify, props: { target: discord, optional: true, message: "nowhere" } }
    - { id: empty, type: notify, props: { target: discord, optional: true, urlSecret: "", message: "nowhere" } }
`)
	if view := h.startRun("silent"); view.Status != engine.RunSucceeded {
		t.Fatalf("run = %s", view.Status)
	}
	h.settleNotices()
	if got := hook.all(); len(got) != 0 {
		t.Fatalf("a step without a destination sent %s", hook.text())
	}
}

// The status endpoint reports the queue and the heartbeat; LCM has no
// switches of its own to change, so the settings route is gone.
func TestSystemNotificationsStatusHasNoSwitches(t *testing.T) {
	newHookRecorder(t)
	h := newHarness(t, withSystemHook)
	_, token, err := h.app.Auth.CreateToken(h.ctx, "operator", auth.ScopeAdmin)
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/api/v1/system-notifications", strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.app.Handler().ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: %d want %d: %s", method, w.Code, want, w.Body.String())
		}
		return w
	}
	var got map[string]any
	if err := json.Unmarshal(call("GET", "", 200).Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	for _, gone := range []string{"version", "kinds", "policyLastSentAt"} {
		if _, ok := got[gone]; ok {
			t.Errorf("status still has %q: %v", gone, got)
		}
	}
	if got["configured"] != true || got["pending"] != float64(0) {
		t.Fatalf("status = %v", got)
	}
	call("PUT", `{"kinds":{"backup":false},"reason":"planned work"}`, http.StatusMethodNotAllowed)
	for _, e := range h.auditEntries() {
		if strings.HasPrefix(e.Action, "system.settings") {
			t.Fatalf("a settings change was audited: %s", e.Action)
		}
	}
}

func TestSystemTargetWithoutAChannelIsNotQueued(t *testing.T) {
	h := newHarness(t)
	h.settleNotices()
	h.deploy(`
apiVersion: lcm/v2
kind: Policy
metadata: { name: breaks }
spec:
  nodes:
    - { id: t, type: trigger.manual, next: { out: [tell] } }
    - { id: tell, type: notify, props: { target: system, message: "hello" } }
`)
	h.startRun("breaks")
	h.settleNotices()
	st, err := h.app.SysNotify.Status(h.ctx)
	if err != nil || st.Configured || st.Pending != 0 || len(st.Channels) != 0 {
		t.Fatalf("status = %+v, %v", st, err)
	}
}

// A service going down and recovering sends nothing by itself: reporting
// health is the job of a policy that triggers on it.
func TestServiceHealthSendsNoSystemNotice(t *testing.T) {
	hook := newHookRecorder(t)
	h := newHarness(t, withSystemHook)
	web := newSwitchable(t)
	h.putService(fmt.Sprintf(`
apiVersion: lcm/v2
kind: Resource
metadata: { name: web }
spec:
  type: service
  adapter: command
  config: { start: web-start, stop: web-stop, restart: web-restart, status: web-status }
  checks:
    - { name: http, type: http, interval: %s, timeout: 2s, props: { url: %q } }
`, checkInterval, web.srv.URL))
	if _, err := h.app.Manager.Start(h.ctx, "web", catalog.ActionOptions{}); err != nil {
		t.Fatal(err)
	}
	h.syncTriggers()
	if err := h.app.SyncMonitor(h.ctx); err != nil {
		t.Fatal(err)
	}
	probe := func() {
		for range int(checkInterval / time.Second) {
			h.advance(time.Second)
		}
	}
	probe()
	if st, _ := h.app.Monitor.Resource("web"); st.Health != monitor.HealthHealthy {
		t.Fatalf("health = %+v", st)
	}
	h.sweepNotices()
	web.healthy.Store(false)
	probe()
	h.sweepNotices()
	if st, _ := h.app.Monitor.Resource("web"); st.Health != monitor.HealthDown {
		t.Fatalf("health = %+v", st)
	}
	web.healthy.Store(true)
	probe()
	h.sweepNotices()
	if got := hook.all(); len(got) != 0 {
		t.Fatalf("a health change sent %s", hook.text())
	}
}

func TestHeartbeatPingsWhileTheServerIsHealthy(t *testing.T) {
	var mu sync.Mutex
	var pings int
	ping := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		pings++
		mu.Unlock()
	}))
	defer ping.Close()
	t.Setenv("LCM_SECRET_BEAT_URL", ping.URL+"/ping/PRIVATE-TOKEN")
	h := newHarness(t, func(o *testOpts) {
		o.configure = func(c *config.Config) { c.HeartbeatURLSecret = "beat-url"; c.HeartbeatInterval = 2 * time.Minute }
	})
	if h.app.Heartbeat == nil {
		t.Fatal("no heartbeat")
	}
	// The beat is only sent while the background loops are alive; the loop
	// pings once at start, and the heartbeat package tests the interval.
	h.run()
	count := func() int {
		mu.Lock()
		defer mu.Unlock()
		return pings
	}
	deadline := time.Now().Add(waitTimeout)
	// The first ping is done once the beat has recorded its success; moving
	// the clock earlier would time out the request that is still in flight.
	for h.app.Heartbeat.Status().LastSuccessAt == nil {
		if time.Now().After(deadline) {
			t.Fatalf("no ping succeeded after %d requests", count())
		}
		runtime.Gosched()
	}
	if n := count(); n != 1 {
		t.Fatalf("pings at start = %d", n)
	}
	_, token, err := h.app.Auth.CreateToken(h.ctx, "operator", auth.ScopeAdmin)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "/api/v1/system-notifications", nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	h.app.Handler().ServeHTTP(w, r)
	body := w.Body.String()
	if w.Code != 200 || !strings.Contains(body, `"intervalSeconds":120`) || strings.Contains(body, "PRIVATE-TOKEN") || strings.Contains(body, ping.URL) {
		t.Fatalf("status %d: %s", w.Code, body)
	}
}

func TestHeartbeatMisconfigurationFailsStartup(t *testing.T) {
	for name, set := range map[string]func(*config.Config){
		"secret missing":   func(c *config.Config) { c.HeartbeatURLSecret = "no-such-secret" },
		"interval too low": func(c *config.Config) { c.HeartbeatURLSecret = "beat-url"; c.HeartbeatInterval = time.Second },
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("LCM_SECRET_BEAT_URL", "https://hc.example/ping/x")
			cfg := config.Default()
			cfg.DataDir = t.TempDir() + "/d"
			cfg.Listen = "127.0.0.1:0"
			set(&cfg)
			if a, err := app.New(context.Background(), cfg); err == nil {
				_ = a.Close(context.Background())
				t.Fatal("started with a bad heartbeat configuration")
			}
		})
	}
}
