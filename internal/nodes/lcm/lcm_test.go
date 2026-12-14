package lcm_test

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/catalog"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/node"
	"github.com/ACaccel/lcm/internal/nodes/lcm"
	"github.com/ACaccel/lcm/internal/selfbackup"
	"github.com/ACaccel/lcm/internal/store/storetest"
)

type recorder struct {
	rows []catalog.BackupRecord
	// hold, when set, blocks AddBackup until it is closed, after announcing
	// the call on entered.
	hold    chan struct{}
	entered chan struct{}
}

func (r *recorder) AddBackup(_ context.Context, rec catalog.BackupRecord) (int64, error) {
	if r.hold != nil {
		r.entered <- struct{}{}
		<-r.hold
	}
	r.rows = append(r.rows, rec)
	return int64(len(r.rows)), nil
}

func (r *recorder) MarkBackupsPruned(context.Context, string, []string) error { return nil }

type fixture struct {
	clk  *clock.Fake
	rec  *recorder
	dir  string
	def  *node.Definition
	rc   *node.RunContext
	keep int
}

func newFixture(t *testing.T, keep int, mustExist bool) *fixture {
	t.Helper()
	db := storetest.Open(t)
	clk := clock.NewFake(time.Date(2026, 11, 10, 3, 0, 0, 0, time.UTC))
	root := t.TempDir()
	f := &fixture{clk: clk, rec: &recorder{}, dir: filepath.Join(root, "backups"), keep: keep}
	b, err := selfbackup.New(selfbackup.Config{DB: db, Dir: f.dir, DirMustExist: mustExist, SecretsDir: filepath.Join(root, "secrets"), Keep: keep,
		Recorder: f.rec, Audit: audit.New(db, audit.WithClock(clk.Now)), Clock: clk})
	if err != nil {
		t.Fatal(err)
	}
	r := node.NewRegistry()
	lcm.Register(r, lcm.Deps{Backups: b, Dir: f.dir})
	f.def, _ = r.Lookup("lcm.backup")
	f.rc = &node.RunContext{Clock: clk, Mode: node.ModeLive, Logger: slog.New(slog.DiscardHandler)}
	return f
}

func (f *fixture) run(t *testing.T) (node.Result, error) {
	t.Helper()
	p, err := f.def.Decode(map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	return f.def.Run(context.Background(), f.rc, p)
}

func TestBackupOutputNamesTheBackup(t *testing.T) {
	f := newFixture(t, 7, false)
	res, err := f.run(t)
	if err != nil {
		t.Fatal(err)
	}
	out, _ := res.Output.(map[string]any)
	id, _ := out["backupId"].(string)
	if id == "" || out["directory"] != filepath.Join(f.dir, id) || out["pruned"] != int64(0) {
		t.Fatalf("output = %v", out)
	}
	if size, _ := out["size"].(int64); size <= 0 {
		t.Fatalf("size = %v", out["size"])
	}
	if _, err := os.Stat(filepath.Join(f.dir, id, "manifest.json")); err != nil {
		t.Fatal(err)
	}
	if len(f.rec.rows) != 1 || f.rec.rows[0].Outcome != catalog.OutcomeSucceeded {
		t.Fatalf("records = %+v", f.rec.rows)
	}
}

func TestBackupAppliesTheRetention(t *testing.T) {
	f := newFixture(t, 1, false)
	var first string
	for i := range 3 {
		res, err := f.run(t)
		if err != nil {
			t.Fatal(err)
		}
		out, _ := res.Output.(map[string]any)
		if i == 0 {
			first = out["backupId"].(string)
		}
		if want := int64(min(i, 1)); out["pruned"] != want {
			t.Fatalf("run %d pruned = %v, want %d", i, out["pruned"], want)
		}
		f.clk.Advance(24 * time.Hour)
	}
	if _, err := os.Stat(filepath.Join(f.dir, first)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the oldest backup is still there: %v", err)
	}
}

func TestBackupFailureCarriesTheReason(t *testing.T) {
	f := newFixture(t, 7, true) // the directory must exist and does not
	_, err := f.run(t)
	if err == nil || node.IsPermanent(err) || !strings.Contains(err.Error(), "does not exist") || !strings.Contains(err.Error(), f.dir) {
		t.Fatalf("error = %v", err)
	}
	if len(f.rec.rows) != 1 || f.rec.rows[0].Outcome != catalog.OutcomeFailed {
		t.Fatalf("records = %+v", f.rec.rows)
	}
}

func TestBackupDoesNotRunConcurrently(t *testing.T) {
	f := newFixture(t, 7, false)
	f.rec.hold, f.rec.entered = make(chan struct{}), make(chan struct{})
	done := make(chan error, 1)
	go func() {
		_, err := f.run(t)
		done <- err
	}()
	<-f.rec.entered
	if _, err := f.run(t); !errors.Is(err, selfbackup.ErrBackupRunning) {
		t.Fatalf("second run = %v, want ErrBackupRunning", err)
	}
	close(f.rec.hold)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if len(f.rec.rows) != 1 {
		t.Fatalf("records = %d, want 1", len(f.rec.rows))
	}
}

func TestBackupRefusesWhileBackupsAreOff(t *testing.T) {
	r := node.NewRegistry()
	lcm.Register(r, lcm.Deps{})
	def, _ := r.Lookup("lcm.backup")
	p, err := def.Decode(map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	rc := &node.RunContext{Clock: clock.NewFake(time.Now()), Mode: node.ModeLive, Logger: slog.New(slog.DiscardHandler)}
	for name, run := range map[string]func(context.Context, *node.RunContext, any) (node.Result, error){"run": def.Run, "dry run": def.DryRun} {
		_, err := run(context.Background(), rc, p)
		if err == nil || !node.IsPermanent(err) || !strings.Contains(err.Error(), "LCM_SELF_BACKUP_KEEP") {
			t.Fatalf("%s: error = %v", name, err)
		}
	}
}

func TestBackupDryRunTakesNoBackup(t *testing.T) {
	f := newFixture(t, 7, false)
	p, err := f.def.Decode(map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	res, err := f.def.DryRun(context.Background(), f.rc, p)
	if err != nil {
		t.Fatal(err)
	}
	if out, _ := res.Output.(map[string]any); out["dryRun"] != true || len(f.rec.rows) != 0 {
		t.Fatalf("output %v, records %d", res.Output, len(f.rec.rows))
	}
}
