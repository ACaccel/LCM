package agent

import (
	"context"
	"encoding/json"
	"errors"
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

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/model"
)

var testCredential = enroll.CredentialPrefix + strings.Repeat("A", 43)

var epoch = time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)

// fakeLCM answers the agent's requests in process, without a socket.
type fakeLCM struct {
	mu      sync.Mutex
	down    bool
	answer  func(ReportRequest) (int, any)
	reports []ReportRequest
	auth    []string
	paths   []string
}

func (f *fakeLCM) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.down {
		return nil, errors.New("connection refused")
	}
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	f.paths = append(f.paths, r.URL.Path)
	w := httptest.NewRecorder()
	body, _ := io.ReadAll(r.Body)
	if r.URL.Path != "/api/v1/agent/report" {
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write(body)
		return w.Result(), nil
	}
	var req ReportRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return nil, err
	}
	f.reports = append(f.reports, req)
	status, v := f.answer(req)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
	return w.Result(), nil
}

func (f *fakeLCM) set(down bool, answer func(ReportRequest) (int, any)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.down = down
	if answer != nil {
		f.answer = answer
	}
}

func (f *fakeLCM) sent() []ReportRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]ReportRequest(nil), f.reports...)
}

func agentConfig(version int) machine.AgentConfig {
	return machine.AgentConfig{DocumentVersion: version, Config: model.MachineConfig{Interval: model.Duration(30 * time.Second), Filesystems: []string{"/"}, Journal: true}}
}

func versionConflict(version int) (int, any) {
	cfg := agentConfig(version)
	return http.StatusConflict, map[string]any{"error": map[string]any{"code": "version_conflict", "message": "changed", "details": map[string]any{"documentVersion": cfg.DocumentVersion, "config": cfg.Config}}}
}

func apiError(status int, code string) (int, any) {
	return status, map[string]any{"error": map[string]any{"code": code, "message": code, "details": map[string]any{}}}
}

// lcmAt answers every report like LCM with document version v.
func lcmAt(v int) func(ReportRequest) (int, any) {
	return func(r ReportRequest) (int, any) {
		if r.Report.DocumentVersion != v {
			return versionConflict(v)
		}
		return http.StatusOK, agentConfig(v)
	}
}

// fakeObserver returns a fixed snapshot and journal batches whose cursor
// counts the reads; it records the cursors it was asked to read after.
type fakeObserver struct {
	mu      sync.Mutex
	reads   int
	cursors []string
}

func (o *fakeObserver) Observe(context.Context, model.MachineConfig) (machine.Snapshot, error) {
	return machine.Snapshot{BootID: "b00f", OS: "debian 13", CPUTotal: 10, CPUIdle: 5, DeviceHash: strings.Repeat("c", 64)}, nil
}

func (o *fakeObserver) ReadJournal(_ context.Context, _ model.MachineConfig, cursor string, _ time.Time) (machine.JournalBatch, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.reads++
	o.cursors = append(o.cursors, cursor)
	next := fmt.Sprintf("c%d", o.reads)
	return machine.JournalBatch{Cursor: next, Coverage: machine.Coverage{State: "available"},
		Events: []machine.Event{{Key: next, Kind: "machine.journal.unit", Severity: "info", OccurredAt: epoch}}}, nil
}

type testAgent struct {
	*Agent
	lcm *fakeLCM
	obs *fakeObserver
	clk *clock.Fake
	dir string
}

func newTestAgent(t *testing.T, answer func(ReportRequest) (int, any)) *testAgent {
	t.Helper()
	ta := &testAgent{lcm: &fakeLCM{answer: answer}, obs: &fakeObserver{}, clk: clock.NewFake(epoch), dir: t.TempDir()}
	ta.reopen(t)
	return ta
}

func (ta *testAgent) reopen(t *testing.T) {
	t.Helper()
	a, err := New(Options{
		Config:     Config{Server: "https://lcm.tail1234.ts.net:9443", MachineID: "m-1", Machine: "edge", Grants: []string{"monitor"}},
		Credential: testCredential, StateDir: ta.dir, Observer: ta.obs, Clock: ta.clk,
		HTTP: &http.Client{Transport: ta.lcm}, Version: "1.2.3", Commit: "abc123", Platform: "linux-amd64",
	})
	if err != nil {
		t.Fatal(err)
	}
	ta.Agent = a
}

// stepAt advances the fake clock by d and runs one step.
func (ta *testAgent) stepAt(d time.Duration) time.Duration {
	ta.clk.Advance(d)
	return ta.Step(context.Background())
}

func TestAgentAsksForItsConfigurationThenReports(t *testing.T) {
	ta := newTestAgent(t, lcmAt(4))
	wait := ta.stepAt(0)
	sent := ta.lcm.sent()
	if len(sent) != 2 || sent[0].Report.DocumentVersion != 0 || sent[1].Report.DocumentVersion != 4 {
		t.Fatalf("reports = %+v", sent)
	}
	r := sent[1]
	if r.Agent.Version != "1.2.3" || r.Agent.Platform != "linux-amd64" || strings.Join(r.Agent.Grants, ",") != "monitor" ||
		r.Report.DeviceHash != strings.Repeat("c", 64) || !r.Report.Snapshot.ObservedAt.Equal(epoch) || len(r.Report.Journal.Events) != 1 {
		t.Fatalf("report = %+v", r)
	}
	if wait != 30*time.Second {
		t.Fatalf("wait = %s, want the interval", wait)
	}
	if auth := ta.lcm.auth[0]; auth != "Bearer "+testCredential {
		t.Fatalf("authorization = %q", auth)
	}
	st, err := ReadStatus(ta.dir)
	if err != nil || st.DocumentVersion != 4 || !st.LastReportAt.Equal(epoch) || st.Buffered != 0 || st.LastError != "" {
		t.Fatalf("status = %+v, %v", st, err)
	}

	// A restarted agent starts from its cache: no question, and the
	// journal continues after the accepted cursor.
	ta.reopen(t)
	ta.stepAt(time.Second)
	sent = ta.lcm.sent()
	if len(sent) != 3 || sent[2].Report.DocumentVersion != 4 {
		t.Fatalf("after restart = %+v", sent[2:])
	}
	if got := strings.Join(ta.obs.cursors, ","); got != ",c1" {
		t.Fatalf("journal read after %q", got)
	}
}

func TestAgentBacksOffAndBuffersWhileLCMIsDown(t *testing.T) {
	ta := newTestAgent(t, lcmAt(1))
	ta.stepAt(0)
	ta.lcm.set(true, nil)

	// Delivery backs off 5 s, 10 s, 20 s ... up to 5 min while
	// observation goes on at its interval.
	var waits []time.Duration
	var attempts []time.Time
	for range 400 {
		ta.stepAt(30 * time.Second)
		if st, _ := ReadStatus(ta.dir); !st.NextAttemptAt.IsZero() && (len(attempts) == 0 || !st.NextAttemptAt.Equal(attempts[len(attempts)-1])) {
			attempts = append(attempts, st.NextAttemptAt)
			waits = append(waits, st.NextAttemptAt.Sub(st.LastAttemptAt))
		}
	}
	want := []time.Duration{5 * time.Second, 10 * time.Second, 20 * time.Second, 40 * time.Second, 80 * time.Second, 160 * time.Second, 5 * time.Minute, 5 * time.Minute}
	for i, w := range want {
		if waits[i] != w {
			t.Fatalf("backoff = %v, want it to start %v", waits[:len(want)], want)
		}
	}
	st, _ := ReadStatus(ta.dir)
	if st.Buffered != MaxBuffered || st.Dropped != 400-MaxBuffered || st.LastError == "" {
		t.Fatalf("status while down = %+v", st)
	}

	// Back up: the step observes once more, then everything buffered goes
	// out oldest first, the first one carrying the loss.
	ta.lcm.set(false, nil)
	before := len(ta.lcm.sent())
	ta.stepAt(5 * time.Minute)
	sent := ta.lcm.sent()[before:]
	const lost = 401 - MaxBuffered
	if len(sent) != MaxBuffered || sent[0].Report.Lost != lost || sent[1].Report.Lost != 0 || sent[0].Agent.Dropped != lost {
		t.Fatalf("delivered %d, first lost %d", len(sent), sent[0].Report.Lost)
	}
	for i := 1; i < len(sent); i++ {
		if !sent[i].Report.Snapshot.ObservedAt.After(sent[i-1].Report.Snapshot.ObservedAt) {
			t.Fatal("reports not delivered oldest first")
		}
	}
	if st, _ := ReadStatus(ta.dir); st.Buffered != 0 || st.LastError != "" || !st.NextAttemptAt.IsZero() {
		t.Fatalf("status after recovery = %+v", st)
	}
}

func TestAgentAdoptsANewDocumentAndDropsOldReports(t *testing.T) {
	ta := newTestAgent(t, lcmAt(1))
	ta.stepAt(0)
	ta.lcm.set(true, nil)
	ta.stepAt(30 * time.Second)
	ta.stepAt(30 * time.Second)
	ta.lcm.set(false, lcmAt(2))
	if wait := ta.stepAt(5 * time.Minute); wait != 0 {
		t.Fatalf("wait after adopting = %s, want an observation at once", wait)
	}
	ta.stepAt(0)
	sent := ta.lcm.sent()
	last := sent[len(sent)-1]
	if last.Report.DocumentVersion != 2 {
		t.Fatalf("last report version = %d, want the adopted 2", last.Report.DocumentVersion)
	}
	if st, _ := ReadStatus(ta.dir); st.DocumentVersion != 2 || st.Buffered != 0 {
		t.Fatalf("status = %+v", st)
	}
	// Journal events of the dropped reports are read again from the last
	// accepted cursor.
	if got := ta.obs.cursors[len(ta.obs.cursors)-1]; got != "c1" {
		t.Fatalf("journal read after %q, want the accepted c1", got)
	}
}

func TestAgentDropsRefusedReportsAndKeepsGoing(t *testing.T) {
	calls := 0
	ta := newTestAgent(t, nil)
	ta.lcm.set(false, func(r ReportRequest) (int, any) {
		if r.Report.DocumentVersion != 1 {
			return versionConflict(1)
		}
		calls++
		if calls == 1 {
			return apiError(http.StatusConflict, "conflict")
		}
		return http.StatusOK, agentConfig(1)
	})
	ta.stepAt(0)
	if st, _ := ReadStatus(ta.dir); st.Buffered != 0 || st.LastError != "" {
		t.Fatalf("a stale report must be dropped without backing off: %+v", st)
	}
	ta.stepAt(30 * time.Second)
	if got := strings.Join(ta.obs.cursors, "|"); got != "|" {
		t.Fatalf("journal reads after %q: the dropped batch must be read again", got)
	}
	if st, _ := ReadStatus(ta.dir); !st.LastReportAt.Equal(ta.clk.Now()) {
		t.Fatalf("status = %+v", st)
	}
}

func TestAgentWaitsLongWhenItsCredentialIsRefused(t *testing.T) {
	ta := newTestAgent(t, lcmAt(1))
	ta.stepAt(0)
	ta.lcm.set(false, func(ReportRequest) (int, any) { return apiError(http.StatusUnauthorized, "unauthenticated") })
	ta.stepAt(30 * time.Second)
	st, _ := ReadStatus(ta.dir)
	if !st.Rejected || st.NextAttemptAt.Sub(st.LastAttemptAt) != 5*time.Minute || st.Buffered != 1 {
		t.Fatalf("status = %+v", st)
	}
	// Observation continues; delivery waits for the full backoff.
	n := len(ta.lcm.sent())
	ta.stepAt(30 * time.Second)
	if len(ta.lcm.sent()) != n {
		t.Fatal("delivered during the backoff")
	}
}

func TestAgentWithoutLCMNeverObservesWithoutAConfiguration(t *testing.T) {
	ta := newTestAgent(t, lcmAt(1))
	ta.lcm.set(true, nil)
	if wait := ta.stepAt(0); wait != 5*time.Second {
		t.Fatalf("wait = %s", wait)
	}
	if ta.obs.reads != 0 {
		t.Fatal("observed without a configuration")
	}
	if _, err := os.Stat(filepath.Join(ta.dir, configFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("cached a configuration it never got")
	}
}

func TestAgentRunStopsWithItsContext(t *testing.T) {
	ta := newTestAgent(t, lcmAt(1))
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error)
	go func() { done <- ta.Run(ctx) }()
	if err := ta.clk.WaitForTimers(ctx, 1); err != nil {
		t.Fatal(err)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if len(ta.lcm.sent()) != 2 {
		t.Fatalf("sent %d", len(ta.lcm.sent()))
	}
}

func TestNewRefusesBadInput(t *testing.T) {
	base := Options{Config: Config{Server: "https://lcm.example", MachineID: "m", Grants: []string{}}, Credential: testCredential,
		StateDir: t.TempDir(), Observer: &fakeObserver{}, Clock: clock.NewFake(epoch), Version: "1", Platform: "linux-amd64"}
	for name, mod := range map[string]func(*Options){
		"credential": func(o *Options) { o.Credential = "lcm_AAAA" },
		"server":     func(o *Options) { o.Config.Server = "http://lcm.example" },
		"platform":   func(o *Options) { o.Platform = "darwin" },
		"observer":   func(o *Options) { o.Observer = nil },
	} {
		o := base
		mod(&o)
		if _, err := New(o); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := New(base); err != nil {
		t.Fatal(err)
	}
}

func TestAgentReportsWhileTheRelayIsUnavailable(t *testing.T) {
	ta := newTestAgent(t, lcmAt(4))
	ta.SetRelay(errors.New("systemd passed no relay socket"))
	ta.stepAt(0)
	st, _ := ReadStatus(ta.dir)
	if st.Relay != RelayUnavailable || !strings.Contains(st.RelayError, "no relay socket") || !st.LastReportAt.Equal(epoch) {
		t.Fatalf("status = %+v", st)
	}
	ta.SetRelay(nil)
	ta.stepAt(30 * time.Second)
	if st, _ := ReadStatus(ta.dir); st.Relay != RelayListening || st.RelayError != "" {
		t.Fatalf("status = %+v", st)
	}
}
