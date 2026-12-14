package sysnotify

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/security"
)

// ErrVersionConflict means another operator changed the settings after the
// caller read them.
var ErrVersionConflict = errors.New("sysnotify: stored version changed")

// Settings are the operator's switches, one per kind. Every kind is on until
// an operator turns it off.
type Settings struct {
	Version int64 `json:"version"`
	// Kinds maps each switchable kind to whether it notifies.
	Kinds map[Kind]bool `json:"kinds"`
}

// SettingsUpdate changes the switches of the kinds it names; the others keep
// their value. Reason is recorded in the audit log and sent to the channels
// when a kind is turned off.
type SettingsUpdate struct {
	Kinds  map[Kind]bool `json:"kinds"`
	Reason string        `json:"reason"`
}

type rowQuerier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func defaults() Settings {
	s := Settings{Kinds: map[Kind]bool{}}
	for _, k := range Kinds() {
		s.Kinds[k] = true
	}
	return s
}

func (m *Manager) settings(ctx context.Context, db rowQuerier) (Settings, error) {
	s := defaults()
	var run, health, backup, deploy bool
	err := db.QueryRowContext(ctx, `SELECT version, run, health, backup, deploy FROM system_notice_settings WHERE singleton = 1`).
		Scan(&s.Version, &run, &health, &backup, &deploy)
	if errors.Is(err, sql.ErrNoRows) {
		return s, nil
	}
	if err != nil {
		return Settings{}, err
	}
	s.Kinds = map[Kind]bool{KindRun: run, KindHealth: health, KindBackup: backup, KindDeploy: deploy}
	return s, nil
}

// Settings returns the current switches.
func (m *Manager) Settings(ctx context.Context) (Settings, error) {
	return m.settings(ctx, m.cfg.DB.Reader())
}

func validReason(s string) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 500 && !strings.ContainsFunc(s, unicode.IsControl)
}

func invalid(path, message string) error { return model.Issues{{Path: path, Message: message}} }

// UpdateSettings applies u if version is still the stored version. A change
// needs a reason and is audited; turning a kind off is also announced to the
// channels, once and outside the queue, so a change made in the console
// cannot silence the notices unnoticed.
func (m *Manager) UpdateSettings(ctx context.Context, version int64, u SettingsUpdate) (Settings, error) {
	if !validReason(u.Reason) {
		return Settings{}, invalid("reason", "use 1 to 500 printable characters")
	}
	if len(u.Kinds) == 0 {
		return Settings{}, invalid("kinds", "name at least one kind")
	}
	for k := range u.Kinds {
		if !isSwitchable(k) {
			return Settings{}, invalid("kinds."+string(k), "unsupported kind")
		}
	}
	a, ok := auth.ActorFrom(ctx)
	if !ok {
		return Settings{}, auth.ErrUnauthenticated
	}
	actor := string(a.Kind) + ":" + a.ID
	m.mu.Lock()
	defer m.mu.Unlock()
	var before, after Settings
	err := m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		cur, err := m.settings(ctx, tx)
		if err != nil {
			return err
		}
		if cur.Version != version {
			return ErrVersionConflict
		}
		before = cur
		next := Settings{Version: version + 1, Kinds: map[Kind]bool{}}
		for _, k := range Kinds() {
			next.Kinds[k] = cur.Kinds[k]
			if v, set := u.Kinds[k]; set {
				next.Kinds[k] = v
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO system_notice_settings (singleton, version, run, health, backup, deploy) VALUES (1, ?, ?, ?, ?, ?)
			ON CONFLICT (singleton) DO UPDATE SET version = excluded.version, run = excluded.run, health = excluded.health, backup = excluded.backup, deploy = excluded.deploy`,
			next.Version, next.Kinds[KindRun], next.Kinds[KindHealth], next.Kinds[KindBackup], next.Kinds[KindDeploy]); err != nil {
			return err
		}
		after = next
		changed := map[string]any{}
		for _, k := range Kinds() {
			if before.Kinds[k] != after.Kinds[k] {
				changed[string(k)] = after.Kinds[k]
			}
		}
		return m.cfg.Audit.RecordTx(ctx, tx, "system.settings", "", audit.OutcomeOK, map[string]any{"version": after.Version, "reason": u.Reason, "changed": changed})
	})
	if err != nil {
		return Settings{}, err
	}
	if err := m.announceQuieter(ctx, before, after, actor, u.Reason); err != nil {
		return Settings{}, err
	}
	return after, nil
}

func isSwitchable(k Kind) bool {
	for _, s := range Kinds() {
		if s == k {
			return true
		}
	}
	return false
}

// turnedOff lists the kinds that were on and are now off.
func turnedOff(before, after Settings) []string {
	var out []string
	for _, k := range Kinds() {
		if before.Kinds[k] && !after.Kinds[k] {
			out = append(out, string(k))
		}
	}
	return out
}

// announceQuieter tells the channels that some kinds were turned off. It is
// sent directly, the way the security settings notice is: it is about the
// queue's own switches, so it must not depend on them. Sending is best
// effort; the audit log records whether every channel accepted it, and only a
// failure to record that is an error.
func (m *Manager) announceQuieter(ctx context.Context, before, after Settings, actor, reason string) error {
	off := turnedOff(before, after)
	if len(off) == 0 || !m.Configured() {
		return nil
	}
	who := auth.ActorName(ctx, m.cfg.DB.Reader(), actor)
	summary := oneLine(fmt.Sprintf("System notifications for %s were turned off by %s: %s", strings.Join(off, ", "), who, reason), maxSummary)
	n := notice{key: fmt.Sprintf("settings:%d", after.Version), kind: KindPolicy, severity: "warning", code: "settings", summary: summary}
	outcome := audit.OutcomeOK
	if err := security.SendAll(ctx, m.cfg.Channels, m.incident(n, m.cfg.Clock.Now())); err != nil {
		outcome = audit.OutcomeError
	}
	return m.cfg.Audit.Record(ctx, "system.settings.notice", "", outcome, map[string]any{"version": after.Version, "kinds": off})
}
