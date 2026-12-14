package security

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

// addMachines registers remote machines for the security tests.
func (f *fixture) addMachines(t *testing.T, ids ...string) {
	t.Helper()
	if err := f.cfg.DB.Write(f.ctx, func(tx *sql.Tx) error {
		for _, id := range ids {
			if _, err := tx.ExecContext(f.ctx, `INSERT INTO resources(id,name,type,adapter,phase,version,created_at,updated_at) VALUES(?,?,'machine','agent','managed',1,0,0)`, id, "name-"+id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) count(t *testing.T, query string, args ...any) int {
	t.Helper()
	var n int
	if err := f.cfg.DB.Reader().QueryRowContext(f.ctx, query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func firing(f *fixture, machine string, i int) Event {
	return Event{EventID: fmt.Sprintf("%s-event-%d", machine, i), MachineID: machine, Source: "auditd", Fingerprint: fmt.Sprintf("change:%s-%d", machine, i),
		Status: "firing", Severity: "warning", Summary: "Synthetic change", ObservedAt: f.clk.Now()}
}

// Review finding 1: a remote machine posting distinct conditions used up the
// capacity every machine shared, so the local collector's critical event was
// refused.
func TestRemoteMachinesCannotFillTheSharedConditionCapacity(t *testing.T) {
	f := setup(t, func(c *Config) { c.MaxIncidents = 20 })
	f.addMachines(t, "machine-b", "machine-c", "machine-d", "machine-e", "machine-f")
	accepted := map[string]int{}
	for _, id := range []string{"machine-b", "machine-c", "machine-d", "machine-e", "machine-f"} {
		for i := range 30 {
			_, err := f.m.IngestFor(f.ctx, id, firing(f, id, i))
			if err == nil {
				accepted[id]++
			} else if !errors.Is(err, ErrCapacity) {
				t.Fatal(err)
			}
		}
	}
	total := 0
	for id, n := range accepted {
		if n > 4 {
			t.Fatalf("%s holds %d conditions, more than a fifth of the store", id, n)
		}
		total += n
	}
	if total > 15 {
		t.Fatalf("remote machines hold %d of 20 conditions, the local reserve is gone", total)
	}
	for i := range 5 {
		if _, err := f.m.Ingest(f.ctx, firing(f, "machine-a", i)); err != nil {
			t.Fatalf("local event %d refused after remote machines filled their share: %v", i, err)
		}
	}
	if _, err := f.m.IngestFor(f.ctx, "machine-b", firing(f, "machine-b", 100)); !errors.Is(err, ErrCapacity) {
		t.Fatalf("a machine over its share must stay refused: %v", err)
	}
}

// A machine that used up its share frees it again by resolving conditions.
func TestRemoteMachineShareIsFreedByResolvedConditions(t *testing.T) {
	f := setup(t, func(c *Config) { c.MaxIncidents = 20 })
	f.addMachines(t, "machine-b")
	for i := range 4 {
		if _, err := f.m.IngestFor(f.ctx, "machine-b", firing(f, "machine-b", i)); err != nil {
			t.Fatal(err)
		}
	}
	f.clk.Advance(time.Minute)
	e := firing(f, "machine-b", 0)
	e.EventID, e.Status, e.Severity = "recover-0", "resolved", "info"
	if _, err := f.m.IngestFor(f.ctx, "machine-b", e); err != nil {
		t.Fatal(err)
	}
	if _, err := f.m.IngestFor(f.ctx, "machine-b", firing(f, "machine-b", 50)); err != nil {
		t.Fatalf("a resolved condition must make room: %v", err)
	}
}

// Review finding 1: event and traffic rows of a flooding machine pushed
// every other machine's rows out of the rings.
func TestRemoteMachinesCannotEvictOthersEventsAndTraffic(t *testing.T) {
	f := setup(t, func(c *Config) { c.MaxEvents = 40; c.MaxTraffic = 40; c.MaxIncidents = 1000 })
	f.addMachines(t, "machine-b")
	for i := range 5 {
		if _, err := f.m.Ingest(f.ctx, firing(f, "machine-a", i)); err != nil {
			t.Fatal(err)
		}
		f.ingestTraffic(t, "machine-a", i)
	}
	for i := range 200 {
		e := firing(f, "machine-b", i)
		e.Fingerprint = "change:same"
		if _, err := f.m.IngestFor(f.ctx, "machine-b", e); err != nil {
			t.Fatal(err)
		}
		f.ingestTraffic(t, "machine-b", i)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM security_events WHERE machine_id='machine-a'`); n != 5 {
		t.Fatalf("local events left: %d", n)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM security_traffic WHERE machine_id='machine-a'`); n != 5 {
		t.Fatalf("local traffic rows left: %d", n)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM security_events WHERE machine_id='machine-b'`); n != 8 {
		t.Fatalf("remote events kept: %d, want a fifth of 40", n)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM security_traffic WHERE machine_id='machine-b'`); n != 8 {
		t.Fatalf("remote traffic rows kept: %d, want a fifth of 40", n)
	}
}

func (f *fixture) ingestTraffic(t *testing.T, machine string, i int) {
	t.Helper()
	end := f.clk.Now().Add(-time.Duration(i) * time.Minute)
	v := Traffic{MachineID: machine, Category: "api", WindowStart: end.Add(-time.Minute), WindowEnd: end, Requests: 1}
	var err error
	if machine == "machine-a" {
		_, err = f.m.IngestTraffic(f.ctx, v)
	} else {
		_, err = f.m.IngestTrafficFor(f.ctx, machine, v)
	}
	if err != nil {
		t.Fatal(err)
	}
}

// Review finding 1: queued notifications were one shared pool.
func TestRemoteMachinesCannotFillTheNotificationQueue(t *testing.T) {
	f := setup(t, func(c *Config) {
		c.MaxPending = 20
		c.Channels = []Channel{testChannel(func(context.Context, Incident) error { return nil })}
	})
	f.addMachines(t, "machine-b")
	for i := range 30 {
		if _, err := f.m.IngestFor(f.ctx, "machine-b", firing(f, "machine-b", i)); err != nil {
			t.Fatal(err)
		}
	}
	if n := f.count(t, `SELECT COUNT(*) FROM security_outbox o JOIN security_incidents i ON i.id=o.incident_id WHERE i.machine_id='machine-b'`); n != 4 {
		t.Fatalf("queued notifications of the remote machine: %d, want a fifth of 20", n)
	}
	r, err := f.m.Ingest(f.ctx, firing(f, "machine-a", 1))
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range f.incidents(t) {
		if i.ID == r.IncidentID && i.Delivery != "pending" {
			t.Fatalf("local notification not queued: %s", i.Delivery)
		}
	}
}

// Review finding 7: event identifiers were unique across machines, so a
// machine that predicted another's identifier made the victim's event a
// conflict.
func TestEventIdentifiersAreUniquePerMachine(t *testing.T) {
	f := setup(t)
	f.addMachines(t, "machine-b")
	b := firing(f, "machine-b", 1)
	b.EventID = "shared-id"
	if _, err := f.m.IngestFor(f.ctx, "machine-b", b); err != nil {
		t.Fatal(err)
	}
	a := firing(f, "machine-a", 1)
	a.EventID = "shared-id"
	r, err := f.m.Ingest(f.ctx, a)
	if err != nil || r.Duplicate || r.IncidentID == "" {
		t.Fatalf("the local event must not collide with another machine's identifier: %+v %v", r, err)
	}
	if again, err := f.m.Ingest(f.ctx, a); err != nil || !again.Duplicate {
		t.Fatalf("a retry of the local event: %+v %v", again, err)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM security_events WHERE event_id='shared-id'`); n != 2 {
		t.Fatalf("stored events: %d", n)
	}
}

// Review finding 3: every request of a credential wrote an audit entry that
// is kept for good: duplicates and refused attempts included.
func TestRoutineAuditIsCoalescedForRemoteMachines(t *testing.T) {
	f := setup(t)
	f.addMachines(t, "machine-b")
	e := firing(f, "machine-b", 1)
	if _, err := f.m.IngestFor(f.ctx, "machine-b", e); err != nil {
		t.Fatal(err)
	}
	for range 200 {
		if r, err := f.m.IngestFor(f.ctx, "machine-b", e); err != nil || !r.Duplicate {
			t.Fatalf("retry: %+v %v", r, err)
		}
	}
	for range 100 {
		other := firing(f, "machine-a", 1)
		if _, err := f.m.IngestFor(f.ctx, "machine-b", other); !errors.Is(err, ErrOtherMachine) {
			t.Fatal(err)
		}
		conflict := e
		conflict.Summary = "Another payload"
		if _, err := f.m.IngestFor(f.ctx, "machine-b", conflict); !errors.Is(err, ErrConflict) {
			t.Fatal(err)
		}
	}
	if n := f.count(t, `SELECT COUNT(*) FROM audit_log WHERE action='security.ingest'`); n > 3 {
		t.Fatalf("%d audit entries for 1 stored event, 200 duplicates and 200 refused requests", n)
	}
	f.clk.Advance(routineAuditEvery + time.Second)
	other := firing(f, "machine-a", 1)
	if _, err := f.m.IngestFor(f.ctx, "machine-b", other); !errors.Is(err, ErrOtherMachine) {
		t.Fatal(err)
	}
	var details string
	if err := f.cfg.DB.Reader().QueryRowContext(f.ctx, `SELECT details FROM audit_log WHERE action='security.ingest' AND outcome='denied' ORDER BY id DESC LIMIT 1`).Scan(&details); err != nil {
		t.Fatal(err)
	}
	if want := `"suppressed":99`; !strings.Contains(details, want) {
		t.Fatalf("the next entry must count the suppressed ones: %s", details)
	}
}

// The local collector keeps its entry per accepted event; its duplicates are
// not audited either.
func TestLocalDuplicatesAreNotAudited(t *testing.T) {
	f := setup(t)
	e := f.event("local-once")
	f.ingest(t, e)
	for range 5 {
		f.ingest(t, e)
	}
	if n := f.count(t, `SELECT COUNT(*) FROM audit_log WHERE action='security.ingest'`); n != 1 {
		t.Fatalf("audit entries: %d", n)
	}
}
