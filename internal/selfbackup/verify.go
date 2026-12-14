package selfbackup

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"slices"
	"strings"

	"github.com/ACaccel/lcm/internal/secret"
)

// maxManifestSize bounds the manifest read from a directory that may have
// been put together by hand.
const maxManifestSize = 1 << 20

// validFileName reports whether name may appear in a manifest: the database,
// a secret file with a valid name or a file of the agent CA.
func validFileName(name string) bool {
	if name == dbName {
		return true
	}
	dir, file, ok := strings.Cut(name, "/")
	switch {
	case !ok:
		return false
	case dir == caName:
		return slices.Contains(caFiles, file)
	}
	return dir == secretsName && secret.ValidName(file)
}

// verified is a backup whose files match its manifest.
type verified struct {
	manifest manifest
	// manifestSHA256 is the checksum of manifest.json itself, the value the
	// backup's record keeps.
	manifestSHA256 string
	size           int64
}

// verifyBackup reads manifest.json of dir and checks every listed file
// against its size and SHA-256. The directory is read through a root, so a
// link in it never leads out.
func verifyBackup(dir string) (verified, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return verified{}, err
	}
	defer func() { _ = root.Close() }()
	f, err := root.Open(manifestName)
	if err != nil {
		return verified{}, fmt.Errorf("read the manifest: %w", err)
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxManifestSize+1))
	_ = f.Close()
	if err != nil {
		return verified{}, fmt.Errorf("read the manifest: %w", err)
	}
	if len(raw) > maxManifestSize {
		return verified{}, errors.New("the manifest is too large")
	}
	var v verified
	if err := json.Unmarshal(raw, &v.manifest); err != nil {
		return verified{}, fmt.Errorf("decode the manifest: %w", err)
	}
	sum := sha256.Sum256(raw)
	v.manifestSHA256 = hex.EncodeToString(sum[:])
	if v.manifest.Version != 1 {
		return verified{}, fmt.Errorf("manifest version %d is not supported", v.manifest.Version)
	}
	seen := map[string]bool{}
	for _, mf := range v.manifest.Files {
		if !validFileName(mf.Name) || path.Clean(mf.Name) != mf.Name || seen[mf.Name] {
			return verified{}, fmt.Errorf("the manifest lists an invalid or repeated file %q", mf.Name)
		}
		seen[mf.Name] = true
		if err := checkFile(root, mf); err != nil {
			return verified{}, err
		}
		v.size += mf.Size
	}
	if !seen[dbName] {
		return verified{}, fmt.Errorf("the manifest does not list %s", dbName)
	}
	return v, nil
}

// checkFile compares one file of root with its manifest entry.
func checkFile(root *os.Root, mf manifestFile) error {
	f, err := root.Open(mf.Name)
	if err != nil {
		return fmt.Errorf("%s: %w", mf.Name, err)
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return fmt.Errorf("%s: %w", mf.Name, err)
	}
	if n != mf.Size || hex.EncodeToString(h.Sum(nil)) != mf.SHA256 {
		return fmt.Errorf("%s does not match the manifest (size or SHA-256 differs)", mf.Name)
	}
	return nil
}

// syncDir flushes directory entries (renames) to disk. It is best effort:
// a filesystem that cannot sync a directory has nothing more to offer.
func syncDir(dir string) {
	d, err := os.Open(dir) //nolint:gosec // callers pass directories derived from configuration
	if err != nil {
		return
	}
	_ = d.Sync()
	_ = d.Close()
}
