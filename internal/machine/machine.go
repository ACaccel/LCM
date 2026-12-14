// Package machine implements the machine resource type: the local physical
// controller host, observed and controlled independently of services. Its
// identity, documents and phase live in the resource store; this package
// owns observations, maintenance and power operations.
package machine

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/maintenance"
	"github.com/ACaccel/lcm/internal/message"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/monitor"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/resource/operation"
	"github.com/ACaccel/lcm/internal/store"
)

// Domain errors wrap the shared resource errors, which the API maps; an
// unsupported capability is a failed precondition.
var (
	ErrNotFound     = resource.TypeError("machine: not found", resource.ErrNotFound)
	ErrConflict     = resource.TypeError("machine: version conflict", resource.ErrConflict)
	ErrPrecondition = resource.TypeError("machine: precondition failed", resource.ErrPrecondition)
	ErrUnsupported  = resource.TypeError("machine: capability unsupported or not configured", resource.ErrPrecondition)
	ErrForbidden    = resource.TypeError("machine: only a direct administrator request is allowed", resource.ErrForbidden)
)

// Coverage reports source availability separately from machine health.
type Coverage struct {
	State  string `json:"state"`
	Reason string `json:"reason,omitempty"`
}

// Actor is the public representation of an authenticated principal.
type Actor = resource.Actor

func actorInfo(a auth.Actor) Actor { return resource.ActorOf(a) }

// Filesystem is one explicitly selected filesystem, with available capacity.
type Filesystem struct {
	Path       string `json:"path"`
	Total      uint64 `json:"total"`
	Available  uint64 `json:"available"`
	Inodes     uint64 `json:"inodes"`
	FreeInodes uint64 `json:"freeInodes"`
}

// Snapshot contains bounded normalized measurements. DeviceHash is never an API field.
type Snapshot struct {
	ID              int64               `json:"id"`
	ObservedAt      time.Time           `json:"observedAt"`
	DeviceHash      string              `json:"-"`
	BootID          string              `json:"bootId"`
	OS              string              `json:"os"`
	Init            string              `json:"init"`
	UptimeSeconds   float64             `json:"uptimeSeconds"`
	CPUTotal        uint64              `json:"cpuTotal"`
	CPUIdle         uint64              `json:"cpuIdle"`
	CPUCount        int                 `json:"cpuCount"`
	CPUPercent      *float64            `json:"cpuPercent"`
	Load            []float64           `json:"load,omitempty"`
	MemoryTotal     uint64              `json:"memoryTotal"`
	MemoryAvailable uint64              `json:"memoryAvailable"`
	SwapTotal       uint64              `json:"swapTotal"`
	SwapFree        uint64              `json:"swapFree"`
	Filesystems     []Filesystem        `json:"filesystems"`
	Interfaces      map[string]string   `json:"interfaces,omitempty"`
	Units           map[string]string   `json:"units,omitempty"`
	Pressure        map[string]float64  `json:"pressure,omitempty"`
	Coverage        map[string]Coverage `json:"coverage"`
}

// Event is persisted before being announced to best-effort subscribers.
type Event = resource.Event

// JournalBatch leaves checkpoint ownership to the transactional machine store.
type JournalBatch struct {
	Events      []Event
	Cursor      string
	Coverage    Coverage
	ResetCursor bool
}

// Observer provides read-only snapshots and bounded journal batches.
type Observer interface {
	Observe(context.Context, model.MachineConfig) (Snapshot, error)
	ReadJournal(context.Context, model.MachineConfig, string, time.Time) (JournalBatch, error)
}

// Status is the current observed state; Fresh is computed at read time.
type Status struct {
	Snapshot *Snapshot `json:"snapshot"`
	Health   string    `json:"health"`
	Reasons  []string  `json:"reasons"`
	Identity string    `json:"identity"`
	Journal  Coverage  `json:"journal"`
	Fresh    bool      `json:"fresh"`
}

// StatusView is the status as clients read it: the stored status with a
// translatable message for each health reason.
type StatusView struct {
	Status
	ReasonMessages []message.Message `json:"reasonMessages"`
}

func newStatusView(s Status) StatusView {
	return StatusView{Status: s, ReasonMessages: resource.ReasonMessages(s.Reasons)}
}

type transition struct {
	Count  int  `json:"count"`
	Active bool `json:"active"`
}
type storedStatus struct {
	Status
	Baseline        map[string]transition `json:"baseline"`
	DocumentVersion int                   `json:"documentVersion"`
	// OnlineSince is the observation time that started the current run of
	// fresh successful samples; zero when the last sample failed.
	OnlineSince time.Time `json:"onlineSince,omitzero"`
}

// Record is a machine resource with its current status.
type Record struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Version   int             `json:"version"`
	Phase     string          `json:"phase"`
	CreatedAt time.Time       `json:"createdAt"`
	UpdatedAt time.Time       `json:"updatedAt"`
	Document  *model.Resource `json:"document"`
	// Config is the machine config of Document.
	Config *model.MachineConfig `json:"-"`
	Status Status               `json:"status"`
	// onlineSince mirrors storedStatus.OnlineSince for Type.Status.
	onlineSince time.Time
}

// NativeHealth receives the machine's native health for the monitor, which
// combines it with the resource's checks; *monitor.Monitor implements it.
type NativeHealth interface {
	SetNative(resource, typ string, labels map[string]string, h monitor.Health, reasons []string)
	// Forget drops the resource's native input, checks and health without
	// a signal, when the resource leaves observation.
	Forget(resource string)
}

// Config supplies dependencies; platform permissions belong to deployment config.
type Config struct {
	MaintenancePreflight func(context.Context) error
	DB                   *store.DB
	// Resources holds machine identities, documents and phases.
	Resources *resource.Store
	// Native, when set, receives every native health evaluation.
	Native   NativeHealth
	Audit    *audit.Log
	Clock    clock.Clock
	Gate     *maintenance.Gate
	Observer Observer
	Power    PowerBackend
	Log      *slog.Logger
	OnEvent  func(Event)
	// Unmanaged, when set, runs inside the transaction that stops managing
	// a machine; the app revokes the machine's agent credential there.
	Unmanaged func(ctx context.Context, tx *sql.Tx, id string) error
}

// Manager owns machine state, but starts no goroutines until Run is called.
type Manager struct {
	maintenancePreflight func(context.Context) error
	db                   *store.DB
	audit                *audit.Log
	clk                  clock.Clock
	gate                 *maintenance.Gate
	observer             Observer
	power                PowerBackend
	log                  *slog.Logger
	onEvent              func(Event)
	resources            *resource.Store
	native               NativeHealth
	unmanaged            func(context.Context, *sql.Tx, string) error
	ops                  *operation.Store[Status, PowerRequest, Receipt]
	pollMu               sync.Mutex
	controlMu            sync.Mutex
	pushed               pushLimits

	// staged holds control events written by hooks inside a resource store
	// transaction; they are published once found committed.
	stagedMu sync.Mutex
	staged   []stagedEvent
}

type stagedEvent struct {
	event    Event
	stagedAt time.Time
}

// New returns a Manager.
func New(c Config) (*Manager, error) {
	if c.DB == nil || c.Audit == nil || c.Gate == nil || c.Resources == nil {
		return nil, errors.New("machine: DB, Audit, Gate and Resources are required")
	}
	if c.Clock == nil {
		c.Clock = clock.Real()
	}
	if c.Log == nil {
		c.Log = slog.New(slog.DiscardHandler)
	}
	m := &Manager{db: c.DB, audit: c.Audit, clk: c.Clock, gate: c.Gate, observer: c.Observer, power: c.Power, log: c.Log, onEvent: c.OnEvent, resources: c.Resources, native: c.Native, maintenancePreflight: c.MaintenancePreflight, unmanaged: c.Unmanaged}
	var err error
	m.ops, err = operation.New[Status, PowerRequest, Receipt](operation.Config{
		DB: c.DB, Audit: c.Audit, Clock: c.Clock, Type: model.ResourceMachine, Severity: severity, Publish: m.publish,
		Errors: operation.Errors{NotFound: ErrNotFound, Conflict: ErrConflict, Precondition: precondition},
	})
	if err != nil {
		return nil, err
	}
	return m, nil
}

func newID() string { return store.NewID() }

func actor(ctx context.Context) (auth.Actor, error) {
	a, ok := auth.ActorFrom(ctx)
	if !ok || !a.Kind.Valid() || a.ID == "" {
		return auth.Actor{}, audit.ErrNoActor
	}
	return a, nil
}

func (m *Manager) publish(events []Event) {
	if m.onEvent != nil {
		for _, e := range events {
			m.onEvent(e)
		}
	}
}

func (m *Manager) record(ctx context.Context, action, name string, details map[string]any) error {
	if err := m.audit.Record(ctx, "machine."+action, name, audit.OutcomeOK, details); err != nil {
		return err
	}
	id, _ := details["resourceId"].(string)
	if id == "" {
		r, err := m.Get(ctx, name)
		if err != nil {
			return err
		}
		id = r.ID
	}
	e := Event{ResourceID: id, Source: "control", Key: newID(), Kind: "machine." + action, Severity: "info", OccurredAt: m.clk.Now().UTC(), IngestedAt: m.clk.Now().UTC()}
	if id, ok := details["operationId"].(string); ok {
		e.OperationID = id
	}
	err := m.db.Write(ctx, func(tx *sql.Tx) error { return insertEvent(ctx, tx, &e) })
	if err == nil {
		m.publish([]Event{e})
	}
	return err
}

// recordTx is record within the transaction of the change, so that the
// change, its audit entry and its event commit together. The caller
// publishes the returned event after the commit.
func (m *Manager) recordTx(ctx context.Context, tx *sql.Tx, action, name, id string, details map[string]any) (Event, error) {
	if err := m.audit.RecordTx(ctx, tx, "machine."+action, name, audit.OutcomeOK, details); err != nil {
		return Event{}, err
	}
	now := m.clk.Now().UTC()
	e := Event{ResourceID: id, Source: "control", Key: newID(), Kind: "machine." + action, Severity: "info", OccurredAt: now, IngestedAt: now}
	if op, ok := details["operationId"].(string); ok {
		e.OperationID = op
	}
	return e, insertEvent(ctx, tx, &e)
}

func precondition(reason string) error { return fmt.Errorf("%w: %s", ErrPrecondition, reason) }

func encode(v any) (string, error) { b, err := json.Marshal(v); return string(b), err }

func insertEvent(ctx context.Context, tx *sql.Tx, e *Event) error {
	return resource.InsertEvent(ctx, tx, e)
}

func trimEvents(ctx context.Context, tx *sql.Tx, id string) error {
	return resource.TrimEvents(ctx, tx, id)
}
