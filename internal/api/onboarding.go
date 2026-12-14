package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/onboard"
	"github.com/ACaccel/lcm/internal/resource"
)

// planner is built on demand: it needs the monitor and the resource store,
// which exist once the server does.
func (s *Server) planner() *onboard.Planner {
	return &onboard.Planner{
		Host: s.onboardHost,
		Validate: func(doc *model.Resource) model.Issues {
			return append(s.monitor.ValidateChecks(doc.Spec.Checks, "spec.checks"), s.resources.ValidateHost(doc)...)
		},
		InUse: func(ctx context.Context, name string) (bool, error) {
			rec, err := s.resources.Get(ctx, name)
			switch {
			case errors.Is(err, resource.ErrNotFound):
				return false, nil
			case err != nil:
				return false, err
			}
			return rec.Phase != resource.PhaseUnmanaged, nil
		},
	}
}

// handleOnboardingPlan answers what adding a resource would create and what
// the host would still have to grant. It reads and renders only: nothing is
// stored, no grant is given, so there is no audit entry. Creating the
// resource is the ordinary, audited POST /resources.
func (s *Server) handleOnboardingPlan(w http.ResponseWriter, r *http.Request) {
	if s.onboardHost == nil || s.resources == nil || s.monitor == nil {
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "resource onboarding is not available", nil)
		return
	}
	var draft onboard.Draft
	if !decodeJSON(w, r, &draft) {
		return
	}
	plan, err := s.planner().Plan(r.Context(), draft)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

// handleResourceGrants reports the management items of a stored resource and
// how far the host grants them.
func (s *Server) handleResourceGrants(w http.ResponseWriter, r *http.Request) {
	rec, _, ok := s.resourceRef(w, r)
	if !ok {
		return
	}
	if s.onboardHost == nil {
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "resource onboarding is not available", nil)
		return
	}
	doc := rec.Document
	if doc == nil {
		s.fail(w, r, errors.New("api: the resource has no document"), nil)
		return
	}
	if doc.Spec.Type == "machine" && doc.Spec.Adapter == model.AdapterAgent && s.agents != nil {
		st, err := s.agents.State(r.Context(), rec.ID)
		if err != nil {
			s.fail(w, r, err, nil)
			return
		}
		ag := onboard.Agent{State: st.State}
		if c := st.Credential; c != nil && st.State == enroll.StateActive {
			ag.Reported, ag.Grants = c.LastSeenAt != nil, c.Agent.Grants
		}
		writeJSON(w, http.StatusOK, onboard.AssessRemote(doc, s.onboardHost, ag))
		return
	}
	writeJSON(w, http.StatusOK, onboard.Assess(doc, s.onboardHost))
}
