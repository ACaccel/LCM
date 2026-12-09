package security

import (
	"context"
	"database/sql"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
)

// endBatch bounds one EndQuiet transaction.
const endBatch = 500

// EndQuiet closes incidents of one-shot conditions that stayed quiet for
// EndAfter. The detector never reports their recovery, so without this
// they would stay firing forever. An ended incident keeps the detector's
// bookkeeping of a resolved one: a new report opens a new incident.
func (m *Manager) EndQuiet(ctx context.Context) error {
	if !m.cfg.Enabled {
		return nil
	}
	now := m.cfg.Clock.Now()
	cutoff := now.Add(-EndAfter * time.Second).UnixMilli()
	var ended int64
	err := m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		quiet := `SELECT id FROM security_incidents WHERE state='firing' AND observed_at<? AND ` + oneShotSQL + ` AND id NOT IN (SELECT incident_id FROM security_notification_tests) ORDER BY seq LIMIT ?`
		if _, err := tx.ExecContext(ctx, `UPDATE security_conditions SET state='resolved',updated_at=? WHERE incident_id IN (`+quiet+`)`, now.UnixMilli(), cutoff, endBatch); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `UPDATE security_incidents SET state='resolved',ended_at=?,revision=revision+1,updated_at=? WHERE id IN (`+quiet+`)`, now.UnixMilli(), now.UnixMilli(), cutoff, endBatch)
		if err != nil {
			return err
		}
		ended, err = res.RowsAffected()
		return err
	})
	if err != nil || ended == 0 {
		return err
	}
	return m.cfg.Audit.Record(ctx, "security.end", "", audit.OutcomeOK, map[string]any{"ended": ended})
}

// classifyStored gives incidents recorded before tiers existed their tier,
// one distinct condition at a time.
func (m *Manager) classifyStored(ctx context.Context) error {
	rows, err := m.cfg.DB.Reader().QueryContext(ctx, `SELECT DISTINCT source,fingerprint,severity FROM security_incidents WHERE tier=''`)
	if err != nil {
		return err
	}
	type cond struct{ source, fingerprint, severity string }
	var todo []cond
	for rows.Next() {
		var c cond
		if err = rows.Scan(&c.source, &c.fingerprint, &c.severity); err != nil {
			_ = rows.Close()
			return err
		}
		todo = append(todo, c)
	}
	if err = rows.Close(); err != nil {
		return err
	}
	if len(todo) == 0 {
		return nil
	}
	return m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		for _, c := range todo {
			if _, err := tx.ExecContext(ctx, `UPDATE security_incidents SET tier=? WHERE tier='' AND source=? AND fingerprint=? AND severity=?`, string(Classify(c.source, c.fingerprint, c.severity)), c.source, c.fingerprint, c.severity); err != nil {
				return err
			}
		}
		return nil
	})
}
