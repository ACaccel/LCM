package selfbackup

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// copyBackup copies the backup id to CopyDir and applies the retention
// there. The copy is written to <id>.tmp, checked against the manifest and
// renamed when it matches, so the directory never holds a half copy under a
// backup's name. CopyDir must already exist and be a directory; a mount that
// is not there yet fails the copy instead of filling the mount point.
func (b *Backuper) copyBackup(id string) error {
	dst := b.cfg.CopyDir
	info, err := os.Stat(dst)
	switch {
	case err != nil:
		return fmt.Errorf("the copy directory is not available: %w", err)
	case !info.IsDir():
		return fmt.Errorf("the copy directory %s is not a directory", dst)
	}
	src := filepath.Join(b.cfg.Dir, id)
	v, err := verifyBackup(src)
	if err != nil {
		return fmt.Errorf("the backup to copy is damaged: %w", err)
	}
	tmp := filepath.Join(dst, id+tmpSuffix)
	if err := os.RemoveAll(tmp); err != nil {
		return err
	}
	if err := os.Mkdir(tmp, 0o700); err != nil {
		return fmt.Errorf("write to the copy directory: %w", err)
	}
	done := false
	defer func() {
		if !done {
			_ = os.RemoveAll(tmp)
		}
	}()
	names := []string{manifestName}
	for _, f := range v.manifest.Files {
		names = append(names, f.Name)
	}
	for _, name := range names {
		if err := copyFileSynced(filepath.Join(src, name), filepath.Join(tmp, name)); err != nil {
			return fmt.Errorf("write to the copy directory: %w", err)
		}
	}
	got, err := verifyBackup(tmp)
	if err != nil {
		return fmt.Errorf("the copy does not match the backup: %w", err)
	}
	if got.manifestSHA256 != v.manifestSHA256 {
		return errors.New("the copy does not match the backup: the manifest differs")
	}
	if err := os.Rename(tmp, filepath.Join(dst, id)); err != nil {
		return fmt.Errorf("write to the copy directory: %w", err)
	}
	done = true
	syncDir(dst)
	if _, err := pruneDir(dst, b.cfg.Keep); err != nil {
		return fmt.Errorf("the backup was copied, but removing old copies failed: %w", err)
	}
	return nil
}

// copyFileSynced copies src to dst (mode 0600, parents 0700) and flushes it
// to disk, so a copy reported as made survives a power loss.
func copyFileSynced(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	in, err := os.Open(src) //nolint:gosec // a name from a verified manifest below a directory this package owns
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) //nolint:gosec // see above
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	return err
}
