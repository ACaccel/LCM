package heartbeat_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/heartbeat"
	"github.com/ACaccel/lcm/internal/secret"
)

type secrets map[string]string

func (s secrets) Get(name string) (secret.Value, error) {
	if v, ok := s[name]; ok {
		return secret.NewValue(v), nil
	}
	return secret.Value{}, fmt.Errorf("%w: %q", secret.ErrNotFound, name)
}

var epoch = time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)

type receiver struct {
	*httptest.Server
	mu     sync.Mutex
	paths  []string
	status int
}

func newReceiver(t *testing.T) *receiver {
	t.Helper()
	r := &receiver{status: http.StatusOK}
	r.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.mu.Lock()
		defer r.mu.Unlock()
		if req.Method != http.MethodGet {
			t.Errorf("method = %s", req.Method)
		}
		r.paths = append(r.paths, req.URL.RequestURI())
		w.WriteHeader(r.status)
	}))
	t.Cleanup(r.Close)
	return r
}

func (r *receiver) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.paths)
}

func healthy(context.Context) error { return nil }

func TestTickSendsAGetAndRecordsTheOutcome(t *testing.T) {
	rec := newReceiver(t)
	clk := clock.NewFake(epoch)
	b, err := heartbeat.New(heartbeat.Config{URLSecret: "hb", Secrets: secrets{"hb": rec.URL + "/ping/TOKEN?a=1"}, Clock: clk, Healthy: healthy})
	if err != nil {
		t.Fatal(err)
	}
	if st := b.Status(); !st.Configured || st.IntervalSeconds != 300 || st.LastSuccessAt != nil {
		t.Fatalf("initial status = %+v", st)
	}
	if err := b.Tick(context.Background()); err != nil {
		t.Fatal(err)
	}
	if rec.paths[0] != "/ping/TOKEN?a=1" {
		t.Fatalf("path = %v", rec.paths)
	}
	clk.Advance(time.Minute)
	rec.mu.Lock()
	rec.status = http.StatusInternalServerError
	rec.mu.Unlock()
	err = b.Tick(context.Background())
	if err == nil || strings.Contains(err.Error(), "TOKEN") {
		t.Fatalf("error = %v", err)
	}
	st := b.Status()
	if st.LastSuccessAt == nil || !st.LastSuccessAt.Equal(epoch) || st.LastFailureAt == nil || !st.LastFailureAt.Equal(epoch.Add(time.Minute)) {
		t.Fatalf("status = %+v", st)
	}
	if strings.Contains(st.LastFailure, "TOKEN") || !strings.Contains(st.LastFailure, "500") {
		t.Fatalf("last failure = %q", st.LastFailure)
	}
}

func TestNothingIsSentWhileLCMIsNotHealthy(t *testing.T) {
	rec := newReceiver(t)
	sick := true
	b, err := heartbeat.New(heartbeat.Config{URLSecret: "hb", Secrets: secrets{"hb": rec.URL}, Clock: clock.NewFake(epoch),
		Healthy: func(context.Context) error {
			if sick {
				return errors.New("the database does not accept a write")
			}
			return nil
		}})
	if err != nil {
		t.Fatal(err)
	}
	if err := b.Tick(context.Background()); err == nil || rec.count() != 0 {
		t.Fatalf("sent while unhealthy: %v, %d requests", err, rec.count())
	}
	if st := b.Status(); !strings.Contains(st.LastFailure, "database") || st.LastFailureAt == nil {
		t.Fatalf("status = %+v", st)
	}
	sick = false
	if err := b.Tick(context.Background()); err != nil || rec.count() != 1 {
		t.Fatalf("after recovery: %v, %d requests", err, rec.count())
	}
}

func TestRedirectsAreNotFollowed(t *testing.T) {
	elsewhere := newReceiver(t)
	redirect := httptest.NewServer(http.RedirectHandler(elsewhere.URL+"/stolen", http.StatusFound))
	defer redirect.Close()
	b, err := heartbeat.New(heartbeat.Config{URLSecret: "hb", Secrets: secrets{"hb": redirect.URL + "/TOKEN"}, Clock: clock.NewFake(epoch), Healthy: healthy})
	if err != nil {
		t.Fatal(err)
	}
	if err := b.Tick(context.Background()); err == nil || elsewhere.count() != 0 {
		t.Fatalf("followed a redirect: %v, %d requests", err, elsewhere.count())
	}
}

func TestSecretIsResolvedOnEveryTick(t *testing.T) {
	first, second := newReceiver(t), newReceiver(t)
	s := secrets{"hb": first.URL}
	b, err := heartbeat.New(heartbeat.Config{URLSecret: "hb", Secrets: s, Clock: clock.NewFake(epoch), Healthy: healthy})
	if err != nil {
		t.Fatal(err)
	}
	_ = b.Tick(context.Background())
	s["hb"] = second.URL
	_ = b.Tick(context.Background())
	if first.count() != 1 || second.count() != 1 {
		t.Fatalf("first %d second %d", first.count(), second.count())
	}
	s["hb"] = "ftp://example.com/x"
	if err := b.Tick(context.Background()); err == nil || strings.Contains(err.Error(), "example.com/x") {
		t.Fatalf("error = %v", err)
	}
}

func TestNewFailsFastOnABadConfiguration(t *testing.T) {
	ok := secrets{"hb": "https://hc-ping.example/uuid", "plain": "http://hc.example/x", "loop": "http://127.0.0.1:3001/api/push/x"}
	tests := []struct {
		name string
		cfg  heartbeat.Config
		want string
	}{
		{"missing secret", heartbeat.Config{URLSecret: "nope", Secrets: ok}, "nope"},
		{"remote plain http", heartbeat.Config{URLSecret: "plain", Secrets: ok}, "https"},
		{"bad secret name", heartbeat.Config{URLSecret: "../x", Secrets: ok}, "invalid secret name"},
		{"interval too short", heartbeat.Config{URLSecret: "hb", Secrets: ok, Interval: 30 * time.Second}, "at least"},
		{"no secrets", heartbeat.Config{URLSecret: "hb"}, "required"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			tc.cfg.Healthy = healthy
			if tc.name == "no secrets" {
				tc.cfg.Secrets = nil
			}
			if _, err := heartbeat.New(tc.cfg); err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "hc-ping") {
				t.Fatalf("error = %v, want %q", err, tc.want)
			}
		})
	}
	if _, err := heartbeat.New(heartbeat.Config{URLSecret: "loop", Secrets: ok, Healthy: healthy}); err != nil {
		t.Fatalf("loopback http: %v", err)
	}
}
