package sysnotify

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/security"
)

// incident presents a notice to the channels. The identity is derived from
// the key, so a retry or a restart repeats the same message key and a relay
// edits or drops it instead of posting twice.
func (m *Manager) incident(n notice, at time.Time) security.Incident {
	state := "firing"
	if n.code == "health.up" {
		state = "resolved"
	}
	return security.Incident{
		ID: incidentID(n.key), MachineID: m.cfg.MachineID, Service: n.resource, Source: "lcm",
		Fingerprint: security.SystemPrefix + n.code, State: state, Severity: n.severity, Summary: n.summary,
		OpenedAt: at, ObservedAt: at, UpdatedAt: at, Occurrences: 1, Revision: 1, Tier: security.TierImmediate,
	}
}

type dueRow struct {
	id       int64
	n        notice
	created  time.Time
	attempts int
}

// Deliver makes bounded progress through the due notices: each goes to every
// channel, and when any channel fails the notice stays due and is tried
// again later on all of them, so the same immutable key is repeated. The
// context must carry an actor; every attempt is audited.
func (m *Manager) Deliver(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.Configured() {
		return nil
	}
	for range deliverBatch {
		row, ok, err := m.nextDue(ctx)
		if err != nil {
			return err
		}
		if !ok {
			return nil
		}
		now := m.cfg.Clock.Now()
		expired := now.Sub(row.created) >= m.cfg.DeliveryTTL
		var sendErr error
		if !expired {
			sendErr = security.SendAll(ctx, m.cfg.Channels, m.incident(row.n, row.created))
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		outcome := audit.OutcomeOK
		if expired || sendErr != nil {
			outcome = audit.OutcomeError
		}
		if err := m.cfg.Audit.Record(ctx, "system.notify", row.n.key, outcome, map[string]any{"kind": string(row.n.kind), "code": row.n.code, "attempt": row.attempts + 1, "expired": expired}); err != nil {
			return err
		}
		if err := m.cfg.DB.Write(ctx, func(tx *sql.Tx) error { return m.finish(ctx, tx, row, expired, sendErr, now) }); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) nextDue(ctx context.Context) (dueRow, bool, error) {
	var r dueRow
	var created int64
	var kind string
	err := m.cfg.DB.Reader().QueryRowContext(ctx, `SELECT id, key, kind, severity, code, resource, summary, created_at, attempts
		FROM system_notices WHERE state = 'pending' AND next_at <= ? ORDER BY next_at, id LIMIT 1`, m.cfg.Clock.Now().UnixMilli()).
		Scan(&r.id, &r.n.key, &kind, &r.n.severity, &r.n.code, &r.n.resource, &r.n.summary, &created, &r.attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return dueRow{}, false, nil
	}
	r.n.kind = Kind(kind)
	r.created = time.UnixMilli(created).UTC()
	return r, err == nil, err
}

// finish records the outcome of one attempt. A transport error is never
// stored: it could carry a bearer value or a remote response, so only the
// failing channel kinds are kept.
func (m *Manager) finish(ctx context.Context, tx *sql.Tx, r dueRow, expired bool, sendErr error, now time.Time) error {
	switch {
	case expired:
		if _, err := tx.ExecContext(ctx, `UPDATE system_notices SET state = 'expired', last_error = 'delivery window passed' WHERE id = ?`, r.id); err != nil {
			return err
		}
		return bump(ctx, tx, progressExpired)
	case sendErr == nil:
		if _, err := tx.ExecContext(ctx, `UPDATE system_notices SET state = 'sent', sent_at = ?, last_error = '' WHERE id = ?`, now.UnixMilli(), r.id); err != nil {
			return err
		}
		return setProgress(ctx, tx, progressLastError, "")
	}
	reason := "Notification delivery failed; retry scheduled"
	var derr *security.DeliveryError
	if errors.As(sendErr, &derr) {
		reason = "Delivery failed on " + strings.Join(derr.Failed, ", ") + "; retry scheduled"
	}
	delay := time.Minute * time.Duration(1<<min(r.attempts, 6))
	if _, err := tx.ExecContext(ctx, `UPDATE system_notices SET attempts = attempts + 1, next_at = ?, last_error = ? WHERE id = ?`, now.Add(delay).UnixMilli(), reason, r.id); err != nil {
		return err
	}
	return setProgress(ctx, tx, progressLastError, reason)
}

// Prune deletes delivered, expired and dropped notices older than the
// retention, in a bounded batch, and the episodes of resources that are no
// longer observed. Pending notices are never pruned.
func (m *Manager) Prune(ctx context.Context) error {
	cutoff := m.cfg.Clock.Now().Add(-m.cfg.Retention).UnixMilli()
	return m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM system_notices WHERE id IN (SELECT id FROM system_notices WHERE state <> 'pending' AND created_at < ? LIMIT 1000)`, cutoff); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM system_health_episodes WHERE recovered = 1 AND resource NOT IN (SELECT resource FROM monitor_resources)`)
		return err
	})
}
