package model_test

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/model"
)

const resourceHead = "apiVersion: lcm/v2\nkind: Resource\nmetadata: { name: app, labels: { tier: web } }\n"

const fullService = resourceHead + `spec:
  type: service
  adapter: systemd
  config:
    unit: app.service
    source:
      url: https://github.com/acme/app.git
      branch: main
      build: npm ci && npm run build
      timeout: 20m
    backup: { command: "tar czf /tmp/b.tgz /srv/app", timeout: 30m }
    jobs:
      reindex: { command: "app reindex", timeout: 10m }
  relations:
    - { type: dependsOn, target: db }
  checks:
    - { name: http, type: http, props: { url: "http://127.0.0.1:8080/health" } }
`

func TestDecodeServiceResource(t *testing.T) {
	r, err := model.DecodeResource([]byte(fullService))
	if err != nil {
		t.Fatal(err)
	}
	if r.DocKind() != model.KindResource || r.DocName() != "app" {
		t.Fatalf("header: %v %v", r.DocKind(), r.DocName())
	}
	cfg, ok := r.Service()
	if !ok {
		t.Fatalf("config = %T", r.Spec.Config)
	}
	if _, ok := r.Machine(); ok {
		t.Fatal("service resource reported a machine config")
	}
	if cfg.Scope != "system" {
		t.Fatalf("defaults not applied: %+v", cfg)
	}
	rt := cfg.Runtime(r.Spec.Adapter)
	if rt.Type != model.RuntimeSystemd || rt.Unit != "app.service" || rt.EffectiveScope() != model.ScopeSystem {
		t.Fatalf("runtime = %+v", rt)
	}
	if cfg.Source.URL != "https://github.com/acme/app.git" || cfg.Source.EffectiveTimeout() != 20*time.Minute {
		t.Fatalf("source = %+v", cfg.Source)
	}
	if cfg.Jobs["reindex"].EffectiveTimeout() != 10*time.Minute || cfg.Backup.EffectiveTimeout() != 30*time.Minute {
		t.Fatalf("command timeouts wrong")
	}
	if r.Spec.Checks[0].Props["url"] != "http://127.0.0.1:8080/health" {
		t.Fatalf("check props = %v", r.Spec.Checks[0].Props)
	}
	if r.Spec.Relations[0] != (model.Relation{Type: model.RelationDependsOn, Target: "db"}) {
		t.Fatalf("relations = %v", r.Spec.Relations)
	}

	b, err := model.Encode(r)
	if err != nil {
		t.Fatal(err)
	}
	r2, err := model.DecodeResource(b)
	if err != nil {
		t.Fatalf("round trip: %v\n%s", err, b)
	}
	if !reflect.DeepEqual(r, r2) {
		t.Fatalf("round trip changed the document:\n%+v\n%+v", r, r2)
	}
	b2, err := model.Encode(r2)
	if err != nil || string(b) != string(b2) {
		t.Fatalf("canonical form not stable: %v\n%s\n%s", err, b, b2)
	}

	// json.Unmarshal goes through the same strict typed decoding.
	var r3 model.Resource
	if err := json.Unmarshal(b, &r3); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(r, &r3) {
		t.Fatalf("json.Unmarshal differs:\n%+v\n%+v", r, &r3)
	}
	bad := strings.Replace(string(b), `"unit":`, `"image":"x","unit":`, 1)
	if err := json.Unmarshal([]byte(bad), &r3); err == nil || !strings.Contains(err.Error(), "field image not found") {
		t.Fatalf("unknown config field via json: %v", err)
	}
}

func TestDecodeServiceAdapters(t *testing.T) {
	head := resourceHead + "spec:\n  type: service\n"
	ok := map[string]string{
		"systemd user":  "adapter: systemd\n  config: { unit: app.service, scope: user }",
		"timer":         "adapter: systemd\n  config: { unit: backup@1.timer }",
		"docker":        "adapter: docker\n  config: { container: my_app-1 }",
		"compose":       "adapter: compose\n  config: { project: shop, file: /srv/shop/compose.yaml }",
		"command":       "adapter: command\n  config: { start: ./run.sh, stop: ./stop.sh }",
		"command all":   "adapter: command\n  config: { start: a, stop: b, restart: c, status: d }",
		"external":      "adapter: external",
		"external {}":   "adapter: external\n  config: {}",
		"command empty": "adapter: command\n  config: { start: a, stop: b, status: '' }",
	}
	for name, body := range ok {
		t.Run("ok/"+name, func(t *testing.T) {
			if _, err := model.DecodeResource([]byte(head + "  " + body + "\n")); err != nil {
				t.Fatal(err)
			}
		})
	}

	bad := []struct{ name, body, path, msg string }{
		{"missing adapter", "config: { unit: a.service }", "spec.adapter", "required"},
		{"unknown adapter", "adapter: kube", "spec.adapter", "one of systemd, docker"},
		{"machine adapter", "adapter: local", "spec.adapter", "for type service"},
		{"systemd no unit", "adapter: systemd", "spec.config.unit", "required"},
		{"systemd bad unit", "adapter: systemd\n  config: { unit: 'a b.service' }", "spec.config.unit", "unit name"},
		{"systemd option-like unit", "adapter: systemd\n  config: { unit: '-h.service' }", "spec.config.unit", "unit name"},
		{"systemd no suffix", "adapter: systemd\n  config: { unit: app }", "spec.config.unit", "unit name"},
		{"systemd bad scope", "adapter: systemd\n  config: { unit: a.service, scope: global }", "spec.config.scope", "system or user"},
		{"systemd with container", "adapter: systemd\n  config: { unit: a.service, container: c }", "spec.config.container", "not valid for adapter systemd"},
		{"docker no container", "adapter: docker", "spec.config.container", "required"},
		{"docker bad container", "adapter: docker\n  config: { container: '/etc' }", "spec.config.container", "invalid"},
		{"docker with unit", "adapter: docker\n  config: { container: c, unit: a.service }", "spec.config.unit", "not valid"},
		{"compose no project", "adapter: compose\n  config: { file: /a.yml }", "spec.config.project", "required"},
		{"compose relative file", "adapter: compose\n  config: { project: p, file: a.yml }", "spec.config.file", "absolute"},
		{"compose unclean file", "adapter: compose\n  config: { project: p, file: /srv/../a.yml }", "spec.config.file", "absolute"},
		{"compose upper project", "adapter: compose\n  config: { project: P, file: /a.yml }", "spec.config.project", "lowercase"},
		{"command with scope", "adapter: command\n  config: { start: x, scope: user }", "spec.config.scope", "not valid"},
		{"external with unit", "adapter: external\n  config: { unit: a.service }", "spec.config.unit", "not valid"},
		{"connection", "adapter: external\n  connection: home", "spec.connection", "not valid for type service"},
	}
	for _, tt := range bad {
		t.Run(tt.name, func(t *testing.T) {
			_, err := model.DecodeResource([]byte(head + "  " + tt.body + "\n"))
			assertIssue(t, err, tt.path, tt.msg)
		})
	}

	t.Run("unknown config field", func(t *testing.T) {
		_, err := model.DecodeResource([]byte(head + "  adapter: systemd\n  config:\n    unit: a.service\n    image: x\n"))
		// The strict decoder reports the line in the whole document.
		assertIssue(t, err, "", "line 9: field image not found in type model.ServiceConfig")
	})
	t.Run("v1 runtime block", func(t *testing.T) {
		_, err := model.DecodeResource([]byte(head + "  adapter: systemd\n  config:\n    runtime: { type: systemd }\n"))
		// runtime is now the runtime name of a managed service.
		assertIssue(t, err, "", "line 8: cannot unmarshal !!map into string")
	})
}

func TestValidateServiceConfigFields(t *testing.T) {
	head := resourceHead + "spec:\n  type: service\n  adapter: external\n"
	cfg := func(s string) string { return head + "  config: " + s + "\n" }
	bad := []struct{ name, doc, path, msg string }{
		{"name", "apiVersion: lcm/v2\nkind: Resource\nmetadata: { name: Bad_Name }\nspec: { type: service, adapter: external }\n", "metadata.name", "lowercase"},
		{"source no url", cfg("{ source: { branch: main } }"), "spec.config.source.url", "required"},
		{"source relative path", cfg("{ source: { url: srv/app, branch: main } }"), "spec.config.source.url", "absolute path"},
		{"source unclean path", cfg("{ source: { url: /srv/../app, branch: main } }"), "spec.config.source.url", "clean absolute"},
		{"source credentials", cfg("{ source: { url: 'https://user:tok@example.com/a.git', branch: main } }"), "spec.config.source.url", "credentials"},
		{"source option-like url", cfg("{ source: { url: '--upload-pack=x', branch: main } }"), "spec.config.source.url", "'-'"},
		{"source remote helper", cfg("{ source: { url: 'ext::sh -c x', branch: main } }"), "spec.config.source.url", "spaces"},
		{"source helper scheme", cfg("{ source: { url: 'fd::17', branch: main } }"), "spec.config.source.url", "remote helpers"},
		{"source unknown scheme", cfg("{ source: { url: 'ftp://example.com/a.git', branch: main } }"), "spec.config.source.url", "schemes"},
		{"source relative file url", cfg("{ source: { url: 'file://srv/app', branch: main } }"), "spec.config.source.url", "absolute path"},
		{"source legacy repo", cfg("{ source: { url: /srv/app, repo: /var/lib/lcm/work/app, branch: main } }"), "spec.config.source.repo", "replaced by source.url"},
		{"source legacy remote", cfg("{ source: { url: /srv/app, remote: origin, branch: main } }"), "spec.config.source.remote", "replaced by source.url"},
		{"source no branch", cfg("{ source: { url: /srv/app } }"), "spec.config.source.branch", "required"},
		{"source option-like branch", cfg("{ source: { url: /srv/app, branch: '--upload-pack=x' } }"), "spec.config.source.branch", "invalid"},
		{"source dotdot branch", cfg("{ source: { url: /srv/app, branch: a..b } }"), "spec.config.source.branch", "invalid"},
		{"source timeout", cfg("{ source: { url: /srv/app, branch: main, timeout: -1m } }"), "spec.config.source.timeout", "negative"},
		{"source unknown field", cfg("{ source: { url: /srv/app, branch: main, tag: v1 } }"), "", "field tag not found"},
		{"backup empty", cfg("{ backup: { timeout: 1m } }"), "spec.config.backup.command", "required"},
		{"job name", cfg("{ jobs: { Bad: { command: x } } }"), "spec.config.jobs.Bad", "job names"},
		{"job empty", cfg("{ jobs: { ok: { command: '' } } }"), "spec.config.jobs.ok.command", "required"},
		{"too many jobs", cfg("{ jobs: {" + manyJobs() + "} }"), "spec.config.jobs", "at most"},
		{"host removed", head + "  host: local\n", "", "field host not found"},
		{"dependsOn removed", head + "  dependsOn: [db]\n", "", "field dependsOn not found"},
		{"check dup", head + "  checks: [{ name: a, type: tcp }, { name: a, type: tcp }]\n", "spec.checks[1].name", "duplicate"},
		{"check timeout", head + "  checks: [{ name: a, type: tcp, interval: 5s, timeout: 10s }]\n", "spec.checks[0].timeout", "shorter"},
		{"check props keys", head + "  checks: [{ name: a, type: tcp, props: { x: { true: 1 } } }]\n", "spec.checks[0].props", "string keys"},
	}
	for _, tt := range bad {
		t.Run(tt.name, func(t *testing.T) {
			_, err := model.DecodeResource([]byte(tt.doc))
			assertIssue(t, err, tt.path, tt.msg)
		})
	}
}

func TestServiceSourceURLs(t *testing.T) {
	head := resourceHead + "spec:\n  type: service\n  adapter: external\n  config: { source: { branch: main, url: "
	for _, u := range []string{
		"https://github.com/acme/app.git", "ssh://git@github.com/acme/app.git", "git@github.com:acme/app.git",
		"host:repo", "file:///srv/app", "/home/dev/app", "git://example.com/app",
	} {
		if _, err := model.DecodeResource([]byte(head + "'" + u + "' } }\n")); err != nil {
			t.Errorf("%s: %v", u, err)
		}
	}

	local := map[string]string{"/srv/app": "/srv/app", "file:///srv/app/": "/srv/app", "FILE:///x": "/x"}
	for u, want := range local {
		if got, ok := model.LocalRepoPath(u); !ok || got != want {
			t.Errorf("LocalRepoPath(%q) = %q %v", u, got, ok)
		}
	}
	for _, u := range []string{"https://example.com/srv/app", "git@host:/srv/app", "file://relative"} {
		if p, ok := model.LocalRepoPath(u); ok {
			t.Errorf("LocalRepoPath(%q) = %q", u, p)
		}
	}

	within := map[[2]string]bool{
		{"/var/lib/lcm/work", "/var/lib/lcm/work"}:     true,
		{"/var/lib/lcm/work/app", "/var/lib/lcm/work"}: true,
		{"/var/lib/lcm/work/", "/var/lib/lcm/work"}:    true,
		{"/var/lib/lcm/workshop", "/var/lib/lcm/work"}: false,
		{"/var/lib/lcm", "/var/lib/lcm/work"}:          false,
		{"/x", "/"}:                                    true,
	}
	for in, want := range within {
		if got := model.PathWithin(in[0], in[1]); got != want {
			t.Errorf("PathWithin(%q, %q) = %v", in[0], in[1], got)
		}
	}
}

func manyJobs() string {
	var b strings.Builder
	for i := range model.MaxJobs + 1 {
		if i > 0 {
			b.WriteString(", ")
		}
		fmt.Fprintf(&b, "j%d: { command: x }", i)
	}
	return b.String()
}

func TestRelations(t *testing.T) {
	head := resourceHead + "spec:\n  type: service\n  adapter: external\n  relations:\n"
	ok := head + "    - { type: dependsOn, target: db }\n    - { type: runsOn, target: host }\n    - { type: controlPath, target: router }\n    - { type: runsOn, target: db }\n"
	if _, err := model.DecodeResource([]byte(ok)); err != nil {
		t.Fatal(err)
	}
	bad := []struct{ name, rels, path, msg string }{
		{"type", "    - { type: uses, target: db }\n", "spec.relations[0].type", "must be one of"},
		{"no type", "    - { target: db }\n", "spec.relations[0].type", "required"},
		{"self", "    - { type: dependsOn, target: app }\n", "spec.relations[0].target", "itself"},
		{"dup", "    - { type: dependsOn, target: db }\n    - { type: dependsOn, target: db }\n", "spec.relations[1]", "duplicate"},
		{"name", "    - { type: dependsOn, target: 'Bad Name' }\n", "spec.relations[0].target", "invalid"},
		{"field", "    - { type: dependsOn, target: db, weight: 1 }\n", "", "field weight not found"},
	}
	for _, tt := range bad {
		t.Run(tt.name, func(t *testing.T) {
			_, err := model.DecodeResource([]byte(head + tt.rels))
			assertIssue(t, err, tt.path, tt.msg)
		})
	}
}

func TestMachineResource(t *testing.T) {
	base := "apiVersion: lcm/v2\nkind: Resource\nmetadata: {name: workstation}\nspec:\n  type: machine\n  adapter: local\n"
	r, err := model.DecodeResource([]byte(base))
	if err != nil {
		t.Fatal(err)
	}
	cfg, ok := r.Machine()
	if !ok || cfg.Interval.D() != 30*time.Second || cfg.StaleAfter.D() != 90*time.Second || cfg.Filesystems[0] != "/" ||
		cfg.Thresholds != (model.MachineThresholds{CPUPercent: 90, MemoryPercent: 90, DiskPercent: 90, Consecutive: 3, Hysteresis: 5}) {
		t.Fatalf("defaults: %+v", cfg)
	}
	b, err := model.Encode(r)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = model.DecodeResource(b); err != nil {
		t.Fatal(err)
	}
	bad := map[string]string{
		"config: {interval: 1ms}":                       "spec.config.interval",
		"config: {journal: true}":                       "spec.config.units",
		"config: {units: [--danger.service]}":           "spec.config.units[0]",
		"config: {filesystems: [/tmp/../etc]}":          "spec.config.filesystems[0]",
		"config: {thresholds: {cpuPercent: .nan}}":      "spec.config.thresholds.cpuPercent",
		"config: {thresholds: {hysteresis: 95}}":        "spec.config.thresholds.hysteresis",
		"config: {interval: 10s, staleAfter: 15s}":      "spec.config.staleAfter",
		"connection: x":                                 "spec.connection",
		"config: {host: ssh}":                           "",
		"config: {thresholds: {consecutive: 500}}":      "spec.config.thresholds.consecutive",
		"config: {interfaces: [this-name-is-too-long]}": "spec.config.interfaces[0]",
	}
	for body, path := range bad {
		_, err := model.DecodeResource([]byte(base + "  " + body + "\n"))
		if err == nil {
			t.Errorf("accepted %s", body)
			continue
		}
		if path != "" {
			assertIssue(t, err, path, "")
		}
	}
	if _, err := model.DecodeResource([]byte(strings.Replace(base, "adapter: local", "adapter: ssh", 1))); err == nil {
		t.Fatal("remote machine accepted")
	}
}

func TestRouterResource(t *testing.T) {
	base := "apiVersion: lcm/v2\nkind: Resource\nmetadata: {name: router}\nspec:\n  type: router\n  adapter: xiaomi\n"
	r, err := model.DecodeResource([]byte(base + "  connection: home-router\n"))
	if err != nil {
		t.Fatal(err)
	}
	cfg, ok := r.Router()
	if !ok || cfg.Interval.D() != time.Minute || cfg.StaleAfter.D() != 3*time.Minute ||
		cfg.Thresholds != (model.RouterThresholds{CPUPercent: 90, MemoryPercent: 90, Consecutive: 3, Hysteresis: 5}) {
		t.Fatalf("defaults: %+v", cfg)
	}
	if r.Spec.Connection != "home-router" {
		t.Fatalf("connection = %q", r.Spec.Connection)
	}
	bad := []struct{ body, path, msg string }{
		{"", "spec.connection", "required"},
		{"  connection: Home_Router\n", "spec.connection", "connection name"},
		{"  connection: r\n  config: {interval: 10s}\n", "spec.config.interval", "between 15s and 1h"},
		{"  connection: r\n  config: {interval: 2h}\n", "spec.config.interval", "between"},
		{"  connection: r\n  config: {thresholds: {memoryPercent: 120}}\n", "spec.config.thresholds.memoryPercent", "at most 100"},
		{"  connection: r\n  config: {thresholds: {diskPercent: 50}}\n", "", "field diskPercent not found"},
		{"  connection: r\n  config: {url: http://x}\n", "", "field url not found"},
	}
	for _, tt := range bad {
		t.Run(tt.body, func(t *testing.T) {
			_, err := model.DecodeResource([]byte(base + tt.body))
			assertIssue(t, err, tt.path, tt.msg)
		})
	}
}

func TestResourceTypeErrors(t *testing.T) {
	head := "apiVersion: lcm/v2\nkind: Resource\nmetadata: { name: x }\n"
	_, err := model.DecodeResource([]byte(head + "spec: { type: printer, adapter: cups, config: { a: 1 }, checks: [{ name: Bad, type: tcp }] }\n"))
	assertIssue(t, err, "spec.type", "must be one of service, machine, router")
	// The rest of the document is still checked.
	assertIssue(t, err, "spec.checks[0].name", "lowercase")
	_, err = model.DecodeResource([]byte(head + "spec: {}\n"))
	assertIssue(t, err, "spec.type", "required")

	_, err = model.Decode([]byte("apiVersion: lcm/v1\nkind: Service\nmetadata: { name: x }\n"))
	assertIssue(t, err, "apiVersion", "no longer accepted")
	_, err = model.Decode([]byte("apiVersion: lcm/v2\nkind: Service\nmetadata: { name: x }\n"))
	assertIssue(t, err, "kind", "Resource")
	if _, err := model.DecodeResource([]byte(validPolicy)); err == nil {
		t.Fatal("DecodeResource accepted a policy")
	}
	if _, err := model.DecodePolicy([]byte(fullService)); err == nil {
		t.Fatal("DecodePolicy accepted a resource")
	}
	if err := model.ValidateResource(&model.Resource{
		Header: model.Header{APIVersion: model.APIVersion, Kind: model.KindResource, Metadata: model.Metadata{Name: "x"}},
		Spec:   model.ResourceSpec{Type: model.ResourceService, Adapter: "external"},
	}); err == nil || !strings.Contains(err.Error(), "spec.config: is required") {
		t.Fatalf("missing config: %v", err)
	}
}

func TestResourceTypes(t *testing.T) {
	types := model.ResourceTypes()
	if len(types) != 3 || types[0].Type != "service" || types[2].Type != "router" || !types[2].NeedsConnection || types[0].NeedsConnection {
		t.Fatalf("types = %+v", types)
	}
	if len(types[0].Adapters) != 6 || types[1].Adapters[0] != "local" || types[2].Adapters[0] != "xiaomi" {
		t.Fatalf("adapters = %+v", types)
	}
	types[0].Adapters[0] = "changed"
	if model.ResourceTypes()[0].Adapters[0] != "systemd" {
		t.Fatal("descriptors share the registry's slices")
	}
}

func TestEncodeYAML(t *testing.T) {
	r, err := model.DecodeResource([]byte(fullService))
	if err != nil {
		t.Fatal(err)
	}
	y, err := model.EncodeYAML(r)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(y), "apiVersion: lcm/v2\nkind: Resource\n") || !strings.Contains(string(y), "  config:\n    unit: app.service\n") {
		t.Fatalf("yaml:\n%s", y)
	}
	r2, err := model.DecodeResource(y)
	if err != nil || !reflect.DeepEqual(r, r2) {
		t.Fatalf("yaml round trip: %v", err)
	}
}

const managedService = resourceHead + `spec:
  type: service
  adapter: managed
  config:
    source: { url: https://github.com/acme/app.git, branch: main, build: npm ci && npm run build, timeout: 30m }
    artifact: dist/
    runtime: node24
    start: server/main.mjs
    startArgs: [--port-from-env, mode=prod]
    migrate: [node, scripts/migrate.mjs]
    keepReleases: 5
`

func TestManagedService(t *testing.T) {
	r, err := model.DecodeResource([]byte(managedService))
	if err != nil {
		t.Fatal(err)
	}
	cfg, _ := r.Service()
	if cfg.Artifact != "dist" || cfg.RuntimeName != "node24" || cfg.Start != "server/main.mjs" ||
		!reflect.DeepEqual(cfg.StartArgs, []string{"--port-from-env", "mode=prod"}) ||
		!reflect.DeepEqual(cfg.Migrate, []string{"node", "scripts/migrate.mjs"}) || cfg.EffectiveKeepReleases() != 5 {
		t.Fatalf("config = %+v", cfg)
	}
	if rt := cfg.Runtime(r.Spec.Adapter); rt.Type != model.RuntimeManaged || rt.Start != "server/main.mjs" {
		t.Fatalf("runtime = %+v", rt)
	}
	b, err := model.Encode(r)
	if err != nil {
		t.Fatal(err)
	}
	if r2, err := model.DecodeResource(b); err != nil || !reflect.DeepEqual(r, r2) {
		t.Fatalf("round trip: %v\n%s", err, b)
	}

	minimal := strings.Replace(managedService, "    runtime: node24\n", "", 1)
	minimal = strings.Replace(minimal, "    migrate: [node, scripts/migrate.mjs]\n    keepReleases: 5\n", "", 1)
	r, err = model.DecodeResource([]byte(strings.Replace(minimal, "artifact: dist/", "artifact: .", 1)))
	if err != nil {
		t.Fatal(err)
	}
	if cfg, _ := r.Service(); cfg.EffectiveKeepReleases() != model.DefaultKeepReleases || cfg.Artifact != "." {
		t.Fatalf("defaults = %+v", cfg)
	}

	many := "[" + strings.TrimSuffix(strings.Repeat("a,", 33), ",") + "]"
	bad := []struct{ name, from, to, path, msg string }{
		{"no source", "    source: { url: https://github.com/acme/app.git, branch: main, build: npm ci && npm run build, timeout: 30m }\n", "", "spec.config.source", "required for adapter managed"},
		{"no build", "build: npm ci && npm run build, ", "", "spec.config.source.build", "required for adapter managed"},
		{"install", "timeout: 30m }", "timeout: 30m, install: ./install.sh }", "spec.config.source.install", "helper installs"},
		{"long timeout", "timeout: 30m", "timeout: 3h", "spec.config.source.timeout", "at most 2h0m0s"},
		{"no artifact", "    artifact: dist/\n", "", "spec.config.artifact", "required"},
		{"absolute artifact", "artifact: dist/", "artifact: /srv/dist", "spec.config.artifact", "not absolute"},
		{"dotdot artifact", "artifact: dist/", "artifact: a/../../b", "spec.config.artifact", "build tree"},
		{"spaced artifact", "artifact: dist/", "artifact: 'my dist'", "spec.config.artifact", "build tree"},
		{"no start", "    start: server/main.mjs\n", "", "spec.config.start", "required"},
		{"dot start", "start: server/main.mjs", "start: .", "spec.config.start", "release-relative"},
		{"command start", "start: server/main.mjs", "start: 'node server.js'", "spec.config.start", "release-relative"},
		{"start arg", "mode=prod", "'$(id)'", "spec.config.startArgs", "may only contain"},
		{"many start args", "[--port-from-env, mode=prod]", many, "spec.config.startArgs", "at most 32"},
		{"runtime name", "runtime: node24", "runtime: Node", "spec.config.runtime", "runtime name"},
		{"empty migrate", "[node, scripts/migrate.mjs]", "[]", "spec.config.migrate", "must name a program"},
		{"migrate program", "[node, scripts/migrate.mjs]", "['/usr/bin/node', x]", "spec.config.migrate", "must start with"},
		{"keepReleases", "keepReleases: 5", "keepReleases: 1", "spec.config.keepReleases", "between 2 and 20"},
		{"status", "    keepReleases: 5\n", "    keepReleases: 5\n    status: 'true'\n", "spec.config.status", "not valid for adapter managed"},
		{"unit", "    keepReleases: 5\n", "    keepReleases: 5\n    unit: app.service\n", "spec.config.unit", "not valid for adapter managed"},
		{"long name", "name: app,", "name: " + strings.Repeat("a", 28) + ",", "metadata.name", "at most 27"},
		{"lcm name", "name: app,", "name: lcm-web,", "metadata.name", `must not start with "lcm"`},
	}
	for _, tt := range bad {
		t.Run(tt.name, func(t *testing.T) {
			if !strings.Contains(managedService, tt.from) {
				t.Fatalf("fixture lacks %q", tt.from)
			}
			_, err := model.DecodeResource([]byte(strings.Replace(managedService, tt.from, tt.to, 1)))
			assertIssue(t, err, tt.path, tt.msg)
		})
	}

	// The managed fields belong to the managed adapter only.
	for _, field := range []string{"artifact: dist", "startArgs: [a]", "runtime: node24", "migrate: [node]", "keepReleases: 3",
		"publish: { dir: . }", "limits: { memoryMax: 1G }"} {
		name, _, _ := strings.Cut(field, ":")
		doc := resourceHead + "spec:\n  type: service\n  adapter: systemd\n  config: { unit: app.service, " + field + " }\n"
		_, err := model.DecodeResource([]byte(doc))
		assertIssue(t, err, "spec.config."+name, "not valid for adapter systemd")
	}
}

const publishService = managedService + `    publish: { dir: client/dist/, retain: [assets/, provided-music/], retainDays: 30 }
    limits: { memoryHigh: 768M, memoryMax: 1G, stopTimeout: 60s }
`

func TestManagedPublishAndLimits(t *testing.T) {
	r, err := model.DecodeResource([]byte(publishService))
	if err != nil {
		t.Fatal(err)
	}
	cfg, _ := r.Service()
	if p := cfg.Publish; p == nil || p.Dir != "client/dist" || !reflect.DeepEqual(p.Retain, []string{"assets/", "provided-music/"}) || p.EffectiveRetainDays() != 30 {
		t.Fatalf("publish = %+v", cfg.Publish)
	}
	if l := cfg.Limits; l == nil || l.MemoryHigh != "768M" || l.MemoryMax != "1G" || l.StopTimeout.D() != time.Minute {
		t.Fatalf("limits = %+v", cfg.Limits)
	}
	b, err := model.Encode(r)
	if err != nil {
		t.Fatal(err)
	}
	if r2, err := model.DecodeResource(b); err != nil || !reflect.DeepEqual(r, r2) {
		t.Fatalf("round trip: %v\n%s", err, b)
	}
	if (model.Publish{Dir: "."}).EffectiveRetainDays() != model.DefaultRetainDays {
		t.Fatal("retainDays has no default")
	}

	// Without start the service only publishes: nothing that configures a
	// process may be set.
	static := strings.Replace(publishService, "    start: server/main.mjs\n    startArgs: [--port-from-env, mode=prod]\n    migrate: [node, scripts/migrate.mjs]\n", "", 1)
	static = strings.Replace(static, "    limits: { memoryHigh: 768M, memoryMax: 1G, stopTimeout: 60s }\n", "", 1)
	if r, err := model.DecodeResource([]byte(strings.Replace(static, "dir: client/dist/", "dir: .", 1))); err != nil {
		t.Fatalf("static only: %v", err)
	} else if cfg, _ := r.Service(); cfg.Start != "" || cfg.Publish.Dir != "." {
		t.Fatalf("static only = %+v", cfg)
	}
	for _, tt := range []struct{ name, add, path string }{
		{"startArgs", "    startArgs: [a]\n", "spec.config.startArgs"},
		{"migrate", "    migrate: [node]\n", "spec.config.migrate"},
		{"limits", "    limits: { memoryMax: 1G }\n", "spec.config.limits"},
	} {
		t.Run("static "+tt.name, func(t *testing.T) {
			_, err := model.DecodeResource([]byte(static + tt.add))
			assertIssue(t, err, tt.path, "needs start")
		})
	}
	noPublish := strings.Replace(static, "    publish: { dir: client/dist/, retain: [assets/, provided-music/], retainDays: 30 }\n", "", 1)
	_, err = model.DecodeResource([]byte(noPublish))
	assertIssue(t, err, "spec.config.start", "required unless publish is set")

	many := "[" + strings.TrimSuffix(strings.Repeat("a/,", 17), ",") + "]"
	bad := []struct{ from, to, path, msg string }{
		{"dir: client/dist/", "dir: /srv/www", "spec.config.publish.dir", "directory of the release"},
		{"dir: client/dist/", "dir: ../www", "spec.config.publish.dir", "directory of the release"},
		{"dir: client/dist/, ", "", "spec.config.publish.dir", "directory of the release"},
		{"retain: [assets/, provided-music/]", "retain: [assets]", "spec.config.publish.retain", `ending with "/"`},
		{"retain: [assets/, provided-music/]", "retain: [./]", "spec.config.publish.retain", `ending with "/"`},
		{"retain: [assets/, provided-music/]", "retain: [.cache/]", "spec.config.publish.retain", `starts with "."`},
		{"retain: [assets/, provided-music/]", "retain: [a/.b/]", "spec.config.publish.retain", `starts with "."`},
		{"retain: [assets/, provided-music/]", "retain: [../x/]", "spec.config.publish.retain", `ending with "/"`},
		{"retain: [assets/, provided-music/]", "retain: [assets/, assets/]", "spec.config.publish.retain", "listed twice"},
		{"retain: [assets/, provided-music/]", "retain: " + many, "spec.config.publish.retain", "at most 16"},
		{"retainDays: 30", "retainDays: 91", "spec.config.publish.retainDays", "between 1 and 90"},
		{"retainDays: 30", "retainDays: -1", "spec.config.publish.retainDays", "between 1 and 90"},
		{"retain: [assets/, provided-music/], ", "", "spec.config.publish.retainDays", "needs retain"},
		{"memoryHigh: 768M", "memoryHigh: 768", "spec.config.limits.memoryHigh", "size such as"},
		{"memoryHigh: 768M", "memoryHigh: 768m", "spec.config.limits.memoryHigh", "size such as"},
		{"memoryHigh: 768M", "memoryHigh: 0M", "spec.config.limits.memoryHigh", "size such as"},
		{"memoryHigh: 768M", "memoryHigh: 1023K", "spec.config.limits.memoryHigh", "between 1M and 16G"},
		{"memoryMax: 1G", "memoryMax: 17G", "spec.config.limits.memoryMax", "between 1M and 16G"},
		{"memoryMax: 1G", "memoryMax: 1T", "spec.config.limits.memoryMax", "size such as"},
		{"memoryMax: 1G", "memoryMax: 512M", "spec.config.limits.memoryHigh", "not be larger than memoryMax"},
		{"stopTimeout: 60s", "stopTimeout: 500ms", "spec.config.limits.stopTimeout", "between 1s and 10m0s"},
		{"stopTimeout: 60s", "stopTimeout: 11m", "spec.config.limits.stopTimeout", "between 1s and 10m0s"},
		{"stopTimeout: 60s", "stopTimeout: 1500ms", "spec.config.limits.stopTimeout", "whole seconds"},
		{"stopTimeout: 60s", "stopTimeout: 60s, swap: 1G", "", "field swap not found"},
	}
	for _, tt := range bad {
		t.Run(tt.to, func(t *testing.T) {
			if !strings.Contains(publishService, tt.from) {
				t.Fatalf("fixture lacks %q", tt.from)
			}
			_, err := model.DecodeResource([]byte(strings.Replace(publishService, tt.from, tt.to, 1)))
			assertIssue(t, err, tt.path, tt.msg)
		})
	}
	// The bounds themselves are accepted.
	for _, ok := range []string{"memoryHigh: 1M, memoryMax: 16G, stopTimeout: 1s", "memoryMax: 16384M, stopTimeout: 10m", "memoryHigh: 1024K"} {
		doc := strings.Replace(publishService, "memoryHigh: 768M, memoryMax: 1G, stopTimeout: 60s", ok, 1)
		if _, err := model.DecodeResource([]byte(doc)); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	if n, ok := model.UnitSize("768M"); !ok || n != 768<<20 {
		t.Fatalf("UnitSize(768M) = %d %v", n, ok)
	}
}

const routeService = resourceHead + `spec:
  type: service
  adapter: external
  config:
    route:
      proxy:
        - { path: api/, upstream: /api/, bodyLimit: 3m, cookiePath: true, category: api }
        - { path: socket.io/, upstream: /socket.io/, websocket: true, timeout: 75s, category: socket }
      static: { spa: true, notFound: 404.html, immutable: [assets/] }
      redirects: [{ from: en/, to: /, code: 301 }]
      headers: { csp: "default-src 'self'" }
`

func TestServiceRoute(t *testing.T) {
	r, err := model.DecodeResource([]byte(routeService))
	if err != nil {
		t.Fatal(err)
	}
	cfg, _ := r.Service()
	if cfg.Route == nil || len(cfg.Route.Proxy) != 2 || !cfg.Route.Static.SPA || cfg.Route.Headers.CSP != "default-src 'self'" {
		t.Fatalf("route = %+v", cfg.Route)
	}
	b, err := model.Encode(r)
	if err != nil {
		t.Fatal(err)
	}
	if r2, err := model.DecodeResource(b); err != nil || !reflect.DeepEqual(r, r2) {
		t.Fatalf("round trip: %v\n%s", err, b)
	}

	// The section is valid for every adapter.
	for _, adapter := range []string{"systemd", "docker", "compose", "command"} {
		doc := strings.Replace(routeService, "adapter: external", "adapter: "+adapter, 1)
		switch adapter {
		case "systemd":
			doc = strings.Replace(doc, "config:\n", "config:\n    unit: app.service\n", 1)
		case "docker":
			doc = strings.Replace(doc, "config:\n", "config:\n    container: app\n", 1)
		case "compose":
			doc = strings.Replace(doc, "config:\n", "config:\n    project: app\n    file: /srv/app/compose.yaml\n", 1)
		case "command":
			doc = strings.Replace(doc, "config:\n", "config:\n    start: app start\n", 1)
		}
		if _, err := model.DecodeResource([]byte(doc)); err != nil {
			t.Errorf("%s: %v", adapter, err)
		}
	}

	head := resourceHead + "spec:\n  type: service\n  adapter: external\n  config:\n    route:\n"
	bad := []struct{ name, route, path, msg string }{
		{"proxy path", "      proxy: [{ path: '../x/', upstream: / }]\n", "spec.config.route.proxy[0].path", ""},
		{"unknown category", "      proxy: [{ path: api/, upstream: /, category: other }]\n", "spec.config.route.proxy[0].category", ""},
		{"body limit", "      proxy: [{ path: api/, upstream: /, bodyLimit: 65m }]\n", "spec.config.route.proxy[0].bodyLimit", ""},
		{"redirect code", "      redirects: [{ from: a/, to: /, code: 200 }]\n", "spec.config.route.redirects[0].code", ""},
		{"csp injection", "      headers: { csp: \"default-src 'self'; }\" }\n", "spec.config.route.headers.csp", ""},
		{"unknown field", "      proxy: [{ path: api/, upstream: /, regex: x }]\n", "", "field regex not found"},
		{"unknown section", "      upstreams: []\n", "", "field upstreams not found"},
	}
	for _, tt := range bad {
		t.Run(tt.name, func(t *testing.T) {
			_, err := model.DecodeResource([]byte(head + tt.route))
			assertIssue(t, err, tt.path, tt.msg)
		})
	}
}
