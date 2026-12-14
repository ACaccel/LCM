package api_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/config"
)

func TestSystemNotificationsReadOnly(t *testing.T) {
	t.Setenv("LCM_SECRET_SYS_HOOK", "https://hooks.example/PRIVATE-TOKEN")
	x := newSite(t, func(c *config.Config) { c.SecurityWebhookURLSecret = "sys-hook" })
	path := v1 + "/system-notifications"

	got := x.call("GET", path, nil).want(200)
	body := got.obj()
	// LCM sends nothing on its own: no version, no switches.
	for _, gone := range []string{"version", "kinds", "policyLastSentAt"} {
		if _, ok := body[gone]; ok {
			t.Errorf("response still has %q: %s", gone, got.Body)
		}
	}
	if body["configured"] != true || body["pending"] != float64(0) || body["lastSentAt"] != nil {
		t.Fatalf("state = %s", got.Body)
	}
	hb := body["heartbeat"].(map[string]any)
	if hb["configured"] != false {
		t.Fatalf("heartbeat = %v", hb)
	}
	if strings.Contains(string(got.Body), "PRIVATE-TOKEN") || strings.Contains(string(got.Body), "hooks.example") {
		t.Fatalf("the response carries the destination: %s", got.Body)
	}

	update := map[string]any{"kinds": map[string]bool{"backup": false}, "reason": "backups are watched elsewhere"}
	x.call("PUT", path, update, ifMatch(`"0"`)).wantError(http.StatusMethodNotAllowed, "method_not_allowed")
	x.call("GET", path, nil, bearer(x.ingest)).wantError(403, "forbidden")
	x.call("GET", path, nil, bearer("")).wantError(401, "unauthenticated")
}
