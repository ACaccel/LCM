// Package local observes the Linux machine it runs on.
package local

import (
	"context"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/execx"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/machine/observe"
	"github.com/ACaccel/lcm/internal/model"
)

// Observer observes the machine it runs on with the bounded native probes
// of package observe. It is read only: it runs no command that changes the
// machine.
type Observer struct {
	Runner execx.Runner
	Clock  clock.Clock
}

// Runner runs the probes' commands with configured systemctl and
// journalctl binaries.
type Runner struct {
	Runner                execx.Runner
	Systemctl, Journalctl string
}

// Run runs c, replacing a leading systemctl or journalctl.
func (r Runner) Run(ctx context.Context, c execx.Cmd) (execx.Result, error) {
	if len(c.Argv) > 0 {
		argv := append([]string(nil), c.Argv...)
		switch argv[0] {
		case "systemctl":
			argv[0] = r.Systemctl
		case "journalctl":
			argv[0] = r.Journalctl
		}
		c.Argv = argv
	}
	return r.Runner.Run(ctx, c)
}

func convertCoverage(c observe.Coverage) machine.Coverage {
	return machine.Coverage{State: string(c.State), Reason: string(c.Reason)}
}

// Observe takes one snapshot of the configured items.
func (o Observer) Observe(ctx context.Context, c model.MachineConfig) (machine.Snapshot, error) {
	p, err := observe.NewLinux(observe.Config{Filesystems: c.Filesystems, Interfaces: c.Interfaces, Units: c.Units, PSI: true, CommandTimeout: 2 * time.Second}, o.Runner, nil, o.Clock)
	if err != nil {
		return machine.Snapshot{}, err
	}
	ctx, cancel := clock.WithTimeoutCause(ctx, o.Clock, 15*time.Second, execx.ErrTimeout)
	defer cancel()
	r, err := p.Observe(ctx)
	s := machine.Snapshot{BootID: r.BootID.Value, DeviceHash: r.Identity.Value.Hash, OS: strings.TrimSpace(r.OS.Value.ID + " " + r.OS.Value.VersionID), Init: r.Init.Value.Name, UptimeSeconds: r.Uptime.Value.Seconds(), CPUCount: r.CPU.Value.Count, MemoryTotal: r.Memory.Value.TotalBytes, MemoryAvailable: r.Memory.Value.AvailableBytes, SwapTotal: r.Memory.Value.SwapTotalBytes, SwapFree: r.Memory.Value.SwapFreeBytes, Filesystems: []machine.Filesystem{}, Units: map[string]string{}, Interfaces: map[string]string{}, Pressure: map[string]float64{}, Coverage: map[string]machine.Coverage{}}
	s.CPUTotal = r.CPU.Value.User + r.CPU.Value.Nice + r.CPU.Value.System + r.CPU.Value.Idle + r.CPU.Value.IOWait + r.CPU.Value.IRQ + r.CPU.Value.SoftIRQ + r.CPU.Value.Steal
	s.CPUIdle = r.CPU.Value.Idle + r.CPU.Value.IOWait
	if r.Load.Coverage.State == observe.Available {
		s.Load = []float64{r.Load.Value.One, r.Load.Value.Five, r.Load.Value.Fifteen}
	}
	for key, cov := range map[string]observe.Coverage{"identity": r.Identity.Coverage, "boot": r.BootID.Coverage, "os": r.OS.Coverage, "init": r.Init.Coverage, "uptime": r.Uptime.Coverage, "cpu": r.CPU.Coverage, "load": r.Load.Coverage, "memory": r.Memory.Coverage} {
		s.Coverage[key] = convertCoverage(cov)
	}
	for _, fs := range r.Filesystems {
		s.Coverage["filesystem:"+fs.Path] = convertCoverage(fs.Coverage)
		if fs.Coverage.State == observe.Available {
			s.Filesystems = append(s.Filesystems, machine.Filesystem{Path: fs.Path, Total: fs.Value.TotalBytes, Available: fs.Value.AvailableBytes, Inodes: fs.Value.Inodes, FreeInodes: fs.Value.FreeInodes})
		}
	}
	for _, u := range r.Units {
		s.Coverage["unit:"+u.Name] = convertCoverage(u.Coverage)
		if u.Coverage.State == observe.Available {
			s.Units[u.Name] = u.Value.ActiveState
		} else {
			s.Units[u.Name] = "unknown"
		}
	}
	for _, i := range r.Interfaces {
		s.Coverage["interface:"+i.Name] = convertCoverage(i.Coverage)
		if i.Coverage.State == observe.Available {
			s.Interfaces[i.Name] = i.Value.OperState
		}
	}
	for _, p := range r.Pressure {
		s.Coverage["psi:"+p.Resource] = convertCoverage(p.Coverage)
		if p.Coverage.State == observe.Available && p.Value.Some != nil {
			s.Pressure[p.Resource] = p.Value.Some.Avg10
		}
	}
	return s, err
}

// ReadJournal reads the journal of the configured units after cursor.
func (o Observer) ReadJournal(ctx context.Context, c model.MachineConfig, cursor string, last time.Time) (machine.JournalBatch, error) {
	j, err := observe.NewJournal(observe.JournalConfig{Units: c.Units, CommandTimeout: 5 * time.Second}, o.Runner, o.Clock)
	if err != nil {
		return machine.JournalBatch{}, err
	}
	request := observe.JournalRequest{Cursor: cursor, Historical: last.UnixMilli() <= 0 || o.Clock.Now().Sub(last) > c.StaleAfter.D(), HistoricalBefore: last}
	b, err := j.Poll(ctx, request)
	out := machine.JournalBatch{Cursor: b.NextCursor, Coverage: convertCoverage(b.Coverage)}
	for _, ev := range b.Events {
		out.Events = append(out.Events, machine.Event{Key: ev.Cursor, Kind: "machine.journal.unit", Severity: string(ev.Severity), OccurredAt: ev.SourceTime, BootID: ev.BootID, Unit: ev.Unit, Historical: ev.Historical})
	}
	for _, gap := range b.Gaps {
		out.Events = append(out.Events, machine.Event{Key: "gap:" + cursor + ":" + string(gap.Reason), Kind: "machine.collector.gap", Severity: "warning", OccurredAt: gap.To, Historical: true, Reason: string(gap.Reason)})
	}
	if b.Coverage.Reason == observe.ReasonCursor {
		out.ResetCursor = true
	}
	return out, err
}
