package sysnotify

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/trigger"
)

// Sweep looks for events that need a notice and queues them. Every source is
// read through a durable cursor, so a restart neither repeats nor loses an
// event, and a source that failed is retried by the next sweep without
// stopping the others. The first sweep of a database starts the cursors at
// the present: history from before the feature existed is not announced.
func (m *Manager) Sweep(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	settings, err := m.settings(ctx, m.cfg.DB.Reader())
	if err != nil {
		return err
	}
	now := m.cfg.Clock.Now()
	if err := m.initCursors(ctx, now); err != nil {
		return err
	}
	return errors.Join(
		m.sweepRuns(ctx, settings.Kinds[KindRun], now),
		m.sweepHealth(ctx, settings.Kinds[KindHealth]),
		m.sweepBackups(ctx, settings.Kinds[KindBackup], now),
		m.sweepDeploys(ctx, settings.Kinds[KindDeploy], now),
	)
}

// cursor is a position in a stream of rows ordered by finish time and id.
type cursor struct {
	ms int64
	id string
}

func (c cursor) String() string { return strconv.FormatInt(c.ms, 10) + ":" + c.id }

func parseCursor(s string) cursor {
	ms, id, _ := strings.Cut(s, ":")
	n, _ := strconv.ParseInt(ms, 10, 64)
	return cursor{ms: n, id: id}
}

func (m *Manager) initCursors(ctx context.Context, now time.Time) error {
	done, err := progress(ctx, m.cfg.DB.Reader(), progressInitialized)
	if err != nil || done != "" {
		return err
	}
	start := cursor{ms: now.UnixMilli()}.String()
	return m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		for _, k := range []string{progressRunCursor, progressBackupCurs, progressDeployCurs} {
			if err := setProgress(ctx, tx, k, start); err != nil {
				return err
			}
		}
		return setProgress(ctx, tx, progressInitialized, "1")
	})
}

func (m *Manager) cursor(ctx context.Context, key string) (cursor, error) {
	v, err := progress(ctx, m.cfg.DB.Reader(), key)
	return parseCursor(v), err
}

// settled is the newest finish time a sweep may read.
func (m *Manager) settled(now time.Time) int64 { return now.Add(-m.cfg.Settle).UnixMilli() }

// reported reports whether a node of the run sent a message: a notify step
// that completed with sent true.
func (m *Manager) reported(ctx context.Context, runID string) (bool, error) {
	var found bool
	err := m.cfg.DB.Reader().QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM run_nodes WHERE run_id = ? AND status = 'completed'
		AND json_valid(output) AND json_extract(output, '$.sent') = 1 AND json_extract(output, '$.target') IS NOT NULL)`, runID).Scan(&found)
	return found, err
}

// commit queues the notices and moves the cursor in one transaction.
func (m *Manager) commit(ctx context.Context, key string, next cursor, notices []notice) error {
	return m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		for _, n := range notices {
			if _, err := m.enqueue(ctx, tx, n); err != nil {
				return err
			}
		}
		return setProgress(ctx, tx, key, next.String())
	})
}

// sweepRuns announces runs that ended failed or interrupted when none of
// their notify steps sent anything. A dry run never notifies.
func (m *Manager) sweepRuns(ctx context.Context, enabled bool, now time.Time) error {
	cur, err := m.cursor(ctx, progressRunCursor)
	if err != nil {
		return err
	}
	rows, err := m.cfg.DB.Reader().QueryContext(ctx, `SELECT id, policy, status, finished_at FROM runs
		WHERE status IN ('failed', 'interrupted') AND mode = 'live' AND finished_at IS NOT NULL AND finished_at <= ?
		AND (finished_at > ? OR (finished_at = ? AND id > ?)) ORDER BY finished_at, id LIMIT ?`,
		m.settled(now), cur.ms, cur.ms, cur.id, sweepBatch)
	if err != nil {
		return err
	}
	type run struct {
		id, policy, status string
		finished           int64
	}
	var list []run
	for rows.Next() {
		var r run
		if err := rows.Scan(&r.id, &r.policy, &r.status, &r.finished); err != nil {
			_ = rows.Close()
			return err
		}
		list = append(list, r)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil || len(list) == 0 {
		return err
	}
	var out []notice
	for _, r := range list {
		if !enabled || !m.Configured() {
			continue
		}
		sent, err := m.reported(ctx, r.id)
		if err != nil {
			return err
		}
		if sent {
			continue
		}
		code, summary := "run.failed", fmt.Sprintf("Run %s of policy %s failed", r.id, r.policy)
		if r.status == "interrupted" {
			code, summary = "run.interrupted", fmt.Sprintf("Run %s of policy %s was interrupted by a restart", r.id, r.policy)
		} else if node := m.failedNode(ctx, r.id); node != "" {
			summary += " at node " + node
		}
		out = append(out, notice{key: "run:" + r.id, kind: KindRun, severity: "warning", code: code, resource: r.policy, summary: oneLine(summary+".", maxSummary)})
	}
	last := list[len(list)-1]
	return m.commit(ctx, progressRunCursor, cursor{ms: last.finished, id: last.id}, out)
}

// failedNode names the first node of a run that failed.
func (m *Manager) failedNode(ctx context.Context, runID string) string {
	var id string
	_ = m.cfg.DB.Reader().QueryRowContext(ctx, `SELECT node_id FROM run_nodes WHERE run_id = ? AND status = 'failed' ORDER BY started_at, node_id LIMIT 1`, runID).Scan(&id)
	return id
}

// episode is what the sweep remembers of a down period.
type episode struct {
	downSince int64
	notified  bool
	recovered bool
}

// sweepHealth announces a service or machine that became down, and its
// recovery, unless a deployed policy already triggers on its health.
func (m *Manager) sweepHealth(ctx context.Context, enabled bool) error {
	rows, err := m.cfg.DB.Reader().QueryContext(ctx, `SELECT s.resource, s.health, s.since_ms, s.labels, r.type
		FROM monitor_resources s JOIN resources r ON r.name = s.resource AND r.phase = 'managed' AND r.type IN ('service', 'machine')
		ORDER BY s.resource`)
	if err != nil {
		return err
	}
	type row struct {
		name, health, labels, typ string
		since                     int64
	}
	var list []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.name, &r.health, &r.since, &r.labels, &r.typ); err != nil {
			_ = rows.Close()
			return err
		}
		list = append(list, r)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	eps, err := m.episodes(ctx)
	if err != nil {
		return err
	}
	var errs []error
	for _, r := range list {
		ep, known := eps[r.name]
		switch r.health {
		case "down":
			if known && ep.downSince == r.since {
				continue
			}
			var n *notice
			if enabled && m.Configured() && !m.covered(r.name, r.typ, r.labels) {
				n = &notice{key: fmt.Sprintf("health:%s:%d:down", r.name, r.since), kind: KindHealth, severity: "critical", code: "health.down", resource: r.name,
					summary: oneLine(fmt.Sprintf("The %s %s is down.%s", r.typ, r.name, m.failingChecks(ctx, r.name)), maxSummary)}
			}
			errs = append(errs, m.recordEpisode(ctx, r.name, episode{downSince: r.since}, n))
		case "healthy", "degraded":
			if !known || ep.recovered {
				continue
			}
			var n *notice
			if enabled && ep.notified {
				n = &notice{key: fmt.Sprintf("health:%s:%d:up", r.name, ep.downSince), kind: KindHealth, severity: "info", code: "health.up", resource: r.name,
					summary: oneLine(fmt.Sprintf("The %s %s is no longer down; it is now %s.", r.typ, r.name, r.health), maxSummary)}
			}
			ep.recovered = true
			errs = append(errs, m.recordEpisode(ctx, r.name, ep, n))
		}
	}
	return errors.Join(errs...)
}

func (m *Manager) episodes(ctx context.Context) (map[string]episode, error) {
	rows, err := m.cfg.DB.Reader().QueryContext(ctx, `SELECT resource, down_since, notified, recovered FROM system_health_episodes`)
	if err != nil {
		return nil, err
	}
	out := map[string]episode{}
	for rows.Next() {
		var name string
		var e episode
		if err := rows.Scan(&name, &e.downSince, &e.notified, &e.recovered); err != nil {
			_ = rows.Close()
			return nil, err
		}
		out[name] = e
	}
	return out, errors.Join(rows.Err(), rows.Close())
}

// recordEpisode stores the episode and queues its notice in one
// transaction. An episode counts as announced only when a notice was queued.
func (m *Manager) recordEpisode(ctx context.Context, name string, e episode, n *notice) error {
	return m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		if n != nil {
			added, err := m.enqueue(ctx, tx, *n)
			if err != nil {
				return err
			}
			if n.code == "health.down" {
				e.notified = added
			}
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO system_health_episodes (resource, down_since, notified, recovered) VALUES (?, ?, ?, ?)
			ON CONFLICT (resource) DO UPDATE SET down_since = excluded.down_since, notified = excluded.notified, recovered = excluded.recovered`,
			name, e.downSince, e.notified, e.recovered)
		return err
	})
}

// failingChecks names the critical checks that are down, as a sentence
// fragment; check names are identifiers, never output.
func (m *Manager) failingChecks(ctx context.Context, name string) string {
	rows, err := m.cfg.DB.Reader().QueryContext(ctx, `SELECT name FROM monitor_checks WHERE resource = ? AND status = 'down' AND critical = 1 ORDER BY name LIMIT 5`, name)
	if err != nil {
		return ""
	}
	var names []string
	for rows.Next() {
		var c string
		if rows.Scan(&c) == nil {
			names = append(names, c)
		}
	}
	_ = rows.Close()
	if len(names) == 0 {
		return ""
	}
	return " Failing checks: " + strings.Join(names, ", ") + "."
}

// covered reports whether a deployed, unpaused policy triggers on the
// resource's health turning down; it then reports the outage itself.
func (m *Manager) covered(name, typ, labelsJSON string) bool {
	if m.cfg.Plans == nil {
		return false
	}
	var labels map[string]string
	_ = json.Unmarshal([]byte(labelsJSON), &labels)
	for _, plan := range m.cfg.Plans.ActivePlans() {
		for _, t := range plan.Triggers() {
			if p, ok := t.Props.(trigger.SignalProps); ok && coversHealthDown(p, name, typ, labels) {
				return true
			}
		}
	}
	return false
}

// coversHealthDown reports whether a trigger.signal fires for the resource's
// health.changed signal with the new health down (severity critical).
func coversHealthDown(p trigger.SignalProps, name, typ string, labels map[string]string) bool {
	switch {
	case len(p.Kinds) > 0 && !slices.Contains(p.Kinds, "health.changed"),
		len(p.Resources) > 0 && !slices.Contains(p.Resources, name),
		len(p.Types) > 0 && !slices.Contains(p.Types, typ),
		len(p.Severities) > 0 && !slices.Contains(p.Severities, "critical"),
		len(p.Statuses) > 0 && !slices.Contains(p.Statuses, "down"):
		return false
	}
	for k, v := range p.Labels {
		if got, ok := labels[k]; !ok || got != v {
			return false
		}
	}
	return true
}

// sweepBackups announces typed service backups and LCM's own backups that
// failed. A backup a policy run made belongs to that run: the run's notify
// steps, or the run notice when it fails, report it. A failure that follows
// a failure of the same backup is part of one streak and is not announced
// again until a backup succeeds.
func (m *Manager) sweepBackups(ctx context.Context, enabled bool, now time.Time) error {
	cur, err := m.cursor(ctx, progressBackupCurs)
	if err != nil {
		return err
	}
	curID, _ := strconv.ParseInt(cur.id, 10, 64)
	rows, err := m.cfg.DB.Reader().QueryContext(ctx, `SELECT id, resource, kind, outcome, backup_id, run_id, finished_at FROM backups
		WHERE outcome IN ('failed', 'interrupted') AND kind IN ('backup', 'self') AND finished_at IS NOT NULL AND finished_at <= ?
		AND (finished_at > ? OR (finished_at = ? AND id > ?)) ORDER BY finished_at, id LIMIT ?`,
		m.settled(now), cur.ms, cur.ms, curID, sweepBatch)
	if err != nil {
		return err
	}
	type backup struct {
		id                                    int64
		resource, kind, outcome, setID, runID string
		finished                              int64
	}
	var list []backup
	for rows.Next() {
		var b backup
		if err := rows.Scan(&b.id, &b.resource, &b.kind, &b.outcome, &b.setID, &b.runID, &b.finished); err != nil {
			_ = rows.Close()
			return err
		}
		list = append(list, b)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil || len(list) == 0 {
		return err
	}
	var out []notice
	for _, b := range list {
		if !enabled || !m.Configured() || b.runID != "" {
			continue
		}
		var previous string
		err := m.cfg.DB.Reader().QueryRowContext(ctx, `SELECT outcome FROM backups WHERE resource = ? AND kind = ? AND id < ? AND outcome <> 'running' ORDER BY id DESC LIMIT 1`,
			b.resource, b.kind, b.id).Scan(&previous)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if previous == "failed" || previous == "interrupted" {
			continue
		}
		what := "Backup of " + b.resource
		if b.kind == "self" {
			what = "Backup of LCM's own database"
		}
		verb := "failed"
		if b.outcome == "interrupted" {
			verb = "was interrupted"
		}
		out = append(out, notice{key: fmt.Sprintf("backup:%d", b.id), kind: KindBackup, severity: "warning", code: "backup.failed", resource: b.resource,
			summary: oneLine(what+" "+verb+".", maxSummary)})
	}
	last := list[len(list)-1]
	return m.commit(ctx, progressBackupCurs, cursor{ms: last.finished, id: strconv.FormatInt(last.id, 10)}, out)
}

// sweepDeploys announces a deployment of LCM itself that failed, or that a
// policy rolled back, when the policy run did not report it and did not end
// failed (a failed run has its own notice). A deployment made by a run is
// judged once the run has ended, or after RunWait.
func (m *Manager) sweepDeploys(ctx context.Context, enabled bool, now time.Time) error {
	cur, err := m.cursor(ctx, progressDeployCurs)
	if err != nil {
		return err
	}
	curID, _ := strconv.ParseInt(cur.id, 10, 64)
	rows, err := m.cfg.DB.Reader().QueryContext(ctx, `SELECT id, action, outcome, run_id, finished_at FROM deployments
		WHERE resource = ? AND finished_at IS NOT NULL AND finished_at <= ? AND (finished_at > ? OR (finished_at = ? AND id > ?))
		ORDER BY finished_at, id LIMIT ?`, m.cfg.SelfService, m.settled(now), cur.ms, cur.ms, curID, sweepBatch)
	if err != nil {
		return err
	}
	type deployment struct {
		id                     int64
		action, outcome, runID string
		finished               int64
	}
	var list []deployment
	for rows.Next() {
		var d deployment
		if err := rows.Scan(&d.id, &d.action, &d.outcome, &d.runID, &d.finished); err != nil {
			_ = rows.Close()
			return err
		}
		list = append(list, d)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil || len(list) == 0 {
		return err
	}
	var out []notice
	var through *cursor
	for _, d := range list {
		failed := d.outcome == "failed" || d.outcome == "interrupted"
		reverted := d.action == "rollback" && d.outcome == "succeeded" && d.runID != ""
		if enabled && m.Configured() && (failed || reverted) {
			covered, wait, err := m.runVerdict(ctx, d.runID, d.finished, now)
			if err != nil {
				return err
			}
			if wait {
				break
			}
			if !covered {
				code, what := "deploy.failed", "failed"
				if reverted {
					code, what = "deploy.reverted", "was rolled back to its previous version"
				}
				out = append(out, notice{key: fmt.Sprintf("deploy:%d", d.id), kind: KindDeploy, severity: "critical", code: code, resource: m.cfg.SelfService,
					summary: oneLine(fmt.Sprintf("Deployment of %s %s.", m.cfg.SelfService, what), maxSummary)})
			}
		}
		through = &cursor{ms: d.finished, id: strconv.FormatInt(d.id, 10)}
	}
	if through == nil {
		return nil
	}
	return m.commit(ctx, progressDeployCurs, *through, out)
}

// runVerdict says whether the run behind a deployment already covers it: the
// run ended failed (it has its own notice) or one of its notify steps sent a
// message. wait is true while the run is still active, so that its notify
// steps, which usually come after the deployment, are not pre-empted; after
// RunWait the deployment is judged without them.
func (m *Manager) runVerdict(ctx context.Context, runID string, finishedMs int64, now time.Time) (covered, wait bool, err error) {
	if runID == "" {
		return false, false, nil
	}
	var status string
	err = m.cfg.DB.Reader().QueryRowContext(ctx, `SELECT status FROM runs WHERE id = ?`, runID).Scan(&status)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return false, false, nil
	case err != nil:
		return false, false, err
	case status == "failed" || status == "interrupted":
		return true, false, nil
	case !terminal(status):
		return false, now.Sub(time.UnixMilli(finishedMs)) < m.cfg.RunWait, nil
	}
	covered, err = m.reported(ctx, runID)
	return covered, false, err
}

func terminal(status string) bool {
	switch status {
	case "queued", "running", "suspended":
		return false
	}
	return true
}
