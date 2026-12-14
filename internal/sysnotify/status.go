package sysnotify

import (
	"context"
	"database/sql"
	"strconv"
	"time"
)

// KindStatus is one switch with the last time a notice of the kind went out.
type KindStatus struct {
	Kind       Kind       `json:"kind"`
	Enabled    bool       `json:"enabled"`
	LastSentAt *time.Time `json:"lastSentAt"`
}

// Status is what the console shows: the switches, the channels and the
// bounded queue. It never carries a destination or a credential.
type Status struct {
	Version    int64    `json:"version"`
	Configured bool     `json:"configured"`
	Channels   []string `json:"channels"`
	// Kinds lists the switchable kinds in display order.
	Kinds []KindStatus `json:"kinds"`
	// PolicyLastSentAt is the last message a policy sent with the notify
	// node's system target.
	PolicyLastSentAt *time.Time `json:"policyLastSentAt"`
	Pending          int        `json:"pending"`
	Expired          int64      `json:"expired"`
	Dropped          int64      `json:"dropped"`
	LastError        string     `json:"lastError"`
}

// Status reads the switches and the queue.
func (m *Manager) Status(ctx context.Context) (Status, error) {
	settings, err := m.Settings(ctx)
	if err != nil {
		return Status{}, err
	}
	s := Status{Version: settings.Version, Configured: m.Configured(), Channels: m.ChannelKinds()}
	db := m.cfg.DB.Reader()
	last := map[Kind]time.Time{}
	rows, err := db.QueryContext(ctx, `SELECT kind, MAX(sent_at) FROM system_notices WHERE state = 'sent' GROUP BY kind`)
	if err != nil {
		return Status{}, err
	}
	for rows.Next() {
		var kind string
		var at int64
		if err := rows.Scan(&kind, &at); err != nil {
			_ = rows.Close()
			return Status{}, err
		}
		last[Kind(kind)] = time.UnixMilli(at).UTC()
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return Status{}, err
	}
	_ = rows.Close()
	for _, k := range Kinds() {
		ks := KindStatus{Kind: k, Enabled: settings.Kinds[k]}
		if at, ok := last[k]; ok {
			ks.LastSentAt = &at
		}
		s.Kinds = append(s.Kinds, ks)
	}
	if at, ok := last[KindPolicy]; ok {
		s.PolicyLastSentAt = &at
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
