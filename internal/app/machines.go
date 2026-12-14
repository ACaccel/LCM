package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/ACaccel/lcm/internal/execx"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/machine/power"
)

type machinePower struct {
	enabled bool
	client  power.Client
	runner  execx.Runner
	pending string
}

func (p machinePower) Preflight(ctx context.Context) error {
	if !p.enabled {
		return errors.New("machine power is disabled")
	}
	if _, err := os.Stat(p.pending); err == nil {
		return errors.New("self-update verification is pending")
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	info, err := os.Lstat(power.WrapperPath)
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != 0 || !info.Mode().IsRegular() || info.Mode().Perm()&0o022 != 0 || info.Mode().Perm()&0o111 == 0 {
		return errors.New("power wrapper is not trusted")
	}
	res, err := p.runner.Run(ctx, execx.Cmd{Argv: []string{"/usr/bin/systemctl", "--system", "is-enabled", "lcm.service"}, Timeout: 5 * time.Second, MaxOutput: 1024})
	if err != nil || res.Truncated || strings.TrimSpace(res.Output) != "enabled" {
		return errors.New("controller autostart is not verified")
	}
	return nil
}

func controllerUpdatePending(context.Context) error {
	_, err := os.Lstat("/run/lcm-self-install.pending")
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return errors.New("controller update verification is pending")
}

func helperBinding(r machine.PowerRequest) power.Binding {
	b := power.Binding{ControllerID: r.ControllerID, OperationID: r.OperationID, Action: power.Action(r.Action), BootID: r.BootID, IssuedAt: r.IssuedAt.UnixMilli(), ExpiresAt: r.ValidUntil.UnixMilli()}
	b.RequestHash = power.Hash(b)
	return b
}

func (p machinePower) call(ctx context.Context, method power.Method, r machine.PowerRequest) (machine.Receipt, error) {
	res, err := p.client.Call(ctx, power.Request{Version: power.Version, Method: method, Binding: helperBinding(r)})
	if err != nil {
		if method == power.Query && res.Code == "receipt-missing" {
			return machine.Receipt{}, machine.ErrReceiptMissing
		}
		return machine.Receipt{}, err
	}
	if res.Receipt == nil {
		return machine.Receipt{}, errors.New("helper receipt missing")
	}
	receipt := res.Receipt
	state := string(receipt.State)
	if receipt.State == power.Accepted && !receipt.OSRequested {
		state = "prepared"
	}
	return machine.Receipt{State: state, AcceptedAt: time.UnixMilli(receipt.UpdatedAt).UTC(), BootID: receipt.Binding.BootID}, nil
}
func (p machinePower) Prepare(ctx context.Context, r machine.PowerRequest) (machine.Receipt, error) {
	if err := p.Preflight(ctx); err != nil {
		return machine.Receipt{}, err
	}
	return p.call(ctx, power.Prepare, r)
}
func (p machinePower) Submit(ctx context.Context, r machine.PowerRequest) (machine.Receipt, error) {
	if err := p.Preflight(ctx); err != nil {
		return machine.Receipt{}, err
	}
	return p.call(ctx, power.Submit, r)
}
func (p machinePower) Query(ctx context.Context, r machine.PowerRequest) (machine.Receipt, error) {
	return p.call(ctx, power.Query, r)
}

// lockController refuses a second serve process using the same state directory.
// The lock file is retained so an inode replacement cannot split ownership.
func lockController(dir string) (*os.File, error) {
	fd, err := syscall.Open(filepath.Join(dir, "controller.lock"), syscall.O_CREAT|syscall.O_RDWR|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), "controller.lock")
	if err = syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		return nil, errors.New("another controller is using this data directory")
	}
	return f, nil
}
