package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/selfbackup"
	"github.com/ACaccel/lcm/internal/store"
)

// restorePaths reads the data directory flags of the commands that work on
// LCM's own backups without opening the database. An explicit --data-dir
// ignores a secrets directory set in the environment, so that a restore into
// another directory (a drill) can never reach the live secrets; --secrets-dir
// names it.
func (a *app) restorePaths(fs *flag.FlagSet, cfg *config.Config, args []string) (dataDir, secretsDir string, err error) {
	cfg.RegisterDataDirFlag(fs)
	secrets := fs.String("secrets-dir", "", "secrets directory (default <data dir>/secrets, or "+config.EnvSecretsDir+" when --data-dir is not given)")
	if err := fs.Parse(args); err != nil {
		return "", "", err
	}
	explicit := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { explicit[f.Name] = true })
	switch {
	case explicit["secrets-dir"]:
		cfg.SecretsDir = *secrets
	case explicit["data-dir"]:
		cfg.SecretsDir = ""
	}
	if err := cfg.Validate(); err != nil {
		return "", "", fmt.Errorf("invalid configuration: %w", err)
	}
	if dataDir, err = filepath.Abs(cfg.DataDir); err != nil {
		return "", "", err
	}
	cfg.DataDir = dataDir
	if secretsDir, err = filepath.Abs(cfg.SecretsPath()); err != nil {
		return "", "", err
	}
	return dataDir, secretsDir, nil
}

// adminBackups lists the backups of the data directory and of the second
// copy directory, if one is configured, with the result of checking every
// file against its manifest.
func (a *app) adminBackups(args []string) error {
	fs, cfg, err := a.newFlagSet("admin backups")
	if err != nil {
		return err
	}
	if _, _, err := a.restorePaths(fs, cfg, args); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		return usagef("admin backups: unexpected argument %q", fs.Arg(0))
	}
	dirs := []struct{ label, dir string }{{"Backups", cfg.SelfBackupPath()}}
	if cfg.SelfBackupCopyDir != "" {
		dirs = append(dirs, struct{ label, dir string }{"Second copy", cfg.SelfBackupCopyDir})
	}
	for i, d := range dirs {
		list, err := selfbackup.List(d.dir)
		if err != nil {
			return fmt.Errorf("list %s: %w", d.dir, err)
		}
		if i > 0 {
			_, _ = fmt.Fprintln(a.stdout)
		}
		_, _ = fmt.Fprintf(a.stdout, "%s in %s\n", d.label, d.dir)
		if len(list) == 0 {
			_, _ = fmt.Fprintln(a.stdout, "  none")
			continue
		}
		_, _ = fmt.Fprintf(a.stdout, "  %-26s %-17s %10s  %s\n", "ID", "CREATED (UTC)", "SIZE", "STATE")
		for _, e := range list {
			state := "verified"
			if !e.Verified() {
				state = "DAMAGED: " + e.Problem
			}
			_, _ = fmt.Fprintf(a.stdout, "  %-26s %-17s %10s  %s\n", e.ID, e.CreatedAt.Format("2006-01-02 15:04"), humanBytes(e.Size), state)
		}
	}
	return nil
}

// adminRestore replaces the database and secrets with those of a backup.
// It works on the files only and refuses to run while a server holds the
// data directory.
func (a *app) adminRestore(ctx context.Context, args []string) error {
	fs, cfg, err := a.newFlagSet("admin restore")
	if err != nil {
		return err
	}
	dataDir, secretsDir, err := a.restorePaths(fs, cfg, args)
	if err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return usagef("admin restore: expected one backup ID or path (see lcm admin backups)")
	}
	if info, err := os.Stat(dataDir); err != nil || !info.IsDir() { //nolint:gosec // the operator names the data directory on the command line
		return fmt.Errorf("data dir %q does not exist; create it first, or fix --data-dir", dataDir)
	}
	_, _ = fmt.Fprintf(a.stdout, "Data directory: %s\nSecrets: %s\n", dataDir, secretsDir)
	res, err := selfbackup.Restore(selfbackup.RestoreConfig{
		DataDir: dataDir, DBPath: cfg.DBPath(), SecretsDir: secretsDir, BackupsDir: cfg.SelfBackupPath(),
	}, fs.Arg(0))
	if err != nil {
		return err
	}
	a.printRestore(res)
	a.auditRestore(ctx, cfg, res)
	return nil
}

func (a *app) printRestore(res selfbackup.RestoreResult) {
	w := a.stdout
	_, _ = fmt.Fprintf(w, "\nRestored backup %s (made %s UTC, storage schema %d, %d files, %s).\n",
		res.BackupID, res.CreatedAt.Format("2006-01-02 15:04"), res.Schema, res.Files, humanBytes(res.Size))
	_, _ = fmt.Fprintf(w, "Every file matched the manifest (manifest SHA-256 %s).\n", res.ManifestSHA256)
	_, _ = fmt.Fprintln(w, "Now in place:")
	for _, p := range res.Restored {
		_, _ = fmt.Fprintf(w, "  %s\n", p)
	}
	if res.SecretsKept {
		_, _ = fmt.Fprintln(w, "The backup holds no secrets directory, so the current secrets were left as they are.")
	}
	if len(res.Aside) == 0 {
		_, _ = fmt.Fprintln(w, "Nothing was replaced, so there is nothing to undo.")
	} else {
		_, _ = fmt.Fprintln(w, "The data it replaced was set aside:")
		for _, m := range res.Aside {
			_, _ = fmt.Fprintf(w, "  %s -> %s\n", m.From, m.To)
		}
		_, _ = fmt.Fprintln(w, "To undo the restore, with LCM stopped, put it back:")
		for _, p := range res.Restored {
			_, _ = fmt.Fprintf(w, "  mv %s %s\n", shellQuote(p), shellQuote(p+".restored"))
		}
		for _, m := range res.Aside {
			_, _ = fmt.Fprintf(w, "  mv %s %s\n", shellQuote(m.To), shellQuote(m.From))
		}
	}
	_, _ = fmt.Fprintf(w, "Start LCM again: sudo systemctl start lcm.service (a database from an older schema is migrated at start).\n")
}

// auditRestore writes the audit entry into the restored database when this
// binary can open it, and hands the files back to the data directory's owner
// when run as root. A database of another schema is left untouched: the
// server migrates it at start and the printed report is the record.
func (a *app) auditRestore(ctx context.Context, cfg *config.Config, res selfbackup.RestoreResult) {
	db, err := store.OpenExisting(ctx, cfg.DBPath())
	if err != nil {
		_, _ = fmt.Fprintf(a.stderr, "Note: no audit entry was written (%v)\n", firstLine(err))
		return
	}
	details := map[string]any{"backupId": res.BackupID, "manifestSha256": res.ManifestSHA256, "schema": res.Schema}
	if len(res.Aside) > 0 {
		details["setAside"] = filepath.Dir(res.Aside[0].To)
	}
	if err := audit.New(db).Record(auth.WithActor(ctx, auth.CLI), "lcm.restore", "lcm", audit.OutcomeOK, details); err != nil {
		_, _ = fmt.Fprintf(a.stderr, "Note: no audit entry was written (%v)\n", firstLine(err))
	}
	_ = db.Close()
	if os.Geteuid() != 0 {
		return
	}
	// Opening the database as root created or touched files the server's
	// account must own.
	uid, gid, err := selfbackup.OwnerOf(cfg.DataDir)
	if err != nil {
		return
	}
	for _, p := range []string{cfg.DBPath(), cfg.DBPath() + "-wal", cfg.DBPath() + "-shm"} {
		if err := os.Lchown(p, uid, gid); err != nil && !errors.Is(err, fs.ErrNotExist) {
			_, _ = fmt.Fprintf(a.stderr, "Note: could not change the owner of %s: %v\n", p, err)
		}
	}
}

func firstLine(err error) string {
	line, _, _ := strings.Cut(err.Error(), "\n")
	return line
}

// shellQuote quotes s for a POSIX shell.
func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// humanBytes formats a size with a binary unit.
func humanBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGTPE"[exp])
}
