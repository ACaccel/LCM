package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Marker returns when the named one-time marker was set. A marker records
// that the server did something once for this database, so that it does not
// do it again after the operator undid it.
func (d *DB) Marker(ctx context.Context, name string) (time.Time, bool, error) {
	var ms int64
	err := d.Reader().QueryRowContext(ctx, `SELECT set_at FROM server_markers WHERE name = ?`, name).Scan(&ms)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, err
	}
	return time.UnixMilli(ms).UTC(), true, nil
}

// SetMarker sets the named marker at the given time; an existing marker keeps
// its first time.
func (d *DB) SetMarker(ctx context.Context, name string, at time.Time) error {
	return d.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO server_markers (name, set_at) VALUES (?, ?) ON CONFLICT (name) DO NOTHING`, name, at.UnixMilli())
		return err
	})
}
