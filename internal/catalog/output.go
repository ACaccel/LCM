package catalog

import (
	"context"
	"errors"
	"fmt"

	"github.com/ACaccel/lcm/internal/audit"
	rt "github.com/ACaccel/lcm/internal/runtime"
)

// ServiceOutput is the recent output of a service as read from its runtime.
type ServiceOutput = rt.Output

// ReadOutput reads the last lines the service itself printed, from its
// journal or container logs. Nothing is stored or logged: the text may hold
// what the service printed, secrets included. The read is audited, with the
// number of lines and never their text. A runtime without output (command,
// external) and a service that is not LCM's to read are refused with
// ErrUnsupported or ErrNotFound.
func (m *Manager) ReadOutput(ctx context.Context, name, instance string, lines int) (ServiceOutput, error) {
	ctx, releaseGate, err := m.cat.gate.Acquire(ctx)
	if err != nil {
		return ServiceOutput{}, err
	}
	defer releaseGate()
	if _, err := requireActor(ctx); err != nil {
		return ServiceOutput{}, err
	}
	rec, err := m.cat.Get(ctx, name)
	if err != nil {
		return ServiceOutput{}, err
	}
	r := rec.Runtime()
	if !rt.CanReadOutput(r) {
		return ServiceOutput{}, fmt.Errorf("%w: output of a %s service", ErrUnsupported, r.Type)
	}
	if instance != "" {
		if _, ok := rec.Config.Instances[instance]; !ok {
			return ServiceOutput{}, fmt.Errorf("%w: %s has no instance %q", ErrUnknownInstance, name, instance)
		}
	}
	out, err := rt.ReadOutput(ctx, m.runtimes, rt.OutputRequest{Name: name, Runtime: r, Instance: instance, Lines: lines})
	details := map[string]any{"requested": lines}
	if instance != "" {
		details["instance"] = instance
	}
	if err != nil {
		m.recordAudit(ctx, "output", name, audit.OutcomeError, details)
		return ServiceOutput{}, outputError(err)
	}
	details["source"], details["lines"] = out.Source, len(out.Lines)
	m.recordAudit(ctx, "output", name, audit.OutcomeOK, details)
	return out, nil
}

// outputError makes the refusals of the runtime ones the API maps to a
// precondition failure; everything else, a helper's reply included, passes
// through.
func outputError(err error) error {
	switch {
	case errors.Is(err, rt.ErrUnsupported):
		return fmt.Errorf("%w: %w", ErrUnsupported, err)
	case errors.Is(err, rt.ErrHelperUnavailable):
		return fmt.Errorf("%w: %w", ErrHelperUnavailable, err)
	case errors.Is(err, rt.ErrNotFound):
		return fmt.Errorf("%w: %w", ErrPrecondition, err)
	}
	return err
}
