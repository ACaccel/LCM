package app

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"runtime"
	"sync"

	"github.com/ACaccel/lcm/internal/api"
	"github.com/ACaccel/lcm/internal/enroll"
)

// selfExecutable is where Linux exposes the running executable.
const selfExecutable = "/proc/self/exe"

// selfBinary serves LCM's own executable to joining machines. The file is
// opened at start, so a binary replaced on disk (an upgrade) does not
// change what is served before the server restarts; it is hashed on first
// use rather than delaying startup.
type selfBinary struct {
	f    *os.File
	load func() (*api.AgentBinary, error)
}

// openSelfBinary opens path for platform; it returns nil without an error
// when the platform is not one join commands support.
func openSelfBinary(path, platform string) (*selfBinary, error) {
	if platform == "" {
		return nil, nil
	}
	f, err := os.Open(path) //nolint:gosec // the running executable or a test file, never request input
	if err != nil {
		return nil, fmt.Errorf("open own executable: %w", err)
	}
	b := &selfBinary{f: f}
	b.load = sync.OnceValues(func() (*api.AgentBinary, error) {
		info, err := f.Stat()
		if err != nil {
			return nil, err
		}
		h := sha256.New()
		if _, err := io.Copy(h, io.NewSectionReader(f, 0, info.Size())); err != nil {
			return nil, fmt.Errorf("hash own executable: %w", err)
		}
		return &api.AgentBinary{
			Platform: platform, SHA256: hex.EncodeToString(h.Sum(nil)),
			Size: info.Size(), ModTime: info.ModTime(), Content: f,
		}, nil
	})
	return b, nil
}

func (b *selfBinary) Close() error { return b.f.Close() }

// currentPlatform is the platform name of this build, "" when join
// commands do not support it.
func currentPlatform() string { return enroll.Platform(runtime.GOOS, runtime.GOARCH) }
