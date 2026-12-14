package sysnotify_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/nodes/notify"
	"github.com/ACaccel/lcm/internal/security"
	"github.com/ACaccel/lcm/internal/store"
	"github.com/ACaccel/lcm/internal/store/storetest"
	"github.com/ACaccel/lcm/internal/sysnotify"
)

var epoch = time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)

// recorder is a channel that keeps what it was sent.
type recorder struct {
	mu   sync.Mutex
	fail bool
	got  []security.Incident
}

func (*recorder) Kind() string { return "recorder" }

func (r *recorder) Send(_ context.Context, i security.Incident) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.fail {
		return errors.New("refused")
	}
	r.got = append(r.got, i)
	return nil
}

func (r *recorder) summaries() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, i := range r.got {
		out = append(out, i.SystemCode()+" | "+i.Service+" | "+i.Summary)
	}
	return out
}

type fixture struct {
	t   *testing.T
	db  *store.DB
	clk *clock.Fake
	ch  *recorder
	m   *sysnotify.Manager
	ctx context.Context
}

func newFixture(t *testing.T, mod ...func(*sysnotify.Config)) *fixture {
	t.Helper()
	db := storetest.Open(t)
	clk := clock.NewFake(epoch)
	ch := &recorder{}
	cfg := sysnotify.Config{DB: db, Audit: audit.New(db, audit.WithClock(clk.Now)), Clock: clk, Channels: []security.Channel{ch}, MachineID: "m1"}
	for _, f := range mod {
		f(&cfg)
	}
	m, err := sysnotify.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{t: t, db: db, clk: clk, ch: ch, m: m, ctx: auth.WithActor(context.Background(), auth.CLI)}
}

func (f *fixture) notify(key string) {
	f.t.Helper()
	if err := f.m.Notify(f.ctx, notify.SystemNotice{Key: key, Policy: "web", Title: "web backup", Message: "The backup failed.", Status: "failed"}); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) deliver() {
	f.t.Helper()
	if err := f.m.Deliver(f.ctx); err != nil {
		f.t.Fatalf("deliver: %v", err)
	}
}

func (f *fixture) want(lines ...string) {
	f.t.Helper()
	got := f.ch.summaries()
	if len(got) != len(lines) {
		f.t.Fatalf("sent %d notices, want %d:\n%s", len(got), len(lines), strings.Join(got, "\n"))
	}
	for i, l := range lines {
		if !strings.HasPrefix(got[i], l) {
			f.t.Errorf("notice %d = %q, want prefix %q", i, got[i], l)
		}
	}
}

func TestNothingIsQueuedWithoutAChannel(t *testing.T) {
	f := newFixture(t, func(c *sysnotify.Config) { c.Channels = nil })
	f.notify("k")
	st, err := f.m.Status(f.ctx)
	if err != nil || st.Configured || st.Pending != 0 || len(st.Channels) != 0 {
		t.Fatalf("status = %+v, %v", st, err)
	}
}

func TestDeliveryRetriesWithBackoffAndRepeatsTheKey(t *testing.T) {
	f := newFixture(t)
	f.ch.fail = true
	f.notify("run1/alert")
	f.deliver()
	st, _ := f.m.Status(f.ctx)
	if st.Pending != 1 || st.LastError != "Delivery failed on recorder; retry scheduled" || st.LastSentAt != nil {
		t.Fatalf("status = %+v", st)
	}
	f.ch.fail = false
	// Not due yet: the first retry waits a minute.
	f.deliver()
	f.want()
	f.clk.Advance(2 * time.Minute)
	f.deliver()
	f.want("policy | web")
	st, _ = f.m.Status(f.ctx)
	if st.Pending != 0 || st.LastError != "" || st.LastSentAt == nil || !st.Configured || len(st.Channels) != 1 {
		t.Fatalf("status = %+v", st)
	}
	id := f.ch.got[0].ID
	if !strings.HasPrefix(id, "sys-") || f.ch.got[0].Revision != 1 || !f.ch.got[0].IsSystem() {
		t.Fatalf("incident = %+v", f.ch.got[0])
	}
}

func TestDeliveryExpiresAndTheQueueIsBounded(t *testing.T) {
	f := newFixture(t, func(c *sysnotify.Config) { c.MaxPending = 2; c.DeliveryTTL = time.Hour })
	f.ch.fail = true
	for i := range 4 {
		f.notify(fmt.Sprintf("run/%d", i))
	}
	st, _ := f.m.Status(f.ctx)
	if st.Pending != 2 || st.Dropped != 2 {
		t.Fatalf("status = %+v", st)
	}
	f.clk.Advance(2 * time.Hour)
	f.deliver()
	st, _ = f.m.Status(f.ctx)
	if st.Pending != 0 || st.Expired != 2 {
		t.Fatalf("status = %+v", st)
	}
	// A dropped message is remembered, not sent later.
	f.ch.fail = false
	f.notify("run/3")
	f.deliver()
	f.want()
}

func TestPolicyNoticeIsQueuedOnceByItsKeyAndSanitized(t *testing.T) {
	f := newFixture(t)
	n := notify.SystemNotice{Key: "run1/alert", Policy: "web", Title: "web backup", Message: "Failed:\nsee https://user:token@example.com/x?y=1 now", Status: "failed"} //nolint:gosec // synthetic address that the sanitizer must strip
	for range 2 {
		if err := f.m.Notify(f.ctx, n); err != nil {
			t.Fatal(err)
		}
	}
	f.deliver()
	f.want("policy | web | web backup: Failed: see [address] now")
	if f.ch.got[0].Severity != "warning" {
		t.Errorf("severity = %s", f.ch.got[0].Severity)
	}
	if err := f.m.Notify(f.ctx, notify.SystemNotice{Message: "no key"}); err == nil {
		t.Error("a notice without a key was accepted")
	}
}

func TestEverySentNoticeIsAudited(t *testing.T) {
	f := newFixture(t)
	f.notify("run1/alert")
	f.deliver()
	entries, err := audit.New(f.db).List(f.ctx, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Action != "system.notify" || entries[0].Target != "policy:run1/alert" || entries[0].Outcome != audit.OutcomeOK {
		t.Fatalf("audit = %+v", entries)
	}
}

func TestPruneKeepsPendingAndRecentNotices(t *testing.T) {
	f := newFixture(t)
	f.notify("old")
	f.deliver()
	f.clk.Advance(sysnotify.DefaultRetention + time.Hour)
	f.ch.fail = true
	f.notify("new")
	f.deliver()
	if err := f.m.Prune(f.ctx); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := f.db.Reader().QueryRow(`SELECT COUNT(*) FROM system_notices`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("rows = %d, %v", n, err)
	}
}

func TestProbeNeedsAWritableDatabase(t *testing.T) {
	f := newFixture(t)
	if err := f.m.Probe(f.ctx); err != nil {
		t.Fatal(err)
	}
}
