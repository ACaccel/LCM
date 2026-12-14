package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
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

// backupOf makes a self backup of the database in dir and returns its ID.
func backupOf(t *testing.T, dir string) string {
	t.Helper()
	return backupInto(t, dir, filepath.Join(dir, "backups"), false)
}

// backupInto makes a self backup of the database in dir into backups.
func backupInto(t *testing.T, dir, backups string, mustExist bool) string {
	t.Helper()
	db := openDB(t, dir)
	b, err := selfbackup.New(selfbackup.Config{DB: db, Dir: backups, DirMustExist: mustExist, SecretsDir: filepath.Join(dir, "secrets"),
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

func TestAdminBackupsAndRestoreReadTheBackupDirectorySetting(t *testing.T) {
	a, out, errb, dir := newApp(t, "a very long password\n")
	if r := runCLI(t, a, out, errb, "admin", "set-password"); r.code != 0 {
		t.Fatalf("set-password: %+v", r)
	}
	elsewhere := filepath.Join(t.TempDir(), "mount")
	if err := os.Mkdir(elsewhere, 0o700); err != nil {
		t.Fatal(err)
	}
	id := backupInto(t, dir, elsewhere, true)
	env := map[string]string{"LCM_DATA_DIR": dir, "LCM_SELF_BACKUP_DIR": elsewhere}
	a.getenv = func(k string) string { return env[k] }

	// The environment names the directory, and so does the flag.
	if r := runCLI(t, a, out, errb, "admin", "backups"); r.code != 0 || !strings.Contains(r.stdout, "Backups in "+elsewhere) || !strings.Contains(r.stdout, id) {
		t.Fatalf("backups from the environment: %+v", r)
	}
	delete(env, "LCM_SELF_BACKUP_DIR")
	if r := runCLI(t, a, out, errb, "admin", "backups"); r.code != 0 || strings.Contains(r.stdout, id) {
		t.Fatalf("backups of the default directory: %+v", r)
	}
	if r := runCLI(t, a, out, errb, "admin", "backups", "--self-backup-dir", elsewhere); r.code != 0 || !strings.Contains(r.stdout, id) {
		t.Fatalf("backups from the flag: %+v", r)
	}

	// An explicit directory that is not there is an error, not an empty list.
	missing := filepath.Join(t.TempDir(), "unmounted")
	if r := runCLI(t, a, out, errb, "admin", "backups", "--self-backup-dir", missing); r.code != 1 || !strings.Contains(r.stderr, "does not exist") {
		t.Fatalf("backups of a missing directory: %+v", r)
	}
	if _, err := os.Stat(missing); err == nil {
		t.Fatal("the directory was created")
	}

	// A restore finds the ID there.
	a.stdin = strings.NewReader("another long password\n")
	if r := runCLI(t, a, out, errb, "admin", "set-password", "--username", "other"); r.code != 0 {
		t.Fatalf("second user: %+v", r)
	}
	if r := runCLI(t, a, out, errb, "admin", "restore", id); r.code != 1 || !strings.Contains(r.stderr, "no backup") {
		t.Fatalf("restore without the setting: %+v", r)
	}
	env["LCM_SELF_BACKUP_DIR"] = elsewhere
	if r := runCLI(t, a, out, errb, "admin", "restore", id); r.code != 0 || !strings.Contains(r.stdout, "Restored backup "+id) {
		t.Fatalf("restore with the environment: %+v", r)
	}
	db := openDB(t, dir)
	var users int
	if err := db.Reader().QueryRow(`SELECT COUNT(*) FROM users`).Scan(&users); err != nil || users != 1 {
		t.Fatalf("users after restore: %d %v", users, err)
	}
	_ = db.Close()
}

func TestAdminRestoreDrillIgnoresTheBackupDirectoryOfTheEnvironment(t *testing.T) {
	a, out, errb, dir := newApp(t, "a very long password\n")
	if r := runCLI(t, a, out, errb, "admin", "set-password"); r.code != 0 {
		t.Fatalf("set-password: %+v", r)
	}
	elsewhere := filepath.Join(t.TempDir(), "mount")
	if err := os.Mkdir(elsewhere, 0o700); err != nil {
		t.Fatal(err)
	}
	id := backupInto(t, dir, elsewhere, true)
	env := map[string]string{"LCM_DATA_DIR": dir, "LCM_SELF_BACKUP_DIR": elsewhere}
	a.getenv = func(k string) string { return env[k] }
	drill := t.TempDir()

	// An explicit --data-dir looks for IDs in <data dir>/backups only.
	if r := runCLI(t, a, out, errb, "admin", "restore", "--data-dir", drill, id); r.code != 1 || !strings.Contains(r.stderr, "no backup") {
		t.Fatalf("drill by ID: %+v", r)
	}
	if r := runCLI(t, a, out, errb, "admin", "restore", "--data-dir", drill, "--self-backup-dir", elsewhere, id); r.code != 0 {
		t.Fatalf("drill with the flag: %+v", r)
	}
}

func TestAdminRestoreAsRootHandsTheFilesToTheDataDirectoryOwner(t *testing.T) {
	a, out, errb, dir := newApp(t, "a very long password\n")
	if r := runCLI(t, a, out, errb, "admin", "set-password"); r.code != 0 {
		t.Fatalf("set-password: %+v", r)
	}
	id := backupOf(t, dir)
	wantUID, wantGID, err := selfbackup.OwnerOf(dir)
	if err != nil {
		t.Fatal(err)
	}
	var handed []string
	a.euid = func() int { return 0 }
	a.lchown = func(path string, uid, gid int) error {
		if uid != wantUID || gid != wantGID {
			t.Errorf("%s was given to %d:%d, want %d:%d", path, uid, gid, wantUID, wantGID)
		}
		handed = append(handed, filepath.Base(path))
		if strings.HasSuffix(path, "-shm") {
			return errors.New("operation not permitted")
		}
		return nil
	}
	r := runCLI(t, a, out, errb, "admin", "restore", id)
	if r.code != 0 {
		t.Fatalf("restore: %+v", r)
	}
	for _, want := range []string{"lcm.db", "lcm.db-wal", "lcm.db-shm"} {
		if !slices.Contains(handed, want) {
			t.Errorf("%s was not handed back; got %v", want, handed)
		}
	}
	staged := 0
	for _, name := range handed {
		if strings.HasPrefix(name, "lcm.db.restore-") {
			staged++
		}
	}
	if staged != 1 {
		t.Errorf("the staged database was handed over %d times: %v", staged, handed)
	}
	if !slices.ContainsFunc(handed, func(n string) bool { return strings.HasPrefix(n, "pre-restore-") }) {
		t.Errorf("the directory of the replaced data was not handed over: %v", handed)
	}
	if !strings.Contains(r.stderr, "could not change the owner of") || !strings.Contains(r.stderr, "lcm.db-shm") {
		t.Errorf("a failed hand back must be reported: %q", r.stderr)
	}
}

func TestAdminRestoreAsAnotherUserHandsNothingOver(t *testing.T) {
	a, out, errb, dir := newApp(t, "a very long password\n")
	if r := runCLI(t, a, out, errb, "admin", "set-password"); r.code != 0 {
		t.Fatalf("set-password: %+v", r)
	}
	id := backupOf(t, dir)
	a.euid = func() int { return 1000 }
	a.lchown = func(path string, _, _ int) error {
		t.Errorf("%s was handed over", path)
		return nil
	}
	if r := runCLI(t, a, out, errb, "admin", "restore", id); r.code != 0 {
		t.Fatalf("restore: %+v", r)
	}
}
