package api_test

import (
	"net/http"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/events"
	"github.com/ACaccel/lcm/internal/security"
)

// failingPolicyNodes fail at run time: the conversion cannot succeed.
const failingPolicyNodes = `    - { id: start, type: trigger.manual, next: { out: [bad] } }
    - { id: bad, type: data.set, props: { values: { n: "{{ int(trigger.name) }}" } } }
`

func attentionKinds(items []map[string]any) []string {
	out := make([]string, 0, len(items))
	for _, it := range items {
		out = append(out, it["kind"].(string)+":"+it["subject"].(string))
	}
	return out
}

func TestAttention(t *testing.T) {
	x := securitySite(t)

	if got := x.call("GET", v1+"/attention", nil).want(http.StatusOK).obj(); len(got["items"].([]any)) != 0 || got["truncated"] != false {
		t.Fatalf("empty attention = %v", got)
	}
	x.call("GET", v1+"/attention", nil, bearer(x.ingest)).wantError(http.StatusForbidden, "forbidden")

	// Security: warning and critical incidents count until acknowledged; info
	// never does. Observations must be fresh to open an incident.
	now := x.clk.Now()
	ingest := func(id, fp, severity string, at time.Time) string {
		t.Helper()
		r, err := x.app.Security.Ingest(x.ctx, security.Event{EventID: id, MachineID: "machine-a", Source: "auditd", Fingerprint: fp, Status: "firing", Severity: severity, Summary: "Synthetic " + fp, ObservedAt: at})
		if err != nil {
			t.Fatal(err)
		}
		return r.IncidentID
	}
	warn := ingest("e1", "change:accounts", "warning", now.Add(-5*time.Minute))
	ingest("e2", "change:probe", "info", now.Add(-4*time.Minute))
	acked := ingest("e3", "change:cron", "warning", now.Add(-4*time.Minute))
	crit := ingest("e4", "change:sudoers", "critical", now.Add(-6*time.Minute))
	x.call("PUT", v1+"/security/incidents/"+acked+"/handling", map[string]any{"action": "acknowledge", "reason": "Expected"}, ifMatch(`"0"`)).want(http.StatusOK)

	// Runs: the policy whose latest run failed, not the one that succeeded.
	runs := x.collect(events.TypeRun)
	x.putPolicy("broken", failingPolicyNodes)
	x.putPolicy("fine", manualPolicyNodes)
	failed := x.call("POST", v1+"/policies/broken/runs", map[string]any{"event": map[string]string{"name": "web"}}).want(http.StatusAccepted).obj()["runId"].(string)
	if v := x.waitRun(runs, failed); v["status"] != "failed" {
		t.Fatalf("run = %v", v)
	}
	ok := x.call("POST", v1+"/policies/fine/runs", map[string]any{"event": map[string]string{"name": "web"}}).want(http.StatusAccepted).obj()["runId"].(string)
	if v := x.waitRun(runs, ok); v["status"] != "succeeded" {
		t.Fatalf("run = %v", v)
	}

	// An external alert.
	x.call("POST", v1+"/hooks/alerts/generic", `{"service":"api","alert":"Latency","status":"firing","severity":"warning"}`, bearer(x.ingest)).want(http.StatusAccepted)

	got := x.call("GET", v1+"/attention", nil).want(http.StatusOK)
	items := got.items()
	kinds := attentionKinds(items)
	// Critical first; then newest first: the alert and the failed run (now),
	// the warning incident (2 h ago).
	if len(items) != 4 || items[0]["ref"] != crit || items[3]["ref"] != warn {
		t.Fatalf("attention = %v", kinds)
	}
	byKind := map[string]map[string]any{}
	for _, it := range items {
		byKind[it["kind"].(string)] = it
	}
	if r := byKind["run"]; r["ref"] != failed || r["subject"] != "broken" || r["title"].(map[string]any)["code"] != "attention.runFailed" || r["detail"].(map[string]any)["message"] == "" {
		t.Errorf("run item = %v", r)
	}
	if a := byKind["alert"]; a["subject"] != "api" || a["title"].(map[string]any)["params"].(map[string]any)["alert"] != "Latency" {
		t.Errorf("alert item = %v", a)
	}
	if s := byKind["security"]; s["severity"] != "warning" || s["title"].(map[string]any)["code"] != "security.change" || s["count"] != float64(1) {
		t.Errorf("security item = %v", s)
	}

	// A later successful run clears the failure.
	x.call("PUT", v1+"/policies/broken", policyDoc("broken", manualPolicyNodes), yamlBody(), ifMatch("1")).want(http.StatusOK)
	again := x.call("POST", v1+"/policies/broken/runs", map[string]any{"event": map[string]string{"name": "web"}}).want(http.StatusAccepted).obj()["runId"].(string)
	if v := x.waitRun(runs, again); v["status"] != "succeeded" {
		t.Fatalf("run = %v", v)
	}
	for _, it := range x.call("GET", v1+"/attention", nil).want(http.StatusOK).items() {
		if it["kind"] == "run" {
			t.Fatalf("run still listed: %v", it)
		}
	}
}
