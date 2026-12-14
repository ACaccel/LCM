package machine

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/resource"
)

// Remote machines (adapter agent) are observed by their own agent, which
// pushes reports; LCM never reaches into them. Their reports go through the
// same commit as local samples, so storage, minute points, thresholds,
// health, events and the identity binding are shared. Every control of a
// remote machine is refused: maintenance is a local write gate, and power
// and rebind need a sample LCM takes itself.

var (
	// ErrStale refuses a report that is not newer than the latest stored
	// observation, such as a retry of a report that was already stored.
	ErrStale = resource.TypeError("machine: the report is not newer than the latest observation", resource.ErrConflict)
	// errRemote is the refusal of a control of a remote machine.
	errRemote = fmt.Errorf("%w: %s", ErrUnsupported, resource.RemoteObservationOnly)
)

// Report bounds. A report comes from another machine and is untrusted.
const (
	// MaxReportBytes caps an encoded report.
	MaxReportBytes = 512 << 10
	// reportFuture is the clock skew a report may have; later reports are
	// refused, earlier ones are stored at the server's time at most.
	reportFuture = 5 * time.Minute
	// reportHistory is how old a buffered report may be.
	reportHistory    = 24 * time.Hour
	maxJournalEvents = 1000
	maxCoverage      = 160
	// MaxSnapshotBytes caps an encoded snapshot of a pushed report. A
	// snapshot of the selected items is a few kilobytes, so this only stops
	// a machine from storing padding in every sample.
	MaxSnapshotBytes = 16 << 10
)

// Remote reports whether the machine reports through an agent.
func (r Record) Remote() bool {
	return r.Document != nil && r.Document.Spec.Adapter == model.AdapterAgent
}

// AgentReport is one observation an agent sends. The snapshot's ID and
// CPU percentage are computed by the server and ignored.
type AgentReport struct {
	// DocumentVersion is the version of the configuration the agent
	// observed with.
	DocumentVersion int      `json:"documentVersion"`
	Snapshot        Snapshot `json:"snapshot"`
	// DeviceHash is the SHA-256 of the machine-id, never the machine-id.
	DeviceHash string        `json:"deviceHash"`
	Journal    *AgentJournal `json:"journal,omitempty"`
	// Lost counts the reports the agent dropped from its buffer since the
	// last report it delivered.
	Lost int64 `json:"lost"`
}

// AgentJournal is the journal part of a report; the cursor stays with the
// agent, which advances it only after LCM stored the report.
type AgentJournal struct {
	Coverage Coverage     `json:"coverage"`
	Events   []AgentEvent `json:"events"`
}

// AgentEvent is a journal event as an agent sends it. Key deduplicates
// retried reports, so unlike a stored Event it is part of the wire format.
type AgentEvent struct {
	Key        string    `json:"key"`
	Kind       string    `json:"kind"`
	Severity   string    `json:"severity"`
	OccurredAt time.Time `json:"occurredAt"`
	BootID     string    `json:"bootId,omitempty"`
	Unit       string    `json:"unit,omitempty"`
	Historical bool      `json:"historical"`
	Reason     string    `json:"reason,omitempty"`
}

// AgentConfig is the part of a machine document an agent needs.
type AgentConfig struct {
	DocumentVersion int                 `json:"documentVersion"`
	Config          model.MachineConfig `json:"config"`
}

// AgentConfigOf returns the configuration a remote machine's agent observes
// with.
func (m *Manager) AgentConfigOf(ctx context.Context, id string) (AgentConfig, error) {
	r, err := m.Get(ctx, "@"+id)
	if err != nil {
		return AgentConfig{}, err
	}
	if !r.Remote() {
		return AgentConfig{}, fmt.Errorf("%w: %s is not a remote machine", ErrNotFound, r.Name)
	}
	return AgentConfig{DocumentVersion: r.Version, Config: *r.Config}, nil
}

var (
	bootIDRe     = regexp.MustCompile(`^[0-9a-f-]{1,64}$`)
	deviceHashRe = regexp.MustCompile(`^[0-9a-f]{64}$`)
	wordRe       = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	eventKeyRe   = regexp.MustCompile(`^[!-~]+$`)
)

var coverageStates = []string{"available", "partial", "unavailable", "unknown", "error", "disabled", "unsupported"}

func printableText(s string, n int) bool {
	return utf8.RuneCountInString(s) <= n && !strings.ContainsFunc(s, func(r rune) bool { return !unicode.IsPrint(r) })
}

func finite(vs ...float64) bool {
	for _, v := range vs {
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 1e15 {
			return false
		}
	}
	return true
}

// coverageSources are the sources of a snapshot that do not depend on the
// configuration; the others are one per selected item.
var coverageSources = []string{"identity", "boot", "os", "init", "uptime", "cpu", "load", "memory", "probe"}

// knownCoverage reports whether key names a source an agent observes with
// this configuration: a fixed source, a pressure resource or a selected
// filesystem, interface or unit.
func knownCoverage(key string, cfg model.MachineConfig) bool {
	if slices.Contains(coverageSources, key) {
		return true
	}
	kind, item, ok := strings.Cut(key, ":")
	switch {
	case !ok:
		return false
	case kind == "psi":
		return slices.Contains([]string{"cpu", "memory", "io"}, item)
	case kind == "filesystem":
		return slices.Contains(cfg.Filesystems, item)
	case kind == "interface":
		return slices.Contains(cfg.Interfaces, item)
	case kind == "unit":
		return slices.Contains(cfg.Units, item)
	}
	return false
}

func validCoverage(c Coverage) bool {
	return slices.Contains(coverageStates, c.State) && printableText(c.Reason, 100)
}

// validate checks a report against the machine's configuration: only the
// selected filesystems, interfaces and units, bounded text and numbers.
func (rep AgentReport) validate(cfg model.MachineConfig) model.Issues {
	var is model.Issues
	bad := func(p, format string, args ...any) {
		is = append(is, model.Issue{Path: p, Message: fmt.Sprintf(format, args...)})
	}
	s := rep.Snapshot
	if s.BootID != "" && !bootIDRe.MatchString(s.BootID) {
		bad("snapshot.bootId", "must be a boot ID")
	}
	if rep.DeviceHash != "" && !deviceHashRe.MatchString(rep.DeviceHash) {
		bad("deviceHash", "must be a SHA-256 in lowercase hexadecimal")
	}
	if !printableText(s.OS, 128) || !printableText(s.Init, 32) {
		bad("snapshot.os", "os and init are short printable text")
	}
	if !finite(s.UptimeSeconds) || s.CPUCount < 0 || s.CPUCount > 65536 {
		bad("snapshot.cpuCount", "uptime and CPU count must be in range")
	}
	if len(s.Load) != 0 && (len(s.Load) != 3 || !finite(s.Load...)) {
		bad("snapshot.load", "three finite load averages or none")
	}
	if s.MemoryAvailable > s.MemoryTotal || s.SwapFree > s.SwapTotal || s.CPUIdle > s.CPUTotal {
		bad("snapshot.memoryAvailable", "available and idle amounts cannot exceed their totals")
	}
	if len(s.Filesystems) > len(cfg.Filesystems) {
		bad("snapshot.filesystems", "more filesystems than the configuration selects")
	}
	for i, fs := range s.Filesystems {
		if !slices.Contains(cfg.Filesystems, fs.Path) || fs.Available > fs.Total || fs.FreeInodes > fs.Inodes ||
			slices.IndexFunc(s.Filesystems[:i], func(o Filesystem) bool { return o.Path == fs.Path }) >= 0 {
			bad(fmt.Sprintf("snapshot.filesystems[%d]", i), "an unselected or repeated filesystem, or inconsistent capacity")
		}
	}
	for name, state := range s.Interfaces {
		if !slices.Contains(cfg.Interfaces, name) || !wordRe.MatchString(state) {
			bad("snapshot.interfaces."+printablePrefix(name), "an unselected interface or an invalid state")
		}
	}
	for name, state := range s.Units {
		if !slices.Contains(cfg.Units, name) || !wordRe.MatchString(state) {
			bad("snapshot.units."+printablePrefix(name), "an unselected unit or an invalid state")
		}
	}
	for name, v := range s.Pressure {
		if !slices.Contains([]string{"cpu", "memory", "io"}, name) || !finite(v) || v > 100 {
			bad("snapshot.pressure."+printablePrefix(name), "cpu, memory or io between 0 and 100")
		}
	}
	if len(s.Coverage) > maxCoverage {
		bad("snapshot.coverage", "at most %d sources", maxCoverage)
	}
	for key, c := range s.Coverage {
		if !knownCoverage(key, cfg) || !validCoverage(c) {
			bad("snapshot.coverage."+printablePrefix(key), "an invalid source or coverage")
		}
	}
	if rep.Lost < 0 || rep.Lost > 1e9 {
		bad("lost", "must be between 0 and 10^9")
	}
	if j := rep.Journal; j != nil {
		if !cfg.Journal {
			bad("journal", "journal collection is not configured")
		}
		if !validCoverage(j.Coverage) {
			bad("journal.coverage", "an invalid coverage")
		}
		if len(j.Events) > maxJournalEvents {
			bad("journal.events", "at most %d events", maxJournalEvents)
		}
		for i, e := range j.Events {
			p := fmt.Sprintf("journal.events[%d]", i)
			switch {
			case e.Kind != "machine.journal.unit" && e.Kind != "machine.collector.gap":
				bad(p+".kind", "machine.journal.unit or machine.collector.gap")
			case len(e.Key) > 4096 || !eventKeyRe.MatchString(e.Key) || e.OccurredAt.IsZero():
				bad(p+".key", "a key and an occurrence time are required")
			case e.Unit != "" && !slices.Contains(cfg.Units, e.Unit):
				bad(p+".unit", "not a selected unit")
			case e.BootID != "" && !bootIDRe.MatchString(e.BootID):
				bad(p+".bootId", "must be a boot ID")
			case !slices.Contains([]string{"info", "notice", "warning", "error", "critical", "debug"}, e.Severity):
				bad(p+".severity", "an unknown severity")
			case !printableText(e.Reason, 100):
				bad(p+".reason", "short printable text")
			}
		}
	}
	return is
}

// printablePrefix keeps an untrusted key short and printable for an
// issue path.
func printablePrefix(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x21 || r > 0x7e {
			return '?'
		}
		return r
	}, s)
	if len(s) > 64 {
		s = s[:64]
	}
	return s
}

// Report stores one report of the remote machine with the immutable ID id.
// The machine always comes from the caller's credential, never from the
// report. A report taken with an older document version is ErrConflict; one
// that is not newer than the latest stored observation is ErrStale. It
// returns the configuration the agent should observe with next.
func (m *Manager) Report(ctx context.Context, id string, rep AgentReport) (AgentConfig, error) {
	r, err := m.Get(ctx, "@"+id)
	if err != nil {
		return AgentConfig{}, err
	}
	if !r.Remote() {
		return AgentConfig{}, fmt.Errorf("%w: %s is not a remote machine", ErrNotFound, r.Name)
	}
	current := AgentConfig{DocumentVersion: r.Version, Config: *r.Config}
	if r.Phase != resource.PhaseManaged {
		return current, precondition("machine is retired")
	}
	if err := m.pushed.admit(r.ID, reportGap(r.Config.Interval.D()), m.clk.Now()); err != nil {
		return current, err
	}
	if rep.DocumentVersion != r.Version {
		return current, ErrConflict
	}
	if is := rep.validate(*r.Config); len(is) > 0 {
		return current, is
	}
	now := m.clk.Now().UTC()
	at := rep.Snapshot.ObservedAt.UTC()
	switch {
	case at.IsZero() || at.After(now.Add(reportFuture)) || at.Before(now.Add(-reportHistory)):
		return current, model.Issues{{Path: "snapshot.observedAt", Message: "outside one day of history and five minutes of clock skew; check the machine's clock"}}
	case at.After(now):
		at = now
	}
	snap := rep.Snapshot
	snap.ID, snap.CPUPercent, snap.ObservedAt, snap.DeviceHash = 0, nil, at, rep.DeviceHash
	if snap.Coverage == nil {
		snap.Coverage = map[string]Coverage{}
	}
	if body, err := encode(snap); err != nil || len(body) > MaxSnapshotBytes {
		return current, model.Issues{{Path: "snapshot", Message: fmt.Sprintf("a snapshot encodes to at most %d bytes", MaxSnapshotBytes)}}
	}
	batch := JournalBatch{Coverage: Coverage{State: "disabled", Reason: "not configured"}}
	if j := rep.Journal; j != nil {
		batch.Coverage = j.Coverage
		for _, e := range j.Events {
			batch.Events = append(batch.Events, Event{Key: e.Key, Kind: e.Kind, Severity: e.Severity, OccurredAt: e.OccurredAt.UTC(), BootID: e.BootID, Unit: e.Unit, Historical: e.Historical, Reason: e.Reason})
		}
	}
	if rep.Lost > 0 {
		batch.Events = append(batch.Events, Event{Key: fmt.Sprintf("agent-buffer:%d", at.UnixMilli()), Kind: "machine.collector.gap", Severity: "warning",
			OccurredAt: at, Historical: true, Reason: resource.ReasonAgentBuffer})
	}
	events, err := m.commit(ctx, r, snap, batch, nil, &pushedReport{minGap: reportGap(r.Config.Interval.D())})
	if err != nil {
		return current, err
	}
	m.publish(events)
	latest, err := m.Get(ctx, "@"+r.ID)
	if err != nil {
		return current, err
	}
	m.feedNative(latest)
	return current, nil
}
