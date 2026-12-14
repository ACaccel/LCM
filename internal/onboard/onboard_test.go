package onboard_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/connection"
	"github.com/ACaccel/lcm/internal/hostsetup"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/onboard"
)

// fakeHost is a host with a fixed configuration.
type fakeHost struct {
	cfg   hostsetup.Config
	err   error
	conns map[string]connection.Connection
	power bool
}

func (f *fakeHost) Config() (hostsetup.Config, error) { return f.cfg, f.err }
func (f *fakeHost) Connection(n string) (connection.Connection, bool) {
	c, ok := f.conns[n]
	return c, ok
}
func (f *fakeHost) MachinePower() bool { return f.power }
func (f *fakeHost) SecretsDir() string { return "/var/lib/lcm/secrets" }

// baseConfig is a valid host configuration with the deploy and ingress
// components and one runtime.
func baseConfig() hostsetup.Config {
	return hostsetup.Config{
		Operator: "alice", Repository: "https://github.com/ACaccel/LCM.git",
		Toolchains: hostsetup.Toolchains{Go: "/home/alice/.local/go", Node: "/home/alice/.local/node"},
		Tailscale:  &hostsetup.Tailscale{Port: 9443},
		Components: hostsetup.Components{Deploy: true, Ingress: &hostsetup.Ingress{Domain: "example.org", ACMEWebroot: "/var/www/lcm-acme", TLS: hostsetup.IngressTLS{Email: "ops@example.org"}}},
		Runtimes:   map[string]string{"node24": "/home/alice/.local/node"},
		Backup:     &hostsetup.Backup{Dir: "/var/backups/lcm-services"},
		Services:   map[string]hostsetup.ServiceGrant{},
	}
}

func planner(h onboard.Host) *onboard.Planner {
	return &onboard.Planner{Host: h}
}

func managedDraft() onboard.Draft {
	return onboard.Draft{
		Kind: onboard.KindManaged, Name: "web", Repository: "https://github.com/acme/web.git", Build: "npm ci && npm run build",
		Start: "server/main.mjs", Artifact: "dist/", Runtime: "node24", Port: 3200,
	}
}

func item(t *testing.T, p onboard.Plan, key string) onboard.Item {
	t.Helper()
	for _, it := range p.Items {
		if it.Key == key {
			return it
		}
	}
	t.Fatalf("no item %q in %+v", key, p.Items)
	return onboard.Item{}
}

func mustPlan(t *testing.T, h onboard.Host, d onboard.Draft) onboard.Plan {
	t.Helper()
	p, err := planner(h).Plan(context.Background(), d)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestManagedServiceWaitsForTheGrantAndRendersOneCommand(t *testing.T) {
	d := managedDraft()
	d.RoutePrefix = "/web/"
	d.BackupPaths = []string{"data"}
	p := mustPlan(t, &fakeHost{cfg: baseConfig()}, d)
	if !p.Validation.Valid {
		t.Fatalf("issues: %v", p.Validation.Issues)
	}
	if len(p.Documents) != 1 || !strings.Contains(p.Documents[0].YAML, "adapter: managed") {
		t.Fatalf("documents: %+v", p.Documents)
	}
	for _, k := range []string{"run", "deploy", "backup", "route"} {
		if it := item(t, p, k); it.State != onboard.StateWaiting || it.Command != onboard.CommandHostAllow {
			t.Errorf("%s: %+v", k, it)
		}
	}
	if item(t, p, "monitor").State != onboard.StateNotRequired {
		t.Errorf("monitor: %+v", item(t, p, "monitor"))
	}
	if len(p.Commands) != 1 {
		t.Fatalf("commands: %+v", p.Commands)
	}
	want := "sudo bin/lcm host allow web --port 3200 --runtime node24 --route /web/"
	if got := p.Commands[0]; got.Line != want || got.Existing || len(got.Items) != 4 {
		t.Errorf("command: %+v want %q", got, want)
	}
	if !p.Host.Readable {
		t.Error("host should be readable")
	}
}

func TestManagedServiceIsGrantedWhenHostHasTheEntry(t *testing.T) {
	cfg := baseConfig()
	cfg.Services["web"] = hostsetup.ServiceGrant{Port: 3200, Runtimes: []string{"node24"}, Route: &hostsetup.RouteGrant{Prefix: "/web/"}}
	d := managedDraft()
	d.RoutePrefix = "/web/"
	p := mustPlan(t, &fakeHost{cfg: cfg}, d)
	for _, k := range []string{"run", "deploy", "route"} {
		if it := item(t, p, k); it.State != onboard.StateGranted || it.Revoke == nil {
			t.Errorf("%s: %+v", k, it)
		}
	}
	if len(p.Commands) != 0 {
		t.Errorf("a granted plan needs no command: %+v", p.Commands)
	}
	// Taking the route back narrows the entry; the rest of the grant stays.
	if r := item(t, p, "route").Revoke; r.Kind != "command" || r.Command != "sudo bin/lcm host allow web --port 3200 --runtime node24" {
		t.Errorf("revoke route: %+v", r)
	}
	// Run and backup share the entry, so only removing it takes them back.
	if r := item(t, p, "run").Revoke; r.Kind != "entry" {
		t.Errorf("revoke run: %+v", r)
	}
}

func TestWideningKeepsWhatTheEntryHolds(t *testing.T) {
	cfg := baseConfig()
	cfg.Runtimes["python3"] = "/opt/py"
	cfg.Services["web"] = hostsetup.ServiceGrant{
		Port: 3200, Runtimes: []string{"node24"}, Inputs: map[string]string{"assets": "/srv/inputs/web/assets"},
		Groups: []string{"web-db"}, After: []string{"db.service"},
	}
	d := managedDraft()
	d.Runtime = "python3"
	d.RoutePrefix = "/web/"
	p := mustPlan(t, &fakeHost{cfg: cfg}, d)
	if !p.Validation.Valid {
		t.Fatalf("issues: %v", p.Validation.Issues)
	}
	c := p.Commands[0]
	want := "sudo bin/lcm host allow web --port 3200 --runtime node24 --runtime python3 --input assets=/srv/inputs/web/assets --group web-db --after db.service --route /web/"
	if c.Line != want || !c.Existing {
		t.Errorf("command %q, want %q (existing=%v)", c.Line, want, c.Existing)
	}
	if strings.Join(c.Changes, ",") != "route /web/,runtime python3" {
		t.Errorf("changes: %v", c.Changes)
	}
	if item(t, p, "run").State != onboard.StateGranted {
		t.Errorf("run is already granted: %+v", item(t, p, "run"))
	}
	if item(t, p, "deploy").State != onboard.StateWaiting {
		t.Errorf("deploy needs the runtime: %+v", item(t, p, "deploy"))
	}
}

func TestMissingComponentsAreNamedNotCommanded(t *testing.T) {
	cfg := baseConfig()
	cfg.Components.Deploy = false
	cfg.Components.Ingress = nil
	cfg.Backup = nil
	cfg.Services["web"] = hostsetup.ServiceGrant{Port: 3200, Route: &hostsetup.RouteGrant{Prefix: "/web/"}}
	d := managedDraft()
	d.Runtime = ""
	d.RoutePrefix = "/web/"
	d.BackupPaths = []string{"data"}
	p := mustPlan(t, &fakeHost{cfg: cfg}, d)
	for k, component := range map[string]string{"run": "deploy", "route": "ingress", "backup": "backup"} {
		it := item(t, p, k)
		if it.State != onboard.StateWaiting || it.Via != onboard.ViaComponent || it.Detail == nil || it.Detail.Params["component"] != component {
			t.Errorf("%s: %+v", k, it)
		}
	}
	// The entry already holds everything; no host allow can enable a
	// component, so no command is offered.
	if len(p.Commands) != 0 {
		t.Errorf("commands: %+v", p.Commands)
	}
}

func TestUnreadableHostIsUnknownButStillGivesTheCommand(t *testing.T) {
	p := mustPlan(t, &fakeHost{err: errors.New("/etc/lcm is not owned by root")}, managedDraft())
	if p.Host.Readable || p.Host.Reason == nil || p.Host.Reason.Code != "onboard.host.unreadable" {
		t.Fatalf("host: %+v", p.Host)
	}
	for _, k := range []string{"run", "deploy"} {
		if it := item(t, p, k); it.State != onboard.StateUnknown {
			t.Errorf("%s: %+v", k, it)
		}
	}
	if len(p.Commands) != 1 || !strings.HasPrefix(p.Commands[0].Line, "sudo bin/lcm host allow web --port 3200") {
		t.Errorf("commands: %+v", p.Commands)
	}
}

func TestPortTakenByAnotherServiceIsAnIssue(t *testing.T) {
	cfg := baseConfig()
	cfg.Services["other"] = hostsetup.ServiceGrant{Port: 3200}
	p := mustPlan(t, &fakeHost{cfg: cfg}, managedDraft())
	if p.Validation.Valid || !strings.Contains(p.Validation.Issues.Error(), "3200") {
		t.Errorf("validation: %+v", p.Validation)
	}
	// An unknown runtime is refused by the same check.
	d := managedDraft()
	d.Runtime = "ruby"
	p = mustPlan(t, &fakeHost{cfg: baseConfig()}, d)
	if p.Validation.Valid {
		t.Errorf("an unknown runtime must be an issue: %+v", p.Validation)
	}
}

func TestDraftErrorsAreIssuesWithoutDocuments(t *testing.T) {
	cases := map[string]onboard.Draft{
		"no name":         {Kind: onboard.KindExternal, CheckURL: "http://127.0.0.1:1/"},
		"bad kind":        {Kind: "vm", Name: "x"},
		"no start":        {Kind: onboard.KindManaged, Name: "web", Repository: "https://h/r.git", Build: "make", Port: 3000},
		"no port":         {Kind: onboard.KindManaged, Name: "web", Repository: "https://h/r.git", Build: "make", Start: "a.js"},
		"lcm prefix":      {Kind: onboard.KindManaged, Name: "lcm-web", Repository: "https://h/r.git", Build: "make", Start: "a.js", Port: 3000},
		"static and exec": {Kind: onboard.KindManaged, Name: "web", Repository: "https://h/r.git", Build: "make", Start: "a.js", PublishDir: "dist", Port: 3000},
		"no check":        {Kind: onboard.KindExternal, Name: "x"},
		"bad url":         {Kind: onboard.KindExternal, Name: "x", CheckURL: "ftp://x"},
		"bad address":     {Kind: onboard.KindExternal, Name: "x", CheckAddress: "nohost"},
		"no unit":         {Kind: onboard.KindExisting, Name: "x", Adapter: "systemd"},
		"bad adapter":     {Kind: onboard.KindExisting, Name: "x", Adapter: "command"},
		"journal":         {Kind: onboard.KindMachine, Name: "m", Journal: true},
		"bad route":       {Kind: onboard.KindExternal, Name: "x", CheckURL: "http://127.0.0.1:1/", RoutePrefix: "x", Port: 1},
		"route no port":   {Kind: onboard.KindExternal, Name: "x", CheckURL: "http://127.0.0.1:1/", RoutePrefix: "/x/"},
		"bad item":        {Kind: onboard.KindMachine, Name: "m", Items: []string{"reboot"}},
		"router password": {Kind: onboard.KindRouter, Name: "gw", Address: "http://admin:secret@192.168.31.1"}, //nolint:gosec // test input: a draft must refuse credentials in the address
		"router address":  {Kind: onboard.KindRouter, Name: "gw", Address: "ftp://192.168.31.1"},
		"bad backup path": {Kind: onboard.KindManaged, Name: "web", Repository: "https://h/r.git", Build: "make", Start: "a.js", Port: 3000, BackupPaths: []string{"/etc"}},
	}
	for name, d := range cases {
		t.Run(name, func(t *testing.T) {
			p := mustPlan(t, &fakeHost{cfg: baseConfig()}, d)
			if p.Validation.Valid || len(p.Validation.Issues) == 0 || len(p.Documents) != 0 {
				t.Errorf("want issues and no document: %+v", p)
			}
		})
	}
}

func TestStructuralIssuesComeFromTheModel(t *testing.T) {
	d := managedDraft()
	d.Artifact = "../escape"
	p := mustPlan(t, &fakeHost{cfg: baseConfig()}, d)
	if p.Validation.Valid || len(p.Documents) != 1 {
		t.Errorf("the document is shown with the issue the model found: %+v", p)
	}
}

func TestNameInUseIsAnIssue(t *testing.T) {
	pl := &onboard.Planner{Host: &fakeHost{cfg: baseConfig()}, InUse: func(context.Context, string) (bool, error) { return true, nil }}
	p, err := pl.Plan(context.Background(), managedDraft())
	if err != nil || p.Validation.Valid || !strings.Contains(p.Validation.Issues.Error(), "already exists") {
		t.Errorf("%v %+v", err, p.Validation)
	}
}

func TestExistingAndExternalServices(t *testing.T) {
	h := &fakeHost{cfg: baseConfig()}
	sys := mustPlan(t, h, onboard.Draft{Kind: onboard.KindExisting, Name: "nginx-site", Adapter: "systemd", Unit: "site.service", Port: 8080, RoutePrefix: "/site/"})
	if !sys.Validation.Valid {
		t.Fatalf("%v", sys.Validation.Issues)
	}
	if c := item(t, sys, "control"); c.State != onboard.StateManual || c.Via != onboard.ViaSudoers || c.Detail.Params["unit"] != "site.service" {
		t.Errorf("control: %+v", c)
	}
	if got, want := sys.Commands[0].Line, "sudo bin/lcm host allow nginx-site --port 8080 --external --route /site/"; got != want {
		t.Errorf("command %q want %q", got, want)
	}
	if !strings.Contains(sys.Documents[0].YAML, "unit: site.service") || !strings.Contains(sys.Documents[0].YAML, "http://127.0.0.1:8080/") {
		t.Errorf("document:\n%s", sys.Documents[0].YAML)
	}

	user := mustPlan(t, h, onboard.Draft{Kind: onboard.KindExisting, Name: "mine", Adapter: "systemd", Unit: "mine.service", Scope: "user"})
	if c := item(t, user, "control"); c.State != onboard.StateNotRequired {
		t.Errorf("user scope needs nothing: %+v", c)
	}
	docker := mustPlan(t, h, onboard.Draft{Kind: onboard.KindExisting, Name: "db", Adapter: "docker", Container: "db"})
	if c := item(t, docker, "control"); c.State != onboard.StateManual || c.Via != onboard.ViaDockerGroup {
		t.Errorf("docker control: %+v", c)
	}

	ext := mustPlan(t, h, onboard.Draft{Kind: onboard.KindExternal, Name: "api", CheckAddress: "127.0.0.1:9000"})
	if !ext.Validation.Valid || len(ext.Items) != 1 || ext.Items[0].Key != "monitor" || len(ext.Commands) != 0 {
		t.Errorf("an external service is only watched: %+v", ext)
	}
}

func TestMachineItemsFollowTheHostComponents(t *testing.T) {
	cfg := baseConfig()
	d := onboard.Draft{Kind: onboard.KindMachine, Name: "workstation", Units: []string{"lcm.service"}, Journal: true, Items: []string{"security", "power"}}
	p := mustPlan(t, &fakeHost{cfg: cfg}, d)
	if !p.Validation.Valid {
		t.Fatalf("%v", p.Validation.Issues)
	}
	for _, k := range []string{"security", "power"} {
		it := item(t, p, k)
		if it.State != onboard.StateWaiting || it.Via != onboard.ViaComponent || it.Detail == nil {
			t.Errorf("%s: %+v", k, it)
		}
	}
	if len(p.Commands) != 0 {
		t.Errorf("components are not opened with host allow: %+v", p.Commands)
	}
	if !strings.Contains(p.Documents[0].YAML, "lcm.dev/management-items: power,security") {
		t.Errorf("the wishes are kept in the document:\n%s", p.Documents[0].YAML)
	}

	cfg.Components.MachinePower = true
	cfg.Components.Security = &hostsetup.Security{MachineID: "m"}
	p = mustPlan(t, &fakeHost{cfg: cfg}, d)
	if it := item(t, p, "security"); it.State != onboard.StateGranted {
		t.Errorf("security: %+v", it)
	}
	// The host component is on but LCM's own switch is not.
	if it := item(t, p, "power"); it.State != onboard.StateWaiting || it.Detail.Params["component"] != "powerSwitch" {
		t.Errorf("power without the switch: %+v", it)
	}
	p = mustPlan(t, &fakeHost{cfg: cfg, power: true}, d)
	if it := item(t, p, "power"); it.State != onboard.StateGranted {
		t.Errorf("power: %+v", it)
	}
	// Not asked for and not granted is off.
	p = mustPlan(t, &fakeHost{cfg: baseConfig()}, onboard.Draft{Kind: onboard.KindMachine, Name: "ws"})
	if it := item(t, p, "power"); it.State != onboard.StateOff {
		t.Errorf("power: %+v", it)
	}
}

func TestRemoteMachineIsGrantedByItsJoin(t *testing.T) {
	d := onboard.Draft{Kind: onboard.KindMachine, Name: "nas", Remote: true, Units: []string{"smbd.service"}, Items: []string{"security"}}
	// The host configuration does not matter for another machine.
	p := mustPlan(t, &fakeHost{err: errors.New("unreadable")}, d)
	if !p.Validation.Valid || !p.Host.Readable {
		t.Fatalf("%+v %+v", p.Validation.Issues, p.Host)
	}
	if !strings.Contains(p.Documents[0].YAML, "adapter: agent") || !strings.Contains(p.Documents[0].YAML, "lcm.dev/management-items: security") {
		t.Fatalf("document:\n%s", p.Documents[0].YAML)
	}
	if len(p.Items) != 2 || len(p.Commands) != 0 {
		t.Fatalf("items %+v commands %+v", p.Items, p.Commands)
	}
	for _, k := range []string{"monitor", "security"} {
		if it := item(t, p, k); it.State != onboard.StateWaiting || it.Via != onboard.ViaJoin || it.Detail.Code != "onboard.agent.notEnrolled" {
			t.Errorf("%s: %+v", k, it)
		}
	}

	doc, err := model.DecodeResource([]byte(p.Documents[0].YAML))
	if err != nil {
		t.Fatal(err)
	}
	h := &fakeHost{cfg: baseConfig()}
	for _, c := range []struct {
		ag                onboard.Agent
		monitor, security onboard.State
		detail            string
	}{
		{onboard.Agent{State: "pending"}, onboard.StateWaiting, onboard.StateWaiting, "onboard.agent.pending"},
		{onboard.Agent{State: "active", Grants: []string{"monitor", "security"}}, onboard.StateWaiting, onboard.StateWaiting, "onboard.agent.noReport"},
		{onboard.Agent{State: "active", Reported: true, Grants: []string{"monitor"}}, onboard.StateGranted, onboard.StateWaiting, "onboard.agent.notGranted"},
		{onboard.Agent{State: "active", Reported: true, Grants: []string{"monitor", "security"}}, onboard.StateGranted, onboard.StateGranted, ""},
		{onboard.Agent{State: "revoked", Reported: true, Grants: []string{"monitor", "security"}}, onboard.StateWaiting, onboard.StateWaiting, "onboard.agent.revoked"},
	} {
		a := onboard.AssessRemote(doc, h, c.ag)
		mon, sec := a.Items[0], a.Items[1]
		if mon.State != c.monitor || sec.State != c.security {
			t.Errorf("%+v: monitor %s security %s", c.ag, mon.State, sec.State)
		}
		if c.detail != "" && (sec.Detail == nil || sec.Detail.Code != c.detail) {
			t.Errorf("%+v: security detail %+v", c.ag, sec.Detail)
		}
	}
	// Granted by the machine but not asked for.
	d.Items = nil
	p = mustPlan(t, h, d)
	doc, err = model.DecodeResource([]byte(p.Documents[0].YAML))
	if err != nil {
		t.Fatal(err)
	}
	if it := onboard.AssessRemote(doc, h, onboard.Agent{State: "active", Reported: true, Grants: []string{"monitor", "security"}}).Items[1]; it.State != onboard.StateUnused {
		t.Errorf("security: %+v", it)
	}
	if it := onboard.Assess(doc, h).Items[1]; it.State != onboard.StateOff {
		t.Errorf("security without an agent: %+v", it)
	}
	// Power has no remote channel yet.
	d.Items = []string{"power"}
	if p := mustPlan(t, h, d); p.Validation.Valid || !strings.Contains(p.Validation.Issues[0].Message, "remote machine") {
		t.Errorf("power on a remote machine: %+v", p.Validation)
	}
}

func TestRouterAddressWithoutSchemeBecomesHTTP(t *testing.T) {
	p := mustPlan(t, &fakeHost{cfg: baseConfig()}, onboard.Draft{Kind: onboard.KindRouter, Name: "gw", Address: "192.168.31.1"})
	if c := p.Connection; c == nil || !strings.Contains(c.Snippet, "url: http://192.168.31.1\n") {
		t.Errorf("%+v", p.Connection)
	}
	if p := mustPlan(t, &fakeHost{cfg: baseConfig()}, onboard.Draft{Kind: onboard.KindRouter, Name: "gw"}); !strings.Contains(p.Connection.Snippet, "ROUTER_ADDRESS") {
		t.Errorf("without an address the snippet keeps its placeholder:\n%s", p.Connection.Snippet)
	}
}

func TestRouterNeedsAConnectionAndNeverCarriesASecret(t *testing.T) {
	d := onboard.Draft{Kind: onboard.KindRouter, Name: "home-router", Address: "http://192.168.31.1", Items: []string{"reboot"}}
	p := mustPlan(t, &fakeHost{cfg: baseConfig()}, d)
	// Saving a router is refused until the connection exists, so the plan
	// says so, while still showing the document and what to put in the file.
	if p.Validation.Valid || len(p.Validation.Issues) != 1 || p.Validation.Issues[0].Path != "spec.connection" || len(p.Documents) != 1 {
		t.Fatalf("%+v", p.Validation)
	}
	c := p.Connection
	if c == nil || c.State != "missing" || c.SecretFile != "/var/lib/lcm/secrets/home-router-password" {
		t.Fatalf("connection: %+v", c)
	}
	for _, want := range []string{"url: http://192.168.31.1\n", "name: home-router", "passwordSecret: home-router-password", "allowResources: [home-router]", "allowActions: [reboot]"} {
		if !strings.Contains(c.Snippet, want) {
			t.Errorf("snippet lacks %q:\n%s", want, c.Snippet)
		}
	}
	if !strings.Contains(c.SecretCommand, "umask 077; cat > /var/lib/lcm/secrets/home-router-password") || strings.Contains(c.SecretCommand, "password=") {
		t.Errorf("secret command: %q", c.SecretCommand)
	}
	if item(t, p, "monitor").State != onboard.StateWaiting || item(t, p, "reboot").State != onboard.StateWaiting {
		t.Errorf("items: %+v", p.Items)
	}

	conn := connection.Connection{Name: "home-router", Type: "xiaomi", URL: "http://192.168.31.1", PasswordSecret: "pw", AllowResources: []string{"other"}}
	p = mustPlan(t, &fakeHost{cfg: baseConfig(), conns: map[string]connection.Connection{"home-router": conn}}, d)
	if p.Validation.Valid || p.Connection.State != "resourceNotAllowed" || !strings.Contains(p.Connection.Snippet, "allowResources: [home-router, other]") || strings.Contains(p.Connection.Snippet, "192.168") {
		t.Errorf("connection: %+v", p.Connection)
	}
	if p.Connection.SecretCommand != "" {
		t.Error("an existing connection needs no new secret")
	}

	conn.AllowResources = []string{"home-router"}
	p = mustPlan(t, &fakeHost{cfg: baseConfig(), conns: map[string]connection.Connection{"home-router": conn}}, d)
	if !p.Validation.Valid || p.Connection.State != "actionNotAllowed" || item(t, p, "monitor").State != onboard.StateGranted || item(t, p, "reboot").State != onboard.StateWaiting {
		t.Errorf("%+v %+v", p.Connection, p.Items)
	}

	conn.AllowActions = []string{"reboot"}
	p = mustPlan(t, &fakeHost{cfg: baseConfig(), conns: map[string]connection.Connection{"home-router": conn}}, d)
	if !p.Validation.Valid || p.Connection.State != "ok" || p.Connection.Snippet != "" || item(t, p, "reboot").State != onboard.StateGranted {
		t.Errorf("%+v %+v", p.Connection, p.Items)
	}
}

func TestPlansAreReproducibleFromTheStoredDocument(t *testing.T) {
	// The detail page has only the stored document: its annotations carry
	// the grant that was asked for, so the same command comes back.
	d := managedDraft()
	d.RoutePrefix = "/web/"
	h := &fakeHost{cfg: baseConfig()}
	p := mustPlan(t, h, d)
	doc, err := model.DecodeResource([]byte(p.Documents[0].YAML))
	if err != nil {
		t.Fatal(err)
	}
	a := onboard.Assess(doc, h)
	if len(a.Commands) != 1 || a.Commands[0].Line != p.Commands[0].Line {
		t.Errorf("command %+v want %q", a.Commands, p.Commands[0].Line)
	}
	for _, k := range []string{"run", "deploy", "route"} {
		if item(t, onboard.Plan{Assessment: a}, k).State != onboard.StateWaiting {
			t.Errorf("%s should be waiting: %+v", k, a.Items)
		}
	}

	// The operator ran the command: the entry exists and everything flips.
	cfg := baseConfig()
	cfg.Services["web"] = hostsetup.ServiceGrant{Port: 3200, Runtimes: []string{"node24"}, Route: &hostsetup.RouteGrant{Prefix: "/web/"}}
	a = onboard.Assess(doc, &fakeHost{cfg: cfg})
	for _, it := range a.Items {
		if it.State == onboard.StateWaiting || len(a.Commands) != 0 {
			t.Errorf("after the grant: %+v %+v", it, a.Commands)
		}
	}

	// A route granted on the host that the document no longer asks for is
	// reported as unused, so the operator can take it back.
	plain := managedDraft()
	doc2, _ := model.DecodeResource([]byte(mustPlan(t, h, plain).Documents[0].YAML))
	a = onboard.Assess(doc2, &fakeHost{cfg: cfg})
	if it := item(t, onboard.Plan{Assessment: a}, "route"); it.State != onboard.StateUnused || it.Revoke == nil {
		t.Errorf("route: %+v", it)
	}
}

func TestRevokeCommandsParseBackAsGrants(t *testing.T) {
	g := hostsetup.ServiceGrant{
		Port: 3200, Runtimes: []string{"node24"}, Inputs: map[string]string{"b": "/srv/b", "a": "/srv/a"},
		Groups: []string{"g1"}, After: []string{"db.service"}, Wants: []string{"db.service"},
		Route: &hostsetup.RouteGrant{Prefix: "/x/"},
	}
	got := hostsetup.AllowCommand("web", g)
	want := "sudo bin/lcm host allow web --port 3200 --runtime node24 --input a=/srv/a --input b=/srv/b --group g1 --after db.service --wants db.service --route /x/"
	if got != want {
		t.Errorf("got %q\nwant %q", got, want)
	}
}

func TestServiceOutputItem(t *testing.T) {
	sysDraft := onboard.Draft{Kind: onboard.KindExisting, Name: "site", Adapter: "systemd", Unit: "site.service", Port: 8080}

	// A plain system unit waits for the host to list it, with the one command
	// that does.
	p := mustPlan(t, &fakeHost{cfg: baseConfig()}, sysDraft)
	out := item(t, p, "output")
	if out.State != onboard.StateWaiting || out.Via != onboard.ViaComponent || out.Command != onboard.CommandJournal || out.Revoke != nil {
		t.Fatalf("waiting: %+v", out)
	}
	var journal *onboard.Command
	for i := range p.Commands {
		if p.Commands[i].ID == onboard.CommandJournal {
			journal = &p.Commands[i]
		}
	}
	if journal == nil || journal.Line != "sudo bin/lcm host journal site.service" || len(journal.Items) != 1 || journal.Items[0] != "output" {
		t.Fatalf("commands: %+v", p.Commands)
	}

	// Once listed it is granted and can be taken back.
	cfg := baseConfig()
	cfg.Components.Journal = []string{"site.service"}
	out = item(t, mustPlan(t, &fakeHost{cfg: cfg}, sysDraft), "output")
	if out.State != onboard.StateGranted || out.Revoke == nil || out.Revoke.Command != "sudo bin/lcm host journal --remove site.service" {
		t.Fatalf("granted: %+v", out)
	}

	// The helper does the reading, so without the deploy component nothing
	// opens it and no command is offered.
	cfg = baseConfig()
	cfg.Components.Deploy = false
	p = mustPlan(t, &fakeHost{cfg: cfg}, sysDraft)
	if out = item(t, p, "output"); out.State != onboard.StateWaiting || out.Command != "" || out.Detail == nil || out.Detail.Code != "onboard.component.disabled" {
		t.Fatalf("no deploy: %+v", out)
	}

	// An unreadable host configuration leaves it unknown.
	if out = item(t, mustPlan(t, &fakeHost{err: errors.New("denied")}, sysDraft), "output"); out.State != onboard.StateUnknown {
		t.Fatalf("unreadable: %+v", out)
	}

	// User units and containers are read with the access LCM has.
	for _, d := range []onboard.Draft{
		{Kind: onboard.KindExisting, Name: "mine", Adapter: "systemd", Unit: "mine.service", Scope: "user"},
		{Kind: onboard.KindExisting, Name: "db", Adapter: "docker", Container: "db"},
	} {
		if out = item(t, mustPlan(t, &fakeHost{cfg: baseConfig()}, d), "output"); out.State != onboard.StateNotRequired || out.Detail == nil {
			t.Fatalf("%s: %+v", d.Name, out)
		}
	}

	// A managed service follows its grant to run; others have no item.
	managed := mustPlan(t, &fakeHost{cfg: baseConfig()}, managedDraft())
	if out = item(t, managed, "output"); out.State != onboard.StateWaiting || out.Command != "" {
		t.Fatalf("managed waiting: %+v", out)
	}
	cfg = baseConfig()
	cfg.Services["web"] = hostsetup.ServiceGrant{Port: 3200, Runtimes: []string{"node24"}}
	if out = item(t, mustPlan(t, &fakeHost{cfg: cfg}, managedDraft()), "output"); out.State != onboard.StateGranted {
		t.Fatalf("managed granted: %+v", out)
	}
	ext := mustPlan(t, &fakeHost{cfg: baseConfig()}, onboard.Draft{Kind: onboard.KindExternal, Name: "api", CheckAddress: "127.0.0.1:9000"})
	for _, it := range ext.Items {
		if it.Key == "output" {
			t.Fatalf("an external service has no output: %+v", it)
		}
	}
}
