// Package datalock holds the lock that makes one process the owner of a
// data directory: the server for as long as it runs, and a command that
// replaces the data while no server runs.
package datalock

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

// FileName is the lock file inside the data directory.
const FileName = "controller.lock"

// ErrHeld is returned when another process holds the lock.
var ErrHeld = errors.New("another controller is using this data directory")

// Acquire takes the exclusive lock of dir without waiting. The returned
// file keeps it until it is closed or the process ends. The lock file is
// retained, so an inode replacement cannot split ownership.
func Acquire(dir string) (*os.File, error) {
	fd, err := syscall.Open(filepath.Join(dir, FileName), syscall.O_CREAT|syscall.O_RDWR|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), FileName)
	if err = syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		return nil, ErrHeld
	}
	return f, nil
}
