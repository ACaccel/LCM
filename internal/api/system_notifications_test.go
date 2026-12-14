package api_test

import (
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/config"
)

func TestSystemNotificationsReadAndSwitch(t *testing.T) {
	t.Setenv("LCM_SECRET_SYS_HOOK", "https://hooks.example/PRIVATE-TOKEN")
	x := newSite(t, func(c *config.Config) { c.SecurityWebhookURLSecret = "sys-hook" })
	path := v1 + "/system-notifications"

	got := x.call("GET", path, nil).want(200)
	if got.Head.Get("ETag") != `"0"` {
		t.Fatalf("etag = %q", got.Head.Get("ETag"))
	}
	body := got.obj()
	if body["configured"] != true || len(body["kinds"].([]any)) != 4 {
		t.Fatalf("state = %s", got.Body)
	}
	for _, k := range body["kinds"].([]any) {
		if k.(map[string]any)["enabled"] != true {
			t.Fatalf("a kind is off by default: %v", k)
		}
	}
	hb := body["heartbeat"].(map[string]any)
	if hb["configured"] != false {
		t.Fatalf("heartbeat = %v", hb)
	}
	if strings.Contains(string(got.Body), "PRIVATE-TOKEN") || strings.Contains(string(got.Body), "hooks.example") {
		t.Fatalf("the response carries the destination: %s", got.Body)
	}

	update := map[string]any{"kinds": map[string]bool{"backup": false}, "reason": "backups are watched elsewhere"}
	x.call("PUT", path, update).wantError(400, "bad_request")
	x.call("PUT", path, update, ifMatch(`"7"`)).wantError(409, "version_conflict")
	x.call("PUT", path, map[string]any{"kinds": map[string]bool{"backup": false}}, ifMatch(`"0"`)).wantError(422, "validation_failed")
	x.call("PUT", path, map[string]any{"kinds": map[string]bool{"nothing": false}, "reason": "unknown kind"}, ifMatch(`"0"`)).wantError(422, "validation_failed")
	x.call("PUT", path, update, ifMatch(`"0"`), bearer(x.ingest)).wantError(403, "forbidden")

	after := x.call("PUT", path, update, ifMatch(`"0"`)).want(200).obj()
	if after["version"] != float64(1) {
		t.Fatalf("version = %v", after["version"])
	}
	for _, k := range after["kinds"].([]any) {
		m := k.(map[string]any)
		if want := m["kind"] != "backup"; m["enabled"] != want {
			t.Fatalf("kind %v enabled = %v", m["kind"], m["enabled"])
		}
	}
	x.call("GET", path, nil, bearer(x.ingest)).wantError(403, "forbidden")
	x.call("GET", path, nil, bearer("")).wantError(401, "unauthenticated")
}
