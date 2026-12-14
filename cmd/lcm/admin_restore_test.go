package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/catalog"
	"github.com/ACaccel/lcm/internal/datalock"
	"github.com/ACaccel/lcm/internal/selfbackup"
)

type noRecorder struct{}

func (noRecorder) AddBackup(context.Context, catalog.BackupRecord) (int64, error) { return 1, nil }
func (noRecorder) MarkBackupsPruned(context.Context, string, []string) error      { return nil }
func (noRecorder) LastSelfBackup(context.Context, string) (time.Time, error)      { return time.Time{}, nil }
func (noRecorder) SetBackupCopy(context.Context, int64, string, string) error     { return nil }

// backupOf makes a self backup of the database in dir and returns its ID.
func backupOf(t *testing.T, dir string) string {
	t.Helper()
	db := openDB(t, dir)
	b, err := selfbackup.New(selfbackup.Config{DB: db, Dir: filepath.Join(dir, "backups"), SecretsDir: filepath.Join(dir, "secrets"),
		Keep: 7, Recorder: noRecorder{}, Audit: audit.New(db)})
	if err != nil {
		t.Fatal(err)
	}
	res, err := b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	return res.BackupID
}

func TestAdminBackupsAndRestore(t *testing.T) {
	a, out, errb, dir := newApp(t, "a very long password\n")
	if r := runCLI(t, a, out, errb, "admin", "set-password"); r.code != 0 {
		t.Fatalf("set-password: %+v", r)
	}
	id := backupOf(t, dir)

	r := runCLI(t, a, out, errb, "admin", "backups")
	if r.code != 0 || !strings.Contains(r.stdout, id) || !strings.Contains(r.stdout, "verified") {
		t.Fatalf("backups: %+v", r)
	}

	// A change after the backup: a second user.
	a.stdin = strings.NewReader("another long password\n")
	if r := runCLI(t, a, out, errb, "admin", "set-password", "--username", "other"); r.code != 0 {
		t.Fatalf("second user: %+v", r)
	}

	// A running server holds the data directory: nothing is restored.
	lock, err := datalock.Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	if r := runCLI(t, a, out, errb, "admin", "restore", id); r.code != 1 || !strings.Contains(r.stderr, "running") {
		t.Fatalf("restore while running: %+v", r)
	}
	_ = lock.Close()

	r = runCLI(t, a, out, errb, "admin", "restore", id)
	if r.code != 0 || !strings.Contains(r.stdout, "Restored backup "+id) || !strings.Contains(r.stdout, "pre-restore-") || !strings.Contains(r.stdout, "mv ") {
		t.Fatalf("restore: %+v", r)
	}
	db := openDB(t, dir)
	var users int
	if err := db.Reader().QueryRow(`SELECT COUNT(*) FROM users`).Scan(&users); err != nil || users != 1 {
		t.Fatalf("users after restore: %d %v", users, err)
	}
	entries, err := audit.New(db).Search(context.Background(), audit.Query{Action: "lcm.restore"})
	if err != nil || len(entries) != 1 || entries[0].Target != "lcm" {
		t.Fatalf("audit %+v %v", entries, err)
	}
	_ = db.Close()

	if r := runCLI(t, a, out, errb, "admin", "restore"); r.code != 2 {
		t.Errorf("restore without a backup: %+v", r)
	}
	if r := runCLI(t, a, out, errb, "admin", "restore", "20200101T000000Z-00000000"); r.code != 1 || !strings.Contains(r.stderr, "no backup") {
		t.Errorf("restore of an unknown backup: %+v", r)
	}
}

func TestAdminRestoreIntoAnotherDirectoryLeavesTheSecretsAlone(t *testing.T) {
	a, out, errb, dir := newApp(t, "a very long password\n")
	if r := runCLI(t, a, out, errb, "admin", "set-password"); r.code != 0 {
		t.Fatalf("set-password: %+v", r)
	}
	id := backupOf(t, dir)
	drill := t.TempDir()
	liveSecrets := t.TempDir()
	a.getenv = func(k string) string {
		return map[string]string{"LCM_DATA_DIR": dir, "LCM_SECRETS_DIR": liveSecrets}[k]
	}
	r := runCLI(t, a, out, errb, "admin", "restore", "--data-dir", drill, filepath.Join(dir, "backups", id))
	if r.code != 0 || !strings.Contains(r.stdout, "Secrets: "+filepath.Join(drill, "secrets")) {
		t.Fatalf("drill restore: %+v", r)
	}
	if r := runCLI(t, a, out, errb, "admin", "restore", "--data-dir", filepath.Join(drill, "absent"), id); r.code != 1 || !strings.Contains(r.stderr, "does not exist") {
		t.Errorf("missing data dir: %+v", r)
	}
}
