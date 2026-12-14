// Package docapply applies Resource, Policy and Module documents from
// files and exports the current ones: it is the engine behind `lcm apply`,
// `lcm export`, `lcm validate` and their API endpoints.
//
// # Applying
//
// Documents are applied in dependency order (modules, resources, policies);
// every document gets its own result and a failure does not stop the
// others. A document equal to the current one changes nothing, so exporting
// everything and applying it back is a no-op.
//
// # Privileges
//
// Documents only describe resources, policies and modules. Command
// allowlists, connection addresses and credentials, the privilege prefix and the units LCM may touch live in the
// host configuration and are never read from a document.
package docapply

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"sync"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/maintenance"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/modules"
	"github.com/ACaccel/lcm/internal/resource"
)

// ErrNotFound means a selected document does not exist.
var ErrNotFound = errors.New("docapply: not found")

// Config configures a Applier.
type Config struct {
	Audit *audit.Log
	// Resources stores Resource documents.
	Resources *resource.Store
	Modules   *modules.Store
	Engine    *engine.Engine
	// Gate coordinates complete writes with local machine maintenance; optional.
	Gate *maintenance.Gate
	// Checks validates resource health checks in dry runs before anything
	// is written; optional. The resource store validates again on write.
	Checks resource.CheckValidator
	Log    *slog.Logger
}

// Applier applies and exports documents.
type Applier struct {
	audit  *audit.Log
	res    *resource.Store
	mods   *modules.Store
	eng    *engine.Engine
	gate   *maintenance.Gate
	checks resource.CheckValidator
	log    *slog.Logger

	// applyMu serializes applies so that two batches never interleave.
	applyMu sync.Mutex
}

// New returns a Applier.
func New(cfg Config) (*Applier, error) {
	if cfg.Audit == nil || cfg.Resources == nil || cfg.Modules == nil || cfg.Engine == nil {
		return nil, errors.New("docapply: Audit, Resources, Modules and Engine are required")
	}
	s := &Applier{
		audit: cfg.Audit, res: cfg.Resources, mods: cfg.Modules, eng: cfg.Engine, checks: cfg.Checks, gate: cfg.Gate, log: cfg.Log,
	}
	if s.log == nil {
		s.log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return s, nil
}

// kindRank orders kinds for applying: modules before the policies that use
// them, resources before the policies that act on them.
func kindRank(k model.Kind) int {
	switch k {
	case model.KindModule:
		return 1
	case model.KindResource:
		return 2
	case model.KindPolicy:
		return 3
	}
	return 0
}

func (s *Applier) record(ctx context.Context, action, target string, outcome audit.Outcome, details map[string]any) {
	if err := s.audit.Record(ctx, action, target, outcome, details); err != nil {
		s.log.Error("audit record failed", "action", action, "target", target, "error", err)
	}
}

// Ref names a resource.
type Ref struct {
	Kind model.Kind
	Name string
}

func (r Ref) String() string { return string(r.Kind) + "/" + r.Name }

// current is a document as it stands now.
type current struct {
	version int
	// canon is the canonical JSON of its document.
	canon string
}

// currentOf reads a document; a nil result means it does not exist.
func (s *Applier) currentOf(ctx context.Context, ref Ref) (*current, error) {
	switch ref.Kind {
	case model.KindResource:
		rec, err := s.res.Get(ctx, ref.Name)
		if errors.Is(err, resource.ErrNotFound) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		b, err := model.Encode(rec.Document)
		return &current{version: rec.Version, canon: string(b)}, err
	case model.KindModule:
		rec, err := s.mods.Get(ctx, ref.Name)
		if errors.Is(err, modules.ErrNotFound) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		b, err := model.Encode(rec.Spec)
		return &current{version: rec.Version, canon: string(b)}, err
	case model.KindPolicy:
		pv, err := s.eng.PolicyVersion(ctx, ref.Name, 0)
		if errors.Is(err, engine.ErrPolicyNotFound) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		pol, err := model.DecodePolicy(pv.Document)
		if err != nil {
			return nil, err
		}
		b, err := model.Encode(pol)
		return &current{version: pv.Version, canon: string(b)}, err
	}
	return nil, fmt.Errorf("docapply: unsupported kind %q", ref.Kind)
}
