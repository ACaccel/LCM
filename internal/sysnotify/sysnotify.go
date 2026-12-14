// Package sysnotify delivers the messages a policy addresses to the server's
// notification channels with the notify node's system target. LCM sends
// nothing on its own: a policy reports everything a policy covers, and the
// security component reports its incidents itself. The messages travel
// through the security notification channels (the destinations of the LCM
// server configuration), so there is no destination configuration of their
// own.
//
// Each message has a stable key (the node's idempotency key) that makes at
// most one durable queue row, so a retry, a recovered node or a restart never
// sends it twice. Delivery is bounded the way the security outbox is: a
// capacity, an expiry and a retry backoff. Messages carry a short sanitized
// summary; they never contain secrets, URLs or the raw output of a command.
//
// The package also holds the write probe of the outbound heartbeat.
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
	"github.com/ACaccel/lcm/internal/security"
	"github.com/ACaccel/lcm/internal/store"
)

// Defaults of the bounds.
const (
	DefaultDeliveryTTL = security.DefaultDeliveryTTL
	DefaultRetention   = 30 * 24 * time.Hour
	DefaultMaxPending  = 500
	maxSummary         = 300
	deliverBatch       = 20
)

// Config supplies storage, collaborators and bounds. Zero values select the
// documented defaults.
type Config struct {
	DB    *store.DB
	Audit *audit.Log
	Clock clock.Clock
	// Channels are the destinations, the same set as the security
	// notifications. Empty means no notice can be delivered.
	Channels []security.Channel
	// MachineID labels the notices with the machine LCM runs on.
	MachineID   string
	DeliveryTTL time.Duration
	Retention   time.Duration
	MaxPending  int
}

// Manager owns the queue. Deliver is driven by the caller on a timer and is
// safe to call repeatedly.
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
	if cfg.DeliveryTTL == 0 {
		cfg.DeliveryTTL = DefaultDeliveryTTL
	}
	if cfg.Retention == 0 {
		cfg.Retention = DefaultRetention
	}
	if cfg.MaxPending == 0 {
		cfg.MaxPending = DefaultMaxPending
	}
	if cfg.DeliveryTTL < 0 || cfg.Retention < 0 || cfg.MaxPending < 1 {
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

// notice is one message to announce.
type notice struct {
	key      string
	severity string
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
	res, err := tx.ExecContext(ctx, `INSERT INTO system_notices (key, severity, resource, summary, created_at, state, next_at)
		VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING`,
		n.key, n.severity, n.resource, n.summary, now, state, now)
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

// Progress keys: counters and the last error of the queue, and the time of
// the last write probe.
const (
	progressDropped   = "dropped"
	progressExpired   = "expired"
	progressLastError = "last_error"
	progressProbe     = "probe"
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
