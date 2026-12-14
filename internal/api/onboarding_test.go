package api_test

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/app"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/hostsetup"
)

// hostConfig is a host configuration the test changes between requests, as
// an administrator does with "lcm host allow".
type hostConfig struct {
	cfg hostsetup.Config
	err error
}

func (h *hostConfig) read() (hostsetup.Config, error) { return h.cfg, h.err }

func newHostConfig() *hostConfig {
	return &hostConfig{cfg: hostsetup.Config{
		Operator: "alice", Repository: "https://github.com/ACaccel/LCM.git",
		Toolchains: hostsetup.Toolchains{Go: "/home/alice/.local/go", Node: "/home/alice/.local/node"},
		Tailscale:  &hostsetup.Tailscale{Port: 9443},
		Components: hostsetup.Components{Deploy: true},
		Runtimes:   map[string]string{"node24": "/home/alice/.local/node"},
		Services:   map[string]hostsetup.ServiceGrant{},
	}}
}

func onboardingSite(t *testing.T, h *hostConfig, configure ...func(*config.Config)) *site {
	t.Helper()
	return newSiteWith(t, []app.Option{app.WithHostConfig(h.read)}, configure...)
}

func webDraft() map[string]any {
	return map[string]any{
		"kind": "managed", "name": "web", "repository": "https://github.com/acme/web.git",
		"build": "npm ci && npm run build", "start": "server/main.mjs", "artifact": "dist/", "runtime": "node24", "port": 3200,
	}
}

func planItems(plan map[string]any) map[string]map[string]any {
	out := map[string]map[string]any{}
	for _, it := range plan["items"].([]any) {
		m := it.(map[string]any)
		out[m["key"].(string)] = m
	}
	return out
}

func TestOnboardingPlanAndGrantsFollowTheHost(t *testing.T) {
	h := newHostConfig()
	x := onboardingSite(t, h)

	plan := x.call("POST", v1+"/onboarding/plan", webDraft()).want(http.StatusOK).obj()
	if v := plan["validation"].(map[string]any); v["valid"] != true {
		t.Fatalf("validation: %v", v)
	}
	doc := plan["documents"].([]any)[0].(map[string]any)["yaml"].(string)
	items := planItems(plan)
	if items["run"]["state"] != "waiting" || items["deploy"]["state"] != "waiting" || items["monitor"]["state"] != "notRequired" {
		t.Fatalf("items: %v", items)
	}
	cmds := plan["commands"].([]any)
	if len(cmds) != 1 || cmds[0].(map[string]any)["line"] != "sudo bin/lcm host allow web --port 3200 --runtime node24" {
		t.Fatalf("commands: %v", cmds)
	}

	// Planning stores nothing.
	x.call("GET", v1+"/resources/web", nil).want(http.StatusNotFound)

	// Creating uses the ordinary endpoint and its audit entry.
	x.call("POST", v1+"/resources", doc, yamlBody()).want(http.StatusCreated)
	var audited bool
	for _, e := range x.call("GET", v1+"/audit", nil).want(http.StatusOK).items() {
		audited = audited || strings.Contains(e["action"].(string), "resource")
	}
	if !audited {
		t.Error("creating the resource must be audited")
	}
	again := x.call("POST", v1+"/onboarding/plan", webDraft()).want(http.StatusOK).obj()
	if v := again["validation"].(map[string]any); v["valid"] != false || !strings.Contains(string(x.call("POST", v1+"/onboarding/plan", webDraft()).Body), "already exists") {
		t.Fatalf("a name in use must be an issue: %v", v)
	}

	grants := x.call("GET", v1+"/resources/web/grants", nil).want(http.StatusOK).obj()
	if g := planItems(grants); g["run"]["state"] != "waiting" || len(grants["commands"].([]any)) != 1 {
		t.Fatalf("waiting for the host: %v", grants)
	}

	// The administrator runs the command; the next read shows it.
	h.cfg.Services["web"] = hostsetup.ServiceGrant{Port: 3200, Runtimes: []string{"node24"}}
	grants = x.call("GET", v1+"/resources/web/grants", nil).want(http.StatusOK).obj()
	g := planItems(grants)
	if g["run"]["state"] != "granted" || g["deploy"]["state"] != "granted" || len(grants["commands"].([]any)) != 0 {
		t.Fatalf("granted: %v", grants)
	}
	if rev := g["run"]["revoke"].(map[string]any); rev["kind"] != "entry" {
		t.Errorf("revoke: %v", rev)
	}
}

func TestOnboardingUnreadableHostIsUnknown(t *testing.T) {
	h := newHostConfig()
	h.err = errors.New("/etc/lcm/host.json is not owned by root")
	x := onboardingSite(t, h)
	plan := x.call("POST", v1+"/onboarding/plan", webDraft()).want(http.StatusOK).obj()
	host := plan["host"].(map[string]any)
	if host["readable"] != false || host["reason"].(map[string]any)["code"] != "onboard.host.unreadable" {
		t.Fatalf("host: %v", host)
	}
	if planItems(plan)["run"]["state"] != "unknown" || len(plan["commands"].([]any)) != 1 {
		t.Fatalf("plan: %v", plan)
	}
}

func TestOnboardingPlanReportsDraftAndHostProblems(t *testing.T) {
	h := newHostConfig()
	h.cfg.Services["other"] = hostsetup.ServiceGrant{Port: 3200}
	x := onboardingSite(t, h)

	bad := webDraft()
	bad["build"] = ""
	plan := x.call("POST", v1+"/onboarding/plan", bad).want(http.StatusOK).obj()
	if plan["validation"].(map[string]any)["valid"] != false || len(plan["documents"].([]any)) != 0 {
		t.Fatalf("a draft with a gap has issues and no document: %v", plan)
	}

	// The port of another service is found before the command is run.
	plan = x.call("POST", v1+"/onboarding/plan", webDraft()).want(http.StatusOK).obj()
	if plan["validation"].(map[string]any)["valid"] != false || !strings.Contains(string(x.call("POST", v1+"/onboarding/plan", webDraft()).Body), "3200") {
		t.Fatalf("a taken port must be an issue: %v", plan["validation"])
	}

	// The check types are the server's: an unknown one is an issue of the draft's own document.
	x.call("POST", v1+"/onboarding/plan", map[string]any{"kind": "managed", "unknown": 1}).wantError(http.StatusBadRequest, "bad_request")
}

func TestOnboardingEndpointsAreAdminOnly(t *testing.T) {
	x := onboardingSite(t, newHostConfig())
	x.anon("POST", v1+"/onboarding/plan", webDraft()).want(http.StatusUnauthorized)
	x.call("POST", v1+"/onboarding/plan", webDraft(), bearer(x.ingest)).want(http.StatusForbidden)
	x.call("GET", v1+"/resources/web/grants", nil, bearer(x.ingest)).want(http.StatusForbidden)
	x.call("GET", v1+"/resources/absent/grants", nil).want(http.StatusNotFound)
	x.call("GET", v1+"/onboarding/plan", nil).want(http.StatusMethodNotAllowed)
}

func TestOnboardingExistingAndMachineKinds(t *testing.T) {
	x := onboardingSite(t, newHostConfig())
	sys := x.call("POST", v1+"/onboarding/plan", map[string]any{"kind": "existing", "name": "site", "adapter": "systemd", "unit": "site.service"}).want(http.StatusOK).obj()
	if c := planItems(sys)["control"]; c["state"] != "manual" || c["via"] != "sudoers" {
		t.Fatalf("control: %v", c)
	}
	doc := sys["documents"].([]any)[0].(map[string]any)["yaml"].(string)
	x.call("POST", v1+"/resources", doc, yamlBody()).want(http.StatusCreated)
	// The stored resource keeps reporting the same item.
	if c := planItems(x.call("GET", v1+"/resources/site/grants", nil).want(http.StatusOK).obj())["control"]; c["state"] != "manual" {
		t.Fatalf("control: %v", c)
	}

	m := x.call("POST", v1+"/onboarding/plan", map[string]any{"kind": "machine", "name": "workstation", "items": []string{"power"}}).want(http.StatusOK).obj()
	if p := planItems(m)["power"]; p["state"] != "waiting" || p["via"] != "component" {
		t.Fatalf("power: %v", p)
	}
}

func TestOnboardingRouterNeedsTheConnection(t *testing.T) {
	x := routerOnboardingSite(t, newHostConfig())
	draft := func(name, conn string, extra ...string) map[string]any {
		d := map[string]any{"kind": "router", "name": name, "connection": conn}
		if len(extra) > 0 {
			d["address"] = extra[0]
		}
		return d
	}

	withReboot := draft("gateway", "home")
	withReboot["items"] = []string{"reboot"}
	okReply := x.call("POST", v1+"/onboarding/plan", withReboot).want(http.StatusOK)
	ok := okReply.obj()
	if conn := ok["connection"].(map[string]any); conn["state"] != "ok" || planItems(ok)["reboot"]["state"] != "granted" {
		t.Fatalf("plan: %v", ok)
	}

	otherReply := x.call("POST", v1+"/onboarding/plan", draft("office", "home")).want(http.StatusOK)
	other := otherReply.obj()
	conn := other["connection"].(map[string]any)
	if conn["state"] != "resourceNotAllowed" || !strings.Contains(conn["snippet"].(string), "allowResources: [gateway, office]") {
		t.Fatalf("connection: %v", conn)
	}
	if other["validation"].(map[string]any)["valid"] != false {
		t.Fatalf("saving is refused until the connection allows the resource: %s", otherReply.Body)
	}

	freshReply := x.call("POST", v1+"/onboarding/plan", draft("lab", "lab-conn", "http://192.168.1.1")).want(http.StatusOK)
	conn = freshReply.obj()["connection"].(map[string]any)
	if conn["state"] != "missing" || !strings.Contains(conn["secretCommand"].(string), "lab-conn-password") {
		t.Fatalf("connection: %v", conn)
	}
	// The address of an existing connection and its secret never leave the host.
	for _, r := range []reply{okReply, otherReply, freshReply} {
		for _, leak := range []string{"router-password", "127.0.0.1:9"} {
			if strings.Contains(string(r.Body), leak) {
				t.Errorf("the plan leaks %q: %s", leak, r.Body)
			}
		}
	}
}

func routerOnboardingSite(t *testing.T, h *hostConfig) *site {
	t.Helper()
	dir := t.TempDir()
	secrets := filepath.Join(dir, "secrets")
	if err := os.Mkdir(secrets, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(secrets, "router-password"), []byte("pw"), 0o600); err != nil {
		t.Fatal(err)
	}
	conns := filepath.Join(dir, "connections.yaml")
	doc := "connections:\n  - name: home\n    type: xiaomi\n    url: http://127.0.0.1:9\n    passwordSecret: router-password\n    allowActions: [reboot]\n    allowResources: [gateway]\n"
	if err := os.WriteFile(conns, []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}
	return onboardingSite(t, h, func(c *config.Config) { c.SecretsDir, c.ConnectionsFile = secrets, conns })
}
