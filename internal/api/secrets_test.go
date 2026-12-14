package api

import (
	"context"
	"database/sql"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/secretadmin"
)

const secretValue = "https://discord.example/api/webhooks/1/TOP-SECRET-TOKEN" //nolint:gosec // synthetic test value

type secretEnv struct {
	*env
	dir string
}

type secretBody struct {
	Name        string   `json:"name"`
	State       string   `json:"state"`
	Source      string   `json:"source"`
	Protected   bool     `json:"protected"`
	ProtectedBy []string `json:"protectedBy"`
	UsedBy      []struct {
		Kind string `json:"kind"`
		Name string `json:"name"`
	} `json:"usedBy"`
}

func newSecretEnv(t *testing.T, protected map[string][]string) *secretEnv {
	t.Helper()
	dir := t.TempDir()
	e := newEnv(t, func(d *Deps) {
		m, err := secretadmin.New(secretadmin.Config{
			Store: secret.NewStore(dir, secret.WithStoreLookupEnv(func(k string) (string, bool) {
				if k == "LCM_SECRET_FROM_ENV" {
					return "x", true
				}
				return "", false
			})),
			DB: d.DB, Audit: d.Audit, Protected: protected,
		})
		if err != nil {
			t.Fatal(err)
		}
		d.SecretAdmin = m
	})
	return &secretEnv{env: e, dir: dir}
}

func (e *secretEnv) put(c *http.Cookie, name, value, password string) int {
	e.t.Helper()
	return e.do("PUT", "/api/v1/secrets/"+name, map[string]string{"value": value, "password": password}, withSession(c)).Code
}

func (e *secretEnv) list(c *http.Cookie) []secretBody {
	e.t.Helper()
	w := e.do("GET", "/api/v1/secrets", nil, withSession(c))
	wantStatus(e.t, w, http.StatusOK)
	return decode[struct {
		Items []secretBody `json:"items"`
	}](e.t, w).Items
}

func TestSecretsRefuseAPITokens(t *testing.T) {
	e := newSecretEnv(t, nil)
	cookie := e.login()
	_, tok := e.createToken(cookie, "ci")

	wantError(t, e.do("GET", "/api/v1/secrets", nil, withBearer(tok)), http.StatusForbidden, codeForbidden)
	wantError(t, e.do("PUT", "/api/v1/secrets/evil", map[string]string{"value": "v", "password": testPassword}, withBearer(tok)), http.StatusForbidden, codeForbidden)
	wantError(t, e.do("DELETE", "/api/v1/secrets/evil", map[string]any{"password": testPassword}, withBearer(tok)), http.StatusForbidden, codeForbidden)
	wantError(t, e.do("GET", "/api/v1/secrets", nil), http.StatusUnauthorized, codeUnauthenticated)
	if _, err := os.Stat(filepath.Join(e.dir, "evil")); err == nil {
		t.Fatal("a token created a secret")
	}
	if got := e.findAudit("secret.delete"); got.Outcome != audit.OutcomeDenied {
		t.Errorf("audit = %+v", got)
	}
}

func TestSecretsAreWriteOnly(t *testing.T) {
	e := newSecretEnv(t, nil)
	cookie := e.login()

	w := e.do("PUT", "/api/v1/secrets/discord-ops", map[string]string{"value": secretValue + "\n", "password": testPassword}, withSession(cookie))
	wantStatus(t, w, http.StatusCreated)
	if strings.Contains(w.Body.String(), "TOP-SECRET") {
		t.Fatalf("response echoes the value: %s", w.Body.String())
	}
	if got := decode[secretBody](t, w); got.Name != "discord-ops" || got.State != "set" || got.Source != "file" {
		t.Fatalf("created = %+v", got)
	}
	info, err := os.Stat(filepath.Join(e.dir, "discord-ops"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("stat = %v, %v", info, err)
	}
	// The resolver reads what the console wrote, trimmed.
	if v, err := secret.New(e.dir, secret.WithStrict(), secret.WithLookupEnv(func(string) (string, bool) { return "", false })).Get("discord-ops"); err != nil || v.Reveal() != secretValue {
		t.Fatalf("resolver = %q, %v", v.Reveal(), err)
	}

	// Replacing answers 200.
	if code := e.put(cookie, "discord-ops", "second", testPassword); code != http.StatusOK {
		t.Fatalf("replace = %d", code)
	}
	for _, path := range []string{"/api/v1/secrets", "/api/v1/audit"} {
		if body := e.do("GET", path, nil, withSession(cookie)).Body.String(); strings.Contains(body, "TOP-SECRET") || strings.Contains(body, "second\"") {
			t.Fatalf("%s leaks a value: %s", path, body)
		}
	}
	if strings.Contains(e.logs.String(), "TOP-SECRET") {
		t.Fatal("a log line carries the value")
	}
	// Audited by name only.
	create, replace := e.findAudit("secret.create"), e.findAudit("secret.replace")
	if create.Target != "secret:discord-ops" || replace.Target != "secret:discord-ops" {
		t.Fatalf("targets = %q, %q", create.Target, replace.Target)
	}
	if len(create.Details) != 0 || len(replace.Details) != 0 {
		t.Errorf("details = %v, %v", create.Details, replace.Details)
	}
	// A value comes back through no GET.
	wantError(t, e.do("GET", "/api/v1/secrets/discord-ops", nil, withSession(cookie)), http.StatusMethodNotAllowed, codeMethodNotAllowed)
}

func TestSecretsNeedThePassword(t *testing.T) {
	e := newSecretEnv(t, nil)
	cookie := e.login()

	wantError(t, e.do("PUT", "/api/v1/secrets/a", map[string]string{"value": "v", "password": "wrong password"}, withSession(cookie)), http.StatusForbidden, codeReauthFailed)
	wantError(t, e.do("PUT", "/api/v1/secrets/a", map[string]string{"value": "v"}, withSession(cookie)), http.StatusUnprocessableEntity, codeValidation)
	wantError(t, e.do("DELETE", "/api/v1/secrets/a", map[string]any{"password": "wrong password"}, withSession(cookie)), http.StatusForbidden, codeReauthFailed)
	if _, err := os.Stat(filepath.Join(e.dir, "a")); err == nil {
		t.Fatal("secret written without the password")
	}
	denied := e.findAudit("secret.delete")
	if denied.Outcome != audit.OutcomeDenied || strings.Contains(strings.Join(mapStrings(denied.Details), " "), "wrong") {
		t.Errorf("audit = %+v", denied)
	}

	// Failed confirmations are rate limited like logins.
	for range defaultLoginMaxFailures {
		e.put(cookie, "a", "v", "wrong password")
	}
	wantError(t, e.do("PUT", "/api/v1/secrets/a", map[string]string{"value": "v", "password": testPassword}, withSession(cookie)), http.StatusTooManyRequests, codeRateLimited)
}

func mapStrings(m map[string]any) []string {
	var out []string
	for k, v := range m {
		out = append(out, k)
		if s, ok := v.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func TestSecretNamesAreStrict(t *testing.T) {
	e := newSecretEnv(t, nil)
	cookie := e.login()
	for _, name := range []string{".hidden", "..%2Fetc%2Fpasswd", "a%2Fb", "-lead", "has%20space", strings.Repeat("a", 65), "%2E%2E"} {
		w := e.do("PUT", "/api/v1/secrets/"+name, map[string]string{"value": "v", "password": testPassword}, withSession(cookie))
		wantError(t, w, http.StatusUnprocessableEntity, codeValidation)
		w = e.do("DELETE", "/api/v1/secrets/"+name, map[string]any{"password": testPassword}, withSession(cookie))
		if w.Code != http.StatusUnprocessableEntity && w.Code != http.StatusNotFound && w.Code != http.StatusMovedPermanently {
			t.Errorf("delete %q = %d", name, w.Code)
		}
	}
	entries, _ := os.ReadDir(e.dir)
	if len(entries) != 0 {
		t.Fatalf("directory = %v", entries)
	}
	// Values: empty, oversized and binary are refused without echoing them.
	wantError(t, e.do("PUT", "/api/v1/secrets/ok", map[string]string{"value": "  \n", "password": testPassword}, withSession(cookie)), http.StatusUnprocessableEntity, codeValidation)
	big := strings.Repeat("x", secret.MaxValueSize+1)
	w := e.do("PUT", "/api/v1/secrets/ok", map[string]string{"value": big, "password": testPassword}, withSession(cookie))
	wantError(t, w, http.StatusUnprocessableEntity, codeValidation)
	if strings.Contains(w.Body.String(), "xxxx") {
		t.Fatal("error echoes the value")
	}
	wantError(t, e.do("PUT", "/api/v1/secrets/ok", map[string]string{"value": "a\x00b", "password": testPassword}, withSession(cookie)), http.StatusUnprocessableEntity, codeValidation)
}

func TestProtectedSecretsAreHostOnly(t *testing.T) {
	e := newSecretEnv(t, map[string][]string{"security-webhook": {"LCM_SECURITY_WEBHOOK_URL_SECRET"}})
	cookie := e.login()
	if err := os.WriteFile(filepath.Join(e.dir, "security-webhook"), []byte("original\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	w := e.do("PUT", "/api/v1/secrets/security-webhook", map[string]string{"value": "attacker", "password": testPassword}, withSession(cookie))
	wantError(t, w, http.StatusForbidden, codeSecretProtected)
	if got := decode[struct {
		Error struct {
			Details struct {
				Settings []string `json:"settings"`
			} `json:"details"`
		} `json:"error"`
	}](t, w).Error.Details.Settings; len(got) != 1 || got[0] != "LCM_SECURITY_WEBHOOK_URL_SECRET" {
		t.Errorf("settings = %v", got)
	}
	wantError(t, e.do("DELETE", "/api/v1/secrets/security-webhook", map[string]any{"password": testPassword, "force": true}, withSession(cookie)), http.StatusForbidden, codeSecretProtected)
	if b, _ := os.ReadFile(filepath.Join(e.dir, "security-webhook")); string(b) != "original\n" {
		t.Fatalf("protected file changed: %q", b)
	}
	var found bool
	for _, s := range e.list(cookie) {
		if s.Name == "security-webhook" {
			found = true
			if !s.Protected || len(s.ProtectedBy) != 1 {
				t.Errorf("entry = %+v", s)
			}
		}
	}
	if !found {
		t.Fatal("protected secret not listed")
	}
	if got := e.findAudit("secret.put"); got.Outcome != audit.OutcomeDenied {
		t.Errorf("audit = %+v", got)
	}
}

func TestEnvironmentSecretsAreReadOnly(t *testing.T) {
	e := newSecretEnv(t, nil)
	cookie := e.login()
	wantError(t, e.do("PUT", "/api/v1/secrets/from-env", map[string]string{"value": "v", "password": testPassword}, withSession(cookie)), http.StatusConflict, codeSecretEnvironment)
	wantError(t, e.do("DELETE", "/api/v1/secrets/from-env", map[string]any{"password": testPassword}, withSession(cookie)), http.StatusConflict, codeSecretEnvironment)
	wantError(t, e.do("DELETE", "/api/v1/secrets/absent", map[string]any{"password": testPassword}, withSession(cookie)), http.StatusNotFound, codeNotFound)
}

func TestDeleteRefusedWhileReferenced(t *testing.T) {
	e := newSecretEnv(t, nil)
	cookie := e.login()
	if code := e.put(cookie, "discord-ops", "v", testPassword); code != http.StatusCreated {
		t.Fatalf("create = %d", code)
	}
	err := e.srv.db.Write(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO policy_versions (name, version, document, modules, created_at, created_by_kind, created_by_id, created_by_name)
			VALUES ('notify-deploys', 1, ?, '{}', 1, 'user', '1', 'admin')`,
			`{"kind":"Policy","spec":{"nodes":[{"id":"n","type":"notify","props":{"target":"discord","urlSecret":"discord-ops","headerSecrets":{"X-Key":"api-key"}}}]}}`)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	var ours secretBody
	for _, s := range e.list(cookie) {
		switch s.Name {
		case "discord-ops":
			ours = s
		case "api-key":
			if s.State != "missing" || len(s.UsedBy) != 1 {
				t.Errorf("api-key = %+v", s)
			}
		}
	}
	if len(ours.UsedBy) != 1 || ours.UsedBy[0].Kind != "policy" || ours.UsedBy[0].Name != "notify-deploys" {
		t.Fatalf("usedBy = %+v", ours.UsedBy)
	}

	w := e.do("DELETE", "/api/v1/secrets/discord-ops", map[string]any{"password": testPassword}, withSession(cookie))
	wantError(t, w, http.StatusConflict, codeSecretInUse)
	if _, err := os.Stat(filepath.Join(e.dir, "discord-ops")); err != nil {
		t.Fatal("referenced secret was deleted")
	}
	wantStatus(t, e.do("DELETE", "/api/v1/secrets/discord-ops", map[string]any{"password": testPassword, "force": true, "reason": "retired"}, withSession(cookie)), http.StatusNoContent)
	if _, err := os.Stat(filepath.Join(e.dir, "discord-ops")); err == nil {
		t.Fatal("forced delete left the file")
	}
	got := e.findAudit("secret.delete")
	if got.Target != "secret:discord-ops" || got.Details["force"] != true || got.Details["reason"] != "retired" {
		t.Errorf("audit = %+v", got)
	}
}
