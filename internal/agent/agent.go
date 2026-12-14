package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/machine"
)

// Delivery bounds.
const (
	// MaxBuffered reports wait while LCM is unreachable; the oldest is
	// dropped (and counted) beyond that.
	MaxBuffered = 120
	minBackoff  = 5 * time.Second
	maxBackoff  = 5 * time.Minute
	// minInterval guards against a configuration that would observe in a
	// tight loop.
	minInterval = 5 * time.Second
	maxCursor   = 4096
	maxEvents   = 1000
)

// State files in the state directory.
const (
	configFile = "config.json"
	cursorFile = "cursor.json"
	statusFile = "status.json"
)

// Agent observes the machine and delivers reports. Step does one round;
// Run repeats it on the clock.
type Agent struct {
	client   *Client
	observer machine.Observer
	clk      clock.Clock
	dir      string
	log      *slog.Logger
	info     enroll.AgentInfo

	current     *machine.AgentConfig
	buf         []pending
	lost        int64
	readCursor  string
	ackCursor   string
	ackAt       time.Time
	nextObserve time.Time
	nextAttempt time.Time
	backoff     time.Duration
	status      Status

	// relayMu guards relayState and relayError, which the relay's
	// goroutine sets.
	relayMu    sync.Mutex
	relayState string
	relayError string
}

type pending struct {
	report  machine.AgentReport
	journal bool
	cursor  string
}

// Status is what the agent last did, kept in the state directory for
// `lcm agent status` and `lcm host join`.
type Status struct {
	Machine         string    `json:"machine"`
	Server          string    `json:"server"`
	DocumentVersion int       `json:"documentVersion"`
	LastObservedAt  time.Time `json:"lastObservedAt,omitzero"`
	LastAttemptAt   time.Time `json:"lastAttemptAt,omitzero"`
	LastReportAt    time.Time `json:"lastReportAt,omitzero"`
	LastError       string    `json:"lastError,omitempty"`
	// Rejected is set while LCM refuses the credential (revoked).
	Rejected bool `json:"rejected"`
	Buffered int  `json:"buffered"`
	// Dropped counts the reports the buffer lost in total.
	Dropped int64 `json:"dropped"`
	// NextAttemptAt is when delivery is tried next while backing off.
	NextAttemptAt time.Time `json:"nextAttemptAt,omitzero"`
	// Relay is the state of the security collector's relay: RelayListening
	// or RelayUnavailable, empty without a relay. RelayError says why it
	// is unavailable; observation and reports go on regardless.
	Relay      string `json:"relay,omitempty"`
	RelayError string `json:"relayError,omitempty"`
}

// Relay states in Status.
const (
	RelayListening   = "listening"
	RelayUnavailable = "unavailable"
)

// Options configure an Agent.
type Options struct {
	Config     Config
	Credential string
	// StateDir keeps the configuration cache, the journal cursor and the
	// status; it must exist and be writable.
	StateDir string
	Observer machine.Observer
	Clock    clock.Clock
	HTTP     *http.Client
	Log      *slog.Logger
	Version  string
	Commit   string
	Platform string
}

// New builds an agent and loads its state.
func New(o Options) (*Agent, error) {
	if err := o.Config.Validate(); err != nil {
		return nil, err
	}
	if !enroll.ValidCredential(o.Credential) {
		return nil, errors.New("the credential file does not hold a machine credential")
	}
	if o.Observer == nil || o.Clock == nil || o.StateDir == "" {
		return nil, errors.New("agent: observer, clock and state directory are required")
	}
	client, err := NewClient(o.Config.Server, o.Credential, o.HTTP, o.Version)
	if err != nil {
		return nil, err
	}
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	a := &Agent{
		client: client, observer: o.Observer, clk: o.Clock, dir: o.StateDir, log: o.Log,
		info:   enroll.AgentInfo{Version: o.Version, Commit: o.Commit, Platform: o.Platform, Grants: o.Config.Grants},
		status: Status{Machine: o.Config.Machine, Server: o.Config.Server},
	}
	if a.info.Grants == nil {
		a.info.Grants = []string{}
	}
	if err := a.info.Validate(); err != nil {
		return nil, fmt.Errorf("agent build: %w", err)
	}
	var cached machine.AgentConfig
	if err := readJSON(filepath.Join(o.StateDir, configFile), &cached); err == nil && cached.DocumentVersion > 0 {
		a.current = &cached
		a.status.DocumentVersion = cached.DocumentVersion
	}
	var cur struct {
		Cursor string    `json:"cursor"`
		At     time.Time `json:"at"`
	}
	if err := readJSON(filepath.Join(o.StateDir, cursorFile), &cur); err == nil && len(cur.Cursor) <= maxCursor {
		a.ackCursor, a.readCursor, a.ackAt = cur.Cursor, cur.Cursor, cur.At
	}
	var st Status
	if err := readJSON(filepath.Join(o.StateDir, statusFile), &st); err == nil {
		a.status.Dropped = st.Dropped
		a.status.LastReportAt = st.LastReportAt
	}
	return a, nil
}

// Run repeats Step until ctx ends.
func (a *Agent) Run(ctx context.Context) error {
	for {
		wait := a.Step(ctx)
		fired := make(chan struct{})
		t := a.clk.AfterFunc(wait, func() { close(fired) })
		select {
		case <-ctx.Done():
			t.Stop()
			return nil
		case <-fired:
		}
	}
}

// Step observes when an observation is due, delivers buffered reports
// when delivery is due, saves the status and returns how long to wait
// before the next step.
func (a *Agent) Step(ctx context.Context) time.Duration {
	now := a.clk.Now()
	if a.current == nil && !now.Before(a.nextAttempt) {
		a.probe(ctx)
	}
	if a.current != nil && !a.clk.Now().Before(a.nextObserve) {
		a.observe(ctx)
		a.nextObserve = a.clk.Now().Add(a.interval())
	}
	if a.current != nil && len(a.buf) > 0 && !a.clk.Now().Before(a.nextAttempt) {
		a.deliver(ctx)
	}
	a.saveStatus()
	next := a.nextAttempt
	if a.current != nil && (len(a.buf) == 0 || a.nextObserve.Before(next)) {
		next = a.nextObserve
	}
	return max(next.Sub(a.clk.Now()), 0)
}

func (a *Agent) interval() time.Duration {
	return max(a.current.Config.Interval.D(), minInterval)
}

// observe takes one snapshot and journal batch into the buffer.
func (a *Agent) observe(ctx context.Context) {
	cfg := a.current.Config
	at := a.clk.Now().UTC()
	snap, err := a.observer.Observe(ctx, cfg)
	snap.ObservedAt, snap.ID, snap.CPUPercent = at, 0, nil
	if snap.Coverage == nil {
		snap.Coverage = map[string]machine.Coverage{}
	}
	if err != nil {
		snap.Coverage["probe"] = machine.Coverage{State: "unknown", Reason: "probe failed"}
		a.log.Warn("observation incomplete", "error", err)
	}
	p := pending{report: machine.AgentReport{DocumentVersion: a.current.DocumentVersion, Snapshot: snap, DeviceHash: snap.DeviceHash}}
	if cfg.Journal {
		batch, err := a.observer.ReadJournal(ctx, cfg, a.readCursor, a.ackAt)
		j := &machine.AgentJournal{Coverage: batch.Coverage, Events: []machine.AgentEvent{}}
		switch {
		case err != nil:
			j.Coverage = machine.Coverage{State: "unknown", Reason: "journal unavailable"}
		case len(batch.Events) > maxEvents || len(batch.Cursor) > maxCursor:
			j.Coverage = machine.Coverage{State: "unknown", Reason: "journal batch exceeds bounds"}
		default:
			for _, e := range batch.Events {
				j.Events = append(j.Events, machine.AgentEvent{Key: e.Key, Kind: e.Kind, Severity: e.Severity, OccurredAt: e.OccurredAt,
					BootID: e.BootID, Unit: e.Unit, Historical: e.Historical, Reason: e.Reason})
			}
			if batch.Cursor != "" || batch.ResetCursor {
				a.readCursor = batch.Cursor
				p.journal, p.cursor = true, batch.Cursor
			}
		}
		p.report.Journal = j
	}
	a.status.LastObservedAt = at
	if len(a.buf) >= MaxBuffered {
		a.buf = a.buf[1:]
		a.lost++
		a.status.Dropped++
	}
	a.buf = append(a.buf, p)
}

// send posts one report with the agent's current description.
func (a *Agent) send(ctx context.Context, p pending) (Response, error) {
	p.report.Lost = a.lost
	info := a.info
	info.Dropped = a.status.Dropped
	a.status.LastAttemptAt = a.clk.Now().UTC()
	resp, err := a.client.Report(ctx, ReportRequest{Agent: info, Report: p.report})
	if err != nil {
		return Response{}, fmt.Errorf("LCM unreachable: %w", err)
	}
	return resp, nil
}

// probe asks for the configuration with a report of version 0, which LCM
// answers with a version conflict that carries the current one.
func (a *Agent) probe(ctx context.Context) {
	resp, err := a.send(ctx, pending{})
	if err != nil {
		a.fail(err.Error(), false)
		return
	}
	if resp.Status == http.StatusConflict && resp.Code == "version_conflict" {
		if cfg, ok := configOf(resp); ok {
			a.adopt(cfg)
			a.succeeded()
			return
		}
	}
	a.refused(resp)
}

func configOf(resp Response) (machine.AgentConfig, bool) {
	var cfg machine.AgentConfig
	err := json.Unmarshal(resp.Details, &cfg)
	return cfg, err == nil && cfg.DocumentVersion >= 1
}

// deliver sends the buffered reports, oldest first, until one fails.
func (a *Agent) deliver(ctx context.Context) {
	for len(a.buf) > 0 {
		p := a.buf[0]
		resp, err := a.send(ctx, p)
		if err != nil {
			a.fail(err.Error(), false)
			return
		}
		switch {
		case resp.Status == http.StatusOK:
			var cfg machine.AgentConfig
			if err := json.Unmarshal(resp.Body, &cfg); err == nil && cfg.DocumentVersion >= 1 {
				a.adopt(cfg)
			}
			a.accepted(p)
		case resp.Status == http.StatusConflict && resp.Code == "version_conflict":
			cfg, ok := configOf(resp)
			if !ok {
				a.fail("LCM sent no configuration with a version conflict", false)
				return
			}
			// Every buffered report was taken with the old document.
			a.adopt(cfg)
			a.dropAll()
		case resp.Status == http.StatusConflict && resp.Code == "conflict",
			resp.Status == http.StatusBadRequest, resp.Status == http.StatusRequestEntityTooLarge, resp.Status == http.StatusUnprocessableEntity:
			// LCM will never take this report: it is not newer than the
			// stored one, or invalid. Drop it and go on with the rest.
			a.log.Warn("report dropped", "status", resp.Status, "error", resp.Message, "details", printable(string(resp.Details), 500))
			a.dropped(p)
		default:
			a.refused(resp)
			return
		}
	}
	a.succeeded()
}

// refused backs off after an answer that is not about one report: a
// refused credential (revoked), a retired or unknown machine, or a server
// error.
func (a *Agent) refused(resp Response) {
	switch resp.Status {
	case http.StatusUnauthorized, http.StatusForbidden:
		a.fail(resp.Error(), true)
	case http.StatusNotFound, http.StatusConflict:
		a.fail(resp.Error(), false)
		a.backoff, a.nextAttempt = maxBackoff, a.clk.Now().Add(maxBackoff)
	default:
		a.fail(resp.Error(), false)
	}
}

// adopt takes a configuration from LCM and caches it.
func (a *Agent) adopt(cfg machine.AgentConfig) {
	if a.current != nil && a.current.DocumentVersion == cfg.DocumentVersion {
		return
	}
	a.current = &cfg
	a.status.DocumentVersion = cfg.DocumentVersion
	if err := writeJSON(filepath.Join(a.dir, configFile), cfg); err != nil {
		a.log.Warn("cannot cache the configuration", "error", err)
	}
	// Observe with the new configuration at once.
	a.nextObserve = a.clk.Now()
	a.log.Info("configuration adopted", "documentVersion", cfg.DocumentVersion)
}

// accepted removes the first buffered report and moves the journal
// cursor to it.
func (a *Agent) accepted(p pending) {
	if len(a.buf) > 0 {
		a.buf = a.buf[1:]
	}
	a.lost = 0
	a.status.LastReportAt = a.clk.Now().UTC()
	a.status.Rejected = false
	if p.journal {
		a.ackCursor, a.ackAt = p.cursor, p.report.Snapshot.ObservedAt
		if err := writeJSON(filepath.Join(a.dir, cursorFile), map[string]any{"cursor": a.ackCursor, "at": a.ackAt}); err != nil {
			a.log.Warn("cannot save the journal cursor", "error", err)
		}
	}
}

// dropped removes the first buffered report without storing it. Its
// journal events are read again from the last accepted cursor; LCM
// ignores the ones it already has.
func (a *Agent) dropped(p pending) {
	if len(a.buf) > 0 {
		a.buf = a.buf[1:]
	}
	if p.journal {
		a.readCursor = a.ackCursor
	}
}

func (a *Agent) dropAll() {
	for _, p := range a.buf {
		if p.journal {
			a.readCursor = a.ackCursor
		}
	}
	a.buf = nil
}

func (a *Agent) succeeded() {
	a.backoff, a.nextAttempt = 0, time.Time{}
	a.status.LastError, a.status.Rejected = "", false
}

// fail backs off: doubling from 5 s to 5 min, or the maximum at once when
// LCM refuses the credential.
func (a *Agent) fail(msg string, rejected bool) {
	switch {
	case rejected:
		a.backoff = maxBackoff
	case a.backoff == 0:
		a.backoff = minBackoff
	default:
		a.backoff = min(a.backoff*2, maxBackoff)
	}
	a.nextAttempt = a.clk.Now().Add(a.backoff)
	if msg != a.status.LastError {
		a.log.Warn("delivery failed", "error", msg, "retryIn", a.backoff)
	}
	a.status.LastError, a.status.Rejected = printable(msg, 300), rejected
}

// SetRelay records the relay's state for the status: listening, or
// unavailable for the reason err.
func (a *Agent) SetRelay(err error) {
	a.relayMu.Lock()
	defer a.relayMu.Unlock()
	a.relayState, a.relayError = RelayListening, ""
	if err != nil {
		a.relayState, a.relayError = RelayUnavailable, printable(err.Error(), 300)
	}
}

func (a *Agent) saveStatus() {
	a.relayMu.Lock()
	a.status.Relay, a.status.RelayError = a.relayState, a.relayError
	a.relayMu.Unlock()
	a.status.Buffered = len(a.buf)
	a.status.NextAttemptAt = time.Time{}
	if a.backoff > 0 {
		a.status.NextAttemptAt = a.nextAttempt.UTC()
	}
	if err := writeJSON(filepath.Join(a.dir, statusFile), a.status); err != nil {
		a.log.Warn("cannot save the status", "error", err)
	}
}

// ReadStatus reads the status an agent saved in dir.
func ReadStatus(dir string) (Status, error) {
	var st Status
	err := readJSON(filepath.Join(dir, statusFile), &st)
	return st, err
}

// SaveConfigCache stores the configuration a join returned, so the agent
// starts observing without asking first.
func SaveConfigCache(dir string, cfg machine.AgentConfig) error {
	return writeJSON(filepath.Join(dir, configFile), cfg)
}

func readJSON(path string, v any) error {
	raw, err := os.ReadFile(path) //nolint:gosec // a file of the agent's own state directory
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, v)
}

// writeJSON replaces path atomically with mode 0600.
func writeJSON(path string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err := tmp.Write(append(raw, '\n')); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
