package sysnotify_test

import (
	"context"
	"database/sql"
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
	f := &fixture{t: t, db: db, clk: clk, ch: ch, m: m, ctx: auth.WithActor(context.Background(), auth.CLI)}
	// The first sweep only starts the cursors at the present.
	f.sweep()
	return f
}

// sweep lets the settling time pass, looks for events and delivers.
func (f *fixture) sweep() {
	f.t.Helper()
	f.clk.Advance(sysnotify.DefaultSettle + time.Second)
	if err := f.m.Sweep(f.ctx); err != nil {
		f.t.Fatalf("sweep: %v", err)
	}
	if err := f.m.Deliver(f.ctx); err != nil {
		f.t.Fatalf("deliver: %v", err)
	}
}

func (f *fixture) exec(q string, args ...any) {
	f.t.Helper()
	err := f.db.Write(f.ctx, func(tx *sql.Tx) error { _, err := tx.ExecContext(f.ctx, q, args...); return err })
	if err != nil {
		f.t.Fatalf("%s: %v", q, err)
	}
}

func (f *fixture) ms(d time.Duration) int64 { return f.clk.Now().Add(d).UnixMilli() }

// addRun stores a finished live run of policy p and the notify steps it ran.
func (f *fixture) addRun(id, status string, notifies ...map[string]any) {
	f.t.Helper()
	f.exec(`INSERT OR IGNORE INTO policy_versions (name, version, document, created_at, created_by_kind, created_by_id, created_by_name) VALUES ('p', 1, '{}', 0, 'system', 'x', 'x')`)
	f.exec(`INSERT INTO runs (id, policy, version, status, trigger_node, event, mode, created_at, finished_at, error) VALUES (?, 'p', 1, ?, 't', '{}', 'live', ?, ?, 'raw output that must not travel')`,
		id, status, f.ms(0), f.ms(0))
	for i, out := range notifies {
		f.exec(`INSERT INTO run_nodes (run_id, node_id, status, output) VALUES (?, ?, 'completed', ?)`, id, fmt.Sprintf("n%d", i), jsonOf(out))
	}
	f.exec(`INSERT INTO run_nodes (run_id, node_id, status, error) VALUES (?, 'broken', 'failed', 'boom')`, id)
}

func jsonOf(m map[string]any) string {
	parts := make([]string, 0, len(m))
	for k, v := range m {
		parts = append(parts, fmt.Sprintf("%q:%v", k, func() string {
			if s, ok := v.(string); ok {
				return fmt.Sprintf("%q", s)
			}
			return fmt.Sprint(v)
		}()))
	}
	return "{" + strings.Join(parts, ",") + "}"
}

func (f *fixture) addResource(name, typ string) {
	f.t.Helper()
	f.exec(`INSERT INTO resources (id, name, type, adapter, phase, version, created_at, updated_at) VALUES (?, ?, ?, 'x', 'managed', 1, 0, 0)`, "id-"+name, name, typ)
}

func (f *fixture) setHealth(name, health string, since time.Time) {
	f.t.Helper()
	f.exec(`INSERT INTO monitor_resources (resource, health, since_ms, labels, updated_at) VALUES (?, ?, ?, '{}', 0)
		ON CONFLICT (resource) DO UPDATE SET health = excluded.health, since_ms = excluded.since_ms`, name, health, since.UnixMilli())
}

func (f *fixture) addBackup(resource, kind, outcome, runID string) int64 {
	f.t.Helper()
	var id int64
	err := f.db.Write(f.ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(f.ctx, `INSERT INTO backups (resource, kind, backup_id, started_at, finished_at, outcome, actor_kind, actor_id, actor_name, run_id)
			VALUES (?, ?, '', ?, ?, ?, 'user', 'u', 'u', ?)`, resource, kind, f.ms(0), f.ms(0), outcome, runID)
		if err != nil {
			return err
		}
		id, err = res.LastInsertId()
		return err
	})
	if err != nil {
		f.t.Fatal(err)
	}
	return id
}

func (f *fixture) addDeployment(service, action, outcome, runID string) {
	f.t.Helper()
	f.exec(`INSERT INTO deployments (resource, action, started_at, finished_at, outcome, actor_kind, actor_id, actor_name, run_id)
		VALUES (?, ?, ?, ?, ?, 'user', 'u', 'u', ?)`, service, action, f.ms(0), f.ms(0), outcome, runID)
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

func TestFailedRunWithoutANotifyStepIsAnnouncedOnce(t *testing.T) {
	f := newFixture(t)
	f.addRun("run-1", "failed")
	f.sweep()
	f.want("run.failed | p | Run run-1 of policy p failed at node broken.")
	// The raw error of the run never travels.
	if got := f.ch.summaries(); strings.Contains(got[0], "raw output") || strings.Contains(got[0], "boom") {
		t.Fatalf("summary leaks the run error: %s", got[0])
	}
	f.sweep()
	f.sweep()
	f.want("run.failed | p")
}

func TestRunThatAlreadyNotifiedIsNotAnnouncedAgain(t *testing.T) {
	f := newFixture(t)
	f.addRun("sent", "failed", map[string]any{"sent": true, "target": "discord"})
	f.addRun("not-sent", "failed", map[string]any{"sent": false, "target": "discord", "skipped": "no destination configured"})
	f.addRun("system", "failed", map[string]any{"sent": true, "target": "system"})
	f.sweep()
	f.want("run.failed | p | Run not-sent")
}

func TestInterruptedRunIsAnnouncedAndDryRunsAreNot(t *testing.T) {
	f := newFixture(t)
	f.addRun("run-i", "interrupted")
	f.exec(`INSERT INTO runs (id, policy, version, status, trigger_node, event, mode, created_at, finished_at) VALUES ('dry-1', 'p', 1, 'failed', 't', '{}', 'dry', ?, ?)`, f.ms(0), f.ms(0))
	f.sweep()
	f.want("run.interrupted | p | Run run-i of policy p was interrupted by a restart.")
}

func TestHistoryBeforeTheFirstSweepIsNotAnnounced(t *testing.T) {
	db := storetest.Open(t)
	clk := clock.NewFake(epoch)
	ch := &recorder{}
	m, err := sysnotify.New(sysnotify.Config{DB: db, Audit: audit.New(db, audit.WithClock(clk.Now)), Clock: clk, Channels: []security.Channel{ch}})
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, db: db, clk: clk, ch: ch, m: m, ctx: auth.WithActor(context.Background(), auth.CLI)}
	f.addRun("old", "failed")
	f.sweep()
	f.want()
	f.clk.Advance(time.Second)
	f.addRun("new", "failed")
	f.sweep()
	f.want("run.failed | p | Run new")
}

func TestKindsSwitchIndependently(t *testing.T) {
	f := newFixture(t)
	if _, err := f.m.UpdateSettings(f.ctx, 0, sysnotify.SettingsUpdate{Kinds: map[sysnotify.Kind]bool{sysnotify.KindRun: false}, Reason: "noisy"}); err != nil {
		t.Fatal(err)
	}
	f.addRun("quiet", "failed")
	f.addBackup("lcm", "self", "failed", "")
	f.sweep()
	// The run notice is off; the settings notice and the backup notice are not.
	got := strings.Join(f.ch.summaries(), "\n")
	if strings.Contains(got, "run.failed") || !strings.Contains(got, "backup.failed") {
		t.Fatalf("sent:\n%s", got)
	}
}

func TestHealthDownAndRecoveryAreAnnouncedOncePerEpisode(t *testing.T) {
	f := newFixture(t)
	f.addResource("api", "service")
	f.exec(`INSERT INTO monitor_checks (check_id, resource, name, type, critical, interval_ms, status, since_ms) VALUES ('api/http', 'api', 'http', 'http', 1, 1000, 'down', 0)`)
	f.setHealth("api", "down", f.clk.Now())
	f.sweep()
	f.sweep()
	f.want("health.down | api | The service api is down. Failing checks: http.")
	f.clk.Advance(time.Minute)
	f.setHealth("api", "healthy", f.clk.Now())
	f.sweep()
	f.sweep()
	f.want("health.down | api", "health.up | api | The service api is no longer down; it is now healthy.")
	// A new episode is a new event.
	f.clk.Advance(time.Minute)
	f.setHealth("api", "down", f.clk.Now())
	f.sweep()
	f.want("health.down | api", "health.up | api", "health.down | api")
}

func TestHealthOfUnrelatedResourcesIsNotAnnounced(t *testing.T) {
	f := newFixture(t)
	f.addResource("edge", "router")
	f.setHealth("edge", "down", f.clk.Now())
	f.setHealth("ghost", "down", f.clk.Now())
	f.sweep()
	f.want()
}

func TestRecoveryOfAnUnannouncedOutageIsNotAnnounced(t *testing.T) {
	f := newFixture(t)
	f.addResource("api", "service")
	if _, err := f.m.UpdateSettings(f.ctx, 0, sysnotify.SettingsUpdate{Kinds: map[sysnotify.Kind]bool{sysnotify.KindHealth: false}, Reason: "planned"}); err != nil {
		t.Fatal(err)
	}
	f.ch.mu.Lock()
	f.ch.got = nil
	f.ch.mu.Unlock()
	f.setHealth("api", "down", f.clk.Now())
	f.sweep()
	if _, err := f.m.UpdateSettings(f.ctx, 1, sysnotify.SettingsUpdate{Kinds: map[sysnotify.Kind]bool{sysnotify.KindHealth: true}, Reason: "back"}); err != nil {
		t.Fatal(err)
	}
	f.clk.Advance(time.Minute)
	f.setHealth("api", "healthy", f.clk.Now())
	f.sweep()
	f.want()
}

func TestBackupFailuresStreakAndRunOwnership(t *testing.T) {
	f := newFixture(t)
	f.addBackup("db", "backup", "failed", "")
	f.clk.Advance(time.Second)
	f.addBackup("db", "backup", "failed", "")
	f.clk.Advance(time.Second)
	f.addBackup("db", "backup", "failed", "run-9")
	f.clk.Advance(time.Second)
	f.addBackup("lcm", "self", "failed", "")
	f.sweep()
	// One message per streak; the run's own backup belongs to the run.
	f.want("backup.failed | db | Backup of db failed.", "backup.failed | lcm | Backup of LCM's own database failed.")
	f.clk.Advance(time.Second)
	f.addBackup("db", "backup", "succeeded", "")
	f.clk.Advance(time.Second)
	f.addBackup("db", "backup", "interrupted", "")
	f.sweep()
	f.want("backup.failed | db", "backup.failed | lcm", "backup.failed | db | Backup of db was interrupted.")
}

func TestSelfDeployFailureAndTheRunThatCoversIt(t *testing.T) {
	f := newFixture(t)
	f.addDeployment("lcm", "deploy", "failed", "")
	f.addDeployment("other", "deploy", "failed", "")
	f.addRun("run-a", "succeeded", map[string]any{"sent": true, "target": "konata"})
	f.addDeployment("lcm", "deploy", "failed", "run-a")
	f.addRun("run-b", "failed")
	f.addDeployment("lcm", "deploy", "failed", "run-b")
	f.addRun("run-c", "succeeded")
	f.addDeployment("lcm", "rollback", "succeeded", "run-c")
	f.sweep()
	// The failed run has its own notice, so its deployment adds none.
	f.want("run.failed | p | Run run-b", "deploy.failed | lcm | Deployment of lcm failed.", "deploy.reverted | lcm | Deployment of lcm was rolled back to its previous version.")
}

func TestDeploymentWaitsForItsRunToEnd(t *testing.T) {
	f := newFixture(t)
	f.exec(`INSERT OR IGNORE INTO policy_versions (name, version, document, created_at, created_by_kind, created_by_id, created_by_name) VALUES ('p', 1, '{}', 0, 'system', 'x', 'x')`)
	f.exec(`INSERT INTO runs (id, policy, version, status, trigger_node, event, mode, created_at) VALUES ('live', 'p', 1, 'running', 't', '{}', 'live', ?)`, f.ms(0))
	f.addDeployment("lcm", "deploy", "failed", "live")
	f.sweep()
	f.want()
	// The run reports it with its own notify step.
	f.exec(`UPDATE runs SET status = 'succeeded', finished_at = ? WHERE id = 'live'`, f.ms(0))
	f.exec(`INSERT INTO run_nodes (run_id, node_id, status, output) VALUES ('live', 'say', 'completed', '{"sent":true,"target":"system"}')`)
	f.sweep()
	f.want()
	// A run that never ends does not hide the failure for ever.
	f.addDeployment("lcm", "deploy", "failed", "live2")
	f.exec(`INSERT INTO runs (id, policy, version, status, trigger_node, event, mode, created_at) VALUES ('live2', 'p', 1, 'suspended', 't', '{}', 'live', ?)`, f.ms(0))
	f.sweep()
	f.want()
	f.clk.Advance(sysnotify.DefaultRunWait)
	f.sweep()
	f.want("deploy.failed | lcm")
}

func TestNothingIsQueuedWithoutAChannel(t *testing.T) {
	f := newFixture(t, func(c *sysnotify.Config) { c.Channels = nil })
	f.addRun("run-1", "failed")
	f.sweep()
	st, err := f.m.Status(f.ctx)
	if err != nil || st.Configured || st.Pending != 0 {
		t.Fatalf("status = %+v, %v", st, err)
	}
	if err := f.m.Notify(f.ctx, notify.SystemNotice{Key: "k", Message: "x"}); err != nil {
		t.Fatal(err)
	}
	if st, _ = f.m.Status(f.ctx); st.Pending != 0 {
		t.Fatalf("pending = %d", st.Pending)
	}
}

func TestDeliveryRetriesWithBackoffAndRepeatsTheKey(t *testing.T) {
	f := newFixture(t)
	f.ch.fail = true
	f.addRun("run-1", "failed")
	f.sweep()
	st, _ := f.m.Status(f.ctx)
	if st.Pending != 1 || st.LastError != "Delivery failed on recorder; retry scheduled" {
		t.Fatalf("status = %+v", st)
	}
	f.ch.fail = false
	// Not due yet: the first retry waits a minute.
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	f.want()
	f.clk.Advance(2 * time.Minute)
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	f.want("run.failed | p")
	st, _ = f.m.Status(f.ctx)
	if st.Pending != 0 || st.LastError != "" || st.Kinds[0].LastSentAt == nil {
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
		f.addRun(fmt.Sprintf("run-%d", i), "failed")
	}
	f.sweep()
	st, _ := f.m.Status(f.ctx)
	if st.Pending != 2 || st.Dropped != 2 {
		t.Fatalf("status = %+v", st)
	}
	f.clk.Advance(2 * time.Hour)
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	st, _ = f.m.Status(f.ctx)
	if st.Pending != 0 || st.Expired != 2 {
		t.Fatalf("status = %+v", st)
	}
	// A dropped event is remembered, not announced later.
	f.ch.fail = false
	f.sweep()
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
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	f.want("policy | web | web backup: Failed: see [address] now")
	if f.ch.got[0].Severity != "warning" {
		t.Errorf("severity = %s", f.ch.got[0].Severity)
	}
}

func TestSettingsNeedAReasonAndTheCurrentVersion(t *testing.T) {
	f := newFixture(t)
	off := map[sysnotify.Kind]bool{sysnotify.KindBackup: false}
	for _, u := range []sysnotify.SettingsUpdate{
		{Kinds: off},
		{Kinds: off, Reason: "  "},
		{Kinds: map[sysnotify.Kind]bool{"nope": false}, Reason: "x"},
		{Reason: "x"},
	} {
		if _, err := f.m.UpdateSettings(f.ctx, 0, u); err == nil {
			t.Errorf("accepted %+v", u)
		}
	}
	if _, err := f.m.UpdateSettings(context.Background(), 0, sysnotify.SettingsUpdate{Kinds: off, Reason: "x"}); err == nil {
		t.Error("accepted a call without an actor")
	}
	s, err := f.m.UpdateSettings(f.ctx, 0, sysnotify.SettingsUpdate{Kinds: off, Reason: "restore drill"})
	if err != nil || s.Version != 1 || s.Kinds[sysnotify.KindBackup] || !s.Kinds[sysnotify.KindRun] {
		t.Fatalf("settings = %+v, %v", s, err)
	}
	if _, err := f.m.UpdateSettings(f.ctx, 0, sysnotify.SettingsUpdate{Kinds: off, Reason: "again"}); !errors.Is(err, sysnotify.ErrVersionConflict) {
		t.Fatalf("stale version: %v", err)
	}
	// Turning a kind off is announced to the channels, and audited.
	f.want("settings |  | System notifications for backup were turned off by")
	entries, err := audit.New(f.db).List(f.ctx, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	var seen []string
	for _, e := range entries {
		seen = append(seen, e.Action)
	}
	if got := strings.Join(seen, ","); !strings.Contains(got, "system.settings.notice") || !strings.Contains(got, "system.settings") {
		t.Errorf("audit actions = %s", got)
	}
	// Turning it back on is not announced.
	if _, err := f.m.UpdateSettings(f.ctx, 1, sysnotify.SettingsUpdate{Kinds: map[sysnotify.Kind]bool{sysnotify.KindBackup: true}, Reason: "done"}); err != nil {
		t.Fatal(err)
	}
	f.want("settings")
}

func TestEverySentNoticeIsAudited(t *testing.T) {
	f := newFixture(t)
	f.addRun("run-1", "failed")
	f.sweep()
	entries, err := audit.New(f.db).List(f.ctx, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Action != "system.notify" || entries[0].Target != "run:run-1" || entries[0].Outcome != audit.OutcomeOK {
		t.Fatalf("audit = %+v", entries)
	}
}

func TestPruneKeepsPendingAndRecentNotices(t *testing.T) {
	f := newFixture(t)
	f.addRun("run-1", "failed")
	f.sweep()
	f.clk.Advance(sysnotify.DefaultRetention + time.Hour)
	f.addRun("run-2", "failed")
	f.ch.fail = true
	f.sweep()
	if err := f.m.Prune(f.ctx); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := f.db.Reader().QueryRow(`SELECT COUNT(*) FROM system_notices`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("rows = %d, %v", n, err)
	}
}
