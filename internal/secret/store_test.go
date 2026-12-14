package secret_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/ACaccel/lcm/internal/secret"
)

func newStore(t *testing.T, env map[string]string) (*secret.Store, string) {
	t.Helper()
	dir := t.TempDir()
	return secret.NewStore(dir, secret.WithStoreLookupEnv(func(k string) (string, bool) { v, ok := env[k]; return v, ok })), dir
}

func TestStorePutWritesAtomicallyWithMode0600(t *testing.T) {
	st, dir := newStore(t, nil)
	created, err := st.Put("api-key", "  s3cret \n")
	if err != nil || !created {
		t.Fatalf("Put = %v, %v", created, err)
	}
	info, err := os.Stat(filepath.Join(dir, "api-key"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("stat = %v, %v", info, err)
	}
	// The resolver, in strict mode, reads the value back trimmed.
	r := secret.New(dir, secret.WithStrict(), secret.WithLookupEnv(noEnv))
	if v, err := r.Get("api-key"); err != nil || v.Reveal() != "s3cret" {
		t.Fatalf("Get = %q, %v", v.Reveal(), err)
	}
	created, err = st.Put("api-key", "replaced")
	if err != nil || created {
		t.Fatalf("replace = %v, %v", created, err)
	}
	if v, _ := r.Get("api-key"); v.Reveal() != "replaced" {
		t.Fatalf("after replace = %q", v.Reveal())
	}
	// No temporary file is left behind.
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("directory = %v", entries)
	}
}

func TestStoreReplaceFixesLooseMode(t *testing.T) {
	st, dir := newStore(t, nil)
	write(t, dir, "loose", "old", 0o644)
	files, err := st.Files()
	if err != nil || len(files) != 1 || files[0].Problem != secret.ProblemMode {
		t.Fatalf("Files = %+v, %v", files, err)
	}
	if _, err := st.Put("loose", "new"); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(filepath.Join(dir, "loose")); info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v", info.Mode())
	}
}

func TestStoreRefusesBadNamesAndValues(t *testing.T) {
	st, dir := newStore(t, nil)
	for _, name := range []string{"", "../x", "a/b", ".hidden", "-x", strings.Repeat("a", 65)} {
		if _, err := st.Put(name, "v"); !errors.Is(err, secret.ErrInvalidName) {
			t.Errorf("Put(%q) = %v", name, err)
		}
		if err := st.Delete(name); !errors.Is(err, secret.ErrInvalidName) {
			t.Errorf("Delete(%q) = %v", name, err)
		}
	}
	for _, v := range []string{"", " \n\t", "a\x00b", strings.Repeat("x", secret.MaxValueSize+1)} {
		_, err := st.Put("ok", v)
		if !errors.Is(err, secret.ErrInvalidValue) {
			t.Errorf("Put value of %d bytes = %v", len(v), err)
		}
		if err != nil && strings.Contains(err.Error(), "xxxx") {
			t.Error("error carries the value")
		}
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("directory = %v", entries)
	}
}

func TestStoreNeverFollowsLinksOrTouchesOtherFiles(t *testing.T) {
	st, dir := newStore(t, nil)
	outside := filepath.Join(t.TempDir(), "target")
	if err := os.WriteFile(outside, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "linked")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "adir"), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"linked", "adir"} {
		if _, err := st.Put(name, "v"); !errors.Is(err, secret.ErrNotRegular) {
			t.Errorf("Put(%s) = %v", name, err)
		}
		if err := st.Delete(name); !errors.Is(err, secret.ErrNotRegular) {
			t.Errorf("Delete(%s) = %v", name, err)
		}
	}
	if b, _ := os.ReadFile(outside); string(b) != "keep" { //nolint:gosec // path built by the test
		t.Fatalf("link target changed: %q", b)
	}
}

func TestStoreEnvironmentSecretsAreReadOnly(t *testing.T) {
	st, dir := newStore(t, map[string]string{"LCM_SECRET_FROM_ENV": "x"})
	if _, err := st.Put("from-env", "v"); !errors.Is(err, secret.ErrEnvironment) {
		t.Fatalf("Put = %v", err)
	}
	if err := st.Delete("from-env"); !errors.Is(err, secret.ErrEnvironment) {
		t.Fatalf("Delete = %v", err)
	}
	if err := st.Delete("absent"); !errors.Is(err, secret.ErrNotFound) {
		t.Fatalf("Delete absent = %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("directory = %v", entries)
	}
	// A file wins over the environment, as for the resolver, so it can change.
	write(t, dir, "from-env", "file", 0o600)
	if created, err := st.Put("from-env", "v2"); err != nil || created {
		t.Fatalf("Put over file = %v, %v", created, err)
	}
}

func TestStoreListSkipsNonSecretsAndReportsProblems(t *testing.T) {
	st, dir := newStore(t, nil)
	write(t, dir, "good", "v", 0o600)
	write(t, dir, "empty", "", 0o600)
	write(t, dir, ".hidden", "v", 0o600)
	write(t, dir, "has space", "v", 0o600)
	files, err := st.Files()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]secret.Problem{}
	for _, f := range files {
		got[f.Name] = f.Problem
	}
	if len(got) != 2 || got["good"] != secret.ProblemNone || got["empty"] != secret.ProblemEmpty {
		t.Fatalf("files = %v", got)
	}
	missing := secret.NewStore(filepath.Join(dir, "none"))
	if files, err := missing.Files(); err != nil || len(files) != 0 {
		t.Fatalf("missing dir = %v, %v", files, err)
	}
}

func TestStoreConcurrentWritesNeverTear(t *testing.T) {
	st, dir := newStore(t, nil)
	values := []string{strings.Repeat("a", 4000), strings.Repeat("b", 4000)}
	var wg sync.WaitGroup
	for i := range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := st.Put("shared", values[i%2]); err != nil {
				t.Error(err)
			}
		}()
	}
	r := secret.New(dir, secret.WithStrict(), secret.WithLookupEnv(noEnv))
	for range 50 {
		if v, err := r.Get("shared"); err == nil && v.Reveal() != values[0] && v.Reveal() != values[1] {
			t.Fatal("a reader saw a torn value")
		}
	}
	wg.Wait()
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("directory = %v", entries)
	}
	if err := st.Delete("shared"); err != nil {
		t.Fatal(err)
	}
}
