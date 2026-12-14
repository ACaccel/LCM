package api

import (
	"cmp"
	"context"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/message"
	"github.com/ACaccel/lcm/internal/monitor"
	"github.com/ACaccel/lcm/internal/security"
)

// Kinds of attention items. The console links each kind to the page that
// handles it, by Ref.
const (
	attentionSecurity = "security" // Ref: incident id
	attentionRun      = "run"      // Ref: run id; Subject: policy
	attentionAlert    = "alert"    // Ref: alert fingerprint; Subject: resource, empty when none
	attentionConflict = "conflict" // Ref: "<kind>/<name>" of the owned document; Subject: source
	attentionSync     = "sync"     // Ref: config source name
)

// attentionLimit bounds the response. Every source is already bounded
// (incidents and alerts by retention, runs by one per policy), so the cap
// only protects the page from a pathological backlog.
const attentionLimit = 200

// incidentPage is how many firing incidents one request reads; the store
// keeps at most a few hundred incidents in total.
const incidentPage = 500

type attentionItemDTO struct {
	// ID is unique and stable across requests for the same condition, so a
	// client can remember that it dismissed an item.
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Ref      string `json:"ref"`
	Subject  string `json:"subject"`
	Severity string `json:"severity"`
	// Title says what happened in one sentence; Detail adds what the source
	// reported, empty when there is nothing to add.
	Title  message.Message `json:"title"`
	Detail message.Message `json:"detail"`
	Since  time.Time       `json:"since"`
	// Count is how many times the source saw the condition (at least 1).
	Count int `json:"count"`
	// MachineID names the machine a security item comes from, so a console
	// with several machines can say which one.
	MachineID string `json:"machineId,omitempty"`
}

type attentionDTO struct {
	GeneratedAt time.Time          `json:"generatedAt"`
	Items       []attentionItemDTO `json:"items"`
	// Truncated reports that items beyond the limit were left out.
	Truncated bool `json:"truncated"`
}

// handleAttention lists what needs an operator across components: firing
// security incidents nobody acknowledged or silenced, policies whose latest
// run failed, firing external alerts, config conflicts and failing config
// sources. Critical items come first, then the newest.
func (s *Server) handleAttention(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	now := s.now()
	var items []attentionItemDTO
	for _, collect := range []func(context.Context, time.Time) ([]attentionItemDTO, error){
		s.attentionSecurity, s.attentionRuns, s.attentionAlerts, s.attentionConfig,
	} {
		got, err := collect(ctx, now)
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		items = append(items, got...)
	}
	slices.SortStableFunc(items, func(a, b attentionItemDTO) int {
		if c := cmp.Compare(severityRank(b.Severity), severityRank(a.Severity)); c != 0 {
			return c
		}
		if c := b.Since.Compare(a.Since); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})
	out := attentionDTO{GeneratedAt: now, Items: items}
	if len(items) > attentionLimit {
		out.Items, out.Truncated = items[:attentionLimit], true
	}
	if out.Items == nil {
		out.Items = []attentionItemDTO{}
	}
	writeJSON(w, http.StatusOK, out)
}

func severityRank(sev string) int {
	if sev == "critical" {
		return 1
	}
	return 0
}

// attentionSeverity folds a source's severity into the two the list uses.
func attentionSeverity(sev string) string {
	if sev == "critical" {
		return "critical"
	}
	return "warning"
}

func (s *Server) attentionSecurity(ctx context.Context, now time.Time) ([]attentionItemDTO, error) {
	if s.security == nil {
		return nil, nil
	}
	settings, err := s.security.Settings(ctx)
	if err != nil {
		return nil, err
	}
	firing, err := s.security.ListFiltered(ctx, security.IncidentFilter{State: "firing"}, 0, incidentPage)
	if err != nil {
		return nil, err
	}
	// An ended one-shot change still needs a look until someone confirms it.
	ended, err := s.security.ListFiltered(ctx, security.IncidentFilter{State: "ended", Tier: string(security.TierImmediate)}, 0, incidentPage)
	if err != nil {
		return nil, err
	}
	grace := time.Duration(settings.GraceSeconds) * time.Second
	var out []attentionItemDTO
	for _, inc := range append(firing, ended...) {
		switch inc.Tier {
		case security.TierRecord:
			continue
		case security.TierSustained:
			// Like notification: only once it outlasted the grace period.
			if now.Sub(inc.OpenedAt) < grace {
				continue
			}
		}
		h, err := s.security.Handling(ctx, inc.ID)
		if err != nil {
			return nil, err
		}
		if h.Acknowledged || (h.SilenceUntil != nil && h.SilenceUntil.After(now)) {
			continue
		}
		out = append(out, attentionItemDTO{
			ID: attentionSecurity + ":" + inc.ID, Kind: attentionSecurity, Ref: inc.ID, Subject: inc.Service,
			Severity: attentionSeverity(inc.Severity),
			Title:    security.Title(inc.Source, inc.Fingerprint, inc.Service, inc.Severity, inc.Summary),
			Detail:   security.Detail(inc.Source, inc.Fingerprint, inc.Summary),
			Since:    inc.OpenedAt, Count: max(inc.Occurrences, 1),
			MachineID: inc.MachineID,
		})
	}
	return out, nil
}

// attentionRuns reports each deployed policy whose latest run failed; any
// later run, including one still in progress, clears it.
func (s *Server) attentionRuns(ctx context.Context, _ time.Time) ([]attentionItemDTO, error) {
	if s.engine == nil {
		return nil, nil
	}
	policies, err := s.engine.Policies(ctx)
	if err != nil {
		return nil, err
	}
	var out []attentionItemDTO
	for _, p := range policies {
		if p.DeployedVersion == 0 {
			continue
		}
		page, err := s.engine.ListRuns(ctx, engine.RunQuery{Policy: p.Name, Limit: 1})
		if err != nil {
			return nil, err
		}
		if len(page.Runs) == 0 || page.Runs[0].Status != engine.RunFailed {
			continue
		}
		run := page.Runs[0]
		since := run.CreatedAt
		if run.FinishedAt != nil {
			since = *run.FinishedAt
		}
		detail := message.Text("")
		if run.Error != "" {
			detail = message.Text(run.Error)
		}
		out = append(out, attentionItemDTO{
			ID: attentionRun + ":" + run.ID, Kind: attentionRun, Ref: run.ID, Subject: p.Name,
			Severity: "warning",
			Title:    message.New("attention.runFailed", "The latest run of "+p.Name+" failed", "policy", p.Name),
			Detail:   detail, Since: since, Count: 1,
		})
	}
	return out, nil
}

func (s *Server) attentionAlerts(ctx context.Context, _ time.Time) ([]attentionItemDTO, error) {
	if s.monitor == nil {
		return nil, nil
	}
	alerts, err := s.monitor.ListAlerts(ctx, monitor.AlertsFiring, "")
	if err != nil {
		return nil, err
	}
	out := make([]attentionItemDTO, 0, len(alerts))
	for _, a := range alerts {
		text := "Alert " + a.Name + " is firing"
		if a.Resource != "" {
			text += " on " + a.Resource
		}
		out = append(out, attentionItemDTO{
			ID: attentionAlert + ":" + a.Source + ":" + a.Fingerprint, Kind: attentionAlert, Ref: a.Fingerprint, Subject: a.Resource,
			Severity: attentionSeverity(a.Severity),
			Title:    message.New("attention.alert", text, "alert", a.Name, "resource", a.Resource),
			Detail:   message.Text(a.Message), Since: a.StartedAt, Count: 1,
		})
	}
	return out, nil
}

// attentionConfig reports documents whose repository change was skipped
// because of local edits, and enabled sources whose last sync failed.
// Plain drift is a deliberate local edit and stays on the ownership page.
func (s *Server) attentionConfig(ctx context.Context, _ time.Time) ([]attentionItemDTO, error) {
	if s.sync == nil {
		return nil, nil
	}
	owned, err := s.sync.Ownership(ctx, "")
	if err != nil {
		return nil, err
	}
	var out []attentionItemDTO
	for _, o := range owned {
		if !o.Conflict || o.Acknowledged {
			continue
		}
		ref := fmt.Sprintf("%s/%s", o.Kind, o.Name)
		out = append(out, attentionItemDTO{
			ID: attentionConflict + ":" + ref + ":" + o.ConflictCommit, Kind: attentionConflict, Ref: ref, Subject: o.Source,
			Severity: "warning",
			Title: message.New("attention.conflict", fmt.Sprintf("%s %s has local edits and a newer repository version", o.Kind, o.Name),
				"kind", string(o.Kind), "name", o.Name),
			Detail: message.New("attention.conflictDetail", fmt.Sprintf("Source %s changed it at %s.", o.Source, shortCommit(o.ConflictCommit)),
				"source", o.Source, "commit", shortCommit(o.ConflictCommit)),
			Since: o.AppliedAt, Count: 1,
		})
	}
	sources, err := s.sync.ListSources(ctx)
	if err != nil {
		return nil, err
	}
	for _, src := range sources {
		if !src.Enabled || src.LastError == "" {
			continue
		}
		out = append(out, attentionItemDTO{
			ID: attentionSync + ":" + src.Name, Kind: attentionSync, Ref: src.Name, Subject: src.Name,
			Severity: "warning",
			Title:    message.New("attention.syncFailed", "Config source "+src.Name+" failed to sync", "source", src.Name),
			Detail:   message.Text(src.LastError), Since: src.LastSyncAt, Count: 1,
		})
	}
	return out, nil
}

func shortCommit(c string) string {
	if len(c) > 7 {
		return c[:7]
	}
	return c
}
