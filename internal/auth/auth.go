package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ACaccel/lcm/internal/store"
)

// Errors returned by Service.
var (
	ErrInvalidCredentials = errors.New("auth: invalid credentials")
	ErrUnauthenticated    = errors.New("auth: unauthenticated")
	ErrNotFound           = errors.New("auth: not found")
	ErrWeakPassword       = fmt.Errorf("auth: password must be at least %d characters", MinPasswordLength)
	ErrInvalidName        = errors.New("auth: name must be 1-64 characters")
	ErrInvalidScope       = errors.New("auth: scope must be admin or ingest")
	ErrInvalidUsername    = errors.New("auth: username must be 1-64 characters")
	// ErrTokenActor refuses token management by an API token: a leaked
	// token must never be able to mint or revoke tokens.
	ErrTokenActor = errors.New("auth: API tokens cannot manage tokens")
)

const (
	maxNameLen = 64

	// tokenPrefix makes API tokens recognizable in logs and secret scanners.
	tokenPrefix = "lcm_"

	// lastUsedGranularity bounds how often a busy token causes a write.
	lastUsedGranularity = time.Minute
)

// Option customizes a Service.
type Option func(*Service)

// WithClock replaces the time source, for tests.
func WithClock(now func() time.Time) Option {
	return func(s *Service) { s.now = now }
}

// Auditor records the audit entry of a successful change inside the
// transaction of the change, so that both commit or roll back together.
// The actor comes from ctx; details never contain secrets. *audit.Log
// implements it.
type Auditor interface {
	RecordChange(ctx context.Context, tx *sql.Tx, action, target string, details map[string]any) error
}

// Service manages the user account, sessions and API tokens. Every change
// is audited in its own transaction.
type Service struct {
	db         *store.DB
	audit      Auditor
	now        func() time.Time
	sessionTTL time.Duration
	// dummyHash is verified when the username is unknown so that the response
	// time does not reveal which usernames exist. It is hashed on first use:
	// doing it at startup would cost every process a 19 MiB memory spike.
	dummyOnce sync.Once
	dummyHash string
	dummyErr  error
}

func (s *Service) dummy() (string, error) {
	s.dummyOnce.Do(func() { s.dummyHash, s.dummyErr = HashPassword("unused-placeholder-password") })
	return s.dummyHash, s.dummyErr
}

// NewService returns a Service whose sessions live for sessionTTL.
func NewService(db *store.DB, audit Auditor, sessionTTL time.Duration, opts ...Option) (*Service, error) {
	if db == nil || audit == nil {
		return nil, errors.New("auth: DB and Auditor are required")
	}
	s := &Service{db: db, audit: audit, now: time.Now, sessionTTL: sessionTTL}
	for _, o := range opts {
		o(s)
	}
	return s, nil
}

// User is a login account.
type User struct {
	ID       int64
	Username string
}

func (u User) actor() Actor {
	return Actor{Kind: KindUser, ID: strconv.FormatInt(u.ID, 10), Name: u.Username}
}

// Actor returns the actor representing the user.
func (u User) Actor() Actor { return u.actor() }

// SetPassword creates the user or replaces its password, and ends all of the
// user's sessions. It reports whether the user was created. The change is
// audited as admin.set_password.
func (s *Service) SetPassword(ctx context.Context, username, password string) (created bool, err error) {
	if l := len(username); l == 0 || l > maxNameLen {
		return false, ErrInvalidUsername
	}
	if len(password) < MinPasswordLength {
		return false, ErrWeakPassword
	}
	hash, err := HashPassword(password)
	if err != nil {
		return false, err
	}
	now := s.now().UnixMilli()
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		var id int64
		switch err := tx.QueryRowContext(ctx, `SELECT id FROM users WHERE username = ?`, username).Scan(&id); {
		case errors.Is(err, sql.ErrNoRows):
			created = true
			if _, err = tx.ExecContext(ctx,
				`INSERT INTO users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)`,
				username, hash, now, now); err != nil {
				return err
			}
		case err != nil:
			return err
		default:
			if _, err := tx.ExecContext(ctx,
				`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`, hash, now, id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, id); err != nil {
				return err
			}
		}
		return s.audit.RecordChange(ctx, tx, "admin.set_password", "user:"+username, map[string]any{"created": created})
	})
	if err != nil {
		return false, fmt.Errorf("auth: set password: %w", err)
	}
	return created, nil
}

// Login verifies the credentials and opens a session. It returns the opaque
// session token (shown once) and its expiry. The session is audited as
// auth.login by the user, with details added to the entry; a refused login
// changes nothing and is left to the caller to audit.
func (s *Service) Login(ctx context.Context, username, password string, details map[string]any) (token string, expires time.Time, user User, err error) {
	var hash string
	user.Username = username
	qerr := s.db.Reader().QueryRowContext(ctx,
		`SELECT id, username, password_hash FROM users WHERE username = ?`, username).
		Scan(&user.ID, &user.Username, &hash)
	known := qerr == nil
	if qerr != nil && !errors.Is(qerr, sql.ErrNoRows) {
		return "", time.Time{}, User{}, fmt.Errorf("auth: look up user: %w", qerr)
	}
	if !known {
		if hash, err = s.dummy(); err != nil {
			return "", time.Time{}, User{}, err
		}
	}
	ok, verr := VerifyPassword(password, hash)
	if verr != nil {
		return "", time.Time{}, User{}, fmt.Errorf("auth: verify password: %w", verr)
	}
	if !known || !ok {
		return "", time.Time{}, User{}, ErrInvalidCredentials
	}

	token, err = randomToken()
	if err != nil {
		return "", time.Time{}, User{}, err
	}
	now := s.now()
	expires = now.Add(s.sessionTTL)
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		// Opportunistic cleanup keeps the table small without a janitor.
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at <= ?`, now.UnixMilli()); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
			hashToken(token), user.ID, now.UnixMilli(), expires.UnixMilli()); err != nil {
			return err
		}
		return s.audit.RecordChange(WithActor(ctx, user.actor()), tx, "auth.login", "", details)
	})
	if err != nil {
		return "", time.Time{}, User{}, fmt.Errorf("auth: create session: %w", err)
	}
	return token, expires, user, nil
}

// CheckPassword reports whether password is the current password of the user
// with the given id, without opening a session. Sensitive actions use it to
// ask a logged-in user for the password again. It changes nothing; counting
// failures is the caller's job. A mismatch is (false, nil).
func (s *Service) CheckPassword(ctx context.Context, userID int64, password string) (bool, error) {
	var hash string
	err := s.db.Reader().QueryRowContext(ctx, `SELECT password_hash FROM users WHERE id = ?`, userID).Scan(&hash)
	known := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, fmt.Errorf("auth: look up user: %w", err)
	}
	if !known {
		if hash, err = s.dummy(); err != nil {
			return false, err
		}
	}
	ok, err := VerifyPassword(password, hash)
	if err != nil {
		return false, fmt.Errorf("auth: verify password: %w", err)
	}
	return known && ok, nil
}

// Session resolves a session token to its user.
func (s *Service) Session(ctx context.Context, token string) (User, error) {
	u, _, err := s.SessionExpiry(ctx, token)
	return u, err
}

// SessionExpiry is Session that also returns when the session expires, so
// that long-lived connections can end with it.
func (s *Service) SessionExpiry(ctx context.Context, token string) (User, time.Time, error) {
	if token == "" {
		return User{}, time.Time{}, ErrUnauthenticated
	}
	var (
		u       User
		expires int64
	)
	err := s.db.Reader().QueryRowContext(ctx,
		`SELECT u.id, u.username, s.expires_at
		   FROM sessions s JOIN users u ON u.id = s.user_id
		  WHERE s.token_hash = ?`, hashToken(token)).Scan(&u.ID, &u.Username, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, time.Time{}, ErrUnauthenticated
	}
	if err != nil {
		return User{}, time.Time{}, fmt.Errorf("auth: look up session: %w", err)
	}
	until := time.UnixMilli(expires)
	if !s.now().Before(until) {
		return User{}, time.Time{}, ErrUnauthenticated
	}
	return u, until, nil
}

// Logout deletes the session, audited as auth.logout by the actor in ctx.
// Unknown tokens are ignored.
func (s *Service) Logout(ctx context.Context, token string) error {
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, hashToken(token)); err != nil {
			return err
		}
		return s.audit.RecordChange(ctx, tx, "auth.logout", "", nil)
	})
	if err != nil {
		return fmt.Errorf("auth: logout: %w", err)
	}
	return nil
}

// Scope limits what an API token may do. Sessions are always ScopeAdmin.
type Scope string

// Token scopes.
const (
	// ScopeAdmin allows the whole API except token and user management.
	ScopeAdmin Scope = "admin"
	// ScopeIngest allows only the endpoints that feed LCM from outside:
	// alert hooks, heartbeats and webhook triggers.
	ScopeIngest Scope = "ingest"
)

// Valid reports whether s is a known scope.
func (s Scope) Valid() bool { return s == ScopeAdmin || s == ScopeIngest }

// Token describes an API token without its secret.
type Token struct {
	ID         int64
	Name       string
	Scope      Scope
	CreatedAt  time.Time
	LastUsedAt *time.Time
	RevokedAt  *time.Time
}

// manager refuses token management by an API token.
func manager(ctx context.Context) error {
	if a, ok := ActorFrom(ctx); ok && a.Kind == KindToken {
		return ErrTokenActor
	}
	return nil
}

// CreateToken issues a new API token, audited as token.create. The secret
// is returned only here. An empty scope selects ScopeAdmin.
func (s *Service) CreateToken(ctx context.Context, name string, scope Scope) (Token, string, error) {
	if err := manager(ctx); err != nil {
		return Token{}, "", err
	}
	name = strings.TrimSpace(name)
	if l := len(name); l == 0 || l > maxNameLen {
		return Token{}, "", ErrInvalidName
	}
	if scope == "" {
		scope = ScopeAdmin
	}
	if !scope.Valid() {
		return Token{}, "", ErrInvalidScope
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return Token{}, "", fmt.Errorf("auth: generate token: %w", err)
	}
	secret := tokenPrefix + base64.RawURLEncoding.EncodeToString(raw)
	now := s.now()
	t := Token{Name: name, Scope: scope, CreatedAt: now.UTC().Truncate(time.Millisecond)}
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx,
			`INSERT INTO api_tokens (name, token_hash, scope, created_at) VALUES (?, ?, ?, ?)`,
			name, hashToken(secret), string(scope), now.UnixMilli())
		if err != nil {
			return err
		}
		if t.ID, err = res.LastInsertId(); err != nil {
			return err
		}
		return s.audit.RecordChange(ctx, tx, "token.create", "token:"+strconv.FormatInt(t.ID, 10),
			map[string]any{"name": name, "scope": string(scope)})
	})
	if err != nil {
		return Token{}, "", fmt.Errorf("auth: create token: %w", err)
	}
	return t, secret, nil
}

// ListTokens returns all tokens, newest first.
func (s *Service) ListTokens(ctx context.Context) ([]Token, error) {
	rows, err := s.db.Reader().QueryContext(ctx,
		`SELECT id, name, scope, created_at, last_used_at, revoked_at FROM api_tokens ORDER BY id DESC`)
	if err != nil {
		return nil, fmt.Errorf("auth: list tokens: %w", err)
	}
	defer func() { _ = rows.Close() }()
	tokens := []Token{}
	for rows.Next() {
		var (
			t                 Token
			scope             string
			created           int64
			lastUsed, revoked sql.NullInt64
		)
		if err := rows.Scan(&t.ID, &t.Name, &scope, &created, &lastUsed, &revoked); err != nil {
			return nil, fmt.Errorf("auth: list tokens: %w", err)
		}
		t.Scope = Scope(scope)
		t.CreatedAt = time.UnixMilli(created).UTC()
		t.LastUsedAt = optTime(lastUsed)
		t.RevokedAt = optTime(revoked)
		tokens = append(tokens, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("auth: list tokens: %w", err)
	}
	return tokens, nil
}

// RevokeToken revokes a token, audited as token.revoke. Revoking an
// already revoked token succeeds, is audited again and keeps the original
// revocation time.
func (s *Service) RevokeToken(ctx context.Context, id int64) error {
	if err := manager(ctx); err != nil {
		return err
	}
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx,
			`UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
			s.now().UnixMilli(), id)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			var one int
			err = tx.QueryRowContext(ctx, `SELECT 1 FROM api_tokens WHERE id = ?`, id).Scan(&one)
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			if err != nil {
				return err
			}
		}
		return s.audit.RecordChange(ctx, tx, "token.revoke", "token:"+strconv.FormatInt(id, 10), nil)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrTokenActor) {
		return err
	}
	if err != nil {
		return fmt.Errorf("auth: revoke token: %w", err)
	}
	return nil
}

// VerifyToken authenticates an API token and returns its actor. The last-used
// timestamp is refreshed at most once per minute.
func (s *Service) VerifyToken(ctx context.Context, secret string) (Actor, error) {
	actor, _, err := s.VerifyTokenScope(ctx, secret)
	return actor, err
}

// VerifyTokenScope is VerifyToken that also returns the token's scope.
func (s *Service) VerifyTokenScope(ctx context.Context, secret string) (Actor, Scope, error) {
	if !strings.HasPrefix(secret, tokenPrefix) {
		return Actor{}, "", ErrUnauthenticated
	}
	var (
		id       int64
		name     string
		scope    string
		lastUsed sql.NullInt64
		revoked  sql.NullInt64
	)
	err := s.db.Reader().QueryRowContext(ctx,
		`SELECT id, name, scope, last_used_at, revoked_at FROM api_tokens WHERE token_hash = ?`,
		hashToken(secret)).Scan(&id, &name, &scope, &lastUsed, &revoked)
	if errors.Is(err, sql.ErrNoRows) {
		return Actor{}, "", ErrUnauthenticated
	}
	if err != nil {
		return Actor{}, "", fmt.Errorf("auth: look up token: %w", err)
	}
	if revoked.Valid {
		return Actor{}, "", ErrUnauthenticated
	}
	now := s.now()
	if !lastUsed.Valid || now.Sub(time.UnixMilli(lastUsed.Int64)) >= lastUsedGranularity {
		err := s.db.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, now.UnixMilli(), id)
			return err
		})
		if err != nil {
			return Actor{}, "", fmt.Errorf("auth: update token usage: %w", err)
		}
	}
	return Actor{Kind: KindToken, ID: strconv.FormatInt(id, 10), Name: name}, Scope(scope), nil
}

func optTime(n sql.NullInt64) *time.Time {
	if !n.Valid {
		return nil
	}
	t := time.UnixMilli(n.Int64).UTC()
	return &t
}

func hashToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func randomToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("auth: generate token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}
