package hostsetup

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"path"
	"slices"
	"strings"
	"time"
)

// The integrity check of the security component explains a changed file by
// what LCM's root programs recorded about it. IntegritySettings names the
// watched scope (written by the component's installer); IntegrityExpected
// holds one record per watched path, named by the SHA-256 of the path. The
// format is described in deploy/security/README.md.
const (
	IntegritySettings = "/etc/workstation-security/integrity.json"
	IntegrityExpected = "/var/lib/workstation-security/expected"
)

const (
	// maxIntegritySettings bounds the settings file, maxRecordedFile the
	// content hashed for one record and maxRecordedTree the entries of a
	// removed tree that get a record each.
	maxIntegritySettings = 64 << 10
	maxRecordedFile      = 512 << 20
	maxRecordedTree      = 1000
)

// Recorded is an FS that records, after every change it makes to a path the
// integrity check watches, what it left there. Records describe the path as
// it is after the change, never what a caller asked for, and a record that
// cannot be written is skipped: the path then stays unexplained, which costs
// a review and nothing else. Without the security component (no settings or
// no record directory) nothing is recorded.
type Recorded struct {
	FS
	// Writer names the program in each record.
	Writer string
	Now    func() time.Time

	scope *integrityScope
}

// NewRecorded wraps fsys.
func NewRecorded(fsys FS, writer string, now func() time.Time) *Recorded {
	return &Recorded{FS: fsys, Writer: writer, Now: now, scope: &integrityScope{}}
}

// integrityScope is the watched scope, read again when the settings file
// changes: host setup may install or reconfigure the component in the same
// run that writes other watched files.
type integrityScope struct {
	seen   Info
	loaded bool
	paths  []string
	ignore []string
}

func below(roots []string, name string) bool {
	for _, root := range roots {
		if name == root || strings.HasPrefix(name, root+"/") {
			return true
		}
	}
	return false
}

func (r *Recorded) watched(name string) bool {
	info, err := r.Lstat(IntegritySettings)
	if err != nil || !info.IsRegular() || info.Size > maxIntegritySettings {
		return false
	}
	s := r.scope
	if !s.loaded || s.seen.Ino != info.Ino || s.seen.Dev != info.Dev || s.seen.Size != info.Size || !s.seen.ModTime.Equal(info.ModTime) {
		s.loaded, s.seen, s.paths, s.ignore = true, info, nil, nil
		f, err := r.Open(IntegritySettings)
		if err != nil {
			return false
		}
		raw, err := io.ReadAll(io.LimitReader(f, maxIntegritySettings+1))
		_ = f.Close()
		var doc struct {
			Version int      `json:"version"`
			Paths   []string `json:"paths"`
			Ignore  []string `json:"ignore"`
		}
		if err != nil || json.Unmarshal(raw, &doc) != nil || doc.Version != 1 {
			return false
		}
		s.paths, s.ignore = doc.Paths, doc.Ignore
	}
	return below(s.paths, name) && !below(s.ignore, name)
}

// integrityRecord is one record; the fields a kind does not use are left out.
type integrityRecord struct {
	Version int    `json:"version"`
	Path    string `json:"path"`
	Kind    string `json:"kind"`
	SHA256  string `json:"sha256,omitempty"`
	Mode    *int   `json:"mode,omitempty"`
	UID     *int   `json:"uid,omitempty"`
	GID     *int   `json:"gid,omitempty"`
	Link    string `json:"link,omitempty"`
	Writer  string `json:"writer"`
	At      string `json:"at"`
}

// unixMode is the permission bits of a file as stat reports them.
func unixMode(m fs.FileMode) int {
	mode := int(m.Perm())
	if m&fs.ModeSetuid != 0 {
		mode |= 0o4000
	}
	if m&fs.ModeSetgid != 0 {
		mode |= 0o2000
	}
	if m&fs.ModeSticky != 0 {
		mode |= 0o1000
	}
	return mode
}

// record writes what is at name now, if the integrity check watches it.
func (r *Recorded) record(name string) {
	if !r.watched(name) {
		return
	}
	if dir, err := r.Lstat(IntegrityExpected); err != nil || !dir.IsDir() {
		return
	}
	rec := integrityRecord{Version: 1, Path: name, Writer: r.Writer, At: r.Now().UTC().Format(time.RFC3339)}
	info, err := r.Lstat(name)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		rec.Kind = "removed"
	case err != nil:
		return
	case info.IsLink():
		target, err := r.Readlink(name)
		if err != nil {
			return
		}
		rec.Kind, rec.Link = "link", target
	case info.IsDir() || info.IsRegular():
		mode := unixMode(info.Mode)
		rec.Mode, rec.UID, rec.GID = &mode, &info.UID, &info.GID
		rec.Kind = "dir"
		if info.IsRegular() {
			sum, ok := r.digest(name, info)
			if !ok {
				return
			}
			rec.Kind, rec.SHA256 = "file", sum
		}
	default:
		return
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return
	}
	key := sha256.Sum256([]byte(name))
	// -1 keeps the owner of the creating process: these programs run as root.
	// The directory admits root and the security collector's group only; the
	// collector compares audited changes with these records.
	_ = r.FS.WriteFile(IntegrityExpected+"/"+hex.EncodeToString(key[:])+".json", bytes.NewReader(raw), 0o644, -1, -1)
}

func (r *Recorded) digest(name string, info Info) (string, bool) {
	if info.Size > maxRecordedFile {
		return "", false
	}
	f, err := r.Open(name)
	if err != nil {
		return "", false
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(f, maxRecordedFile+1))
	if err != nil || n > maxRecordedFile {
		return "", false
	}
	return hex.EncodeToString(h.Sum(nil)), true
}

// tree lists name and what is below it, for the records of a removal.
func (r *Recorded) tree(name string) []string {
	if !r.watched(name) {
		return nil
	}
	found := []string{name}
	for i := 0; i < len(found) && len(found) < maxRecordedTree; i++ {
		info, err := r.Lstat(found[i])
		if err != nil || !info.IsDir() {
			continue
		}
		names, err := r.ReadDir(found[i])
		if err != nil {
			continue
		}
		for _, child := range names {
			if len(found) == maxRecordedTree {
				break
			}
			found = append(found, found[i]+"/"+child)
		}
	}
	return found
}

// Mkdir implements FS.
func (r *Recorded) Mkdir(name string, perm fs.FileMode, uid, gid int) error {
	err := r.FS.Mkdir(name, perm, uid, gid)
	if err == nil {
		r.record(name)
	}
	return err
}

// WriteFile implements FS.
func (r *Recorded) WriteFile(name string, src io.Reader, perm fs.FileMode, uid, gid int) error {
	err := r.FS.WriteFile(name, src, perm, uid, gid)
	if err == nil {
		r.record(name)
	}
	return err
}

// Symlink implements FS.
func (r *Recorded) Symlink(target, name string, uid, gid int) error {
	err := r.FS.Symlink(target, name, uid, gid)
	if err == nil {
		r.record(name)
	}
	return err
}

// Chown implements FS.
func (r *Recorded) Chown(name string, want Info, uid, gid int) error {
	err := r.FS.Chown(name, want, uid, gid)
	if err == nil {
		r.record(name)
	}
	return err
}

// Chmod implements FS.
func (r *Recorded) Chmod(name string, want Info, perm fs.FileMode) error {
	err := r.FS.Chmod(name, want, perm)
	if err == nil {
		r.record(name)
	}
	return err
}

// Rename implements FS. A renamed directory is recorded as a directory; the
// files in it keep whatever records they had under their old names.
func (r *Recorded) Rename(from, to string) error {
	err := r.FS.Rename(from, to)
	if err == nil {
		r.record(from)
		r.record(to)
	}
	return err
}

// Remove implements FS.
func (r *Recorded) Remove(name string) error {
	err := r.FS.Remove(name)
	if err == nil {
		r.record(name)
	}
	return err
}

// RemoveAll implements FS.
func (r *Recorded) RemoveAll(name string) error {
	gone := r.tree(name)
	err := r.FS.RemoveAll(name)
	if err == nil {
		for _, path := range gone {
			r.record(path)
		}
	}
	return err
}

// realOS returns the real filesystem behind fsys, for the code that works
// on descriptors instead of names.
func realOS(fsys FS) (OS, bool) {
	if r, ok := fsys.(*Recorded); ok {
		fsys = r.FS
	}
	o, ok := fsys.(OS)
	return o, ok
}

// enablementDirs lists the directories of UnitDir in which systemd keeps
// the links of enabled units.
func enablementDirs(fsys FS) []string {
	names, err := fsys.ReadDir(UnitDir)
	if err != nil {
		return nil
	}
	var dirs []string
	for _, name := range names {
		if !strings.HasSuffix(name, ".wants") && !strings.HasSuffix(name, ".requires") {
			continue
		}
		if info, err := fsys.Lstat(UnitDir + "/" + name); err == nil && info.IsDir() {
			dirs = append(dirs, UnitDir+"/"+name)
		}
	}
	return dirs
}

// enablementLinks lists the links in dirs that enable one of units: links
// named after the unit that point at its own file in UnitDir, or for an
// instance at its template. Any other entry of that name is not a link
// systemd made for the unit and is left out.
func enablementLinks(fsys FS, dirs, units []string) []string {
	var links []string
	for _, dir := range dirs {
		for _, unit := range units {
			link := dir + "/" + unit
			info, err := fsys.Lstat(link)
			if err != nil || !info.IsLink() {
				continue
			}
			target, err := fsys.Readlink(link)
			if err != nil {
				continue
			}
			if !strings.HasPrefix(target, "/") {
				target = dir + "/" + target
			}
			file := unit
			if name, rest, ok := strings.Cut(unit, "@"); ok {
				if i := strings.LastIndex(rest, "."); i > 0 {
					file = name + "@" + rest[i:]
				}
			}
			target = path.Clean(target)
			if target != UnitDir+"/"+unit && target != UnitDir+"/"+file {
				continue
			}
			if at, err := fsys.Lstat(target); err != nil || !at.IsRegular() {
				continue
			}
			links = append(links, link)
		}
	}
	return links
}

// RecordEnablement runs change, a systemctl command that enables or
// disables units whose files are in UnitDir, and records the links it made
// or removed. systemd writes those links, not the caller, so without this
// the first enablement of a unit would be an unexplained change. Only links
// that point at the unit's own file count, and one that was there before
// and after is not recorded again. Without a recording fsys change just runs.
func RecordEnablement(fsys FS, units []string, change func() error) error {
	r, ok := fsys.(*Recorded)
	if !ok {
		return change()
	}
	dirsBefore := enablementDirs(r)
	before := enablementLinks(r, dirsBefore, units)
	err := change()
	dirsAfter := enablementDirs(r)
	after := enablementLinks(r, dirsAfter, units)
	for _, link := range before {
		if !slices.Contains(after, link) {
			r.record(link)
			if dir := path.Dir(link); !slices.Contains(dirsAfter, dir) {
				r.record(dir)
			}
		}
	}
	for _, link := range after {
		if !slices.Contains(before, link) {
			if dir := path.Dir(link); !slices.Contains(dirsBefore, dir) {
				r.record(dir)
			}
			r.record(link)
		}
	}
	return err
}
