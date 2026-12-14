package config

import (
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func load(t *testing.T, e map[string]string, args ...string) (Config, error) {
	t.Helper()
	c, err := FromEnv(env(e))
	if err != nil {
		return Config{}, err
	}
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	c.RegisterFlags(fs)
	if err := fs.Parse(args); err != nil {
		return Config{}, err
	}
	return c, c.Validate()
}

func TestDefaults(t *testing.T) {
	c, err := load(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	if want := Default(); !reflect.DeepEqual(c, want) {
		t.Fatalf("got %+v, want %+v", c, want)
	}
	if c.Listen != "127.0.0.1:7800" || c.DataDir != "./data" || c.SessionTTL != 7*24*time.Hour {
		t.Errorf("unexpected core defaults: %+v", c)
	}
	if !c.IsLoopback() {
		t.Error("default listen address must be loopback")
	}
	if !reflect.DeepEqual(c.AlertResourceLabels, []string{"lcm_resource", "resource", "lcm_service", "service"}) {
		t.Errorf("alert resource labels = %v", c.AlertResourceLabels)
	}
	if got := c.DBPath(); got != filepath.Join("data", "lcm.db") {
		t.Errorf("DBPath = %q", got)
	}
}

func TestEnvOverride(t *testing.T) {
	c, err := load(t, map[string]string{
		EnvListen: "0.0.0.0:9000", EnvDataDir: "/tmp/x", EnvLogFormat: "json",
		EnvLogLevel: "debug", EnvCookieSecure: "true", EnvSessionTTL: "1h", EnvEngineWorkers: "8",
	})
	if err != nil {
		t.Fatal(err)
	}
	want := Default()
	want.Listen, want.DataDir, want.LogFormat, want.LogLevel = "0.0.0.0:9000", "/tmp/x", "json", "debug"
	want.CookieSecure, want.SessionTTL, want.EngineWorkers = true, time.Hour, 8
	if !reflect.DeepEqual(c, want) {
		t.Fatalf("got %+v, want %+v", c, want)
	}
	if c.IsLoopback() {
		t.Error("0.0.0.0 is not loopback")
	}
}

func TestFlagOverridesEnv(t *testing.T) {
	c, err := load(t,
		map[string]string{EnvListen: "0.0.0.0:9000", EnvLogLevel: "debug", EnvCookieSecure: "true"},
		"--listen", "localhost:1234", "--log-level", "warn", "--cookie-secure=false",
		"--data-dir", "/tmp/y", "--log-format", "json", "--session-ttl", "30m", "--engine-workers", "3")
	if err != nil {
		t.Fatal(err)
	}
	want := Default()
	want.Listen, want.DataDir, want.LogFormat, want.LogLevel = "localhost:1234", "/tmp/y", "json", "warn"
	want.SessionTTL, want.EngineWorkers = 30*time.Minute, 3
	if !reflect.DeepEqual(c, want) {
		t.Fatalf("got %+v, want %+v", c, want)
	}
	if !c.IsLoopback() {
		t.Error("localhost is loopback")
	}
}

func TestInvalidValues(t *testing.T) {
	tests := []struct {
		name string
		env  map[string]string
		args []string
		want string
	}{
		{"bad level", map[string]string{EnvLogLevel: "verbose"}, nil, "log level"},
		{"bad format", map[string]string{EnvLogFormat: "xml"}, nil, "log format"},
		{"listen without port", map[string]string{EnvListen: "localhost"}, nil, "listen address"},
		{"listen bad port", map[string]string{EnvListen: "127.0.0.1:99999"}, nil, "invalid port"},
		{"listen non-numeric port", nil, []string{"--listen", "127.0.0.1:http"}, "invalid port"},
		{"empty data dir", nil, []string{"--data-dir", " "}, "data dir"},
		{"bad bool", map[string]string{EnvCookieSecure: "maybe"}, nil, EnvCookieSecure},
		{"bad duration", map[string]string{EnvSessionTTL: "soon"}, nil, EnvSessionTTL},
		{"non-positive ttl", nil, []string{"--session-ttl", "0s"}, "session ttl"},
		{"bad flag level", nil, []string{"--log-level", "loud"}, "log level"},
		{"bad workers", map[string]string{EnvEngineWorkers: "many"}, nil, EnvEngineWorkers},
		{"negative workers", nil, []string{"--engine-workers", "-1"}, "engine workers"},
		{"too many workers", nil, []string{"--engine-workers", "5000"}, "engine workers"},
		{"bad lock ttl", map[string]string{EnvLockTTL: "forever"}, nil, EnvLockTTL},
		{"zero lock ttl", nil, []string{"--lock-ttl", "0s"}, "lock ttl"},
		{"huge lock ttl", nil, []string{"--lock-ttl", "9999h"}, "lock ttl"},
		{"bad concurrency", map[string]string{EnvMonitorConcurrency: "lots"}, nil, EnvMonitorConcurrency},
		{"zero concurrency", nil, []string{"--monitor-concurrency", "0"}, "monitor concurrency"},
		{"rollup shorter than raw", nil, []string{"--monitor-raw-retention", "48h", "--monitor-rollup-retention", "24h"}, "rollup retention"},
		{"negative raw retention", nil, []string{"--monitor-raw-retention=-1h"}, "raw retention"},
		{"empty alert labels", map[string]string{EnvAlertResourceLabels: " , "}, nil, "alert resource labels"},
		{"zero timeline retention", nil, []string{"--timeline-retention", "0s"}, "timeline retention"},
		{"zero run keep", nil, []string{"--run-retention-keep", "0"}, "run retention keep"},
		{"zero deployment keep", map[string]string{EnvDeploymentKeep: "0"}, nil, "deployment retention keep"},
		{"negative self backup keep", map[string]string{EnvSelfBackupKeep: "-1"}, nil, "self backup keep"},
		{"relative self backup dir", map[string]string{EnvSelfBackupDir: "mnt/backup"}, nil, "self backup dir"},
		{"unclean self backup dir", nil, []string{"--self-backup-dir", "/mnt/../backup"}, "self backup dir"},
		{"self backup dir is the data dir", map[string]string{EnvSelfBackupDir: "/var/lib/lcm", EnvDataDir: "/var/lib/lcm"}, nil, "data directory"},
		{"self backup dir contains the data dir", map[string]string{EnvSelfBackupDir: "/var/lib", EnvDataDir: "/var/lib/lcm"}, nil, "data directory"},
		{"self backup dir in the secrets dir", map[string]string{EnvSelfBackupDir: "/var/lib/lcm/secrets/b", EnvDataDir: "/var/lib/lcm"}, nil, "secrets directory"},
		{"self backup dir in a system directory", map[string]string{EnvSelfBackupDir: "/etc/backups"}, nil, "must not be inside /etc"},
		{"self backup dir is the root", map[string]string{EnvSelfBackupDir: "/"}, nil, "root directory"},
		{"zero version keep", map[string]string{EnvVersionKeep: "0"}, nil, "version retention keep"},
		{"bad version keep", map[string]string{EnvVersionKeep: "many"}, nil, EnvVersionKeep},
		{"zero operation retention", nil, []string{"--operation-retention", "0s"}, "operation retention"},
		{"negative failed login keep", nil, []string{"--failed-login-retention-keep", "-1"}, "failed login retention keep"},
		{"bad memory limit", map[string]string{EnvMemoryLimit: "lots"}, nil, "memory limit"},
		{"negative memory limit", nil, []string{"--memory-limit", "-5MiB"}, "memory limit"},
		{"public pprof", map[string]string{EnvPprofListen: "0.0.0.0:6060"}, nil, "loopback"},
		{"pprof without port", nil, []string{"--pprof-listen", "127.0.0.1"}, "pprof listen"},
		{"zero run age", map[string]string{EnvRunRetentionAge: "0s"}, nil, "run retention age"},
		{"zero prune interval", nil, []string{"--prune-interval", "0s"}, "prune interval"},
		{"zero action timeout", nil, []string{"--runtime-action-timeout", "0s"}, "runtime action timeout"},
		{"empty git", nil, []string{"--git", " "}, "git binary"},
		{"bad automation", map[string]string{EnvAutomation: "maybe"}, nil, EnvAutomation},
		{"bad automation flag", nil, []string{"--automation", "no"}, "on or off"},
		{"bad github secret name", map[string]string{EnvGitHubWebhookSecret: "../etc"}, nil, "github webhook secret"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := load(t, tc.env, tc.args...)
			if err == nil {
				t.Fatal("expected error")
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error %q does not mention %q", err, tc.want)
			}
		})
	}
}

func TestAutomation(t *testing.T) {
	c, err := load(t, nil)
	if err != nil || c.AutomationOff {
		t.Fatalf("default: off=%v err=%v", c.AutomationOff, err)
	}
	c, err = load(t, map[string]string{EnvAutomation: "off"})
	if err != nil || !c.AutomationOff {
		t.Fatalf("env off: off=%v err=%v", c.AutomationOff, err)
	}
	c, err = load(t, map[string]string{EnvAutomation: "off"}, "--automation", "on")
	if err != nil || c.AutomationOff {
		t.Fatalf("flag overrides env: off=%v err=%v", c.AutomationOff, err)
	}
}

func TestEnsureDataDir(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "a", "b")
	c := Config{DataDir: dir}
	if err := c.EnsureDataDir(); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := st.Mode().Perm(); got != 0o700 {
		t.Errorf("mode = %o, want 700", got)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Errorf("write check left files behind: %v", entries)
	}
}

func TestEnsureDataDirUnwritable(t *testing.T) {
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	// A regular file in place of the directory fails regardless of uid.
	if err := (Config{DataDir: file}).EnsureDataDir(); err == nil {
		t.Fatal("expected error for a file used as data dir")
	}
	if err := (Config{DataDir: filepath.Join(file, "sub")}).EnsureDataDir(); err == nil {
		t.Fatal("expected error for a dir below a file")
	}
}

func TestNewLoggerFormats(t *testing.T) {
	var sb strings.Builder
	c := Config{LogFormat: "json", LogLevel: "warn"}
	l := c.NewLogger(&sb)
	l.Info("hidden")
	l.Warn("shown", "k", "v")
	out := sb.String()
	if strings.Contains(out, "hidden") || !strings.Contains(out, `"msg":"shown"`) {
		t.Fatalf("unexpected output: %q", out)
	}
}

func TestComponentSettings(t *testing.T) {
	c, err := load(t, map[string]string{
		EnvSecretsDir: "/s", EnvCalendarDir: "/c", EnvSystemctl: "/bin/sc", EnvDocker: "/bin/dk", EnvGit: "/bin/git",
		EnvSystemctlPrivilege: "doas", EnvRuntimeStatusTimeout: "3s", EnvRuntimeActionTimeout: "2m", EnvLockTTL: "30m",
		EnvMonitorConcurrency: "2", EnvMonitorRawRetention: "24h", EnvMonitorRollupRetention: "48h",
		EnvAlertResourceLabels: "svc, app ,", EnvTimelineRetention: "720h", EnvRunRetentionKeep: "5",
		EnvRunRetentionAge: "48h", EnvDeploymentKeep: "7", EnvPruneInterval: "10m", EnvGitHubWebhookSecret: "gh-hook",
		EnvVersionKeep: "9", EnvOperationRetention: "240h", EnvFailedLoginKeep: "30", EnvSelfBackupKeep: "3", EnvSelfBackupDir: "/mnt/backup/lcm", EnvHostConfig: "/srv/host.json",
	}, "--git", "/usr/bin/git", "--alert-resource-labels", "a,b")
	if err != nil {
		t.Fatal(err)
	}
	if c.SecretsPath() != "/s" || c.CalendarPath() != "/c" || c.Systemctl != "/bin/sc" || c.Docker != "/bin/dk" {
		t.Errorf("paths: %+v", c)
	}
	if c.HostConfigPath() != "/srv/host.json" || Default().HostConfigPath() != DefaultHostConfig {
		t.Errorf("host config = %q", c.HostConfigPath())
	}
	if c.Git != "/usr/bin/git" {
		t.Errorf("flag must override env, git = %q", c.Git)
	}
	if !reflect.DeepEqual(c.AlertResourceLabels, []string{"a", "b"}) {
		t.Errorf("alert labels = %v", c.AlertResourceLabels)
	}
	if c.GitHubWebhookSecret != "gh-hook" {
		t.Errorf("github webhook secret = %q", c.GitHubWebhookSecret)
	}
	if !reflect.DeepEqual(c.Privilege(), []string{"doas"}) {
		t.Errorf("privilege = %v", c.Privilege())
	}
	if c.LockTTL != 30*time.Minute || c.MonitorConcurrency != 2 || c.RunRetentionKeep != 5 || c.DeploymentKeep != 7 || c.PruneInterval != 10*time.Minute {
		t.Errorf("values: %+v", c)
	}
	if c.VersionKeep != 9 || c.OperationRetention != 240*time.Hour || c.FailedLoginKeep != 30 || c.SelfBackupKeep != 3 || c.SelfBackupDir != "/mnt/backup/lcm" || c.SelfBackupPath() != "/mnt/backup/lcm" {
		t.Errorf("retention: %+v", c)
	}

	env, err := FromEnv(func(k string) string {
		if k == EnvAlertResourceLabels {
			return "x,y"
		}
		return ""
	})
	if err != nil || !reflect.DeepEqual(env.AlertResourceLabels, []string{"x", "y"}) {
		t.Errorf("env alert labels = %v, %v", env.AlertResourceLabels, err)
	}
}

func TestPrivilege(t *testing.T) {
	tests := []struct {
		in   string
		want []string
	}{
		{"sudo -n", []string{"sudo", "-n"}},
		{"", []string{}},
		{"  ", []string{}},
		{"none", []string{}},
		{"NONE", []string{}},
	}
	for _, tc := range tests {
		got := Config{SystemctlPrivilege: tc.in}.Privilege()
		if got == nil || !reflect.DeepEqual(got, tc.want) {
			t.Errorf("Privilege(%q) = %#v, want %#v", tc.in, got, tc.want)
		}
	}
	if got := Default().Privilege(); !reflect.DeepEqual(got, []string{"sudo", "-n"}) {
		t.Errorf("default privilege = %v", got)
	}
}

func TestServeDirs(t *testing.T) {
	data := filepath.Join(t.TempDir(), "d")
	c := Default()
	c.DataDir = data
	if c.SecretsPath() != filepath.Join(data, "secrets") || c.CalendarPath() != filepath.Join(data, "calendars") {
		t.Fatalf("defaults: %q %q", c.SecretsPath(), c.CalendarPath())
	}
	if err := c.EnsureServeDirs(); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(c.SecretsPath())
	if err != nil || st.Mode().Perm() != 0o700 {
		t.Errorf("secrets dir: %v %v", st, err)
	}
	if _, err := os.Stat(c.CalendarPath()); err != nil {
		t.Error(err)
	}
	// Build checkouts too, under an absolute path even for a relative data dir.
	if w, err := c.WorkPath(); err != nil || w != filepath.Join(data, "work") {
		t.Errorf("work dir: %q %v", w, err)
	}
	if w, err := (Config{DataDir: "./data"}).WorkPath(); err != nil || !filepath.IsAbs(w) || filepath.Base(w) != "work" {
		t.Errorf("relative work dir: %q %v", w, err)
	}
}

func TestMissingBinaries(t *testing.T) {
	c := Default()
	c.Systemctl, c.Docker, c.Git = "/nonexistent/systemctl", "/bin/sh", "/nonexistent/git"
	missing := c.MissingBinaries()
	if len(missing) != 2 || !strings.HasPrefix(missing[0], "systemctl") || !strings.HasPrefix(missing[1], "git") {
		t.Errorf("missing = %v", missing)
	}
}

func TestMemoryLimitBytes(t *testing.T) {
	tests := map[string]int64{
		"": 0, "0": 0, "off": 0, "OFF": 0, "40MiB": 40 << 20, "64M": 64 << 20, "1g": 1 << 30, "512 KiB": 512 << 10, "1048576": 1 << 20, "2048b": 2048,
	}
	for in, want := range tests {
		got, err := Config{MemoryLimit: in}.MemoryLimitBytes()
		if err != nil || got != want {
			t.Errorf("%q = %d, %v; want %d", in, got, err, want)
		}
	}
	for _, in := range []string{"-1", "MiB", "4.5M", "1TB", "99999999999999g"} {
		if _, err := (Config{MemoryLimit: in}).MemoryLimitBytes(); err == nil {
			t.Errorf("%q accepted", in)
		}
	}
	if c := Default(); c.MemoryLimit != DefaultMemoryLimit {
		t.Errorf("default = %q", c.MemoryLimit)
	}
}

func TestSecurityConfiguration(t *testing.T) {
	t.Run("disabled by default", func(t *testing.T) {
		if Default().SecurityEnabled {
			t.Fatal("security enabled without configuration")
		}
	})
	for _, tc := range []struct {
		name, url, secret, machine string
		enabled                    bool
		valid                      bool
	}{
		{name: "observe only", machine: "immutable-id", enabled: true, valid: true},
		{name: "loopback relay", url: "http://127.0.0.1:4100/notifications/security-alerts", secret: "konata-key", machine: "immutable-id", enabled: true, valid: true},
		{name: "missing identity", enabled: true},
		{name: "public relay", url: "http://example.org/notifications/security-alerts", secret: "key", machine: "id", enabled: true},
		{name: "missing secret", url: "http://127.0.0.1:4100/notifications/security-alerts", machine: "id", enabled: true},
		{name: "query credential", url: "http://127.0.0.1:4100/notifications/security-alerts?token=secret", secret: "key", machine: "id", enabled: true},
		{name: "userinfo", url: "http://user@127.0.0.1:4100/notifications/security-alerts", secret: "key", machine: "id", enabled: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := Default()
			c.SecurityEnabled = tc.enabled
			c.SecurityMachineID = tc.machine
			c.SecurityKonataURL = tc.url
			c.SecurityTokenSecret = tc.secret
			if err := c.Validate(); (err == nil) != tc.valid {
				t.Fatalf("valid=%v error=%v", tc.valid, err)
			}
		})
	}
	c, err := FromEnv(func(k string) string {
		return map[string]string{"LCM_SECURITY_ENABLED": "true", "LCM_SECURITY_MACHINE_ID": "immutable-id"}[k]
	})
	if err != nil || !c.SecurityEnabled || c.SecurityMachineID != "immutable-id" {
		t.Fatalf("environment: %+v %v", c, err)
	}
	if _, err = FromEnv(func(k string) string {
		if k == "LCM_SECURITY_ENABLED" {
			return "invalid"
		}
		return ""
	}); err == nil {
		t.Fatal("accepted malformed flag")
	}
}

func TestSecurityWebhookConfiguration(t *testing.T) {
	for _, tc := range []struct {
		name, urlSecret, tokenSecret string
		valid                        bool
	}{
		{name: "none", valid: true},
		{name: "url only", urlSecret: "security-webhook-url", valid: true},
		{name: "url and token", urlSecret: "security-webhook-url", tokenSecret: "security-webhook-token", valid: true},
		{name: "token without url", tokenSecret: "security-webhook-token"},
		{name: "invalid url secret name", urlSecret: "../escape"},
		{name: "invalid token secret name", urlSecret: "security-webhook-url", tokenSecret: "has space"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := Default()
			c.SecurityEnabled = true
			c.SecurityMachineID = "immutable-id"
			c.SecurityWebhookURLSecret = tc.urlSecret
			c.SecurityWebhookTokenSecret = tc.tokenSecret
			if err := c.Validate(); (err == nil) != tc.valid {
				t.Fatalf("valid=%v error=%v", tc.valid, err)
			}
		})
	}
	c, err := FromEnv(func(k string) string {
		return map[string]string{"LCM_SECURITY_WEBHOOK_URL_SECRET": "hook-url", "LCM_SECURITY_WEBHOOK_TOKEN_SECRET": "hook-token"}[k]
	})
	if err != nil || c.SecurityWebhookURLSecret != "hook-url" || c.SecurityWebhookTokenSecret != "hook-token" {
		t.Fatalf("environment: %+v %v", c, err)
	}
}

func TestConnectionsFile(t *testing.T) {
	c, err := load(t, map[string]string{EnvConnectionsFile: "/etc/lcm/connections.yaml"})
	if err != nil || c.ConnectionsFile != "/etc/lcm/connections.yaml" {
		t.Fatalf("env: %q, %v", c.ConnectionsFile, err)
	}
	c, err = load(t, map[string]string{EnvConnectionsFile: "/etc/lcm/a.yaml"}, "--connections-file", "/etc/lcm/b.yaml")
	if err != nil || c.ConnectionsFile != "/etc/lcm/b.yaml" {
		t.Fatalf("flag: %q, %v", c.ConnectionsFile, err)
	}
}

func TestTrustedProxies(t *testing.T) {
	c, err := load(t, map[string]string{EnvTrustedProxies: "127.0.0.1/32, ::1, 10.1.2.3/8"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := c.TrustedProxyPrefixes()
	if err != nil || fmt.Sprint(got) != "[127.0.0.1/32 ::1/128 10.0.0.0/8]" {
		t.Fatalf("prefixes = %v, %v", got, err)
	}
	if c, err = load(t, nil, "--trusted-proxies", "192.168.0.0/16"); err != nil || len(c.TrustedProxies) != 1 {
		t.Fatalf("flag: %v, %v", c.TrustedProxies, err)
	}
	for _, bad := range []string{"localhost", "10.0.0.0/33", "fe80::1%eth0"} {
		if _, err := load(t, map[string]string{EnvTrustedProxies: bad}); err == nil || !strings.Contains(err.Error(), "trusted proxies") {
			t.Errorf("%q: err = %v", bad, err)
		}
	}
}

func TestAgentSettings(t *testing.T) {
	c, err := load(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	got, err := c.AgentNetworkPrefixes()
	if err != nil || c.AgentURL != "" || fmt.Sprint(got) != "[100.64.0.0/10 fd7a:115c:a1e0::/48]" {
		t.Fatalf("defaults = %q %v, %v", c.AgentURL, got, err)
	}
	c, err = load(t, map[string]string{EnvAgentURL: "https://lcm.tail1234.ts.net:9443", EnvAgentNetworks: "100.64.0.0/10, 127.0.0.1", EnvTrustedProxies: "127.0.0.1/32,::1/128"})
	if err != nil || c.AgentURL != "https://lcm.tail1234.ts.net:9443" || len(c.AgentNetworks) != 2 {
		t.Fatalf("env = %+v, %v", c, err)
	}
	if c, err = load(t, nil, "--agent-url", "http://127.0.0.1:7950", "--agent-networks", "127.0.0.0/8"); err != nil || c.AgentURL != "http://127.0.0.1:7950" || len(c.AgentNetworks) != 1 {
		t.Fatalf("flags = %+v, %v", c, err)
	}
	// Review finding 8: behind a proxy every client is the proxy's address.
	_, err = load(t, map[string]string{EnvAgentURL: "https://lcm.tail1234.ts.net:9443"})
	if err == nil || !strings.Contains(err.Error(), EnvTrustedProxies) {
		t.Fatalf("a remote agent url on a loopback listener without trusted proxies: %v", err)
	}
	for name, env := range map[string]map[string]string{
		"listening on all interfaces": {EnvAgentURL: "https://lcm.tail1234.ts.net:9443", EnvListen: ":7800"},
		"a loopback agent url":        {EnvAgentURL: "http://127.0.0.1:7950"},
	} {
		if _, err := load(t, env); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	for env, bad := range map[string]string{
		EnvAgentURL: "http://lcm.example", EnvAgentNetworks: "tailnet",
	} {
		if _, err := load(t, map[string]string{env: bad}); err == nil || !strings.Contains(err.Error(), "agent") {
			t.Errorf("%s=%q: err = %v", env, bad, err)
		}
	}
}

func TestAgentChannelSettings(t *testing.T) {
	c, err := load(t, nil)
	if err != nil || c.AgentListen != "" || c.AgentNetworksSet {
		t.Fatalf("defaults = %q %v, %v", c.AgentListen, c.AgentNetworksSet, err)
	}
	good := map[string]string{EnvAgentListen: "0.0.0.0:7950", EnvAgentURL: "https://lcm.example.org:7950"}
	c, err = load(t, good)
	if err != nil || c.AgentListen != "0.0.0.0:7950" || c.AgentNetworksSet {
		t.Fatalf("channel on: %+v, %v", c, err)
	}
	// The channel is reached directly: no trusted proxy is needed although
	// the console listens on a loopback address.
	if c.TrustedProxies != nil || !c.IsLoopback() {
		t.Fatalf("test setup: %+v", c)
	}
	if c, err = load(t, nil, "--agent-listen", "192.0.2.7:7950", "--agent-url", "https://192.0.2.7:7950"); err != nil || c.AgentListen != "192.0.2.7:7950" {
		t.Fatalf("flags: %+v, %v", c, err)
	}
	if c, err = load(t, good, "--agent-networks", "192.0.2.0/24"); err != nil || !c.AgentNetworksSet {
		t.Fatalf("explicit networks by flag: %+v, %v", c, err)
	}
	if c, err = load(t, map[string]string{EnvAgentListen: "0.0.0.0:7950", EnvAgentURL: "https://lcm.example.org:7950", EnvAgentNetworks: "100.64.0.0/10"}); err != nil || !c.AgentNetworksSet {
		t.Fatalf("explicit networks by variable: %+v, %v", c, err)
	}
	if got, _ := c.AgentNetworkPrefixes(); len(got) != 1 {
		t.Fatalf("prefixes %v", got)
	}
	if want := filepath.Join(c.DataDir, "agent-ca"); c.AgentCAPath() != want {
		t.Errorf("CA path %q", c.AgentCAPath())
	}

	for name, tc := range map[string]struct {
		env  map[string]string
		want string
	}{
		"no url":         {map[string]string{EnvAgentListen: "0.0.0.0:7950"}, EnvAgentURL + " is required"},
		"plain http":     {map[string]string{EnvAgentListen: "0.0.0.0:7950", EnvAgentURL: "http://127.0.0.1:7950"}, "must be https"},
		"bad listen":     {map[string]string{EnvAgentListen: "7950", EnvAgentURL: "https://lcm.example.org"}, "agent listen"},
		"same as the UI": {map[string]string{EnvAgentListen: "127.0.0.1:7800", EnvAgentURL: "https://lcm.example.org"}, "must differ"},
		"url with path":  {map[string]string{EnvAgentListen: "0.0.0.0:7950", EnvAgentURL: "https://lcm.example.org/x"}, "agent url"},
	} {
		if _, err := load(t, tc.env); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: %v, want %q", name, err, tc.want)
		}
	}
	// With the channel off, http with a loopback IP stays accepted.
	if _, err := load(t, map[string]string{EnvAgentURL: "http://127.0.0.1:7950"}); err != nil {
		t.Errorf("loopback http agent url: %v", err)
	}
}

func TestRemovedAlertLabelVariable(t *testing.T) {
	_, err := FromEnv(func(k string) string {
		return map[string]string{"LCM_ALERT_SERVICE_LABELS": "service"}[k]
	})
	if err == nil || !strings.Contains(err.Error(), "LCM_ALERT_SERVICE_LABELS") || !strings.Contains(err.Error(), EnvAlertResourceLabels) {
		t.Fatalf("err = %v", err)
	}
}

func TestSecretReferencesNameHostManagedSecrets(t *testing.T) {
	c := Default()
	c.SecurityTokenSecret = "konata-key"
	c.SecurityWebhookURLSecret = "alert-hook"
	c.GitHubWebhookSecret = "gh-hook"
	got := c.SecretReferences()
	want := map[string][]string{
		"konata-key": {"LCM_SECURITY_TOKEN_SECRET"},
		"alert-hook": {"LCM_SECURITY_WEBHOOK_URL_SECRET"},
		"gh-hook":    {EnvGitHubWebhookSecret},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("SecretReferences = %v, want %v", got, want)
	}
}

func TestEnvSecretReferencesCoverSettingsNotListedAnywhere(t *testing.T) {
	got := EnvSecretReferences([]string{
		"LCM_HEARTBEAT_URL_SECRET=heartbeat-url",
		"LCM_SOMETHING_NEW_SECRET=shared",
		"LCM_OTHER_SECRET=shared",
		"LCM_SECRET_API_TOKEN=the-token-value-not-a-name",
		"LCM_SECRET_NESTED_SECRET=value",
		"LCM_SECRETS_DIR=/var/lib/lcm/secrets",
		"OTHER_APP_SECRET=not-ours",
		"LCM_BAD_SECRET=has space",
		"LCM_EMPTY_SECRET=",
		"LCM_NO_EQUALS_SECRET",
	})
	want := map[string][]string{
		"heartbeat-url": {"LCM_HEARTBEAT_URL_SECRET"},
		"shared":        {"LCM_SOMETHING_NEW_SECRET", "LCM_OTHER_SECRET"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("EnvSecretReferences = %v, want %v", got, want)
	}
	merged := MergeSecretReferences(got, map[string][]string{"shared": {"LCM_OTHER_SECRET", "LCM_A_SECRET"}})
	if !reflect.DeepEqual(merged["shared"], []string{"LCM_A_SECRET", "LCM_OTHER_SECRET", "LCM_SOMETHING_NEW_SECRET"}) {
		t.Fatalf("merged = %v", merged)
	}
}

func TestSelfBackupPathDefaultsToTheDataDirectory(t *testing.T) {
	c, err := load(t, map[string]string{EnvDataDir: "/var/lib/lcm"})
	if err != nil {
		t.Fatal(err)
	}
	if c.SelfBackupDir != "" || c.SelfBackupPath() != "/var/lib/lcm/backups" {
		t.Errorf("default = %q (set %q)", c.SelfBackupPath(), c.SelfBackupDir)
	}
}
