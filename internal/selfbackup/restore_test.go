package selfbackup_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/datalock"
	"github.com/ACaccel/lcm/internal/selfbackup"
)

// target is a data directory to restore into, holding the "old" state.
type target struct {
	cfg selfbackup.RestoreConfig
}

func newTarget(t *testing.T, f *fixture) target {
	t.Helper()
	data := t.TempDir()
	cfg := selfbackup.RestoreConfig{
		DataDir: data, DBPath: filepath.Join(data, "lcm.db"), SecretsDir: filepath.Join(data, "secrets"), BackupsDir: f.dir,
		Clock: clock.NewFake(time.Date(2026, 12, 1, 8, 30, 0, 0, time.UTC)),
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(cfg.DBPath, []byte("old database"), 0o600))
	must(os.WriteFile(cfg.DBPath+"-wal", []byte("old wal"), 0o600))
	must(os.WriteFile(cfg.DBPath+"-shm", []byte("old shm"), 0o600))
	must(os.Mkdir(cfg.SecretsDir, 0o700))
	must(os.WriteFile(filepath.Join(cfg.SecretsDir, "old-secret"), []byte("old"), 0o600))
	return target{cfg: cfg}
}

func readFile(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p) //nolint:gosec // a file of the test's own tree
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func exists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

func TestRestoreRoundTripKeepsTheReplacedDataAside(t *testing.T) {
	f := newFixture(t, 7)
	ctx := context.Background()
	if err := f.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO users (username, password_hash, created_at, updated_at) VALUES ('alice', 'h', 1, 1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	f.put("webhook", "hook-1", 0o600)
	made, err := f.b.Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	tg := newTarget(t, f)

	res, err := selfbackup.Restore(tg.cfg, made.BackupID)
	if err != nil {
		t.Fatal(err)
	}
	if res.BackupID != made.BackupID || res.ManifestSHA256 != made.ManifestSHA256 || res.Files != 2 {
		t.Errorf("result %+v", res)
	}
	// The restored database is the backup's.
	cp, err := sql.Open("sqlite", "file:"+tg.cfg.DBPath+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cp.Close() }()
	var n int
	if err := cp.QueryRow(`SELECT COUNT(*) FROM users WHERE username = 'alice'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("restored database: %d %v", n, err)
	}
	if got := readFile(t, filepath.Join(tg.cfg.SecretsDir, "webhook")); got != "hook-1" {
		t.Errorf("secret %q", got)
	}
	if exists(filepath.Join(tg.cfg.SecretsDir, "old-secret")) || exists(tg.cfg.DBPath+"-wal") || exists(tg.cfg.DBPath+"-shm") {
		t.Error("the replaced data is still in place")
	}
	// The replaced data is in pre-restore-<time>, ready for an undo.
	aside := filepath.Join(tg.cfg.DataDir, "pre-restore-20261201T083000Z")
	for rel, want := range map[string]string{"lcm.db": "old database", "lcm.db-wal": "old wal", "lcm.db-shm": "old shm", "secrets/old-secret": "old"} {
		if got := readFile(t, filepath.Join(aside, rel)); got != want {
			t.Errorf("%s = %q", rel, got)
		}
	}
	if fi, err := os.Stat(aside); err != nil || fi.Mode().Perm() != 0o700 {
		t.Errorf("aside dir %v %v", fi, err)
	}
	if len(res.Aside) != 4 {
		t.Errorf("aside %+v", res.Aside)
	}
	// Nothing is left staged.
	for _, name := range names(t, tg.cfg.DataDir) {
		if strings.Contains(name, ".restore-") {
			t.Errorf("leftover %s", name)
		}
	}
	// The data directory is free again.
	lock, err := datalock.Acquire(tg.cfg.DataDir)
	if err != nil {
		t.Fatalf("the lock stayed held: %v", err)
	}
	_ = lock.Close()
}

func TestRestoreIntoAnEmptyDirectoryAndFromAPath(t *testing.T) {
	f := newFixture(t, 7)
	made, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	data := t.TempDir()
	cfg := selfbackup.RestoreConfig{DataDir: data, DBPath: filepath.Join(data, "lcm.db"), SecretsDir: filepath.Join(data, "secrets"), BackupsDir: filepath.Join(data, "backups")}
	res, err := selfbackup.Restore(cfg, filepath.Join(f.dir, made.BackupID))
	if err != nil {
		t.Fatal(err)
	}
	if !exists(cfg.DBPath) || len(res.Aside) != 0 {
		t.Errorf("result %+v", res)
	}
	for _, name := range names(t, data) {
		if strings.HasPrefix(name, "pre-restore-") {
			t.Errorf("an empty aside directory %s", name)
		}
	}
}

func TestRestoreKeepsTheCurrentSecretsWhenTheBackupHasNone(t *testing.T) {
	f := newFixture(t, 7)
	if err := os.RemoveAll(f.secrets); err != nil {
		t.Fatal(err)
	}
	made, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	tg := newTarget(t, f)
	res, err := selfbackup.Restore(tg.cfg, made.BackupID)
	if err != nil {
		t.Fatal(err)
	}
	if !res.SecretsKept || readFile(t, filepath.Join(tg.cfg.SecretsDir, "old-secret")) != "old" {
		t.Errorf("result %+v", res)
	}
}

func TestRestoreRefusesWhileTheServerRuns(t *testing.T) {
	f := newFixture(t, 7)
	made, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	tg := newTarget(t, f)
	lock, err := datalock.Acquire(tg.cfg.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = lock.Close() }()
	if _, err := selfbackup.Restore(tg.cfg, made.BackupID); !errors.Is(err, selfbackup.ErrRunning) {
		t.Fatalf("err = %v", err)
	}
	if readFile(t, tg.cfg.DBPath) != "old database" {
		t.Error("the database changed")
	}
}

func TestRestoreRefusesABackupThatDoesNotMatchItsManifest(t *testing.T) {
	for name, damage := range map[string]func(dir string) error{
		"database": func(dir string) error { return os.WriteFile(filepath.Join(dir, "lcm.db"), []byte("tampered"), 0o600) },
		"secret": func(dir string) error {
			return os.WriteFile(filepath.Join(dir, "secrets", "webhook"), []byte("tampered"), 0o600)
		},
		"missing file": func(dir string) error { return os.Remove(filepath.Join(dir, "secrets", "webhook")) },
		"manifest":     func(dir string) error { return os.WriteFile(filepath.Join(dir, "manifest.json"), []byte("{"), 0o600) },
		"link": func(dir string) error {
			if err := os.Remove(filepath.Join(dir, "lcm.db")); err != nil {
				return err
			}
			return os.Symlink("/etc/hostname", filepath.Join(dir, "lcm.db"))
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t, 7)
			f.put("webhook", "hook-1", 0o600)
			made, err := f.b.Run(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			if err := damage(filepath.Join(f.dir, made.BackupID)); err != nil {
				t.Fatal(err)
			}
			tg := newTarget(t, f)
			if _, err := selfbackup.Restore(tg.cfg, made.BackupID); err == nil {
				t.Fatal("a damaged backup was restored")
			}
			// Nothing changed, nothing is left behind.
			if readFile(t, tg.cfg.DBPath) != "old database" || readFile(t, filepath.Join(tg.cfg.SecretsDir, "old-secret")) != "old" {
				t.Error("the live data changed")
			}
			if got := names(t, tg.cfg.DataDir); !slices.Equal(got, []string{"controller.lock", "lcm.db", "lcm.db-shm", "lcm.db-wal", "secrets"}) {
				t.Errorf("data dir holds %v", got)
			}
			if list, _ := selfbackup.List(f.dir); len(list) != 1 || list[0].Verified() {
				t.Errorf("List reports %+v", list)
			}
		})
	}
}

func TestRestoreRefusesANewerSchemaAndUnknownBackups(t *testing.T) {
	f := newFixture(t, 7)
	made, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	tg := newTarget(t, f)
	manifest := filepath.Join(f.dir, made.BackupID, "manifest.json")
	raw := readFile(t, manifest)
	newer := strings.Replace(raw, `"schema": `, `"schema": 9`, 1)
	if newer == raw {
		t.Fatal("no schema field to change")
	}
	if err := os.WriteFile(manifest, []byte(newer), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := selfbackup.Restore(tg.cfg, made.BackupID); err == nil || !strings.Contains(err.Error(), "schema") {
		t.Errorf("newer schema: %v", err)
	}
	if _, err := selfbackup.Restore(tg.cfg, "20200101T000000Z-00000000"); err == nil {
		t.Error("an unknown backup was restored")
	}
	if _, err := selfbackup.Restore(tg.cfg, filepath.Join(t.TempDir(), "nowhere")); err == nil {
		t.Error("a missing path was restored")
	}
}

func TestListReportsBackupsNewestFirstWithTheirState(t *testing.T) {
	f := newFixture(t, 7)
	first, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	f.clk.Advance(24 * time.Hour)
	second, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dir, first.BackupID, "lcm.db"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	list, err := selfbackup.List(f.dir)
	if err != nil || len(list) != 2 {
		t.Fatalf("%+v %v", list, err)
	}
	if list[0].ID != second.BackupID || !list[0].Verified() || list[0].Size != second.Size || list[0].CreatedAt.IsZero() {
		t.Errorf("newest %+v", list[0])
	}
	if list[1].ID != first.BackupID || list[1].Verified() || list[1].Problem == "" || list[1].CreatedAt.IsZero() {
		t.Errorf("oldest %+v", list[1])
	}
	if none, err := selfbackup.List(filepath.Join(t.TempDir(), "absent")); err != nil || len(none) != 0 {
		t.Errorf("absent dir: %v %v", none, err)
	}
}

func TestRestoreAsRootHandsTheStagedFilesToTheDataDirectoryOwner(t *testing.T) {
	f := newFixture(t, 7)
	f.put("webhook", "hook-1", 0o600)
	made, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	tg := newTarget(t, f)
	uid, gid, err := selfbackup.OwnerOf(tg.cfg.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	var handed []string
	tg.cfg.Euid = func() int { return 0 }
	tg.cfg.Lchown = func(path string, u, g int) error {
		if u != uid || g != gid {
			t.Errorf("%s was given to %d:%d, want %d:%d", path, u, g, uid, gid)
		}
		handed = append(handed, filepath.Base(path))
		return nil
	}
	if _, err := selfbackup.Restore(tg.cfg, made.BackupID); err != nil {
		t.Fatal(err)
	}
	for _, prefix := range []string{"lcm.db.restore-", "secrets.restore-", "webhook", "pre-restore-"} {
		if !slices.ContainsFunc(handed, func(n string) bool { return strings.HasPrefix(n, prefix) }) {
			t.Errorf("nothing named %s* was handed over: %v", prefix, handed)
		}
	}

	// Anyone else leaves the owner alone.
	tg = newTarget(t, f)
	tg.cfg.Clock = clock.NewFake(time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC))
	tg.cfg.Euid = func() int { return 1000 }
	tg.cfg.Lchown = func(path string, _, _ int) error {
		t.Errorf("%s was handed over by a user", path)
		return nil
	}
	if _, err := selfbackup.Restore(tg.cfg, made.BackupID); err != nil {
		t.Fatal(err)
	}
}

func TestAgentCAIsBackedUpAndRestored(t *testing.T) {
	f := newFixture(t, 7)
	f.putCA("ca.pem", "ca certificate")
	f.putCA("ca.key", "ca key")
	made, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	set := filepath.Join(f.dir, made.BackupID)
	for _, name := range []string{"ca.pem", "ca.key"} {
		fi, err := os.Stat(filepath.Join(set, "agent-ca", name))
		if err != nil || fi.Mode().Perm() != 0o600 {
			t.Errorf("%s in the backup: %v %v", name, fi, err)
		}
	}
	if fi, err := os.Stat(filepath.Join(set, "agent-ca")); err != nil || fi.Mode().Perm() != 0o700 {
		t.Errorf("agent-ca directory: %v %v", fi, err)
	}
	var withCA bool
	for _, rec := range f.rec.rows {
		for _, src := range rec.Sources {
			withCA = withCA || src.Path == "agent-ca"
		}
	}
	if !withCA {
		t.Error("the backup record does not list the agent CA")
	}

	tg := newTarget(t, f)
	tg.cfg.CADir = filepath.Join(tg.cfg.DataDir, "agent-ca")
	if err := os.Mkdir(tg.cfg.CADir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tg.cfg.CADir, "ca.pem"), []byte("other ca"), 0o600); err != nil {
		t.Fatal(err)
	}
	res, err := selfbackup.Restore(tg.cfg, made.BackupID)
	if err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, filepath.Join(tg.cfg.CADir, "ca.key")); got != "ca key" {
		t.Errorf("restored key %q", got)
	}
	if got := readFile(t, filepath.Join(tg.cfg.DataDir, "pre-restore-20261201T083000Z", "agent-ca", "ca.pem")); got != "other ca" {
		t.Errorf("the replaced CA is not set aside: %q", got)
	}
	if !slices.Contains(res.Restored, tg.cfg.CADir) {
		t.Errorf("restored %v", res.Restored)
	}

	// Restored into a data directory that has no CA yet.
	empty := newTarget(t, f)
	empty.cfg.CADir = filepath.Join(empty.cfg.DataDir, "agent-ca")
	if _, err := selfbackup.Restore(empty.cfg, made.BackupID); err != nil || readFile(t, filepath.Join(empty.cfg.CADir, "ca.pem")) != "ca certificate" {
		t.Fatalf("restore into a data directory without a CA: %v", err)
	}
}

func TestRestoreLeavesTheCurrentAgentCAWhenTheBackupHasNone(t *testing.T) {
	f := newFixture(t, 7)
	made, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	tg := newTarget(t, f)
	tg.cfg.CADir = filepath.Join(tg.cfg.DataDir, "agent-ca")
	if err := os.Mkdir(tg.cfg.CADir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tg.cfg.CADir, "ca.pem"), []byte("current ca"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := selfbackup.Restore(tg.cfg, made.BackupID); err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, filepath.Join(tg.cfg.CADir, "ca.pem")); got != "current ca" {
		t.Errorf("the CA of the host was replaced: %q", got)
	}
}
