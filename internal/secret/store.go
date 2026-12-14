package secret

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

// MaxValueSize bounds a value written through Store. It is well below what
// the Resolver reads: tokens, passwords and webhook URLs are short.
const MaxValueSize = 16 << 10

// Errors returned by Store.
var (
	// ErrInvalidValue refuses an empty, oversized or binary value; the error
	// never contains the value.
	ErrInvalidValue = errors.New("secret: invalid value")
	// ErrEnvironment refuses a change to a secret that only exists as an
	// environment variable of the server: the console cannot change it.
	ErrEnvironment = errors.New("secret: provided by the server environment")
	// ErrNotRegular refuses a change to a directory entry that the Resolver
	// itself would not read (a link, a directory); it is removed on the host.
	ErrNotRegular = errors.New("secret: not a regular file")
)

// Problem names why a secret file cannot be used.
type Problem string

// Problems of a secret file; the Resolver refuses each of them.
const (
	ProblemNone       Problem = ""
	ProblemNotRegular Problem = "notRegular"
	ProblemMode       Problem = "mode"
	ProblemEmpty      Problem = "empty"
	ProblemTooLarge   Problem = "tooLarge"
)

// File describes a secret file without its value.
type File struct {
	Name     string
	Modified time.Time
	// Problem is set when the Resolver would refuse the file.
	Problem Problem
}

// Store creates, replaces and deletes secret files, and lists them without
// reading a value. Reading values stays with Resolver.
type Store struct {
	dir    string
	getenv func(string) (string, bool)
	// mu serializes changes; readers see either the old file or the new one
	// because a change is a rename.
	mu sync.Mutex
}

// StoreOption customizes a Store.
type StoreOption func(*Store)

// WithStoreLookupEnv replaces os.LookupEnv, for tests.
func WithStoreLookupEnv(f func(string) (string, bool)) StoreOption {
	return func(s *Store) { s.getenv = f }
}

// NewStore returns a Store over the secrets directory dir.
func NewStore(dir string, opts ...StoreOption) *Store {
	s := &Store{dir: dir, getenv: os.LookupEnv}
	for _, o := range opts {
		o(s)
	}
	return s
}

// InEnv reports whether the server environment provides the secret.
func (s *Store) InEnv(name string) bool {
	v, ok := s.getenv(EnvName(name))
	return ok && v != ""
}

// Files lists the secret files, ordered by name. Entries whose name is not
// a valid secret name (dot-files, temporary files) are not secrets and are
// skipped. A missing directory has no files.
func (s *Store) Files() ([]File, error) {
	root, err := os.OpenRoot(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("secret: open directory: %w", err)
	}
	defer func() { _ = root.Close() }()
	d, err := root.Open(".")
	if err != nil {
		return nil, fmt.Errorf("secret: open directory: %w", err)
	}
	names, err := d.Readdirnames(-1)
	_ = d.Close()
	if err != nil {
		return nil, fmt.Errorf("secret: list directory: %w", err)
	}
	slices.Sort(names)
	var out []File
	for _, name := range names {
		if !ValidName(name) {
			continue
		}
		info, err := root.Lstat(name)
		if err != nil {
			continue
		}
		out = append(out, fileOf(name, info))
	}
	return out, nil
}

func fileOf(name string, info fs.FileInfo) File {
	f := File{Name: name, Modified: info.ModTime().UTC()}
	switch {
	case !info.Mode().IsRegular():
		f.Problem = ProblemNotRegular
	case info.Mode().Perm()&0o077 != 0:
		f.Problem = ProblemMode
	case info.Size() == 0:
		f.Problem = ProblemEmpty
	case info.Size() > maxSize:
		f.Problem = ProblemTooLarge
	}
	return f
}

// Put creates the secret or replaces its value, and reports whether it was
// created. The value is trimmed of surrounding white space (a pasted token
// often carries a newline). The file is written beside its destination and
// renamed over it, mode 0600, so a reader never sees a partial value.
func (s *Store) Put(name, value string) (created bool, err error) {
	if !ValidName(name) {
		return false, fmt.Errorf("%w %q", ErrInvalidName, name)
	}
	value = strings.TrimSpace(value)
	if value == "" || len(value) > MaxValueSize || strings.ContainsRune(value, 0) {
		return false, ErrInvalidValue
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	root, err := os.OpenRoot(s.dir)
	if err != nil {
		return false, fmt.Errorf("secret: open directory: %w", err)
	}
	defer func() { _ = root.Close() }()
	info, err := root.Lstat(name)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		if s.InEnv(name) {
			return false, ErrEnvironment
		}
		created = true
	case err != nil:
		return false, fmt.Errorf("secret: stat %q: %w", name, err)
	case !info.Mode().IsRegular():
		return false, fmt.Errorf("%w: %q", ErrNotRegular, name)
	}

	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return false, fmt.Errorf("secret: temporary name: %w", err)
	}
	tmp := ".tmp-" + hex.EncodeToString(suffix[:])
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return false, fmt.Errorf("secret: create temporary file: %w", err)
	}
	cleanup := func() { _ = root.Remove(tmp) }
	if _, err := f.WriteString(value + "\n"); err != nil {
		_ = f.Close()
		cleanup()
		return false, fmt.Errorf("secret: write %q: %w", name, err)
	}
	// The umask only removes bits, but the mode is part of the contract.
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		cleanup()
		return false, fmt.Errorf("secret: chmod %q: %w", name, err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		cleanup()
		return false, fmt.Errorf("secret: sync %q: %w", name, err)
	}
	if err := f.Close(); err != nil {
		cleanup()
		return false, fmt.Errorf("secret: close %q: %w", name, err)
	}
	if err := root.Rename(tmp, name); err != nil {
		cleanup()
		return false, fmt.Errorf("secret: replace %q: %w", name, err)
	}
	syncDir(s.dir)
	return created, nil
}

// Delete removes the secret file. A secret that exists only in the server
// environment is refused with ErrEnvironment; an unknown one is ErrNotFound.
func (s *Store) Delete(name string) error {
	if !ValidName(name) {
		return fmt.Errorf("%w %q", ErrInvalidName, name)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	root, err := os.OpenRoot(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return s.absent(name)
	}
	if err != nil {
		return fmt.Errorf("secret: open directory: %w", err)
	}
	defer func() { _ = root.Close() }()
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return s.absent(name)
	}
	if err != nil {
		return fmt.Errorf("secret: stat %q: %w", name, err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%w: %q", ErrNotRegular, name)
	}
	if err := root.Remove(name); err != nil {
		return fmt.Errorf("secret: delete %q: %w", name, err)
	}
	syncDir(s.dir)
	return nil
}

func (s *Store) absent(name string) error {
	if s.InEnv(name) {
		return ErrEnvironment
	}
	return fmt.Errorf("%w: %q", ErrNotFound, name)
}

// syncDir makes a rename or removal durable; failing to is not worth
// failing the change that already happened.
func syncDir(dir string) {
	d, err := os.Open(dir) //nolint:gosec // the secrets directory from configuration
	if err != nil {
		return
	}
	_ = d.Sync()
	_ = d.Close()
}
