package security

import (
	"context"
	"strings"
	"time"
)

// MaxGroups bounds one grouped listing.
const MaxGroups = 200

// IncidentGroup is every incident of one condition on one machine in a
// window: the collector's 164 short backlogs of a month become one row with
// counts.
type IncidentGroup struct {
	Source      string `json:"source"`
	Fingerprint string `json:"fingerprint"`
	Service     string `json:"service"`
	Tier        Tier   `json:"tier"`
	// Count is the number of incidents observed in the window, Recent
	// those of the last 24 hours and Firing those still firing.
	Count  int `json:"count"`
	Recent int `json:"recent"`
	Firing int `json:"firing"`
	// Latest is the newest incident of the group.
	Latest Incident `json:"latest"`
}

// Groups returns the conditions with incidents observed in [from, to),
// most recently observed first. tier, when set, keeps one tier and machineID
// one machine, so the counts of a condition are that machine's own; service
// keeps the incidents naming one service (or "__unassigned__" for none).
func (m *Manager) Groups(ctx context.Context, from, to time.Time, tier, machineID, service string) ([]IncidentGroup, error) {
	f := IncidentFilter{From: from, To: to, Tier: tier, MachineID: machineID, Service: service}
	if err := f.validate(); err != nil {
		return nil, err
	}
	where, args := []string{"1=1"}, []any{m.cfg.Clock.Now().Add(-24 * time.Hour).UnixMilli()}
	if !from.IsZero() {
		where, args = append(where, "observed_at>=?"), append(args, from.UnixMilli())
	}
	if !to.IsZero() {
		where, args = append(where, "observed_at<?"), append(args, to.UnixMilli())
	}
	if tier != "" {
		where, args = append(where, "tier=?"), append(args, tier)
	}
	where, args = appendScopeFilter(where, args, machineID, service)
	args = append(args, MaxGroups)
	rows, err := m.cfg.DB.Reader().QueryContext(ctx, `SELECT source,fingerprint,service,COUNT(*),SUM(observed_at>=?),SUM(state='firing'),MAX(seq),MAX(observed_at) AS latest
		FROM security_incidents WHERE `+strings.Join(where, " AND ")+`
		GROUP BY source,fingerprint,service,machine_id ORDER BY latest DESC, MAX(seq) DESC LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	type row struct {
		g   IncidentGroup
		seq int64
	}
	var found []row
	for rows.Next() {
		var r row
		var latest int64
		if err = rows.Scan(&r.g.Source, &r.g.Fingerprint, &r.g.Service, &r.g.Count, &r.g.Recent, &r.g.Firing, &r.seq, &latest); err != nil {
			_ = rows.Close()
			return nil, err
		}
		found = append(found, r)
	}
	if err = rows.Close(); err != nil {
		return nil, err
	}
	out := make([]IncidentGroup, 0, len(found))
	for _, r := range found {
		i, err := scanIncident(m.cfg.DB.Reader().QueryRowContext(ctx, `SELECT `+incidentColumns+` FROM security_incidents WHERE seq=?`, r.seq))
		if err != nil {
			return nil, err
		}
		r.g.Latest, r.g.Tier = i, i.Tier
		out = append(out, r.g)
	}
	return out, nil
}
