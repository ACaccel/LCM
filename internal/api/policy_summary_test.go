package api_test

import (
	"net/http"
	"testing"
)

const notifyPolicyNodes = `    - { id: start, type: trigger.manual, next: { out: [announce, quiet, later, relay] } }
    - { id: announce, type: notify, props: { target: discord, urlSecret: ops-hook, message: hi } }
    - { id: quiet, type: notify, props: { target: "{{ params.target }}", optional: true, urlSecret: "{{ params.secret }}", url: "", message: hi } }
    - { id: later, type: notify, props: { target: "{{ trigger.channel }}", url: "https://example.invalid/hook", message: hi } }
    - { id: relay, type: notify, props: { target: konata, url: "http://127.0.0.1:4100/n", tokenSecret: konata-key, message: hi } }
`

func TestPolicyListNotifications(t *testing.T) {
	x := newSite(t)
	doc := "apiVersion: lcm/v2\nkind: Policy\nmetadata: { name: notifier }\nspec:\n  params: { target: discord, secret: \"\" }\n  nodes:\n" + notifyPolicyNodes
	x.call("PUT", v1+"/policies/notifier", doc, yamlBody()).want(http.StatusCreated)
	x.putPolicy("plain", manualPolicyNodes)

	got := map[string][]any{}
	for _, p := range x.call("GET", v1+"/policies", nil).want(http.StatusOK).items() {
		got[p["name"].(string)] = p["notifications"].([]any)
	}
	if len(got["plain"]) != 0 {
		t.Fatalf("plain notifications = %v", got["plain"])
	}
	// The optional step with an empty address sends nothing and is left out;
	// a literal address is never reported.
	want := []map[string]any{
		{"node": "announce", "kind": "discord", "destination": "ops-hook"},
		{"node": "later", "kind": "", "destination": ""},
		{"node": "relay", "kind": "konata", "destination": "konata-key"},
	}
	if len(got["notifier"]) != len(want) {
		t.Fatalf("notifications = %v", got["notifier"])
	}
	for i, w := range want {
		n := got["notifier"][i].(map[string]any)
		for k, v := range w {
			if n[k] != v {
				t.Errorf("notification %d %s = %v, want %v", i, k, n[k], v)
			}
		}
		if len(n) != 3 {
			t.Errorf("notification %d has fields beyond node, kind, destination: %v", i, n)
		}
	}
	detail := x.call("GET", v1+"/policies/notifier", nil).want(http.StatusOK).obj()
	if len(detail["notifications"].([]any)) != 3 {
		t.Fatalf("detail notifications = %v", detail["notifications"])
	}
}

func TestPolicyListRecentRuns(t *testing.T) {
	x := newSite(t)
	x.putPolicy("echo", manualPolicyNodes)
	x.putPolicy("idle", manualPolicyNodes)
	runs := x.collect("run")
	id := x.call("POST", v1+"/policies/echo/runs", map[string]any{"event": map[string]string{"name": "web"}}).want(http.StatusAccepted).obj()["runId"].(string)
	x.waitRun(runs, id)

	days := func(url, policy string) []any {
		for _, p := range x.call("GET", url, nil).want(http.StatusOK).items() {
			if p["name"] == policy {
				return p["recentRuns"].([]any)
			}
		}
		t.Fatalf("no policy %s", policy)
		return nil
	}
	utc := days(v1+"/policies", "echo")
	if len(utc) != 7 {
		t.Fatalf("recentRuns = %v", utc)
	}
	today := utc[6].(map[string]any)
	if today["day"] != x.clk.Now().UTC().Format("2006-01-02") || today["succeeded"] != float64(1) || today["failed"] != float64(0) {
		t.Fatalf("today = %v", today)
	}
	if first := utc[0].(map[string]any); first["succeeded"] != float64(0) {
		t.Fatalf("first day = %v", first)
	}
	for _, d := range days(v1+"/policies", "idle") {
		if d.(map[string]any)["succeeded"] != float64(0) {
			t.Fatalf("idle policy has runs: %v", d)
		}
	}
	// The days are cut in the time zone the request names.
	zoned := days(v1+"/policies?tz=Pacific/Kiritimati", "echo")
	if len(zoned) != 7 || zoned[6].(map[string]any)["succeeded"] != float64(1) {
		t.Fatalf("zoned = %v", zoned)
	}
	x.call("GET", v1+"/policies?tz=Mars/Base", nil).wantError(http.StatusBadRequest, "bad_request")
}
