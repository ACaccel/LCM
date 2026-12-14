package auth_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/store/storetest"
)

// account is a user with sessions on two browsers.
type account struct {
	svc          *auth.Service
	clock        *fakeClock
	log          *audit.Log
	ctx          context.Context
	here, there  string // session tokens
	otherAccount auth.User
}

func newAccount(t *testing.T) *account {
	t.Helper()
	clock := &fakeClock{t: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	db := storetest.Open(t)
	log := audit.New(db, audit.WithClock(clock.Now))
	svc, err := auth.NewService(db, log, time.Hour, auth.WithClock(clock.Now))
	if err != nil {
		t.Fatal(err)
	}
	cli := auth.WithActor(context.Background(), auth.CLI)
	for _, name := range []string{"admin", "second"} {
		if _, err := svc.SetPassword(cli, name, testPassword); err != nil {
			t.Fatal(err)
		}
	}
	a := &account{svc: svc, clock: clock, log: log}
	var user auth.User
	if a.here, _, user, err = svc.Login(cli, "admin", testPassword, nil); err != nil {
		t.Fatal(err)
	}
	clock.Advance(time.Minute)
	if a.there, _, _, err = svc.Login(cli, "admin", testPassword, nil); err != nil {
		t.Fatal(err)
	}
	a.ctx = auth.WithActor(context.Background(), user.Actor())
	if _, _, a.otherAccount, err = svc.Login(cli, "second", testPassword, nil); err != nil {
		t.Fatal(err)
	}
	return a
}

func (a *account) auditText(t *testing.T) string {
	t.Helper()
	entries, err := a.log.List(a.ctx, 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	for _, e := range entries {
		b.WriteString(e.Action + " " + e.Target + " ")
		b.WriteString(string(mustMarshal(t, e.Details)) + "\n")
	}
	return b.String()
}

func TestChangePasswordEndsTheOtherSessionsAndRotatesTheCurrent(t *testing.T) {
	a := newAccount(t)
	token, expires, err := a.svc.ChangePassword(a.ctx, a.here, testPassword, "a brand new password")
	if err != nil {
		t.Fatal(err)
	}
	if token == "" || token == a.here || expires.IsZero() {
		t.Fatalf("token %q expires %v", token, expires)
	}
	// The old token of this browser and the other browser are gone; the new token works.
	for name, old := range map[string]string{"this browser's old token": a.here, "the other browser": a.there} {
		if _, err := a.svc.Session(context.Background(), old); !errors.Is(err, auth.ErrUnauthenticated) {
			t.Errorf("%s still works: %v", name, err)
		}
	}
	user, err := a.svc.Session(context.Background(), token)
	if err != nil || user.Username != "admin" {
		t.Fatalf("new session %+v %v", user, err)
	}
	// The expiry of the session did not move.
	if _, until, err := a.svc.SessionExpiry(context.Background(), token); err != nil || !until.Equal(expires) {
		t.Errorf("expiry %v, want %v (%v)", until, expires, err)
	}
	// The new password logs in, the old one does not.
	if _, _, _, err := a.svc.Login(context.Background(), "admin", "a brand new password", nil); err != nil {
		t.Errorf("new password: %v", err)
	}
	if _, _, _, err := a.svc.Login(context.Background(), "admin", testPassword, nil); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("old password: %v", err)
	}
	// Another account's session is untouched.
	if sessions, err := a.svc.ListSessions(auth.WithActor(context.Background(), a.otherAccount.Actor()), "x"); err != nil || len(sessions) != 1 {
		t.Errorf("other account: %v %v", sessions, err)
	}
	text := a.auditText(t)
	if !strings.Contains(text, "account.change_password user:admin") || !strings.Contains(text, `"revokedSessions":1`) {
		t.Errorf("audit:\n%s", text)
	}
	for _, secret := range []string{testPassword, "a brand new password", token, a.here} {
		if strings.Contains(text, secret) {
			t.Errorf("a secret reached the audit log: %q", secret)
		}
	}
}

func TestChangePasswordRefusals(t *testing.T) {
	a := newAccount(t)
	if _, _, err := a.svc.ChangePassword(a.ctx, a.here, "wrong password", "a brand new password"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Errorf("wrong current password: %v", err)
	}
	if _, _, err := a.svc.ChangePassword(a.ctx, a.here, testPassword, "short"); !errors.Is(err, auth.ErrWeakPassword) {
		t.Errorf("weak password: %v", err)
	}
	// A session of another account, or one that expired, cannot be the current one.
	if _, _, err := a.svc.ChangePassword(a.ctx, "no such session", testPassword, "a brand new password"); !errors.Is(err, auth.ErrUnauthenticated) {
		t.Errorf("unknown session: %v", err)
	}
	// Nothing changed: both sessions and the old password remain.
	if _, err := a.svc.Session(a.ctx, a.there); err != nil {
		t.Errorf("a refusal ended a session: %v", err)
	}
	if _, _, _, err := a.svc.Login(a.ctx, "admin", testPassword, nil); err != nil {
		t.Errorf("a refusal changed the password: %v", err)
	}
	// Tokens and the CLI are not a logged-in user.
	token := auth.WithActor(context.Background(), auth.Actor{Kind: auth.KindToken, ID: "1", Name: "ci"})
	for name, ctx := range map[string]context.Context{"token": token, "cli": auth.WithActor(context.Background(), auth.CLI), "nobody": context.Background()} {
		if _, _, err := a.svc.ChangePassword(ctx, a.here, testPassword, "a brand new password"); !errors.Is(err, auth.ErrSessionRequired) {
			t.Errorf("%s: %v", name, err)
		}
		if _, err := a.svc.ListSessions(ctx, a.here); !errors.Is(err, auth.ErrSessionRequired) {
			t.Errorf("%s list: %v", name, err)
		}
		if err := a.svc.RevokeSession(ctx, 1, a.here); !errors.Is(err, auth.ErrSessionRequired) {
			t.Errorf("%s revoke: %v", name, err)
		}
		if _, err := a.svc.RevokeOtherSessions(ctx, a.here); !errors.Is(err, auth.ErrSessionRequired) {
			t.Errorf("%s revoke others: %v", name, err)
		}
	}
}

func TestSessionsListAndRevoke(t *testing.T) {
	a := newAccount(t)
	sessions, err := a.svc.ListSessions(a.ctx, a.here)
	if err != nil || len(sessions) != 2 {
		t.Fatalf("%+v %v", sessions, err)
	}
	// Newest first; only the asking one is current.
	if sessions[0].Current || !sessions[1].Current || !sessions[0].CreatedAt.After(sessions[1].CreatedAt) {
		t.Errorf("sessions %+v", sessions)
	}
	if !sessions[0].ExpiresAt.After(sessions[0].CreatedAt) {
		t.Errorf("expiry %+v", sessions[0])
	}
	if err := a.svc.RevokeSession(a.ctx, sessions[1].ID, a.here); !errors.Is(err, auth.ErrCurrentSession) {
		t.Errorf("revoking the current session: %v", err)
	}
	if err := a.svc.RevokeSession(a.ctx, 99999, a.here); !errors.Is(err, auth.ErrNotFound) {
		t.Errorf("unknown session: %v", err)
	}
	// Another account's session id is not found, not revealed.
	otherSessions, _ := a.svc.ListSessions(auth.WithActor(context.Background(), a.otherAccount.Actor()), "x")
	if err := a.svc.RevokeSession(a.ctx, otherSessions[0].ID, a.here); !errors.Is(err, auth.ErrNotFound) {
		t.Errorf("another account's session: %v", err)
	}
	if err := a.svc.RevokeSession(a.ctx, sessions[0].ID, a.here); err != nil {
		t.Fatal(err)
	}
	if _, err := a.svc.Session(a.ctx, a.there); !errors.Is(err, auth.ErrUnauthenticated) {
		t.Errorf("the revoked session works: %v", err)
	}
	if _, err := a.svc.Session(a.ctx, a.here); err != nil {
		t.Errorf("the current session ended: %v", err)
	}
	if !strings.Contains(a.auditText(t), "session.revoke session:") {
		t.Errorf("audit:\n%s", a.auditText(t))
	}
}

func TestExpiredSessionsAreNotListed(t *testing.T) {
	a := newAccount(t)
	a.clock.Advance(59*time.Minute + 30*time.Second) // the first login expired, the second (a minute later) not yet
	sessions, err := a.svc.ListSessions(a.ctx, a.there)
	if err != nil || len(sessions) != 1 || !sessions[0].Current {
		t.Fatalf("%+v %v", sessions, err)
	}
}

func TestRevokeOtherSessions(t *testing.T) {
	a := newAccount(t)
	cli := auth.WithActor(context.Background(), auth.CLI)
	third, _, _, err := a.svc.Login(cli, "admin", testPassword, nil)
	if err != nil {
		t.Fatal(err)
	}
	n, err := a.svc.RevokeOtherSessions(a.ctx, a.here)
	if err != nil || n != 2 {
		t.Fatalf("revoked %d: %v", n, err)
	}
	for _, gone := range []string{a.there, third} {
		if _, err := a.svc.Session(a.ctx, gone); !errors.Is(err, auth.ErrUnauthenticated) {
			t.Errorf("session still works: %v", err)
		}
	}
	if _, err := a.svc.Session(a.ctx, a.here); err != nil {
		t.Errorf("the current session ended: %v", err)
	}
	if !strings.Contains(a.auditText(t), `session.revoke_others user:admin {"revoked":2}`) {
		t.Errorf("audit:\n%s", a.auditText(t))
	}
	// With nothing else to end, it succeeds and says so.
	if n, err := a.svc.RevokeOtherSessions(a.ctx, a.here); err != nil || n != 0 {
		t.Errorf("again: %d %v", n, err)
	}
}

func mustMarshal(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
