package sysnotify

import (
	"context"
	"database/sql"
	"strconv"
	"time"
)

// Status is what the console shows of the queue: whether a channel can
// receive a message, when one last went out and what is stuck. It never
// carries a destination or a credential.
type Status struct {
	Configured bool     `json:"configured"`
	Channels   []string `json:"channels"`
	// LastSentAt is the last message a policy sent with the notify node's
	// system target.
	LastSentAt *time.Time `json:"lastSentAt"`
	Pending    int        `json:"pending"`
	Expired    int64      `json:"expired"`
	Dropped    int64      `json:"dropped"`
	LastError  string     `json:"lastError"`
}

// Status reads the bounded queue.
func (m *Manager) Status(ctx context.Context) (Status, error) {
	s := Status{Configured: m.Configured(), Channels: m.ChannelKinds()}
	db := m.cfg.DB.Reader()
	var sent sql.NullInt64
	if err := db.QueryRowContext(ctx, `SELECT MAX(sent_at) FROM system_notices WHERE state = 'sent'`).Scan(&sent); err != nil {
		return Status{}, err
	}
	if sent.Valid {
		at := time.UnixMilli(sent.Int64).UTC()
		s.LastSentAt = &at
	}
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM system_notices WHERE state = 'pending'`).Scan(&s.Pending); err != nil {
		return Status{}, err
	}
	for key, dst := range map[string]*int64{progressExpired: &s.Expired, progressDropped: &s.Dropped} {
		v, err := progress(ctx, db, key)
		if err != nil {
			return Status{}, err
		}
		*dst, _ = strconv.ParseInt(v, 10, 64)
	}
	var err error
	if s.LastError, err = progress(ctx, db, progressLastError); err != nil {
		return Status{}, err
	}
	if s.Pending == 0 {
		// The error belongs to a queue that has since drained.
		s.LastError = ""
	}
	return s, nil
}

// Probe proves that the database accepts a write: it stores the time of the
// probe. The heartbeat calls it before every request.
func (m *Manager) Probe(ctx context.Context) error {
	return m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		return setProgress(ctx, tx, progressProbe, strconv.FormatInt(m.cfg.Clock.Now().UnixMilli(), 10))
	})
}
