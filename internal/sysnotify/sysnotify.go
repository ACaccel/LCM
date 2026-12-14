// Package sysnotify sends the notifications that no policy sends: a policy
// run that ended failed without any notify step having sent a message, a
// service or machine that went down, a backup that failed and a failed
// deployment of LCM itself. They travel through the security notification
// channels (the destinations of the LCM server configuration), so there is no
// destination configuration of their own.
//
// Each event has a stable key (run id, resource and transition, backup id)
// that makes at most one durable queue row, so a repeated sweep, a restart or
// a retry never sends it twice. Delivery is bounded the way the security
// outbox is: a capacity, an expiry and a retry backoff. Messages carry a
// translatable title and a short sanitized summary; they never contain
// secrets, URLs or the raw output of a command.
//
// Policies can also address the same channels explicitly with the notify
// node's system target, through Notify.
package sysnotify

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/security"
	"github.com/ACaccel/lcm/internal/store"
)

// Kind groups the notices an operator switches on and off together.
type Kind string

// Kinds. KindPolicy marks the messages policies send themselves with the
// notify node's system target; it has no switch.
const (
	KindRun    Kind = "run"
	KindHealth Kind = "health"
	KindBackup Kind = "backup"
	KindDeploy Kind = "deploy"
	KindPolicy Kind = "policy"
)

// Kinds lists the switchable kinds in display order.
func Kinds() []Kind { return []Kind{KindRun, KindHealth, KindBackup, KindDeploy} }

// Defaults of the bounds.
const (
	DefaultDeliveryTTL = security.DefaultDeliveryTTL
	DefaultRetention   = 30 * 24 * time.Hour
	DefaultMaxPending  = 500
	// DefaultSettle is how long a finished run, backup or deployment waits
	// before a sweep looks at it, so that a row written a moment after its
	// timestamp is never passed over by the cursor.
	DefaultSettle = 5 * time.Second
	// DefaultRunWait is how long a deployment waits for the run that made it
	// to end before it is reported without that run's verdict.
	DefaultRunWait = time.Hour
	// DefaultSelfService is the resource LCM deploys itself under.
	DefaultSelfService = "lcm"
	maxSummary         = 300
	deliverBatch       = 20
	sweepBatch         = 100
)

// Plans is the engine's view of the deployed policies, for the question
// whether a policy already reacts to a resource's health.
type Plans interface {
	// ActivePlans returns the deployed policies that are not paused.
	ActivePlans() []*engine.Plan
}

// Config supplies storage, collaborators and bounds. Zero values select the
// documented defaults.
type Config struct {
	DB    *store.DB
	Audit *audit.Log
	Clock clock.Clock
	// Channels are the destinations, the same set as the security
	// notifications. Empty means no notice can be delivered.
	Channels []security.Channel
	// Plans answers which resources a policy already watches; nil means no
	// policy does.
	Plans Plans
	// MachineID labels the notices with the machine LCM runs on.
	MachineID string
	// SelfService is the resource LCM deploys itself under.
	SelfService string
	DeliveryTTL time.Duration
	Retention   time.Duration
	MaxPending  int
	Settle      time.Duration
	RunWait     time.Duration
}

// Manager owns the queue, the settings and the sweeps. Sweep and Deliver are
// driven by the caller on a timer; both are safe to call repeatedly.
type Manager struct {
	cfg Config
	mu  sync.Mutex
}

// New validates cfg and returns a Manager.
func New(cfg Config) (*Manager, error) {
	if cfg.DB == nil || cfg.Audit == nil {
		return nil, errors.New("sysnotify: DB and Audit are required")
	}
	if cfg.Clock == nil {
		cfg.Clock = clock.Real()
	}
	if cfg.SelfService == "" {
		cfg.SelfService = DefaultSelfService
	}
	if cfg.DeliveryTTL == 0 {
		cfg.DeliveryTTL = DefaultDeliveryTTL
	}
	if cfg.Retention == 0 {
		cfg.Retention = DefaultRetention
	}
	if cfg.MaxPending == 0 {
		cfg.MaxPending = DefaultMaxPending
	}
	if cfg.Settle == 0 {
		cfg.Settle = DefaultSettle
	}
	if cfg.RunWait == 0 {
		cfg.RunWait = DefaultRunWait
	}
	if cfg.DeliveryTTL < 0 || cfg.Retention < 0 || cfg.MaxPending < 1 || cfg.Settle < 0 || cfg.RunWait < 0 {
		return nil, errors.New("sysnotify: durations and capacities must be positive")
	}
	return &Manager{cfg: cfg}, nil
}

// Configured reports whether at least one channel can receive a notice.
func (m *Manager) Configured() bool { return len(m.cfg.Channels) > 0 }

// ChannelKinds lists the kinds of the configured channels in order.
func (m *Manager) ChannelKinds() []string {
	kinds := make([]string, 0, len(m.cfg.Channels))
	for _, c := range m.cfg.Channels {
		kinds = append(kinds, c.Kind())
	}
	return kinds
}

// notice is one event to announce.
type notice struct {
	key      string
	kind     Kind
	severity string
	code     string
	resource string
	summary  string
}

// enqueue stores the notice unless its key is already known. A full queue
// keeps the key as a dropped row and counts it, so a flood neither grows the
// table nor is announced again later. It reports whether a pending row was
// added.
func (m *Manager) enqueue(ctx context.Context, tx *sql.Tx, n notice) (bool, error) {
	if !m.Configured() {
		// Nothing could ever deliver it, and a queue of undeliverable
		// notices would only wait for its expiry.
		return false, nil
	}
	now := m.cfg.Clock.Now().UnixMilli()
	var pending int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM system_notices WHERE state = 'pending'`).Scan(&pending); err != nil {
		return false, err
	}
	state := "pending"
	if pending >= m.cfg.MaxPending {
		state = "dropped"
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO system_notices (key, kind, severity, code, resource, summary, created_at, state, next_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`,
		n.key, string(n.kind), n.severity, n.code, n.resource, n.summary, now, state, now)
	if err != nil {
		return false, err
	}
	added, err := res.RowsAffected()
	if err != nil || added == 0 {
		return false, err
	}
	if state == "dropped" {
		return false, bump(ctx, tx, progressDropped)
	}
	return true, nil
}

// Progress keys.
const (
	progressDropped     = "dropped"
	progressExpired     = "expired"
	progressLastError   = "last_error"
	progressRunCursor   = "run_cursor"
	progressBackupCurs  = "backup_cursor"
	progressDeployCurs  = "deploy_cursor"
	progressProbe       = "probe"
	progressInitialized = "initialized"
)

type querier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func progress(ctx context.Context, q querier, key string) (string, error) {
	var v string
	err := q.QueryRowContext(ctx, `SELECT value FROM system_notice_progress WHERE key = ?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return v, err
}

func setProgress(ctx context.Context, tx *sql.Tx, key, value string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO system_notice_progress (key, value) VALUES (?, ?)
		ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

// bump adds one to a counter.
func bump(ctx context.Context, tx *sql.Tx, key string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO system_notice_progress (key, value) VALUES (?, '1')
		ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`, key)
	return err
}

// incidentID is a stable, relay-safe identity for a notice: channels
// deduplicate on it.
func incidentID(key string) string {
	d := sha256.Sum256([]byte(key))
	return "sys-" + hex.EncodeToString(d[:12])
}

var urlPattern = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.-]*://\S+`)

// oneLine reduces free text to a single short line: addresses are removed,
// control characters and runs of white space become one space, and the
// result is cut to limit characters.
func oneLine(s string, limit int) string {
	s = urlPattern.ReplaceAllString(s, "[address]")
	s = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= limit {
		return s
	}
	r := []rune(s)
	return string(r[:limit-1]) + "…"
}
