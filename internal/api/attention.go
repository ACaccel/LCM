package api

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"time"

	"github.com/ACaccel/lcm/internal/catalog"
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
	attentionBackup   = "backup"   // Ref: self backup id; Subject: lcm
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
		s.attentionSecurity, s.attentionRuns, s.attentionAlerts, s.attentionBackups,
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
		if security.OffAttentionList(inc.Source, inc.Fingerprint) {
			continue
		}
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

// attentionBackups reports the newest self backup when its second copy
// failed. The next backup that is copied clears it; a backup that was not
// copied because no directory was configured then does not count.
func (s *Server) attentionBackups(ctx context.Context, _ time.Time) ([]attentionItemDTO, error) {
	if s.catalog == nil || !s.selfBackup {
		return nil, nil
	}
	recs, err := s.catalog.SelfBackups(ctx, 20)
	if err != nil {
		return nil, err
	}
	for _, b := range recs {
		if b.Outcome != catalog.OutcomeSucceeded {
			continue
		}
		if b.CopyState != catalog.CopyFailed {
			return nil, nil
		}
		return []attentionItemDTO{{
			ID: attentionBackup + ":" + b.BackupID, Kind: attentionBackup, Ref: b.BackupID, Subject: "lcm",
			Severity: "warning",
			Title:    message.New("attention.backupCopyFailed", "The second copy of LCM's own backup failed", "backup", b.BackupID),
			Detail:   message.Text(b.CopyError), Since: b.FinishedAt, Count: 1,
		}}, nil
	}
	return nil, nil
}
