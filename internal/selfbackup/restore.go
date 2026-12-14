package selfbackup

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/datalock"
	"github.com/ACaccel/lcm/internal/store"
)

// Entry is a backup found in a directory.
type Entry struct {
	ID        string
	Dir       string
	CreatedAt time.Time
	// Size is the total size of the files the manifest lists.
	Size   int64
	Schema int
	// ManifestSHA256 is the checksum of manifest.json.
	ManifestSHA256 string
	// Problem says why the backup does not verify; empty when every file
	// matches the manifest.
	Problem string
}

// Verified reports whether every file of the backup matches its manifest.
func (e Entry) Verified() bool { return e.Problem == "" }

// List returns the backups in dir, newest first, each verified against its
// manifest. A missing directory holds none.
func List(dir string) ([]Entry, error) {
	des, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []Entry
	for _, de := range des {
		if !de.IsDir() || !idPattern.MatchString(de.Name()) {
			continue
		}
		e := Entry{ID: de.Name(), Dir: filepath.Join(dir, de.Name())}
		e.CreatedAt, _ = time.Parse("20060102T150405Z", e.ID[:16])
		if v, err := verifyBackup(e.Dir); err != nil {
			e.Problem = err.Error()
		} else {
			e.Size, e.Schema, e.ManifestSHA256 = v.size, v.manifest.Schema, v.manifestSHA256
			if v.manifest.CreatedAt > 0 {
				e.CreatedAt = time.UnixMilli(v.manifest.CreatedAt).UTC()
			}
		}
		out = append(out, e)
	}
	slices.SortFunc(out, func(a, b Entry) int { return strings.Compare(b.ID, a.ID) })
	return out, nil
}

// Resolve turns ref into the directory of a backup: a backup ID names a
// directory of backupsDir; anything else is taken as the path of a backup
// directory, such as one copied to another disk by hand.
func Resolve(backupsDir, ref string) (string, error) {
	dir := ref
	if idPattern.MatchString(ref) {
		dir = filepath.Join(backupsDir, ref)
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "", fmt.Errorf("no backup %q: %s does not exist", ref, abs)
	case err != nil:
		return "", err
	case !info.IsDir():
		return "", fmt.Errorf("%s is not a backup directory", abs)
	}
	return abs, nil
}

// RestoreConfig says where the data to replace lives.
type RestoreConfig struct {
	// DataDir holds the database and, by default, the secrets. It must exist.
	DataDir string
	// DBPath is the database file.
	DBPath string
	// SecretsDir is the secrets directory.
	SecretsDir string
	// CADir is the directory of the agent channel's CA. A backup that holds
	// CA files replaces it; empty leaves the CA out of the restore.
	CADir string
	// BackupsDir is where backup IDs are looked up.
	BackupsDir string
	Clock      clock.Clock
	// Euid and Lchown replace os.Geteuid and os.Lchown where a restore run
	// as root hands the files back to the owner of the data directory, so
	// that tests can exercise that path without being root.
	Euid   func() int
	Lchown func(path string, uid, gid int) error
}

func (c RestoreConfig) euid() int {
	if c.Euid != nil {
		return c.Euid()
	}
	return os.Geteuid()
}

func (c RestoreConfig) lchown(path string, uid, gid int) error {
	if c.Lchown != nil {
		return c.Lchown(path, uid, gid)
	}
	return os.Lchown(path, uid, gid)
}

// Moved is a file or directory that was renamed.
type Moved struct{ From, To string }

// RestoreResult describes a finished restore.
type RestoreResult struct {
	BackupID       string
	Dir            string
	CreatedAt      time.Time
	Schema         int
	ManifestSHA256 string
	// Files is how many files the backup holds, and Size their total size.
	Files int
	Size  int64
	// Aside lists what was moved out of the way; the undo moves it back.
	Aside []Moved
	// Restored lists the paths the backup now provides.
	Restored []string
	// SecretsKept is true when the backup holds no secrets directory and the
	// current secrets were left as they are.
	SecretsKept bool
}

// ErrRunning is returned when a server holds the data directory.
var ErrRunning = errors.New("LCM is running on this data directory; stop it first (for example systemctl stop lcm.service)")

// Restore replaces the database, the secrets directory and, when the backup
// holds one, the agent CA directory with those of the backup ref (an ID or a path). It refuses to run while a server holds the
// data directory, verifies every file against the manifest, stages the
// restored data next to the live data and swaps it in with renames, after
// moving the current data into <data dir>/pre-restore-<time>. A failure
// before the swap changes nothing, and a failure during it is rolled back.
// Files restored by root belong to the owner of the data directory.
func Restore(cfg RestoreConfig, ref string) (RestoreResult, error) {
	var res RestoreResult
	if cfg.Clock == nil {
		cfg.Clock = clock.Real()
	}
	lock, err := datalock.Acquire(cfg.DataDir)
	if errors.Is(err, datalock.ErrHeld) {
		return res, ErrRunning
	}
	if err != nil {
		return res, fmt.Errorf("lock the data directory: %w", err)
	}
	defer func() { _ = lock.Close() }()

	dir, err := Resolve(cfg.BackupsDir, ref)
	if err != nil {
		return res, err
	}
	v, err := verifyBackup(dir)
	if err != nil {
		return res, fmt.Errorf("the backup %s does not verify: %w", dir, err)
	}
	want, err := store.SchemaVersion()
	if err != nil {
		return res, err
	}
	if v.manifest.Schema > want {
		return res, fmt.Errorf("the backup has storage schema %d and this lcm binary supports %d; restore it with the binary that made it or a newer one", v.manifest.Schema, want)
	}
	res = RestoreResult{
		BackupID: v.manifest.BackupID, Dir: dir, Schema: v.manifest.Schema, ManifestSHA256: v.manifestSHA256,
		Files: len(v.manifest.Files), Size: v.size, CreatedAt: time.UnixMilli(v.manifest.CreatedAt).UTC(),
	}

	stamp := cfg.Clock.Now().UTC().Format("20060102T150405Z")
	st, err := stage(cfg, dir, v, stamp)
	if err != nil {
		return res, err
	}
	defer st.cleanup()
	if err := st.chown(cfg); err != nil {
		return res, err
	}
	res.SecretsKept = st.secrets == ""
	if err := swap(cfg, st, stamp, &res); err != nil {
		return res, err
	}
	return res, nil
}

// staged holds the restored data next to the live data, on the same file
// systems, so that putting it in place is a rename.
type staged struct {
	db      string
	secrets string // empty when the backup has no secrets directory
	ca      string // empty when the backup has no CA files or none is configured
}

func (s staged) cleanup() {
	_ = os.RemoveAll(s.db)
	for _, p := range []string{s.secrets, s.ca} {
		if p != "" {
			_ = os.RemoveAll(p)
		}
	}
}

// stage copies the files of the backup next to their live places and checks
// the copies against the manifest and, for the database, with SQLite.
func stage(cfg RestoreConfig, dir string, v verified, stamp string) (st staged, err error) {
	st.db = cfg.DBPath + ".restore-" + stamp
	hasSecrets := false
	if info, serr := os.Stat(filepath.Join(dir, secretsName)); serr == nil && info.IsDir() {
		hasSecrets = true
		st.secrets = cfg.SecretsDir + ".restore-" + stamp
	}
	hasCA := false
	if info, serr := os.Stat(filepath.Join(dir, caName)); serr == nil && info.IsDir() && cfg.CADir != "" {
		hasCA = true
		st.ca = cfg.CADir + ".restore-" + stamp
	}
	defer func() {
		if err != nil {
			st.cleanup()
		}
	}()
	if err := copyFileSynced(filepath.Join(dir, dbName), st.db); err != nil {
		return st, fmt.Errorf("stage the database: %w", err)
	}
	if hasSecrets {
		if err := os.Mkdir(st.secrets, 0o700); err != nil {
			return st, fmt.Errorf("stage the secrets: %w", err)
		}
	}
	if hasCA {
		if err := os.Mkdir(st.ca, 0o700); err != nil {
			return st, fmt.Errorf("stage the agent CA: %w", err)
		}
	}
	for _, f := range v.manifest.Files {
		if name, ok := strings.CutPrefix(f.Name, secretsName+"/"); ok {
			if err := copyFileSynced(filepath.Join(dir, f.Name), filepath.Join(st.secrets, name)); err != nil {
				return st, fmt.Errorf("stage the secrets: %w", err)
			}
		} else if name, ok := strings.CutPrefix(f.Name, caName+"/"); ok && hasCA {
			if err := copyFileSynced(filepath.Join(dir, f.Name), filepath.Join(st.ca, name)); err != nil {
				return st, fmt.Errorf("stage the agent CA: %w", err)
			}
		}
	}
	for _, f := range v.manifest.Files {
		root, rel := filepath.Dir(st.db), filepath.Base(st.db)
		if name, ok := strings.CutPrefix(f.Name, secretsName+"/"); ok {
			root, rel = st.secrets, name
		} else if name, ok := strings.CutPrefix(f.Name, caName+"/"); ok {
			if !hasCA {
				continue
			}
			root, rel = st.ca, name
		}
		r, err := os.OpenRoot(root)
		if err != nil {
			return st, err
		}
		f.Name = rel
		err = checkFile(r, f)
		_ = r.Close()
		if err != nil {
			return st, fmt.Errorf("the staged copy does not match the manifest: %w", err)
		}
	}
	if err := checkCopy(st.db); err != nil {
		return st, err
	}
	// The check may have left SQLite's sidecar files next to the copy.
	_ = os.Remove(st.db + "-wal")
	_ = os.Remove(st.db + "-shm")
	return st, nil
}

// chown gives the staged files the owner of the data directory when this
// process is root, so the server (which runs as another account) can use
// them.
func (s staged) chown(cfg RestoreConfig) error {
	if cfg.euid() != 0 {
		return nil
	}
	uid, gid, err := ownerOf(cfg.DataDir)
	if err != nil {
		return err
	}
	return chownTree(cfg.lchown, uid, gid, s.db, s.secrets, s.ca)
}

// ownerOf returns the owner of path.
func ownerOf(path string) (uid, gid int, err error) {
	info, err := os.Stat(path)
	if err != nil {
		return 0, 0, err
	}
	sys, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, 0, errors.New("cannot read the owner of " + path)
	}
	return int(sys.Uid), int(sys.Gid), nil
}

// OwnerOf returns the owner of path, for callers that must hand files they
// created as root back to it.
func OwnerOf(path string) (uid, gid int, err error) { return ownerOf(path) }

// chownTree gives the paths and everything below them to uid and gid, without
// following links. Empty paths are skipped.
func chownTree(lchown func(string, int, int) error, uid, gid int, paths ...string) error {
	for _, p := range paths {
		if p == "" {
			continue
		}
		err := filepath.WalkDir(p, func(path string, _ fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			return lchown(path, uid, gid) // walks a tree this process just staged, as root, and Lchown never follows links
		})
		if err != nil {
			return fmt.Errorf("change the owner of %s: %w", p, err)
		}
	}
	return nil
}

// swap moves the live data aside and the staged data into place. A failure
// puts everything back.
func swap(cfg RestoreConfig, st staged, stamp string, res *RestoreResult) error {
	type step struct{ live, staged string }
	steps := []step{{cfg.DBPath, st.db}}
	if st.secrets != "" {
		steps = append(steps, step{cfg.SecretsDir, st.secrets})
	}
	if st.ca != "" {
		steps = append(steps, step{cfg.CADir, st.ca})
	}
	// The sidecar files belong to the replaced database and must not be
	// applied to the restored one.
	live := []string{cfg.DBPath, cfg.DBPath + "-wal", cfg.DBPath + "-shm"}
	if st.secrets != "" {
		live = append(live, cfg.SecretsDir)
	}
	if st.ca != "" {
		live = append(live, cfg.CADir)
	}

	var done []Moved
	rollback := func() {
		for i := len(done) - 1; i >= 0; i-- {
			_ = os.Rename(done[i].To, done[i].From)
		}
	}
	asideDir := filepath.Join(cfg.DataDir, "pre-restore-"+stamp)
	asideDirMade := false
	for _, p := range live {
		if _, err := os.Lstat(p); errors.Is(err, fs.ErrNotExist) {
			continue
		} else if err != nil {
			rollback()
			return err
		}
		to := asidePath(cfg.DataDir, asideDir, p, stamp)
		if filepath.Dir(to) == asideDir && !asideDirMade {
			if err := os.Mkdir(asideDir, 0o700); err != nil {
				rollback()
				return fmt.Errorf("set the current data aside: %w", err)
			}
			asideDirMade = true
			if cfg.euid() == 0 {
				if uid, gid, err := ownerOf(cfg.DataDir); err == nil {
					_ = cfg.lchown(asideDir, uid, gid)
				}
			}
		}
		if err := os.Rename(p, to); err != nil {
			rollback()
			if asideDirMade {
				_ = os.Remove(asideDir)
			}
			return fmt.Errorf("set the current data aside: %w", err)
		}
		done = append(done, Moved{From: p, To: to})
	}
	for _, s := range steps {
		if err := os.Rename(s.staged, s.live); err != nil {
			rollback()
			if asideDirMade {
				_ = os.Remove(asideDir)
			}
			return fmt.Errorf("put the restored data in place: %w", err)
		}
		done = append(done, Moved{From: s.staged, To: s.live})
		res.Restored = append(res.Restored, s.live)
	}
	for _, m := range done {
		if m.To != cfg.DBPath && m.To != cfg.SecretsDir && m.To != cfg.CADir {
			res.Aside = append(res.Aside, Moved{From: m.From, To: m.To})
		}
	}
	syncDirs := []string{filepath.Dir(cfg.DBPath), filepath.Dir(cfg.SecretsDir)}
	if st.ca != "" {
		syncDirs = append(syncDirs, filepath.Dir(cfg.CADir))
	}
	for _, dir := range syncDirs {
		syncDir(dir)
	}
	return nil
}

// asidePath is where the live path p goes: below the data directory's
// pre-restore directory when p is inside the data directory, else next to p.
func asidePath(dataDir, asideDir, p, stamp string) string {
	if rel, err := filepath.Rel(dataDir, p); err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return filepath.Join(asideDir, rel)
	}
	return p + ".pre-restore-" + stamp
}

// copyFileSynced copies src to dst (mode 0600, parents 0700) and flushes it
// to disk, so a restore that reports success survives a power loss.
func copyFileSynced(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	in, err := os.Open(src) //nolint:gosec // a name from a verified manifest below a directory the operator named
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
