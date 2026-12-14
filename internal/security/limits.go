package security

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
)

// The stores (conditions, incidents, events, traffic rows, queued
// notifications) are shared by every machine that reports, but a remote
// machine only speaks for itself and may be compromised, so it must not be
// able to fill what the others use. A remote machine holds at most a fifth
// of a store, all remote machines together at most three quarters of it, and
// the rest is reserved for the machine LCM runs on. The local machine is
// bounded by the whole store, as before.
const (
	remoteShareDivisor = 5
	localReserveDiv    = 4
)

// routineAuditEvery is how often one remote machine's routine ingestion
// writes an audit entry per action and outcome. Everything in between is
// counted in the next entry: a credential's requests are untrusted volume,
// and audit entries are kept for a long time.
const routineAuditEvery = 10 * time.Minute

// scope is one limit on the rows a machine may add: where selects the rows
// that count against it.
type scope struct {
	where string
	args  []any
	limit int
	// global is the limit of the whole store.
	global bool
}

func (m *Manager) isLocal(machineID string) bool { return machineID == m.cfg.MachineID }

// scopes returns the limits that apply to the rows of machineID in a store
// of the given capacity, narrowest first. column is the machine column as
// the caller's query names it.
func (m *Manager) scopes(column, machineID string, capacity int) []scope {
	all := scope{where: "1=1", limit: capacity, global: true}
	if m.isLocal(machineID) {
		return []scope{all}
	}
	remote := capacity - capacity/localReserveDiv
	own := min(max(1, capacity/remoteShareDivisor), remote)
	return []scope{
		{where: column + "=?", args: []any{machineID}, limit: own},
		{where: column + " NOT IN (?,'')", args: []any{m.cfg.MachineID}, limit: remote},
		all,
	}
}

// The statements below take a scope's selection at {where}. The table and
// column names are constants of this package, never input.
const (
	// evictConditions deletes the oldest resolved conditions that stand in
	// the way of one more condition within the limit (the last placeholder).
	evictConditions = `DELETE FROM security_conditions WHERE key IN (SELECT key FROM security_conditions WHERE state IN ('resolved','retired') AND {where} ORDER BY updated_at LIMIT MAX(0,(SELECT COUNT(*)+1 FROM security_conditions WHERE {where})-?))`
	// evictIncidents is evictConditions for incidents without a queued
	// notification.
	evictIncidents = `DELETE FROM security_incidents WHERE seq IN (SELECT seq FROM security_incidents WHERE state IN ('resolved','retired') AND id NOT IN (SELECT incident_id FROM security_outbox) AND {where} ORDER BY seq LIMIT MAX(0,(SELECT COUNT(*)+1 FROM security_incidents WHERE {where})-?))`
	// trimOldest keeps the newest rows of a ring table within the limit.
	trimOldest = `DELETE FROM {table} WHERE {key} IN (SELECT {key} FROM {table} WHERE {where} ORDER BY {key} DESC LIMIT -1 OFFSET ?)`
)

func scoped(query string, s scope) string { return strings.ReplaceAll(query, "{where}", s.where) }

// capacityError says whose share is exhausted; both satisfy ErrCapacity.
func capacityError(s scope) error {
	if s.global {
		return ErrCapacity
	}
	return fmt.Errorf("%w: this machine's share is used up", ErrCapacity)
}

// conditionRoom makes room for one more condition of machineID: resolved
// conditions go first, oldest first; when the share is still full the
// condition is refused rather than forgetting an ongoing one.
func (m *Manager) conditionRoom(ctx context.Context, tx *sql.Tx, machineID string) error {
	for _, s := range m.scopes("machine_id", machineID, m.cfg.MaxIncidents) {
		args := append(append(append([]any{}, s.args...), s.args...), s.limit)
		if _, err := tx.ExecContext(ctx, scoped(evictConditions, s), args...); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM security_conditions WHERE `+s.where, s.args...).Scan(&n); err != nil {
			return err
		}
		if n >= s.limit {
			return capacityError(s)
		}
	}
	return nil
}

// incidentRoom is conditionRoom for incidents; an incident with a queued
// notification is never removed.
func (m *Manager) incidentRoom(ctx context.Context, tx *sql.Tx, machineID string) error {
	for _, s := range m.scopes("machine_id", machineID, m.cfg.MaxIncidents) {
		args := append(append(append([]any{}, s.args...), s.args...), s.limit)
		if _, err := tx.ExecContext(ctx, scoped(evictIncidents, s), args...); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM security_incidents WHERE `+s.where, s.args...).Scan(&n); err != nil {
			return err
		}
		if n >= s.limit {
			return capacityError(s)
		}
	}
	return nil
}

// outboxFull reports whether the incident's machine may not queue another
// notification.
func (m *Manager) outboxFull(ctx context.Context, tx *sql.Tx, incidentID string) (bool, error) {
	machineID := m.cfg.MachineID
	if err := tx.QueryRowContext(ctx, `SELECT machine_id FROM security_incidents WHERE id=?`, incidentID).Scan(&machineID); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	for _, s := range m.scopes("i.machine_id", machineID, m.cfg.MaxPending) {
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM security_outbox o JOIN security_incidents i ON i.id=o.incident_id WHERE `+s.where, s.args...).Scan(&n); err != nil {
			return false, err
		}
		if n >= s.limit {
			return true, nil
		}
	}
	return false, nil
}

// trimRing drops the oldest rows of a ring table, by its increasing key,
// until every limit that applies to machineID holds again. The whole-store
// limit comes last: when it fires, the remote machines together are within
// their share, so the local machine keeps at least its reserve.
func (m *Manager) trimRing(ctx context.Context, tx *sql.Tx, table, key, machineID string, capacity int) error {
	for _, s := range m.scopes("machine_id", machineID, capacity) {
		args := append(append([]any{}, s.args...), s.limit)
		query := strings.NewReplacer("{table}", table, "{key}", key).Replace(trimOldest)
		if _, err := tx.ExecContext(ctx, scoped(query, s), args...); err != nil {
			return err
		}
	}
	return nil
}

// auditMark is the last routine audit entry of one machine, action and
// outcome, and how many entries it stands in for since.
type auditMark struct {
	at         time.Time
	suppressed int
}

type routineAudit struct {
	mu    sync.Mutex
	marks map[string]auditMark
}

// auditRoutine records an entry about the input of machineID's collector.
// The local collector's entries are always written. A remote machine's are
// written at most once per routineAuditEvery for each action and outcome,
// and carry the count of the ones they stand for.
func (m *Manager) auditRoutine(ctx context.Context, machineID, action, target string, outcome audit.Outcome, details map[string]any) error {
	if m.isLocal(machineID) {
		return m.cfg.Audit.Record(ctx, action, target, outcome, details)
	}
	key := strings.Join([]string{machineID, action, string(outcome)}, "\x00")
	now := m.cfg.Clock.Now()
	m.routine.mu.Lock()
	if m.routine.marks == nil {
		m.routine.marks = map[string]auditMark{}
	}
	mark := m.routine.marks[key]
	if !mark.at.IsZero() && now.Sub(mark.at) < routineAuditEvery {
		mark.suppressed++
		m.routine.marks[key] = mark
		m.routine.mu.Unlock()
		return nil
	}
	m.routine.marks[key] = auditMark{at: now}
	m.routine.mu.Unlock()
	if mark.suppressed > 0 {
		merged := map[string]any{"suppressed": mark.suppressed}
		for k, v := range details {
			merged[k] = v
		}
		details = merged
	}
	return m.cfg.Audit.Record(ctx, action, target, outcome, details)
}
