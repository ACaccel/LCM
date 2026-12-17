package security

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestClassify(t *testing.T) {
	for _, c := range []struct {
		source, fingerprint, severity string
		want                          Tier
	}{
		{"auditd", "change:accounts", "warning", TierImmediate},
		{"auditd", "change:accounts:lcm", "warning", TierImmediate},
		{"auditd", "change:ssh", "warning", TierImmediate},
		{"auditd", "change:deploy", "warning", TierImmediate},
		{"auditd", "change:deploy:lcm", "warning", TierRecord},
		{"auditd", "change:systemd:lcm", "warning", TierRecord},
		{"auditd", "change:nginx:lcm", "warning", TierRecord},
		{"auditd", "change:code", "warning", TierImmediate},
		{"auditd", "change:code:lcm", "warning", TierRecord},
		{"auditd", "change:auth", "warning", TierImmediate},
		{"auditd", "change:auth:lcm", "warning", TierImmediate},
		// A write record of LCM's root programs covers every category.
		{"auditd", "change:deploy:recorded", "warning", TierRecord},
		{"auditd", "change:sudoers:recorded", "warning", TierRecord},
		{"auditd", "change:deploy:other", "warning", TierImmediate},
		{"auditd", "change:probe", "info", TierRecord},
		{"auditd", "something-new", "warning", TierImmediate},
		{"aide", "integrity", "warning", TierImmediate},
		{"aide", "integrity", "critical", TierImmediate},
		{"aide", "integrity", "info", TierRecord},
		{"aide", "accepted", "info", TierRecord},
		{"aide", "explained", "info", TierRecord},
		{"collector", "audit:loss", "warning", TierImmediate},
		{"collector", "audit:disabled", "warning", TierImmediate},
		{"collector", "queue:loss", "warning", TierImmediate},
		{"collector", "backlog:audit", "warning", TierSustained},
		{"collector", "stale:audit-status", "warning", TierSustained},
		{"collector", "audit:backlog", "warning", TierSustained},
		{"collector", "truncate:audit", "warning", TierRecord},
		{"collector", "rotation:audit", "warning", TierRecord},
		{"collector", "traffic:late", "warning", TierRecord},
		{"collector", "notification-test:x", "info", TierSustained},
		{"nginx", "server-error:card-together:api", "info", TierSustained},
		{"nginx", "limit-observation:auth", "info", TierRecord},
		{"machine", "resource-pressure", "warning", TierSustained},
		{"service", "health", "warning", TierRecord},
	} {
		if got := Classify(c.source, c.fingerprint, c.severity); got != c.want {
			t.Errorf("Classify(%s, %s, %s) = %s, want %s", c.source, c.fingerprint, c.severity, got, c.want)
		}
	}
}

func TestOffAttentionList(t *testing.T) {
	for _, c := range []struct {
		source, fingerprint string
		want                bool
	}{
		{"collector", "backlog:audit", true},
		{"collector", "stale:aide-status", true},
		{"collector", "rotation:nginx", true},
		{"collector", "notification-test:abc", true},
		{"collector", "audit:loss", false},
		{"collector", "audit:disabled", false},
		{"collector", "audit:backlog", false},
		{"collector", "queue:loss", false},
		{"nginx", "limit-observation:web:auth", true},
		{"nginx", "server-error:web:api", false},
		{"auditd", "change:accounts", false},
		{"aide", "integrity", false},
		{"machine", "resource-pressure", false},
	} {
		if got := OffAttentionList(c.source, c.fingerprint); got != c.want {
			t.Errorf("OffAttentionList(%s, %s) = %v, want %v", c.source, c.fingerprint, got, c.want)
		}
	}
}

func TestTitleAndDetail(t *testing.T) {
	title := Title("auditd", "change:sudoers", "", "warning", "")
	if title.Code != "security.change" || title.Params["category"] != "sudoers" {
		t.Errorf("change title = %+v", title)
	}
	if got := Title("auditd", "change:deploy:lcm", "", "warning", ""); got.Code != "security.changeByLcm" {
		t.Errorf("lcm change title = %+v", got)
	}
	if got := Title("auditd", "change:sudoers:recorded", "", "warning", ""); got.Code != "security.changeRecorded" || got.Params["category"] != "sudoers" {
		t.Errorf("recorded change title = %+v", got)
	}
	d := Detail("auditd", "change:accounts", "Sensitive change: category=accounts, origin=other, loginUid=1000, effectiveUid=0, result=yes, records=20 in one minute; details remain in protected local audit log.")
	if d.Code != "security.changeDetail" || d.Params["loginUid"] != "1000" || d.Params["effectiveUid"] != "0" || d.Params["records"] != "20" {
		t.Errorf("change detail = %+v", d)
	}
	if got := Title("collector", "backlog:audit", "", "warning", ""); got.Code != "security.collector.backlog" || got.Params["input"] != "audit" {
		t.Errorf("collector title = %+v", got)
	}
	if got := Title("nginx", "server-error:card-together:api", "", "info", ""); got.Code != "security.nginxErrors" || got.Params["service"] != "card-together" || got.Params["route"] != "api" {
		t.Errorf("nginx title = %+v", got)
	}
	if got := Title("aide", "integrity", "", "warning", "AIDE result=changed; additionsDetected=True, removalsDetected=False, changesDetected=True; review"); got.Code != "security.aideChanged" {
		t.Errorf("aide title = %+v", got)
	}
	ad := Detail("aide", "integrity", "AIDE result=changed; additionsDetected=True, removalsDetected=False, changesDetected=True; review")
	if ad.Params["added"] != "true" || ad.Params["removed"] != "false" || ad.Params["changed"] != "true" {
		t.Errorf("aide detail = %+v", ad)
	}
	const unexplained = "AIDE result=changed; additionsDetected=True, removalsDetected=False, changesDetected=True; unexplained=2; explained: same=1, lcm=3, package=4; paths=/etc/app/env,/etc/app/env.bak; review protected local report; baseline not updated."
	if got := Title("aide", "integrity", "", "warning", unexplained); got.Code != "security.aideChanged" {
		t.Errorf("unexplained title = %+v", got)
	}
	if got := Detail("aide", "integrity", unexplained); got.Code != "security.aideUnexplainedDetail" || got.Params["unexplained"] != "2" ||
		got.Params["lcm"] != "3" || got.Params["package"] != "4" || got.Params["paths"] != "/etc/app/env, /etc/app/env.bak" {
		t.Errorf("unexplained detail = %+v", got)
	}
	const accepted = "AIDE result=accepted; unexplained=0; explained: same=1, lcm=1, package=2; paths=lcm:/usr/local/bin/lcm,package:/usr/bin/python3.12; baseline advanced."
	if got := Title("aide", "accepted", "", "info", accepted); got.Code != "security.aideAccepted" {
		t.Errorf("accepted title = %+v", got)
	}
	if got := Detail("aide", "accepted", accepted); got.Code != "security.aideExplainedDetail" || got.Params["same"] != "1" ||
		got.Params["paths"] != "lcm:/usr/local/bin/lcm, package:/usr/bin/python3.12" {
		t.Errorf("accepted detail = %+v", got)
	}
	if got := Title("aide", "explained", "", "info", "AIDE result=explained; unexplained=0; explained: same=1, lcm=0, package=0; baseline not updated."); got.Code != "security.aideExplained" {
		t.Errorf("explained title = %+v", got)
	}
	// A path list that is not plain paths is not passed on.
	if got := Detail("aide", "integrity", strings.Replace(unexplained, "/etc/app/env,", "/etc/app/env <b>,", 1)); got.Params["paths"] != "" {
		t.Errorf("forged paths were passed on: %+v", got)
	}
	if got := Detail("collector", "backlog:audit", "Security input backlog cleared: audit."); got.Code != "" || got.Message != "" {
		t.Errorf("collector detail should be empty: %+v", got)
	}
}

func countingSetup(t *testing.T) (*fixture, map[string]int) {
	t.Helper()
	sent := map[string]int{}
	f := setup(t, func(c *Config) {
		c.Channels = []Channel{testChannel(func(_ context.Context, i Incident) error { sent[i.ID]++; return nil })}
	})
	return f, sent
}

func TestSustainedConditionNotifiesOnlyAfterGrace(t *testing.T) {
	f, sent := countingSetup(t)
	e := Event{EventID: "b1", MachineID: "machine-a", Source: "collector", Fingerprint: "backlog:audit", Status: "firing", Severity: "warning", Summary: "Security input backlog: audit.", ObservedAt: f.clk.Now()}
	short := f.ingest(t, e).IncidentID
	f.clk.Advance(3 * time.Minute)
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	e.EventID, e.Status, e.ObservedAt = "b2", "resolved", f.clk.Now()
	f.ingest(t, e)
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	if sent[short] != 0 {
		t.Fatalf("a backlog that cleared within the grace period notified %d times", sent[short])
	}

	f.clk.Advance(time.Minute)
	e.EventID, e.Status, e.ObservedAt = "b3", "firing", f.clk.Now()
	long := f.ingest(t, e).IncidentID
	f.clk.Advance(14 * time.Minute)
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	if sent[long] != 0 {
		t.Fatal("notified before the grace period ended")
	}
	f.clk.Advance(time.Minute)
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	if sent[long] != 1 {
		t.Fatalf("lasting backlog notified %d times, want 1", sent[long])
	}
	f.clk.Advance(time.Minute)
	e.EventID, e.Status, e.ObservedAt = "b4", "resolved", f.clk.Now()
	f.ingest(t, e)
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	if sent[long] != 2 {
		t.Fatalf("recovery of an announced backlog was not sent: %d", sent[long])
	}
}

func TestRecordTierNeverNotifiesUnlessAllPreset(t *testing.T) {
	f, sent := countingSetup(t)
	e := Event{EventID: "d1", MachineID: "machine-a", Source: "auditd", Fingerprint: "change:deploy:lcm", Status: "firing", Severity: "warning", Summary: "Sensitive change: category=deploy, origin=lcm", ObservedAt: f.clk.Now()}
	id := f.ingest(t, e).IncidentID
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	if sent[id] != 0 || f.incidents(t)[0].Delivery != "filtered" || f.incidents(t)[0].Tier != TierRecord {
		t.Fatalf("LCM's own change notified: %d %+v", sent[id], f.incidents(t)[0])
	}
	if _, err := f.m.UpdateSettings(f.ctx, 0, SettingsUpdate{NotificationsEnabled: true, CooldownSeconds: 900, MinimumSeverity: "info", Preset: PresetAll, Reason: "Everything"}); err != nil {
		t.Fatal(err)
	}
	f.clk.Advance(time.Minute)
	e.EventID, e.ObservedAt = "d2", f.clk.Now()
	f.ingest(t, e)
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	if sent[id] != 1 {
		t.Fatalf("the all preset did not notify: %d", sent[id])
	}
}

func TestOneShotIncidentsEndAfterAQuietDay(t *testing.T) {
	f, _ := countingSetup(t)
	e := f.event("c1")
	first := f.ingest(t, e).IncidentID
	nginx := f.ingest(t, Event{EventID: "n1", MachineID: "machine-a", Source: "nginx", Fingerprint: "server-error:api", Status: "firing", Severity: "info", Summary: "Nginx server-error: category=api, records=3 in one minute", ObservedAt: f.clk.Now()}).IncidentID
	accepted := f.ingest(t, Event{EventID: "a1", MachineID: "machine-a", Source: "aide", Fingerprint: "accepted", Status: "firing", Severity: "info", Summary: "AIDE result=accepted; unexplained=0; explained: same=1, lcm=1, package=0; baseline advanced.", ObservedAt: f.clk.Now()}).IncidentID
	f.clk.Advance(23 * time.Hour)
	if err := f.m.EndQuiet(f.ctx); err != nil {
		t.Fatal(err)
	}
	if i, _ := f.m.IncidentByID(f.ctx, first); i.State != "firing" {
		t.Fatalf("ended before a quiet day: %s", i.State)
	}
	f.clk.Advance(2 * time.Hour)
	if err := f.m.EndQuiet(f.ctx); err != nil {
		t.Fatal(err)
	}
	i, err := f.m.IncidentByID(f.ctx, first)
	if err != nil || i.State != "ended" || i.EndedAt == nil {
		t.Fatalf("not ended after a quiet day: %+v %v", i, err)
	}
	if n, _ := f.m.IncidentByID(f.ctx, nginx); n.State != "firing" {
		t.Fatalf("a condition with recoveries was ended: %s", n.State)
	}
	// The record of an accepted integrity run is a single happening too.
	if a, _ := f.m.IncidentByID(f.ctx, accepted); a.State != "ended" || a.Tier != TierRecord {
		t.Fatalf("accepted integrity run: state %s, tier %s", a.State, a.Tier)
	}
	ended, err := f.m.ListFiltered(f.ctx, IncidentFilter{State: "ended", Source: "auditd"}, 0, 10)
	if err != nil || len(ended) != 1 || ended[0].ID != first {
		t.Fatalf("ended filter = %+v %v", ended, err)
	}
	if resolved, _ := f.m.ListFiltered(f.ctx, IncidentFilter{State: "resolved"}, 0, 10); len(resolved) != 0 {
		t.Fatalf("ended incidents listed as resolved: %+v", resolved)
	}
	e.EventID, e.ObservedAt = "c2", f.clk.Now()
	if again := f.ingest(t, e).IncidentID; again == first {
		t.Fatal("a new report reopened the ended incident")
	}
}

func TestAuditedChangeAfterQuietOrAcknowledgementIsANewIncident(t *testing.T) {
	f, sent := countingSetup(t)
	e := f.event("q1")
	report := func(id string) string {
		t.Helper()
		e.EventID, e.ObservedAt = id, f.clk.Now()
		got := f.ingest(t, e).IncidentID
		if err := f.m.Deliver(f.ctx); err != nil {
			t.Fatal(err)
		}
		return got
	}
	first := report("q1")
	f.clk.Advance(29 * time.Minute)
	if again := report("q2"); again != first || sent[first] != 1 {
		t.Fatalf("a change within the burst: incident %s, first notified %d times", again, sent[first])
	}
	f.clk.Advance(30 * time.Minute)
	second := report("q3")
	if second == first || sent[second] != 1 {
		t.Fatalf("a change after a quiet half hour did not notify on its own: %s %d", second, sent[second])
	}
	if i, _ := f.m.IncidentByID(f.ctx, first); i.State != "ended" || i.EndedAt == nil {
		t.Fatalf("the earlier burst was not ended: %+v", i)
	}

	if _, err := f.m.UpdateHandling(f.ctx, second, 0, HandlingUpdate{Action: "acknowledge", Reason: "Read"}); err != nil {
		t.Fatal(err)
	}
	f.clk.Advance(time.Minute)
	third := report("q4")
	if third == second || sent[third] != 1 {
		t.Fatalf("a change after acknowledgement did not notify on its own: %s %d", third, sent[third])
	}

	until := f.clk.Now().Add(2 * time.Hour)
	if _, err := f.m.UpdateHandling(f.ctx, third, 0, HandlingUpdate{Action: "silence", Reason: "Maintenance", SilenceUntil: &until}); err != nil {
		t.Fatal(err)
	}
	f.clk.Advance(time.Hour)
	if again := report("q5"); again != third || sent[third] != 1 {
		t.Fatalf("a silenced incident was split: %s %d", again, sent[third])
	}
}

func TestChangeBurstIsAnOperatorSetting(t *testing.T) {
	f, _ := countingSetup(t)
	update := SettingsUpdate{NotificationsEnabled: true, CooldownSeconds: 900, MinimumSeverity: "info", Reason: "Shorter bursts"}
	for _, bad := range []int{MinChangeBurst - 1, 86401} {
		update.ChangeBurstSeconds = bad
		if _, err := f.m.UpdateSettings(f.ctx, 0, update); err == nil {
			t.Fatalf("a burst of %d seconds was accepted", bad)
		}
	}
	update.ChangeBurstSeconds = 600
	s, err := f.m.UpdateSettings(f.ctx, 0, update)
	if err != nil || s.ChangeBurstSeconds != 600 || s.GraceSeconds != DefaultGrace {
		t.Fatalf("settings = %+v %v", s, err)
	}
	// A client that predates the setting leaves it as it is.
	update.ChangeBurstSeconds, update.Reason = 0, "Other change"
	if s, err = f.m.UpdateSettings(f.ctx, s.Version, update); err != nil || s.ChangeBurstSeconds != 600 {
		t.Fatalf("settings after an update without the field = %+v %v", s, err)
	}
	history, err := f.m.SettingsHistory(f.ctx)
	if err != nil || len(history) != 2 || history[0].ChangeBurstSeconds != 600 {
		t.Fatalf("history = %+v %v", history, err)
	}

	e := f.event("s1")
	first := f.ingest(t, e).IncidentID
	f.clk.Advance(9 * time.Minute)
	e.EventID, e.ObservedAt = "s2", f.clk.Now()
	if again := f.ingest(t, e).IncidentID; again != first {
		t.Fatal("a change within the set burst opened a new incident")
	}
	f.clk.Advance(10 * time.Minute)
	e.EventID, e.ObservedAt = "s3", f.clk.Now()
	if again := f.ingest(t, e).IncidentID; again == first {
		t.Fatal("a change after the set burst joined the earlier incident")
	}
}

func TestGroupsCountIncidentsPerCondition(t *testing.T) {
	f, _ := countingSetup(t)
	start := f.clk.Now()
	for n := range 3 {
		for _, status := range []string{"firing", "resolved"} {
			f.ingest(t, Event{EventID: fmt.Sprintf("g%d%s", n, status), MachineID: "machine-a", Source: "collector", Fingerprint: "backlog:audit", Status: status, Severity: "warning", Summary: "backlog", ObservedAt: f.clk.Now()})
			f.clk.Advance(time.Minute)
		}
		f.clk.Advance(12 * time.Hour)
	}
	f.ingest(t, f.event("acct"))
	groups, err := f.m.Groups(f.ctx, start, f.clk.Now().Add(time.Minute), "", "", "")
	if err != nil || len(groups) != 2 {
		t.Fatalf("groups = %+v %v", groups, err)
	}
	if g := groups[0]; g.Fingerprint != "change:accounts" || g.Count != 1 || g.Firing != 1 || g.Tier != TierImmediate {
		t.Errorf("newest group = %+v", g)
	}
	if g := groups[1]; g.Fingerprint != "backlog:audit" || g.Count != 3 || g.Recent != 1 || g.Firing != 0 || g.Latest.State != "resolved" {
		t.Errorf("backlog group = %+v", g)
	}
	if only, _ := f.m.Groups(f.ctx, start, time.Time{}, string(TierSustained), "", ""); len(only) != 1 || only[0].Fingerprint != "backlog:audit" {
		t.Errorf("tier filter = %+v", only)
	}
	if _, err = f.m.Groups(f.ctx, time.Time{}, time.Time{}, "loud", "", ""); err == nil {
		t.Error("unknown tier accepted")
	}
	if own, _ := f.m.Groups(f.ctx, start, time.Time{}, "", "machine-a", ""); len(own) != 2 {
		t.Errorf("groups of the machine = %+v", own)
	}
	if other, _ := f.m.Groups(f.ctx, start, time.Time{}, "", "machine-b", ""); len(other) != 0 {
		t.Errorf("groups of another machine = %+v", other)
	}
	// The same condition on another machine is a group of its own.
	if err = f.cfg.DB.Write(f.ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(f.ctx, `INSERT INTO resources(id,name,type,adapter,phase,version,created_at,updated_at) VALUES('machine-b','edge','machine','agent','managed',1,?,?)`, f.clk.Now().UnixMilli(), f.clk.Now().UnixMilli())
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = f.m.IngestFor(f.ctx, "machine-b", Event{EventID: "g-b", MachineID: "machine-b", Source: "collector", Fingerprint: "backlog:audit", Status: "firing", Severity: "warning", Summary: "backlog", ObservedAt: f.clk.Now()}); err != nil {
		t.Fatal(err)
	}
	if all, _ := f.m.Groups(f.ctx, start, time.Time{}, "", "", ""); len(all) != 3 {
		t.Errorf("groups of two machines = %+v", all)
	}
	if other, _ := f.m.Groups(f.ctx, start, time.Time{}, "", "machine-b", ""); len(other) != 1 || other[0].Count != 1 || other[0].Latest.MachineID != "machine-b" {
		t.Errorf("groups of the other machine = %+v", other)
	}
}

// TestGroupsFilterByService keeps the conditions that name one service, with
// counts of that service only, and "__unassigned__" for those naming none.
func TestGroupsFilterByService(t *testing.T) {
	f, _ := countingSetup(t)
	queryService(t, f)
	start := f.clk.Now()
	// Two conditions of the service, one condition that names none.
	for n, event := range []struct{ service, fingerprint string }{{"website", "server-error:a"}, {"website", "server-error:b"}, {"", "backlog:audit"}} {
		f.ingest(t, Event{EventID: fmt.Sprintf("s%d", n), MachineID: "machine-a", Service: event.service, Source: "nginx", Fingerprint: event.fingerprint, Status: "firing", Severity: "warning", Summary: "errors", ObservedAt: f.clk.Now()})
		f.clk.Advance(time.Minute)
	}
	site, err := f.m.Groups(f.ctx, start, time.Time{}, "", "", "website")
	if err != nil || len(site) != 2 {
		t.Fatalf("groups of website = %+v %v", site, err)
	}
	for _, g := range site {
		if g.Service != "website" || g.Latest.Service != "website" {
			t.Errorf("group of another service: %+v", g)
		}
	}
	if none, _ := f.m.Groups(f.ctx, start, time.Time{}, "", "", "__unassigned__"); len(none) != 1 || none[0].Service != "" {
		t.Errorf("unassigned groups = %+v", none)
	}
	if other, _ := f.m.Groups(f.ctx, start, time.Time{}, "", "machine-b", "website"); len(other) != 0 {
		t.Errorf("service on another machine = %+v", other)
	}
	if _, err = f.m.Groups(f.ctx, start, time.Time{}, "", "", "../etc"); err == nil {
		t.Error("invalid service name accepted")
	}
}

// TestReplayOfAMonth replays the mix of incidents recorded on the first
// installation from 11/01 to 12/09, when 280 notifications went out, and
// expects the important preset to notify about ten of them.
func TestReplayOfAMonth(t *testing.T) {
	f, sent := countingSetup(t)
	seq := 0
	episode := func(source, fingerprint, severity string, lasts time.Duration) {
		seq++
		e := Event{EventID: fmt.Sprintf("r%d", seq), MachineID: "machine-a", Source: source, Fingerprint: fingerprint, Status: "firing", Severity: severity, Summary: "replayed", ObservedAt: f.clk.Now()}
		// Machine and service conditions come from LCM's own observations.
		native := source == "machine" || source == "service"
		ingest := func(e Event) {
			if _, err := f.m.ingest(f.ctx, e, native); err != nil {
				t.Fatal(err)
			}
		}
		ingest(e)
		for step := time.Duration(0); step < lasts; step += time.Minute {
			f.clk.Advance(time.Minute)
			if err := f.m.Deliver(f.ctx); err != nil {
				t.Fatal(err)
			}
		}
		if lasts > 0 {
			e.EventID, e.Status, e.Severity, e.ObservedAt = e.EventID+"r", "resolved", "info", f.clk.Now()
			ingest(e)
		}
		f.clk.Advance(time.Minute)
		if err := f.m.Deliver(f.ctx); err != nil {
			t.Fatal(err)
		}
		f.clk.Advance(30 * time.Minute)
	}
	for range 160 {
		episode("collector", "backlog:audit", "warning", 3*time.Minute)
	}
	for range 4 {
		episode("collector", "backlog:audit", "warning", 20*time.Minute)
	}
	for range 58 {
		episode("machine", "resource-pressure", "warning", 5*time.Minute)
	}
	for range 2 {
		episode("machine", "resource-pressure", "warning", 25*time.Minute)
	}
	for range 22 {
		episode("nginx", "server-error:card-together:api", "info", 2*time.Minute)
	}
	for range 16 {
		episode("service", "health", "warning", 10*time.Minute)
	}
	for range 3 {
		episode("collector", "truncate:audit", "warning", 0)
	}
	episode("collector", "parse:nginx", "warning", 0)
	episode("auditd", "change:probe", "info", 0)
	// LCM's deploys, mostly through its helper.
	for range 40 {
		episode("auditd", "change:deploy:lcm", "warning", 0)
		episode("auditd", "change:systemd:lcm", "warning", 0)
	}
	for _, category := range []string{"accounts", "sudoers", "cron", "ssh"} {
		episode("auditd", "change:"+category, "warning", 0)
	}
	for range 3 {
		episode("aide", "integrity", "warning", 0)
	}

	incidents := len(sent)
	t.Logf("replayed month notified about %d incidents", incidents)
	if incidents < 6 || incidents > 12 {
		t.Fatalf("the replayed month notified about %d incidents, want about ten", incidents)
	}
}
