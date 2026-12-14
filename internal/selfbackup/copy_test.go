package selfbackup_test

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/catalog"
	"github.com/ACaccel/lcm/internal/selfbackup"
)

// withCopy makes the fixture copy every backup to dir.
func (f *fixture) withCopy(dir string, keep int) {
	f.t.Helper()
	var err error
	f.b, err = selfbackup.New(selfbackup.Config{DB: f.db, Dir: f.dir, CopyDir: dir, SecretsDir: f.secrets, Keep: keep,
		Recorder: f.rec, Audit: f.audit, Clock: f.clk})
	if err != nil {
		f.t.Fatal(err)
	}
}

func names(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	slices.Sort(out)
	return out
}

func TestCopyIsMadeVerifiedAndRecorded(t *testing.T) {
	f := newFixture(t, 7, 0)
	f.put("webhook", "hook-1", 0o600)
	copyDir := t.TempDir()
	f.withCopy(copyDir, 7)
	res, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res.CopyErr != nil {
		t.Fatalf("copy failed: %v", res.CopyErr)
	}
	if got := names(t, copyDir); !slices.Equal(got, []string{res.BackupID}) {
		t.Fatalf("copy dir holds %v", got)
	}
	// The copy is a backup of its own: it verifies and restores.
	list, err := selfbackup.List(copyDir)
	if err != nil || len(list) != 1 || !list[0].Verified() || list[0].ManifestSHA256 != res.ManifestSHA256 {
		t.Fatalf("list %+v %v", list, err)
	}
	for _, rel := range []string{"lcm.db", "manifest.json", "secrets/webhook"} {
		fi, err := os.Stat(filepath.Join(copyDir, res.BackupID, rel))
		if err != nil || fi.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v", rel, fi, err)
		}
	}
	if got := f.rec.copies[res.RecordID]; got != [2]string{catalog.CopyCopied, ""} {
		t.Errorf("recorded copy %v", got)
	}
	if res.RecordID == 0 {
		t.Error("no record id")
	}
}

func TestCopyFailureDoesNotFailTheBackup(t *testing.T) {
	cases := map[string]func(t *testing.T) string{
		"missing directory": func(t *testing.T) string { return filepath.Join(t.TempDir(), "mount") },
		"not a directory": func(t *testing.T) string {
			p := filepath.Join(t.TempDir(), "file")
			if err := os.WriteFile(p, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			return p
		},
		"unwritable directory": func(t *testing.T) string {
			if os.Geteuid() == 0 {
				t.Skip("root writes anywhere")
			}
			d := t.TempDir()
			if err := os.Chmod(d, 0o500); err != nil { //nolint:gosec // a directory the test makes unwritable
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chmod(d, 0o700) }) //nolint:gosec // lets the temp dir be removed
			return d
		},
	}
	for name, mk := range cases {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t, 7, 0)
			dir := mk(t)
			f.withCopy(dir, 7)
			res, err := f.b.Run(context.Background())
			if err != nil {
				t.Fatalf("the backup failed: %v", err)
			}
			if res.CopyErr == nil {
				t.Fatal("the copy did not fail")
			}
			if _, err := os.Stat(filepath.Join(f.dir, res.BackupID, "manifest.json")); err != nil {
				t.Errorf("the primary backup is missing: %v", err)
			}
			got := f.rec.copies[res.RecordID]
			if got[0] != catalog.CopyFailed || got[1] == "" {
				t.Errorf("recorded copy %v", got)
			}
			// A missing directory is not created: the mount may come later.
			if name == "missing directory" {
				if _, err := os.Stat(dir); err == nil {
					t.Error("the copy directory was created")
				}
			}
		})
	}
}

func TestCopyKeepsTheSameRetentionAndRemovesLeftovers(t *testing.T) {
	f := newFixture(t, 2, 0)
	copyDir := t.TempDir()
	f.withCopy(copyDir, 2)
	stale := filepath.Join(copyDir, "20260101T000000Z-deadbeef.tmp")
	if err := os.Mkdir(stale, 0o700); err != nil {
		t.Fatal(err)
	}
	unrelated := filepath.Join(copyDir, "photos")
	if err := os.Mkdir(unrelated, 0o700); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for range 4 {
		res, err := f.b.Run(context.Background())
		if err != nil || res.CopyErr != nil {
			t.Fatalf("run %v, copy %v", err, res.CopyErr)
		}
		ids = append(ids, res.BackupID)
		f.clk.Advance(24 * time.Hour)
	}
	want := append([]string{"photos"}, ids[2:]...)
	slices.Sort(want)
	if got := names(t, copyDir); !slices.Equal(got, want) {
		t.Errorf("copy dir holds %v, want %v", got, want)
	}
	if primary := names(t, f.dir); !slices.Equal(primary, ids[2:]) {
		t.Errorf("primary holds %v", primary)
	}
}

func TestCopyRefusesADamagedBackup(t *testing.T) {
	f := newFixture(t, 7, 0)
	res, err := f.b.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dir, res.BackupID, "lcm.db"), []byte("damaged"), 0o600); err != nil {
		t.Fatal(err)
	}
	copyDir := t.TempDir()
	f.withCopy(copyDir, 7)
	f.clk.Advance(time.Hour)
	next, err := f.b.Run(context.Background())
	if err != nil || next.CopyErr != nil {
		t.Fatalf("%v %v", err, next.CopyErr)
	}
	// Only the intact new backup is copied; a damaged one never is.
	if got := names(t, copyDir); !slices.Equal(got, []string{next.BackupID}) {
		t.Errorf("copy dir holds %v", got)
	}
	if !strings.HasPrefix(next.BackupID, "2026") {
		t.Errorf("id %s", next.BackupID)
	}
}
