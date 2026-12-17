// Package security integrates persisted Machine and Service observations with
// bounded security incidents and durable multi-channel notification delivery.
// It has no lifecycle or privileged execution capability.
package security

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/store"
)

const (
	// MaxBodyBytes caps sanitized collector envelopes, not raw log uploads.
	MaxBodyBytes        = 16 << 10
	DefaultRetention    = 30 * 24 * time.Hour
	DefaultDeliveryTTL  = 7 * 24 * time.Hour
	DefaultFreshness    = 10 * time.Minute
	DefaultCooldown     = 15 * time.Minute
	DefaultMaxEvents    = 10000
	DefaultMaxIncidents = 2000
	DefaultMaxPending   = 1000
)

var (
	ErrDisabled = errors.New("security: ingestion is disabled")
	ErrConflict = errors.New("security: eventId already has a different payload")
	ErrCapacity = errors.New("security: active condition capacity reached")
	// ErrOtherMachine refuses input that names another machine than the
	// one its credential belongs to.
	ErrOtherMachine = errors.New("security: the input names another machine than its credential")
	safeID          = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$`)
)

var serviceName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)

// Event is the sanitized collector contract. EventId must remain stable across
// retries. A fingerprint names a condition; a later firing after recovery opens
// a new incident. Historical events never modify live incident state.
type Event struct {
	EventID     string    `json:"eventId"`
	MachineID   string    `json:"machineId"`
	Service     string    `json:"service,omitempty"`
	Source      string    `json:"source"`
	Fingerprint string    `json:"fingerprint"`
	Status      string    `json:"status"`
	Severity    string    `json:"severity"`
	Summary     string    `json:"summary"`
	ObservedAt  time.Time `json:"observedAt"`
	Historical  bool      `json:"historical"`
}

// Receipt is safe to retry without opening duplicate incidents.
type Receipt struct {
	Accepted   bool   `json:"accepted"`
	Duplicate  bool   `json:"duplicate"`
	IncidentID string `json:"incidentId"`
	Historical bool   `json:"historical"`
}

// Incident is a persisted episode and its latest delivery state.
type Incident struct {
	Seq         int64     `json:"seq"`
	ID          string    `json:"id"`
	MachineID   string    `json:"machineId"`
	Service     string    `json:"service"`
	Source      string    `json:"source"`
	Fingerprint string    `json:"fingerprint"`
	State       string    `json:"state"`
	Severity    string    `json:"severity"`
	Summary     string    `json:"summary"`
	OpenedAt    time.Time `json:"openedAt"`
	ObservedAt  time.Time `json:"observedAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
	Occurrences int       `json:"occurrences"`
	Revision    int       `json:"revision"`
	Delivery    string    `json:"delivery"`
	LastError   string    `json:"lastError"`
	// Tier decides notification under the "important" preset.
	Tier Tier `json:"tier"`
	// EndedAt is set when a one-shot condition stayed quiet for a day;
	// State is then "ended".
	EndedAt *time.Time `json:"endedAt"`
	// NotifiedLevel is the level of the last delivered notification, empty
	// before the first; NotifiedThread counts the rises in level since
	// then. Thread reads both.
	NotifiedLevel  Level `json:"-"`
	NotifiedThread int   `json:"-"`
}

// Config supplies bounded storage, observation identity and collaborators.
// Zero durations and capacities select documented defaults.
type Config struct {
	DB        *store.DB
	Audit     *audit.Log
	Clock     clock.Clock
	Enabled   bool
	MachineID string
	// Channels are the notification destinations; every due item goes to all
	// of them. Empty means notifications are not configured.
	Channels     []Channel
	Retention    time.Duration
	DeliveryTTL  time.Duration
	Freshness    time.Duration
	Cooldown     time.Duration
	MaxEvents    int
	MaxIncidents int
	MaxPending   int
	// MaxTraffic is the row capacity of the traffic store.
	MaxTraffic int
}

// Manager serializes polling and delivery, with all durable state in SQLite.
type Manager struct {
	cfg     Config
	tickMu  sync.Mutex
	routine routineAudit
}

func New(cfg Config) (*Manager, error) {
	if cfg.DB == nil || cfg.Audit == nil {
		return nil, errors.New("security: DB and Audit are required")
	}
	if cfg.Clock == nil {
		cfg.Clock = clock.Real()
	}
	if err := validateChannels(cfg.Channels); err != nil {
		return nil, err
	}
	if cfg.Retention == 0 {
		cfg.Retention = DefaultRetention
	}
	if cfg.DeliveryTTL == 0 {
		cfg.DeliveryTTL = DefaultDeliveryTTL
	}
	if cfg.Freshness == 0 {
		cfg.Freshness = DefaultFreshness
	}
	if cfg.Cooldown == 0 {
		cfg.Cooldown = DefaultCooldown
	}
	if cfg.MaxEvents == 0 {
		cfg.MaxEvents = DefaultMaxEvents
	}
	if cfg.MaxIncidents == 0 {
		cfg.MaxIncidents = DefaultMaxIncidents
	}
	if cfg.MaxPending == 0 {
		cfg.MaxPending = DefaultMaxPending
	}
	if cfg.MaxTraffic == 0 {
		cfg.MaxTraffic = MaxTrafficRows
	}
	if cfg.Retention <= 0 || cfg.DeliveryTTL <= 0 || cfg.Freshness <= 0 || cfg.Cooldown <= 0 || cfg.MaxEvents < 1 || cfg.MaxIncidents < 1 || cfg.MaxPending < 1 || cfg.MaxTraffic < 1 {
		return nil, errors.New("security: durations and capacities must be positive")
	}
	m := &Manager{cfg: cfg}
	if err := m.classifyStored(context.Background()); err != nil {
		return nil, err
	}
	if !cfg.Enabled || len(cfg.Channels) == 0 {
		ctx := auth.WithActor(context.Background(), auth.Actor{Kind: auth.KindSystem, ID: "security", Name: "security"})
		if err := m.cancelDisabledDelivery(ctx); err != nil {
			return nil, err
		}
	}
	return m, nil
}

func (m *Manager) validate(e Event, native bool) error {
	var issues model.Issues
	issue := func(p, msg string) { issues = append(issues, model.Issue{Path: p, Message: msg}) }
	if !safeID.MatchString(e.EventID) {
		issue("eventId", "use 1 to 100 safe identifier characters")
	}
	if !safeID.MatchString(e.Fingerprint) {
		issue("fingerprint", "use 1 to 100 safe identifier characters")
	}
	if e.MachineID == "" || len(e.MachineID) > 100 {
		issue("machineId", "an immutable registered Machine id is required")
	}
	if e.Status != "firing" && e.Status != "resolved" {
		issue("status", "must be firing or resolved")
	}
	if e.Severity != "info" && e.Severity != "warning" && e.Severity != "critical" {
		issue("severity", "must be info, warning or critical")
	}
	if e.Source != "nginx" && e.Source != "auditd" && e.Source != "aide" && e.Source != "collector" && (!native || (e.Source != "machine" && e.Source != "service")) {
		issue("source", "unsupported security source")
	}
	if strings.TrimSpace(e.Summary) == "" || utf8.RuneCountInString(e.Summary) > 500 || strings.ContainsFunc(e.Summary, unicode.IsControl) {
		issue("summary", "use 1 to 500 printable characters without raw logs or secrets")
	}
	now := m.cfg.Clock.Now()
	if e.ObservedAt.IsZero() || e.ObservedAt.After(now.Add(5*time.Minute)) || e.ObservedAt.Before(now.Add(-m.cfg.Retention)) {
		issue("observedAt", "outside the retention or future clock-skew window")
	}
	if e.Service != "" && (len(e.Service) > 63 || !serviceName.MatchString(e.Service)) {
		issue("service", "invalid Service name")
	}
	return issues.Err()
}

// Ingest accepts an event of the local collector, which reports for the
// configured machine only. It never grants lifecycle privileges.
func (m *Manager) Ingest(ctx context.Context, e Event) (Receipt, error) {
	return m.IngestFor(ctx, m.cfg.MachineID, e)
}

// IngestFor accepts a collector event for the machine with the immutable ID
// machineID, which comes from the caller's credential. An event without a
// machine is that machine's; one that names another is refused, so a
// machine can only report for itself.
func (m *Manager) IngestFor(ctx context.Context, machineID string, e Event) (Receipt, error) {
	if !m.cfg.Enabled {
		return Receipt{}, ErrDisabled
	}
	if e.MachineID == "" {
		e.MachineID = machineID
	}
	if err := m.bound(ctx, "security.ingest", e.EventID, machineID, e.MachineID); err != nil {
		return Receipt{}, err
	}
	return m.ingest(ctx, e, false)
}

// bound refuses, and audits as denied, input for another machine.
func (m *Manager) bound(ctx context.Context, action, target, credential, named string) error {
	if credential != "" && named == credential {
		return nil
	}
	if err := m.auditRoutine(ctx, credential, action, target, audit.OutcomeDenied, map[string]any{"machineId": credential, "namedMachineId": named}); err != nil {
		return err
	}
	return ErrOtherMachine
}

func (m *Manager) ingest(ctx context.Context, e Event, native bool) (Receipt, error) {
	if !m.cfg.Enabled {
		return Receipt{}, ErrDisabled
	}
	e.ObservedAt = e.ObservedAt.UTC()
	if err := m.validate(e, native); err != nil {
		return Receipt{}, err
	}
	raw, err := json.Marshal(e)
	if err != nil {
		return Receipt{}, err
	}
	digest := sha256.Sum256(raw)
	hash := hex.EncodeToString(digest[:])
	now := m.cfg.Clock.Now()
	historical := e.Historical || now.Sub(e.ObservedAt) > m.cfg.Freshness
	receipt := Receipt{Accepted: true, Historical: historical}
	// The audit stores identity only; collector summaries may contain sensitive
	// operational details and belong solely to the restricted incident API.
	err = m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		var existing string
		err := tx.QueryRowContext(ctx, `SELECT digest,incident_id,historical FROM security_events WHERE machine_id=? AND event_id=?`, e.MachineID, e.EventID).Scan(&existing, &receipt.IncidentID, &receipt.Historical)
		if err == nil {
			if existing != hash {
				return ErrConflict
			}
			receipt.Duplicate = true
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		var count int
		if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM resources WHERE id=? AND type='machine' AND phase='managed'`, e.MachineID).Scan(&count); err != nil {
			return err
		}
		if count != 1 {
			return model.Issues{{Path: "machineId", Message: "registered managed Machine id is required"}}
		}
		if e.Service != "" {
			if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM resources WHERE name=? AND type='service' AND phase!='unmanaged'`, e.Service).Scan(&count); err != nil {
				return err
			}
			if count != 1 {
				return model.Issues{{Path: "service", Message: "Service does not exist"}}
			}
		}
		key := conditionKey(e)
		var at int64
		var active, state string
		err = tx.QueryRowContext(ctx, `SELECT observed_at,incident_id,state FROM security_conditions WHERE key=?`, key).Scan(&at, &active, &state)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if e.ObservedAt.UnixMilli() < at {
			historical = true
			receipt.Historical = true
		}
		if !historical {
			if errors.Is(err, sql.ErrNoRows) {
				if err = m.conditionRoom(ctx, tx, e.MachineID); err != nil {
					return err
				}
			}
			if state != "firing" {
				active = ""
			}
			if active != "" && e.Status == "firing" && auditedChange(e.Source, e.Fingerprint) {
				settings, err := m.settings(ctx, tx)
				if err != nil {
					return err
				}
				over, err := burstOver(ctx, tx, active, at, e.ObservedAt, now, settings.ChangeBurstSeconds)
				if err != nil {
					return err
				}
				if over {
					if _, err = tx.ExecContext(ctx, `UPDATE security_incidents SET state='resolved',ended_at=?,revision=revision+1,updated_at=? WHERE id=?`, now.UnixMilli(), now.UnixMilli(), active); err != nil {
						return err
					}
					active = ""
				}
			}
			if e.Status == "firing" && active == "" {
				if err = m.incidentRoom(ctx, tx, e.MachineID); err != nil {
					return err
				}
				active = newID()
				_, err = tx.ExecContext(ctx, `INSERT INTO security_incidents(id,condition_key,machine_id,service,source,fingerprint,state,severity,summary,opened_at,observed_at,updated_at,occurrences,revision,tier) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,1,?)`, active, key, e.MachineID, e.Service, e.Source, e.Fingerprint, e.Status, e.Severity, e.Summary, e.ObservedAt.UnixMilli(), e.ObservedAt.UnixMilli(), now.UnixMilli(), string(Classify(e.Source, e.Fingerprint, e.Severity)))
				if err != nil {
					return err
				}
				if err = m.enqueue(ctx, tx, active, 1, now); err != nil {
					return err
				}
			} else if active != "" {
				var rev int
				var last int64
				var sev, summary string
				if err = tx.QueryRowContext(ctx, `SELECT revision,last_queued_at,severity,summary FROM security_incidents WHERE id=?`, active).Scan(&rev, &last, &sev, &summary); err != nil {
					return err
				}
				rev++
				_, err = tx.ExecContext(ctx, `UPDATE security_incidents SET state=?,severity=?,summary=?,observed_at=?,updated_at=?,occurrences=occurrences+1,revision=? WHERE id=?`, e.Status, e.Severity, e.Summary, e.ObservedAt.UnixMilli(), now.UnixMilli(), rev, active)
				if err != nil {
					return err
				}
				var pending int
				if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM security_outbox WHERE incident_id=?`, active).Scan(&pending); err != nil {
					return err
				}
				settings, err := m.settings(ctx, tx)
				if err != nil {
					return err
				}
				// Under the "important" preset an ongoing condition does not
				// notify again after the cooldown: only a recovery, a rise in
				// severity or in notification level, or an update to a still
				// queued message does. The level can rise while the severity
				// stays, as when an unexplained change follows a package
				// update in the same files.
				level := func(severity, summary string) int {
					return levelRank[Describe(Incident{Source: e.Source, Fingerprint: e.Fingerprint, Service: e.Service, State: "firing", Severity: severity, Summary: summary}).Level]
				}
				raised := severityRank(e.Severity) > severityRank(sev) || level(e.Severity, e.Summary) > level(sev, summary)
				cooled := settings.Preset == PresetAll && now.Sub(time.UnixMilli(last)) >= time.Duration(settings.CooldownSeconds)*time.Second
				if e.Status == "resolved" || raised || pending > 0 || cooled {
					if err = m.enqueue(ctx, tx, active, rev, now); err != nil {
						return err
					}
				}
			}
			receipt.IncidentID = active
			_, err = tx.ExecContext(ctx, `INSERT INTO security_conditions(key,machine_id,observed_at,state,incident_id,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET observed_at=excluded.observed_at,state=excluded.state,incident_id=excluded.incident_id,updated_at=excluded.updated_at`, key, e.MachineID, e.ObservedAt.UnixMilli(), e.Status, active, now.UnixMilli())
			if err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO security_events(machine_id,event_id,digest,received_at,observed_at,historical,incident_id,body) VALUES(?,?,?,?,?,?,?,?)`, e.MachineID, e.EventID, hash, now.UnixMilli(), e.ObservedAt.UnixMilli(), receipt.Historical, receipt.IncidentID, string(raw))
		if err != nil {
			return err
		}
		return m.trimRing(ctx, tx, "security_events", "seq", e.MachineID, m.cfg.MaxEvents)
	})
	// A retried event changes nothing and is not audited: a collector
	// resends until it is told the event was stored.
	if err == nil && receipt.Duplicate {
		return receipt, nil
	}
	outcome := audit.OutcomeOK
	if err != nil {
		outcome = audit.OutcomeError
	}
	if auditErr := m.auditRoutine(ctx, e.MachineID, "security.ingest", e.EventID, outcome, map[string]any{"source": e.Source, "machineId": e.MachineID, "duplicate": receipt.Duplicate, "historical": receipt.Historical}); auditErr != nil {
		return receipt, auditErr
	}
	return receipt, err
}

// burstOver reports whether a new audited change belongs to a later burst
// than the open incident id, whose last report was at last (Unix
// milliseconds): the files were quiet for burst seconds, or the incident was
// acknowledged, which closes what the operator looked at. An ongoing incident
// never notifies again, so without this split one reviewed change would
// hide every later one in the same files for as long as changes keep
// coming. A silenced incident is never split: the silence would not follow.
func burstOver(ctx context.Context, tx *sql.Tx, id string, last int64, observed, now time.Time, burst int) (bool, error) {
	var acknowledged bool
	var silence int64
	err := tx.QueryRowContext(ctx, `SELECT acknowledged,COALESCE(silence_until,0) FROM security_handling WHERE incident_id=?`, id).Scan(&acknowledged, &silence)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	if silence > now.UnixMilli() {
		return false, nil
	}
	return acknowledged || observed.UnixMilli()-last >= int64(burst)*1000, nil
}

func conditionKey(e Event) string {
	d := sha256.Sum256([]byte(e.MachineID + "\x00" + e.Service + "\x00" + e.Source + "\x00" + e.Fingerprint))
	return hex.EncodeToString(d[:])
}
func newID() string {
	var b [16]byte
	_, err := rand.Read(b[:])
	if err != nil {
		panic("security: random identity unavailable")
	}
	return "sec-" + hex.EncodeToString(b[:])
}
func severityRank(s string) int {
	switch s {
	case "critical":
		return 3
	case "warning":
		return 2
	default:
		return 1
	}
}

func increment(ctx context.Context, tx *sql.Tx, key string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO security_progress(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1`, key)
	return err
}

func (m *Manager) enqueue(ctx context.Context, tx *sql.Tx, id string, rev int, now time.Time) error {
	state, until, err := m.queuePolicy(ctx, tx, id)
	if err != nil {
		return err
	}
	if state != "pending" {
		if _, err = tx.ExecContext(ctx, `DELETE FROM security_outbox WHERE incident_id=?`, id); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE security_incidents SET delivery=?,last_error='' WHERE id=?`, state, id)
		return err
	}
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM security_outbox WHERE incident_id=?`, id).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		full, err := m.outboxFull(ctx, tx, id)
		if err != nil {
			return err
		}
		if full {
			if err := increment(ctx, tx, "overflow"); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, `UPDATE security_incidents SET delivery='overflow',last_error='notification queue capacity exceeded' WHERE id=?`, id)
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO security_outbox(incident_id,revision,created_at,next_at) VALUES(?,?,?,?) ON CONFLICT(incident_id) DO UPDATE SET revision=excluded.revision,next_at=MAX(security_outbox.next_at,excluded.next_at)`, id, rev, now.UnixMilli(), max(now.UnixMilli(), until))
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE security_incidents SET delivery='pending',last_queued_at=?,last_error='' WHERE id=?`, now.UnixMilli(), id)
	return err
}

// Checkpoint reads private progress markers used by the durable observation poller.
func (m *Manager) Checkpoint(ctx context.Context, key string) (string, error) {
	var value string
	err := m.cfg.DB.Reader().QueryRowContext(ctx, `SELECT value FROM security_progress WHERE key=?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return value, err
}

func (m *Manager) checkpoint(ctx context.Context, key, value string) error {
	return m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO security_progress(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
		return err
	})
}

func invalidConfig(field string) error { return fmt.Errorf("security: invalid %s", field) }

// cancelDisabledDelivery makes disabling notifications an explicit durable
// cancellation. Re-enabling never replays a queue from an older destination.
func (m *Manager) cancelDisabledDelivery(ctx context.Context) error {
	var pending int
	if err := m.cfg.DB.Reader().QueryRowContext(ctx, `SELECT COUNT(*) FROM security_outbox`).Scan(&pending); err != nil {
		return err
	}
	if pending == 0 {
		return nil
	}
	err := m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		return cancelQueue(ctx, tx, m.cfg.Clock.Now())
	})
	if err != nil {
		return err
	}
	return m.cfg.Audit.Record(ctx, "security.delivery.disable", "", audit.OutcomeOK, map[string]any{"cancelled": pending})
}
