// Package secretadmin manages the secret files of the secrets directory for
// the console: it lists names with where they are used, and creates,
// replaces and deletes them. Values are write-only: no function here returns
// one, and no log line, audit entry or error contains one. Secrets that
// server configuration names (security notification channels, the outbound
// heartbeat, the GitHub webhook key) are host-managed and refused here, so
// the console cannot redirect security alerts.
package secretadmin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/connection"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/store"
)

// Errors returned by Manager.
var (
	// ErrProtected refuses a change to a secret that server configuration
	// names.
	ErrProtected = errors.New("secretadmin: managed by the host configuration")
	// ErrInUse refuses deleting a secret that documents still name, unless
	// forced.
	ErrInUse = errors.New("secretadmin: still referenced")
)

// ProtectedError carries the settings that name a protected secret.
type ProtectedError struct {
	Name     string
	Settings []string
}

func (e *ProtectedError) Error() string {
	return fmt.Sprintf("secretadmin: %q is managed by the host configuration", e.Name)
}

// Is makes errors.Is(err, ErrProtected) true.
func (e *ProtectedError) Is(target error) bool { return target == ErrProtected }

// InUseError carries what still names a secret.
type InUseError struct {
	Name string
	Refs []Reference
}

func (e *InUseError) Error() string {
	return fmt.Sprintf("secretadmin: %q is still referenced by %d document(s)", e.Name, len(e.Refs))
}

// Is makes errors.Is(err, ErrInUse) true.
func (e *InUseError) Is(target error) bool { return target == ErrInUse }

// Reference kinds.
const (
	KindPolicy     = "policy"
	KindModule     = "module"
	KindConnection = "connection"
	KindResource   = "resource"
)

// Reference says what names a secret.
type Reference struct {
	Kind string
	Name string
}

// Entry states.
const (
	// StateSet: the secret has a usable value.
	StateSet = "set"
	// StateMissing: documents name it but nothing provides it.
	StateMissing = "missing"
	// StateUnusable: a file exists that LCM would refuse to read.
	StateUnusable = "unusable"
)

// Entry sources.
const (
	SourceFile        = "file"
	SourceEnvironment = "environment"
	SourceNone        = "none"
)

// Entry describes one secret by name; it never holds a value.
type Entry struct {
	Name   string
	State  string
	Source string
	// Problem is set for StateUnusable (a secret.Problem value).
	Problem  string
	Modified *time.Time
	UsedBy   []Reference
	// Protected marks a secret that server settings name; ProtectedBy lists
	// the settings.
	Protected   bool
	ProtectedBy []string
}

// Config connects a Manager.
type Config struct {
	Store *secret.Store
	DB    *store.DB
	Audit *audit.Log
	// Connections and Resources add the connections naming a secret and the
	// resources using those connections; either may be nil.
	Connections *connection.Set
	Resources   *resource.Store
	// Protected maps each host-managed secret name to the settings naming it.
	Protected map[string][]string
}

// Manager implements the secret operations of the console.
type Manager struct {
	cfg Config
}

// New returns a Manager.
func New(cfg Config) (*Manager, error) {
	if cfg.Store == nil || cfg.DB == nil || cfg.Audit == nil {
		return nil, errors.New("secretadmin: Store, DB and Audit are required")
	}
	return &Manager{cfg: cfg}, nil
}

// List returns every secret LCM knows by name: the files of the secrets
// directory, the host-managed names, and names that documents mention but
// nothing provides. The result is ordered by name.
func (m *Manager) List(ctx context.Context) ([]Entry, error) {
	files, err := m.cfg.Store.Files()
	if err != nil {
		return nil, err
	}
	refs, err := m.references(ctx)
	if err != nil {
		return nil, err
	}
	byName := map[string]*Entry{}
	for _, f := range files {
		e := &Entry{Name: f.Name, State: StateSet, Source: SourceFile}
		mod := f.Modified
		e.Modified = &mod
		if f.Problem != secret.ProblemNone {
			e.State, e.Problem = StateUnusable, string(f.Problem)
		}
		byName[f.Name] = e
	}
	names := map[string]bool{}
	for n := range refs {
		names[n] = true
	}
	for n := range m.cfg.Protected {
		names[n] = true
	}
	for n := range names {
		e := byName[n]
		if e == nil {
			e = &Entry{Name: n, State: StateMissing, Source: SourceNone}
			if m.cfg.Store.InEnv(n) {
				e.State, e.Source = StateSet, SourceEnvironment
			}
			byName[n] = e
		}
		e.UsedBy = refs[n]
		if settings, ok := m.cfg.Protected[n]; ok {
			e.Protected, e.ProtectedBy = true, slices.Clone(settings)
		}
	}
	out := make([]Entry, 0, len(byName))
	for _, e := range byName {
		if e.UsedBy == nil {
			e.UsedBy = []Reference{}
		}
		out = append(out, *e)
	}
	slices.SortFunc(out, func(a, b Entry) int {
		switch {
		case a.Name < b.Name:
			return -1
		case a.Name > b.Name:
			return 1
		}
		return 0
	})
	return out, nil
}

// Get returns one entry; ErrNotFound-wrapping error when LCM knows no such
// name.
func (m *Manager) Get(ctx context.Context, name string) (Entry, error) {
	if !secret.ValidName(name) {
		return Entry{}, fmt.Errorf("%w %q", secret.ErrInvalidName, name)
	}
	all, err := m.List(ctx)
	if err != nil {
		return Entry{}, err
	}
	for _, e := range all {
		if e.Name == name {
			return e, nil
		}
	}
	return Entry{}, fmt.Errorf("%w: %q", secret.ErrNotFound, name)
}

// Put creates or replaces the secret and audits secret.create or
// secret.replace with the name only. It reports whether the secret was
// created.
func (m *Manager) Put(ctx context.Context, name, value string) (created bool, err error) {
	if !secret.ValidName(name) {
		return false, fmt.Errorf("%w %q", secret.ErrInvalidName, name)
	}
	if err := m.checkProtected(ctx, name, "secret.put"); err != nil {
		return false, err
	}
	created, err = m.cfg.Store.Put(name, value)
	if err != nil {
		return false, err
	}
	action := "secret.replace"
	if created {
		action = "secret.create"
	}
	if err := m.cfg.Audit.Record(ctx, action, "secret:"+name, audit.OutcomeOK, nil); err != nil {
		return created, fmt.Errorf("secretadmin: audit %s: %w", action, err)
	}
	return created, nil
}

// Delete removes the secret and audits secret.delete with the name only.
// While documents still name it, the deletion is refused with *InUseError
// unless force is set; a forced deletion records that and the operator's
// reason, which is text the operator wrote about why, never the value.
func (m *Manager) Delete(ctx context.Context, name string, force bool, reason string) error {
	if !secret.ValidName(name) {
		return fmt.Errorf("%w %q", secret.ErrInvalidName, name)
	}
	if err := m.checkProtected(ctx, name, "secret.delete"); err != nil {
		return err
	}
	refs, err := m.references(ctx)
	if err != nil {
		return err
	}
	used := refs[name]
	if len(used) > 0 && !force {
		return &InUseError{Name: name, Refs: used}
	}
	if err := m.cfg.Store.Delete(name); err != nil {
		return err
	}
	details := map[string]any{}
	if force {
		details["force"] = true
		details["references"] = len(used)
		if reason != "" {
			details["reason"] = reason
		}
	}
	if err := m.cfg.Audit.Record(ctx, "secret.delete", "secret:"+name, audit.OutcomeOK, details); err != nil {
		return fmt.Errorf("secretadmin: audit secret.delete: %w", err)
	}
	return nil
}

// checkProtected refuses a host-managed name and records the attempt.
func (m *Manager) checkProtected(ctx context.Context, name, action string) error {
	settings, ok := m.cfg.Protected[name]
	if !ok {
		return nil
	}
	_ = m.cfg.Audit.Record(ctx, action, "secret:"+name, audit.OutcomeDenied, map[string]any{"reason": "host managed"})
	return &ProtectedError{Name: name, Settings: slices.Clone(settings)}
}

// references maps each secret name to what names it. Policies count with
// their latest and their deployed version (a deployed older version still
// uses its secrets), modules with their latest version, connections with
// their password secret, and resources through the connection they use.
func (m *Manager) references(ctx context.Context) (map[string][]Reference, error) {
	out := map[string][]Reference{}
	add := func(names []string, ref Reference) {
		for _, n := range names {
			if !slices.Contains(out[n], ref) {
				out[n] = append(out[n], ref)
			}
		}
	}
	rows, err := m.cfg.DB.Reader().QueryContext(ctx,
		`SELECT v.name, v.document, v.modules
		   FROM policy_versions v
		  WHERE v.version = (SELECT MAX(version) FROM policy_versions WHERE name = v.name)
		     OR v.version = (SELECT version FROM policy_deployments WHERE name = v.name)`)
	if err != nil {
		return nil, fmt.Errorf("secretadmin: scan policies: %w", err)
	}
	for rows.Next() {
		var name, doc, mods string
		if err := rows.Scan(&name, &doc, &mods); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("secretadmin: scan policies: %w", err)
		}
		add(namesIn(doc, mods), Reference{Kind: KindPolicy, Name: name})
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, fmt.Errorf("secretadmin: scan policies: %w", err)
	}
	_ = rows.Close()

	rows, err = m.cfg.DB.Reader().QueryContext(ctx,
		`SELECT v.name, v.document FROM module_versions v
		  WHERE v.version = (SELECT MAX(version) FROM module_versions WHERE name = v.name)`)
	if err != nil {
		return nil, fmt.Errorf("secretadmin: scan modules: %w", err)
	}
	for rows.Next() {
		var name, doc string
		if err := rows.Scan(&name, &doc); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("secretadmin: scan modules: %w", err)
		}
		add(namesIn(doc), Reference{Kind: KindModule, Name: name})
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, fmt.Errorf("secretadmin: scan modules: %w", err)
	}
	_ = rows.Close()

	conns := m.cfg.Connections.List()
	if len(conns) > 0 {
		usedBy := map[string][]string{}
		if m.cfg.Resources != nil {
			recs, err := m.cfg.Resources.List(ctx, resource.Filter{IncludeRetired: true})
			if err != nil {
				return nil, fmt.Errorf("secretadmin: scan resources: %w", err)
			}
			for _, rec := range recs {
				if rec.Document != nil && rec.Document.Spec.Connection != "" {
					usedBy[rec.Document.Spec.Connection] = append(usedBy[rec.Document.Spec.Connection], rec.Name)
				}
			}
		}
		for _, c := range conns {
			add([]string{c.PasswordSecret}, Reference{Kind: KindConnection, Name: c.Name})
			for _, r := range usedBy[c.Name] {
				add([]string{c.PasswordSecret}, Reference{Kind: KindResource, Name: r})
			}
		}
	}
	for n := range out {
		slices.SortFunc(out[n], func(a, b Reference) int {
			if a.Kind != b.Kind {
				if a.Kind < b.Kind {
					return -1
				}
				return 1
			}
			switch {
			case a.Name < b.Name:
				return -1
			case a.Name > b.Name:
				return 1
			}
			return 0
		})
	}
	return out, nil
}

// namesIn returns the secret names mentioned in JSON texts; text that is not
// JSON mentions none.
func namesIn(texts ...string) []string {
	var all []string
	for _, t := range texts {
		var v any
		if err := json.Unmarshal([]byte(t), &v); err != nil {
			continue
		}
		all = append(all, secret.Referenced(v)...)
	}
	return all
}
