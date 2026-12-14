package secretadmin_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/connection"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/secretadmin"
	"github.com/ACaccel/lcm/internal/store"
	"github.com/ACaccel/lcm/internal/store/storetest"
)

type fixture struct {
	t     *testing.T
	ctx   context.Context
	db    *store.DB
	audit *audit.Log
	dir   string
	m     *secretadmin.Manager
}

type fixedSecrets map[string]string

func (f fixedSecrets) Get(name string) (secret.Value, error) {
	v, ok := f[name]
	if !ok {
		return secret.Value{}, secret.ErrNotFound
	}
	return secret.NewValue(v), nil
}

func newFixture(t *testing.T, protected map[string][]string, conns *connection.Set) *fixture {
	t.Helper()
	db := storetest.Open(t)
	al := audit.New(db)
	dir := t.TempDir()
	m, err := secretadmin.New(secretadmin.Config{
		Store: secret.NewStore(dir, secret.WithStoreLookupEnv(func(k string) (string, bool) { return "x", k == "LCM_SECRET_FROM_ENV" })),
		DB:    db, Audit: al, Connections: conns, Protected: protected,
	})
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{t: t, ctx: auth.WithActor(context.Background(), auth.CLI), db: db, audit: al, dir: dir, m: m}
}

func (f *fixture) policy(name string, version int, doc string, deployed bool) {
	f.t.Helper()
	err := f.db.Write(f.ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO policy_versions (name, version, document, modules, created_at, created_by_kind, created_by_id, created_by_name)
			VALUES (?, ?, ?, '{}', 1, 'cli', '', 'cli')`, name, version, doc); err != nil {
			return err
		}
		if deployed {
			_, err := tx.Exec(`INSERT INTO policy_deployments (name, version, paused, deployed_at) VALUES (?, ?, 0, 1)`, name, version)
			return err
		}
		return nil
	})
	if err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) entry(name string) secretadmin.Entry {
	f.t.Helper()
	all, err := f.m.List(f.ctx)
	if err != nil {
		f.t.Fatal(err)
	}
	for _, e := range all {
		if e.Name == name {
			return e
		}
	}
	f.t.Fatalf("no entry %q in %+v", name, all)
	return secretadmin.Entry{}
}

func TestListStatesAndReferences(t *testing.T) {
	conns, err := connection.Parse([]byte(`connections:
  - name: home-router
    type: xiaomi
    url: http://192.168.31.1
    passwordSecret: router-password
`), fixedSecrets{"router-password": "x"})
	if err != nil {
		t.Fatal(err)
	}
	f := newFixture(t, map[string][]string{"konata-key": {"LCM_SECURITY_TOKEN_SECRET"}}, conns)
	// The deployed version is older than the latest: both count.
	f.policy("deploys", 1, `{"spec":{"nodes":[{"props":{"urlSecret":"old-hook"}}]}}`, true)
	f.policy("deploys", 2, `{"spec":{"nodes":[{"props":{"urlSecret":"new-hook"}}]}}`, false)
	f.policy("watcher", 1, `{"spec":{"nodes":[{"props":{"hmacSecret":"new-hook"}}]}}`, false)
	f.policy("superseded", 1, `{"spec":{"nodes":[{"props":{"urlSecret":"ancient"}}]}}`, false)
	f.policy("superseded", 2, `{"spec":{"nodes":[]}}`, false)
	if err := f.db.Write(f.ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO module_versions (name, version, document, created_at, created_by_kind, created_by_id, created_by_name)
			VALUES ('m', 1, '{"spec":{"nodes":[{"props":{"tokenSecret":"new-hook"}}]}}', 1, 'cli', '', 'cli')`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.m.Put(f.ctx, "new-hook", "v"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dir, "loose"), []byte("v"), 0o644); err != nil { //nolint:gosec // a loose mode is what the test needs
		t.Fatal(err)
	}

	hook := f.entry("new-hook")
	if hook.State != secretadmin.StateSet || hook.Source != secretadmin.SourceFile || hook.Modified == nil {
		t.Fatalf("new-hook = %+v", hook)
	}
	var refs []string
	for _, r := range hook.UsedBy {
		refs = append(refs, r.Kind+":"+r.Name)
	}
	if strings.Join(refs, ",") != "module:m,policy:deploys,policy:watcher" {
		t.Fatalf("new-hook usedBy = %v", refs)
	}
	if e := f.entry("old-hook"); e.State != secretadmin.StateMissing || len(e.UsedBy) != 1 || e.UsedBy[0].Name != "deploys" {
		t.Fatalf("old-hook = %+v", e)
	}
	if all, _ := f.m.List(f.ctx); len(all) != 5 {
		// "ancient" is gone: its policy moved on and was never deployed.
		t.Fatalf("entries = %+v", all)
	}
	if e := f.entry("router-password"); e.State != secretadmin.StateMissing || len(e.UsedBy) != 1 || e.UsedBy[0].Kind != secretadmin.KindConnection {
		t.Fatalf("router-password = %+v", e)
	}
	if e := f.entry("konata-key"); !e.Protected || e.State != secretadmin.StateMissing || e.ProtectedBy[0] != "LCM_SECURITY_TOKEN_SECRET" {
		t.Fatalf("konata-key = %+v", e)
	}
	if e := f.entry("loose"); e.State != secretadmin.StateUnusable || e.Problem != string(secret.ProblemMode) {
		t.Fatalf("loose = %+v", e)
	}
}

func TestEnvironmentSecretListedWhenNamed(t *testing.T) {
	f := newFixture(t, nil, nil)
	f.policy("p", 1, `{"props":{"tokenSecret":"from-env"}}`, false)
	if e := f.entry("from-env"); e.State != secretadmin.StateSet || e.Source != secretadmin.SourceEnvironment || e.Modified != nil {
		t.Fatalf("from-env = %+v", e)
	}
}

func TestPutAndDeleteAuditNameOnly(t *testing.T) {
	f := newFixture(t, map[string][]string{"locked": {"LCM_HEARTBEAT_URL_SECRET"}}, nil)
	if created, err := f.m.Put(f.ctx, "svc-token", "TOP-SECRET"); err != nil || !created {
		t.Fatalf("Put = %v, %v", created, err)
	}
	if created, err := f.m.Put(f.ctx, "svc-token", "TOP-SECRET-2"); err != nil || created {
		t.Fatalf("replace = %v, %v", created, err)
	}
	f.policy("p", 1, `{"props":{"tokenSecret":"svc-token"}}`, false)

	var inUse *secretadmin.InUseError
	if err := f.m.Delete(f.ctx, "svc-token", false, ""); !errors.As(err, &inUse) || !errors.Is(err, secretadmin.ErrInUse) || len(inUse.Refs) != 1 {
		t.Fatalf("Delete = %v", err)
	}
	if err := f.m.Delete(f.ctx, "svc-token", true, "retired"); err != nil {
		t.Fatal(err)
	}
	var prot *secretadmin.ProtectedError
	if _, err := f.m.Put(f.ctx, "locked", "v"); !errors.As(err, &prot) || prot.Settings[0] != "LCM_HEARTBEAT_URL_SECRET" {
		t.Fatalf("Put protected = %v", err)
	}
	if err := f.m.Delete(f.ctx, "locked", true, ""); !errors.Is(err, secretadmin.ErrProtected) {
		t.Fatalf("Delete protected = %v", err)
	}

	entries, err := f.audit.List(f.ctx, 100, 0)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]int{}
	for _, e := range entries {
		if !strings.HasPrefix(e.Action, "secret.") {
			continue
		}
		seen[e.Action+"/"+string(e.Outcome)]++
		if !strings.HasPrefix(e.Target, "secret:") {
			t.Errorf("target = %q", e.Target)
		}
		for k, v := range e.Details {
			if s, ok := v.(string); ok && strings.Contains(s, "TOP-SECRET") {
				t.Errorf("details[%s] carries a value", k)
			}
		}
	}
	for _, want := range []string{"secret.create/ok", "secret.replace/ok", "secret.delete/ok", "secret.put/denied", "secret.delete/denied"} {
		if seen[want] != 1 {
			t.Errorf("audit %s = %d, all %v", want, seen[want], seen)
		}
	}
}

// router is a resource document of the one type that needs a connection.
func router(name, conn string) []byte {
	return []byte("apiVersion: lcm/v2\nkind: Resource\nmetadata: { name: " + name + " }\nspec:\n  type: router\n  adapter: xiaomi\n  connection: " + conn +
		"\n  config: { interval: 60s }\n")
}

func TestResourcesUsingAConnectionAreListedAsUsersOfItsSecret(t *testing.T) {
	conns, err := connection.Parse([]byte(`connections:
  - name: home
    type: xiaomi
    url: http://192.168.31.1
    passwordSecret: home-password
  - name: office
    type: xiaomi
    url: http://192.168.32.1
    passwordSecret: office-password
`), fixedSecrets{"home-password": "x", "office-password": "x"})
	if err != nil {
		t.Fatal(err)
	}
	db := storetest.Open(t)
	al := audit.New(db)
	res, err := resource.New(resource.Config{DB: db, Audit: al})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(res.Close)
	m, err := secretadmin.New(secretadmin.Config{
		Store: secret.NewStore(t.TempDir()), DB: db, Audit: al, Connections: conns, Resources: res,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := auth.WithActor(context.Background(), auth.CLI)
	for _, doc := range [][]byte{router("gateway", "home"), router("spare", "home"), router("branch", "office")} {
		if _, err := res.Put(ctx, doc, 0); err != nil {
			t.Fatalf("put resource: %v", err)
		}
	}
	// A retired resource still uses the connection until it is deleted.
	if err := res.SetPhase(ctx, "spare", resource.PhaseRetired, 1, "not needed"); err != nil {
		t.Fatalf("retire spare: %v", err)
	}

	used := func(name string) []string {
		t.Helper()
		all, err := m.List(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range all {
			if e.Name == name {
				var refs []string
				for _, r := range e.UsedBy {
					refs = append(refs, r.Kind+":"+r.Name)
				}
				return refs
			}
		}
		t.Fatalf("no entry %q in %+v", name, all)
		return nil
	}
	if got := strings.Join(used("home-password"), ","); got != "connection:home,resource:gateway,resource:spare" {
		t.Errorf("home-password used by %s", got)
	}
	if got := strings.Join(used("office-password"), ","); got != "connection:office,resource:branch" {
		t.Errorf("office-password used by %s", got)
	}

	// Deleting a secret that a resource uses through a connection needs the force flag.
	if err := m.Delete(ctx, "home-password", false, ""); !errors.Is(err, secretadmin.ErrInUse) {
		t.Fatalf("Delete = %v", err)
	}
}
