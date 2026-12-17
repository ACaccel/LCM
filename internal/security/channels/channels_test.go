package channels_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/security"
	"github.com/ACaccel/lcm/internal/security/channels"
)

type secrets map[string]string

func (s secrets) Get(name string) (secret.Value, error) {
	v, ok := s[name]
	if !ok {
		return secret.Value{}, secret.ErrNotFound
	}
	return secret.NewValue(v), nil
}

func incident() security.Incident {
	ended := time.Date(2026, 11, 2, 3, 4, 5, 0, time.FixedZone("x", 8*3600))
	return security.Incident{
		ID: "inc-1", MachineID: "machine-a", Service: "web", Source: "auditd", Fingerprint: "change:accounts",
		State: "firing", Severity: "warning", Summary: "Synthetic account change", Tier: security.TierImmediate,
		OpenedAt: time.Date(2026, 11, 1, 1, 0, 0, 0, time.UTC), ObservedAt: time.Date(2026, 11, 1, 1, 5, 0, 0, time.UTC),
		Occurrences: 3, Revision: 4, EndedAt: &ended,
	}
}

type capture struct {
	mu     sync.Mutex
	method string
	path   string
	header http.Header
	body   []byte
	hits   int
}

func (c *capture) handler(status int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.hits++
		c.method, c.path, c.header = r.Method, r.URL.RequestURI(), r.Header.Clone()
		c.body, _ = io.ReadAll(r.Body)
		w.WriteHeader(status)
	}
}

func build(t *testing.T, cfg channels.Config, s secrets) []security.Channel {
	t.Helper()
	out, err := channels.Build(cfg, channels.Deps{Secrets: s})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestBuildOrdersKindsAndSkipsUnconfigured(t *testing.T) {
	if got := build(t, channels.Config{}, secrets{}); len(got) != 0 {
		t.Fatalf("nothing configured: %v", got)
	}
	got := build(t, channels.Config{
		KonataURL: "http://127.0.0.1:1/notifications/x", KonataTokenSecret: "k", WebhookURLSecret: "u",
	}, secrets{"u": "https://hooks.example/abc"})
	if len(got) != 2 || got[0].Kind() != "konata" || got[1].Kind() != "webhook" {
		t.Fatalf("kinds: %v", got)
	}
}

func TestBuildFailsFastOnBadWebhookSecrets(t *testing.T) {
	for name, tc := range map[string]struct {
		cfg channels.Config
		s   secrets
	}{
		"missing url secret":  {channels.Config{WebhookURLSecret: "u"}, secrets{}},
		"plain http":          {channels.Config{WebhookURLSecret: "u"}, secrets{"u": "http://hooks.example/abc"}},
		"not a url":           {channels.Config{WebhookURLSecret: "u"}, secrets{"u": "not a url"}},
		"other scheme":        {channels.Config{WebhookURLSecret: "u"}, secrets{"u": "ftp://hooks.example/abc"}},
		"missing token":       {channels.Config{WebhookURLSecret: "u", WebhookTokenSecret: "t"}, secrets{"u": "https://hooks.example/abc"}},
		"no secrets provider": {channels.Config{WebhookURLSecret: "u"}, nil},
	} {
		_, err := channels.Build(tc.cfg, channels.Deps{Secrets: tc.s})
		if err == nil {
			t.Errorf("%s: accepted", name)
			continue
		}
		if strings.Contains(err.Error(), "hooks.example") {
			t.Errorf("%s: error leaks the URL: %v", name, err)
		}
	}
}

func TestWebhookRequestContract(t *testing.T) {
	var c capture
	srv := httptest.NewServer(c.handler(http.StatusNoContent))
	defer srv.Close()
	// A loopback http URL is the only plain-http destination.
	ch := build(t, channels.Config{WebhookURLSecret: "u", WebhookTokenSecret: "t"},
		secrets{"u": srv.URL + "/hook/synthetic-path-token?x=1", "t": "synthetic-bearer"})[0]
	if err := ch.Send(context.Background(), incident()); err != nil {
		t.Fatal(err)
	}
	if c.method != http.MethodPost || c.path != "/hook/synthetic-path-token?x=1" {
		t.Fatalf("request: %s %s", c.method, c.path)
	}
	if c.header.Get("Content-Type") != "application/json" || c.header.Get("Idempotency-Key") != "inc-1:4" || c.header.Get("Authorization") != "Bearer synthetic-bearer" {
		t.Fatalf("headers: %v", c.header)
	}
	var got map[string]any
	if err := json.Unmarshal(c.body, &got); err != nil {
		t.Fatal(err)
	}
	want := `{"source":"lcm","type":"security.incident","eventId":"inc-1:4","incident":{"id":"inc-1","revision":4,"machineId":"machine-a","service":"web","source":"auditd","fingerprint":"change:accounts","state":"firing","severity":"warning","tier":"immediate","level":"urgent","title":"Sensitive files changed: accounts (auditd)","summary":"Synthetic account change","description":"Account files (/etc/passwd, /etc/group, /etc/shadow, /etc/gshadow) changed: 1 audit record in one minute, made by a background system process (no login session), not by LCM's deploy helper. Check now whether you or another administrator made this change. If nobody did, treat the machine as compromised. The records: sudo ausearch -i -k wssec_accounts","openedAt":"2026-11-01T01:00:00Z","observedAt":"2026-11-01T01:05:00Z","endedAt":"2026-11-01T19:04:05Z","occurrences":3}}`
	if string(c.body) != want {
		t.Fatalf("body:\n got %s\nwant %s", c.body, want)
	}
}

func TestWebhookMarksTestsAndOmitsOptionalAuth(t *testing.T) {
	var c capture
	srv := httptest.NewServer(c.handler(http.StatusOK))
	defer srv.Close()
	ch := build(t, channels.Config{WebhookURLSecret: "u"}, secrets{"u": srv.URL})[0]
	i := incident()
	i.Fingerprint, i.EndedAt = "notification-test:abc", nil
	if err := ch.Send(context.Background(), i); err != nil {
		t.Fatal(err)
	}
	if c.header.Get("Authorization") != "" {
		t.Fatalf("auth header without a token secret: %v", c.header)
	}
	var got struct {
		Test     bool `json:"test"`
		Incident struct {
			EndedAt *string `json:"endedAt"`
		} `json:"incident"`
	}
	if err := json.Unmarshal(c.body, &got); err != nil || !got.Test || got.Incident.EndedAt != nil {
		t.Fatalf("test marker: %s %v", c.body, err)
	}
}

func TestWebhookNon2xxAndRedirectsFailWithoutLeaks(t *testing.T) {
	var target capture
	dest := httptest.NewServer(target.handler(http.StatusOK))
	defer dest.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, dest.URL+"/landed", http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	ch := build(t, channels.Config{WebhookURLSecret: "u", WebhookTokenSecret: "t"}, secrets{"u": redirect.URL + "/secret-path-token", "t": "synthetic-bearer"})[0]
	err := ch.Send(context.Background(), incident())
	if err == nil {
		t.Fatal("a redirect counted as delivered")
	}
	if target.hits != 0 {
		t.Fatal("the redirect was followed with the bearer token")
	}
	if strings.Contains(err.Error(), "secret-path-token") || strings.Contains(err.Error(), "synthetic-bearer") {
		t.Fatalf("error leaks: %v", err)
	}
	var fail capture
	bad := httptest.NewServer(fail.handler(http.StatusInternalServerError))
	defer bad.Close()
	ch = build(t, channels.Config{WebhookURLSecret: "u"}, secrets{"u": bad.URL + "/secret-path-token"})[0]
	if err = ch.Send(context.Background(), incident()); err == nil || strings.Contains(err.Error(), "secret-path-token") {
		t.Fatalf("500: %v", err)
	}
}

func TestWebhookReResolvesRotatedURL(t *testing.T) {
	var a, b capture
	sa, sb := httptest.NewServer(a.handler(http.StatusOK)), httptest.NewServer(b.handler(http.StatusOK))
	defer sa.Close()
	defer sb.Close()
	s := secrets{"u": sa.URL}
	ch := build(t, channels.Config{WebhookURLSecret: "u"}, s)[0]
	if err := ch.Send(context.Background(), incident()); err != nil {
		t.Fatal(err)
	}
	s["u"] = sb.URL
	if err := ch.Send(context.Background(), incident()); err != nil || a.hits != 1 || b.hits != 1 {
		t.Fatalf("rotation: %v %d %d", err, a.hits, b.hits)
	}
	s["u"] = "http://public.example/hook"
	if err := ch.Send(context.Background(), incident()); err == nil || b.hits != 1 {
		t.Fatalf("an invalid rotated value was used: %v", err)
	}
}

// fields is the decoded form of the lines of a card about an audited
// change: the level, which tool saw it, what accounts for it and the action.
func fields(level, explained, action string) []any {
	return []any{
		map[string]any{"label": "Level", "value": level},
		map[string]any{"label": "Detected by", "value": "auditd (kernel audit log, at the time of the change)"},
		map[string]any{"label": "Explained by", "value": explained},
		map[string]any{"label": "Action", "value": action},
	}
}

func TestKonataRequestContract(t *testing.T) {
	var c capture
	srv := httptest.NewServer(c.handler(http.StatusOK))
	defer srv.Close()
	ch := build(t, channels.Config{KonataURL: srv.URL + "/notifications/security-alerts", KonataTokenSecret: "k"}, secrets{"k": "synthetic-relay-key"})[0]
	i := incident()
	i.State = "resolved"
	if err := ch.Send(context.Background(), i); err != nil {
		t.Fatal(err)
	}
	if c.method != http.MethodPut || c.path != "/notifications/security-alerts/inc-1" || c.header.Get("Authorization") != "Bearer synthetic-relay-key" {
		t.Fatalf("request: %s %s %v", c.method, c.path, c.header)
	}
	var body map[string]any
	if err := json.Unmarshal(c.body, &body); err != nil {
		t.Fatal(err)
	}
	want := "Machine machine-a, service web. Recovered: this is no longer reported. Account files (/etc/passwd, /etc/group, /etc/shadow, /etc/gshadow) changed: 1 audit record in one minute, made by a background system process (no login session), not by LCM's deploy helper."
	if body["source"] != "LCM" || body["tone"] != "success" || body["title"] != "LCM security: Sensitive files changed: accounts (auditd)" ||
		body["description"] != want || !reflect.DeepEqual(body["fields"], fields("Resolved", "Nothing", "No action needed.")) {
		t.Fatalf("body: %v", body)
	}
	// The relay rejects unknown fields, so nothing else may be sent.
	for name := range body {
		if !slices.Contains([]string{"source", "title", "description", "tone", "fields", "occurredAt"}, name) {
			t.Fatalf("unexpected field %q in %v", name, body)
		}
	}
}

func TestKonataNamesTheMachineAndExplainsTheChange(t *testing.T) {
	var c capture
	srv := httptest.NewServer(c.handler(http.StatusOK))
	defer srv.Close()
	out, err := channels.Build(channels.Config{KonataURL: srv.URL + "/notifications/security-alerts", KonataTokenSecret: "k"}, channels.Deps{
		Secrets: secrets{"k": "synthetic-relay-key"},
		MachineName: func(_ context.Context, id string) string {
			if id == "machine-a" {
				return "workstation"
			}
			return ""
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	i := incident()
	i.Service, i.Fingerprint = "", "change:sudoers"
	i.Summary = "Sensitive change: category=sudoers, origin=package, loginUid=unset, effectiveUid=0, result=yes, records=9 in one minute; details remain in protected local audit log."
	if err := out[0].Send(context.Background(), i); err != nil {
		t.Fatal(err)
	}
	var body map[string]any
	if err := json.Unmarshal(c.body, &body); err != nil {
		t.Fatal(err)
	}
	what := "Machine workstation. The sudo rules (/etc/sudoers, /etc/sudoers.d) changed: 9 audit records in one minute, all made by the system package manager (dpkg), started by a background system process (no login session) running as root."
	action := "No action needed. A package installation or update did this, such as the daily unattended upgrade; /var/log/apt/history.log on the machine names the package."
	if body["tone"] != "info" || body["description"] != what || !reflect.DeepEqual(body["fields"], fields("For your information", "The system package manager (dpkg) made the change", action)) {
		t.Fatalf("body: %v", body)
	}
}

func TestKonataFollowsUpARiseInLevelAsAReply(t *testing.T) {
	var c capture
	srv := httptest.NewServer(c.handler(http.StatusOK))
	defer srv.Close()
	ch := build(t, channels.Config{KonataURL: srv.URL + "/notifications/security-alerts", KonataTokenSecret: "k"}, secrets{"k": "synthetic-relay-key"})[0]
	i := incident()
	// The last delivered notification was informational; this one is urgent.
	i.NotifiedLevel = security.LevelInfo
	if err := ch.Send(context.Background(), i); err != nil {
		t.Fatal(err)
	}
	var body map[string]any
	if err := json.Unmarshal(c.body, &body); err != nil {
		t.Fatal(err)
	}
	if c.path != "/notifications/security-alerts/inc-1.e1" || body["replyTo"] != "inc-1" || body["tone"] != "danger" {
		t.Fatalf("follow-up: %s %v", c.path, body)
	}
}
