package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/audit"
)

const newPassword = "a brand new password"

func (e *env) sessions(c *http.Cookie) []map[string]any {
	e.t.Helper()
	w := e.do("GET", "/api/v1/auth/sessions", nil, withSession(c))
	wantStatus(e.t, w, http.StatusOK)
	return decode[struct {
		Items []map[string]any `json:"items"`
	}](e.t, w).Items
}

func TestChangePassword(t *testing.T) {
	e := newEnv(t)
	here, there := e.login(), e.login()
	body := map[string]string{"currentPassword": testPassword, "newPassword": newPassword}
	w := e.do("POST", "/api/v1/auth/password", body, withSession(here))
	wantStatus(t, w, http.StatusNoContent)

	// This browser continues under a rotated cookie; the other one is signed out.
	var rotated *http.Cookie
	for _, c := range w.Result().Cookies() {
		if c.Name == sessionCookie {
			rotated = c
		}
	}
	if rotated == nil || rotated.Value == here.Value || !rotated.HttpOnly || rotated.MaxAge <= 0 {
		t.Fatalf("rotated cookie %+v", rotated)
	}
	wantStatus(t, e.do("GET", "/api/v1/auth/me", nil, withSession(rotated)), http.StatusOK)
	wantError(t, e.do("GET", "/api/v1/auth/me", nil, withSession(here)), http.StatusUnauthorized, codeUnauthenticated)
	wantError(t, e.do("GET", "/api/v1/auth/me", nil, withSession(there)), http.StatusUnauthorized, codeUnauthenticated)

	wantStatus(t, e.do("POST", "/api/v1/auth/login", map[string]string{"username": "admin", "password": newPassword}), http.StatusOK)
	wantError(t, e.do("POST", "/api/v1/auth/login", map[string]string{"username": "admin", "password": testPassword}), http.StatusUnauthorized, codeInvalidCredentials)

	entry := e.findAudit("account.change_password")
	if entry.Outcome != audit.OutcomeOK || entry.Actor.Name != "admin" || entry.Target != "user:admin" {
		t.Errorf("audit %+v", entry)
	}
	for _, en := range e.auditEntries() {
		raw := string(mustJSON(t, en))
		for _, secret := range []string{testPassword, newPassword, rotated.Value, here.Value} {
			if strings.Contains(raw, secret) {
				t.Errorf("a secret reached the audit entry %s", en.Action)
			}
		}
	}
}

func TestChangePasswordRefusals(t *testing.T) {
	e := newEnv(t)
	c := e.login()
	do := func(body any, opts ...reqOpt) *httptest.ResponseRecorder {
		return e.do("POST", "/api/v1/auth/password", body, opts...)
	}

	wantError(t, do(map[string]string{"currentPassword": "wrong password!!", "newPassword": newPassword}, withSession(c)), http.StatusUnprocessableEntity, codeValidation)
	if en := e.findAudit("account.change_password"); en.Outcome != audit.OutcomeDenied || en.Actor.Name != "admin" {
		t.Errorf("denied attempt audit %+v", en)
	}
	wantError(t, do(map[string]string{"currentPassword": testPassword, "newPassword": "short"}, withSession(c)), http.StatusUnprocessableEntity, codeValidation)
	for _, body := range []string{``, `{`, `{"currentPassword":"x"}`, `{"currentPassword":"x","newPassword":"y","extra":1}`} {
		wantError(t, do(body, withSession(c)), http.StatusBadRequest, codeBadRequest)
	}
	// Nothing changed: the session and the password are as before.
	wantStatus(t, e.do("GET", "/api/v1/auth/me", nil, withSession(c)), http.StatusOK)
	wantStatus(t, e.do("POST", "/api/v1/auth/login", map[string]string{"username": "admin", "password": testPassword}), http.StatusOK)

	// Without a session, and by an API token of either scope, it is refused.
	wantError(t, do(map[string]string{"currentPassword": testPassword, "newPassword": newPassword}), http.StatusUnauthorized, codeUnauthenticated)
	_, tok := e.createToken(c, "ci")
	wantError(t, do(map[string]string{"currentPassword": testPassword, "newPassword": newPassword}, withBearer(tok)), http.StatusForbidden, codeForbidden)
	if en := e.findAudit("account.change_password"); en.Outcome != audit.OutcomeDenied || en.Actor.Kind != "token" {
		t.Errorf("token attempt audit %+v", en)
	}
	wantStatus(t, e.do("POST", "/api/v1/auth/login", map[string]string{"username": "admin", "password": testPassword}), http.StatusOK)
}

func TestChangePasswordRateLimited(t *testing.T) {
	e := newEnv(t)
	c := e.login()
	wrong := map[string]string{"currentPassword": "wrong password!!", "newPassword": newPassword}
	for range defaultLoginMaxFailures {
		wantError(t, e.do("POST", "/api/v1/auth/password", wrong, withSession(c)), http.StatusUnprocessableEntity, codeValidation)
	}
	// Even the right password is refused while the budget is used up.
	w := e.do("POST", "/api/v1/auth/password", map[string]string{"currentPassword": testPassword, "newPassword": newPassword}, withSession(c))
	wantError(t, w, http.StatusTooManyRequests, codeRateLimited)
	if n, err := strconv.Atoi(w.Header().Get("Retry-After")); err != nil || n <= 0 {
		t.Errorf("Retry-After = %q", w.Header().Get("Retry-After"))
	}
	// Failed logins are counted apart: this did not block logging in.
	wantStatus(t, e.do("POST", "/api/v1/auth/login", map[string]string{"username": "admin", "password": testPassword}), http.StatusOK)
}

func TestSessionsEndpoints(t *testing.T) {
	e := newEnv(t)
	first, second, third := e.login(), e.login(), e.login()
	list := e.sessions(second)
	if len(list) != 3 {
		t.Fatalf("sessions %v", list)
	}
	var currentID, otherID float64
	for _, s := range list {
		if s["current"] == true {
			currentID = s["id"].(float64)
		} else {
			otherID = s["id"].(float64)
		}
		if s["createdAt"] == nil || s["expiresAt"] == nil {
			t.Errorf("session %v", s)
		}
		if _, leaked := s["token"]; leaked {
			t.Error("a session token was listed")
		}
	}
	id := func(v float64) string { return "/api/v1/auth/sessions/" + strconv.FormatInt(int64(v), 10) }
	wantError(t, e.do("DELETE", id(currentID), nil, withSession(second)), http.StatusConflict, codeConflict)
	wantError(t, e.do("DELETE", "/api/v1/auth/sessions/999999", nil, withSession(second)), http.StatusNotFound, codeNotFound)
	wantError(t, e.do("DELETE", "/api/v1/auth/sessions/abc", nil, withSession(second)), http.StatusNotFound, codeNotFound)
	wantStatus(t, e.do("DELETE", id(otherID), nil, withSession(second)), http.StatusNoContent)
	if n := len(e.sessions(second)); n != 2 {
		t.Fatalf("after revoking one: %d sessions", n)
	}
	if en := e.findAudit("session.revoke"); en.Outcome != audit.OutcomeOK || en.Target != "session:"+strconv.FormatInt(int64(otherID), 10) {
		t.Errorf("audit %+v", en)
	}

	w := e.do("POST", "/api/v1/auth/revoke-other-sessions", nil, withSession(second))
	wantStatus(t, w, http.StatusOK)
	if got := decode[map[string]float64](t, w)["revoked"]; got != 1 {
		t.Errorf("revoked %v", got)
	}
	wantStatus(t, e.do("GET", "/api/v1/auth/me", nil, withSession(second)), http.StatusOK)
	for _, gone := range []*http.Cookie{first, third} {
		wantError(t, e.do("GET", "/api/v1/auth/me", nil, withSession(gone)), http.StatusUnauthorized, codeUnauthenticated)
	}
	if n := len(e.sessions(second)); n != 1 {
		t.Errorf("%d sessions left", n)
	}
	if en := e.findAudit("session.revoke_others"); en.Outcome != audit.OutcomeOK {
		t.Errorf("audit %+v", en)
	}

	// Tokens cannot list or end sessions, whatever their scope.
	_, tok := e.createToken(second, "ci")
	wantError(t, e.do("GET", "/api/v1/auth/sessions", nil, withBearer(tok)), http.StatusForbidden, codeForbidden)
	wantError(t, e.do("POST", "/api/v1/auth/revoke-other-sessions", nil, withBearer(tok)), http.StatusForbidden, codeForbidden)
	wantError(t, e.do("DELETE", id(currentID), nil, withBearer(tok)), http.StatusForbidden, codeForbidden)
	wantError(t, e.do("GET", "/api/v1/auth/sessions", nil), http.StatusUnauthorized, codeUnauthenticated)
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
