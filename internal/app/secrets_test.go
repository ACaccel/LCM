package app_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/config"
)

const secretsTestPassword = "correct horse battery"

// The console writes secrets into the directory the resolver reads, and the
// secrets that server settings name stay host-only, whichever way the setting
// reaches the server.
func TestConsoleSecretsAndHostManagedNames(t *testing.T) {
	t.Setenv("LCM_HEARTBEAT_URL_SECRET", "heartbeat-url")
	h := newHarness(t, func(o *testOpts) {
		o.configure = func(c *config.Config) {
			c.SecurityKonataURL = "http://127.0.0.1:4100/notifications/security"
			c.SecurityTokenSecret = "konata-key"
		}
	})
	if _, err := h.app.Auth.SetPassword(h.ctx, "admin", secretsTestPassword); err != nil {
		t.Fatal(err)
	}
	call := func(method, path string, body any, cookie *http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		var rd *bytes.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			rd = bytes.NewReader(raw)
		} else {
			rd = bytes.NewReader(nil)
		}
		r := httptest.NewRequest(method, path, rd)
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		h.app.Handler().ServeHTTP(w, r)
		return w
	}
	login := call("POST", "/api/v1/auth/login", map[string]string{"username": "admin", "password": secretsTestPassword}, nil)
	if login.Code != http.StatusOK || len(login.Result().Cookies()) == 0 {
		t.Fatalf("login = %d", login.Code)
	}
	cookie := login.Result().Cookies()[0]

	w := call("PUT", "/api/v1/secrets/discord-ops", map[string]string{"value": "https://discord.example/hook", "password": secretsTestPassword}, cookie)
	if w.Code != http.StatusCreated {
		t.Fatalf("create = %d: %s", w.Code, w.Body.String())
	}
	v, err := h.app.Secrets.Get("discord-ops")
	if err != nil || v.Reveal() != "https://discord.example/hook" {
		t.Fatalf("resolver after create = %q, %v", v.Reveal(), err)
	}
	info, err := os.Stat(filepath.Join(h.dir, config.SecretsDirName, "discord-ops"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("stat = %v, %v", info, err)
	}

	for _, name := range []string{"konata-key", "heartbeat-url"} {
		w := call("PUT", "/api/v1/secrets/"+name, map[string]string{"value": "attacker", "password": secretsTestPassword}, cookie)
		if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "secret_protected") {
			t.Fatalf("PUT %s = %d: %s", name, w.Code, w.Body.String())
		}
		if _, err := os.Stat(filepath.Join(h.dir, config.SecretsDirName, name)); err == nil {
			t.Fatalf("%s was written", name)
		}
	}
	list := call("GET", "/api/v1/secrets", nil, cookie).Body.String()
	for _, want := range []string{`"name":"konata-key"`, `"LCM_SECURITY_TOKEN_SECRET"`, `"name":"heartbeat-url"`, `"LCM_HEARTBEAT_URL_SECRET"`} {
		if !strings.Contains(list, want) {
			t.Errorf("list lacks %s: %s", want, list)
		}
	}
	for _, e := range h.auditEntries() {
		if strings.Contains(e.Target+e.Action, "discord.example") {
			t.Errorf("audit entry %+v carries a value", e)
		}
	}
}
