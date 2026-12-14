package auth

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"time"
)

// Errors of the account operations.
var (
	// ErrSessionRequired refuses an account operation by anything but a
	// logged-in user: an API token must never change the password or end
	// sessions.
	ErrSessionRequired = errors.New("auth: a logged-in session is required")
	// ErrCurrentSession refuses to revoke the session that asks; signing out
	// is the way to end it.
	ErrCurrentSession = errors.New("auth: the current session cannot be revoked here")
)

// Session describes a login session without its secret.
type Session struct {
	ID        int64
	CreatedAt time.Time
	ExpiresAt time.Time
	// Current marks the session the request came from.
	Current bool
}

// account returns the user the context's actor stands for.
func account(ctx context.Context) (User, error) {
	a, ok := ActorFrom(ctx)
	if !ok || a.Kind != KindUser {
		return User{}, ErrSessionRequired
	}
	id, err := strconv.ParseInt(a.ID, 10, 64)
	if err != nil {
		return User{}, ErrSessionRequired
	}
	return User{ID: id, Username: a.Name}, nil
}

// ChangePassword replaces the password of the user in ctx after checking the
// current one. Every other session of the user ends and the session of
// currentToken continues under a new token, returned with its expiry. A wrong
// current password is ErrInvalidCredentials and changes nothing; the caller
// audits and rate limits it. The change is audited as account.change_password
// without any password.
func (s *Service) ChangePassword(ctx context.Context, currentToken, current, next string) (token string, expires time.Time, err error) {
	user, err := account(ctx)
	if err != nil {
		return "", time.Time{}, err
	}
	if len(next) < MinPasswordLength {
		return "", time.Time{}, ErrWeakPassword
	}
	var hash string
	err = s.db.Reader().QueryRowContext(ctx, `SELECT password_hash FROM users WHERE id = ?`, user.ID).Scan(&hash)
	if errors.Is(err, sql.ErrNoRows) {
		return "", time.Time{}, ErrUnauthenticated
	}
	if err != nil {
		return "", time.Time{}, fmt.Errorf("auth: look up user: %w", err)
	}
	ok, err := VerifyPassword(current, hash)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("auth: verify password: %w", err)
	}
	if !ok {
		return "", time.Time{}, ErrInvalidCredentials
	}
	newHash, err := HashPassword(next)
	if err != nil {
		return "", time.Time{}, err
	}
	if token, err = randomToken(); err != nil {
		return "", time.Time{}, err
	}
	now := s.now()
	oldSession := hashToken(currentToken)
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		var until int64
		if err := tx.QueryRowContext(ctx, `SELECT expires_at FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > ?`,
			oldSession, user.ID, now.UnixMilli()).Scan(&until); errors.Is(err, sql.ErrNoRows) {
			return ErrUnauthenticated
		} else if err != nil {
			return err
		}
		expires = time.UnixMilli(until)
		if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`,
			newHash, now.UnixMilli(), user.ID); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?`, user.ID, oldSession)
		if err != nil {
			return err
		}
		revoked, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE sessions SET token_hash = ? WHERE token_hash = ?`, hashToken(token), oldSession); err != nil {
			return err
		}
		return s.audit.RecordChange(ctx, tx, "account.change_password", "user:"+user.Username, map[string]any{"revokedSessions": revoked})
	})
	if errors.Is(err, ErrUnauthenticated) {
		return "", time.Time{}, err
	}
	if err != nil {
		return "", time.Time{}, fmt.Errorf("auth: change password: %w", err)
	}
	return token, expires, nil
}

// ListSessions returns the user's unexpired sessions, newest first. The one
// of currentToken is marked.
func (s *Service) ListSessions(ctx context.Context, currentToken string) ([]Session, error) {
	user, err := account(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Reader().QueryContext(ctx,
		`SELECT id, token_hash, created_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC, id DESC`,
		user.ID, s.now().UnixMilli())
	if err != nil {
		return nil, fmt.Errorf("auth: list sessions: %w", err)
	}
	defer func() { _ = rows.Close() }()
	current := hashToken(currentToken)
	sessions := []Session{}
	for rows.Next() {
		var (
			se               Session
			hash             []byte
			created, expires int64
		)
		if err := rows.Scan(&se.ID, &hash, &created, &expires); err != nil {
			return nil, fmt.Errorf("auth: list sessions: %w", err)
		}
		se.CreatedAt, se.ExpiresAt = time.UnixMilli(created).UTC(), time.UnixMilli(expires).UTC()
		se.Current = bytes.Equal(hash, current)
		sessions = append(sessions, se)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("auth: list sessions: %w", err)
	}
	return sessions, nil
}

// RevokeSession ends another session of the user, audited as session.revoke.
// A session of another user is ErrNotFound; the session of currentToken is
// ErrCurrentSession.
func (s *Service) RevokeSession(ctx context.Context, id int64, currentToken string) error {
	user, err := account(ctx)
	if err != nil {
		return err
	}
	current := hashToken(currentToken)
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		var hash []byte
		err := tx.QueryRowContext(ctx, `SELECT token_hash FROM sessions WHERE id = ? AND user_id = ?`, id, user.ID).Scan(&hash)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if bytes.Equal(hash, current) {
			return ErrCurrentSession
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE id = ?`, id); err != nil {
			return err
		}
		return s.audit.RecordChange(ctx, tx, "session.revoke", "session:"+strconv.FormatInt(id, 10), nil)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrCurrentSession) {
		return err
	}
	if err != nil {
		return fmt.Errorf("auth: revoke session: %w", err)
	}
	return nil
}

// RevokeOtherSessions ends every session of the user except the one of
// currentToken and returns how many ended. It is audited as
// session.revoke_others.
func (s *Service) RevokeOtherSessions(ctx context.Context, currentToken string) (int64, error) {
	user, err := account(ctx)
	if err != nil {
		return 0, err
	}
	var n int64
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?`, user.ID, hashToken(currentToken))
		if err != nil {
			return err
		}
		if n, err = res.RowsAffected(); err != nil {
			return err
		}
		return s.audit.RecordChange(ctx, tx, "session.revoke_others", "user:"+user.Username, map[string]any{"revoked": n})
	})
	if err != nil {
		return 0, fmt.Errorf("auth: revoke other sessions: %w", err)
	}
	return n, nil
}
