// Package config loads and validates runtime configuration from environment
// variables and command-line flags. Flags take precedence over the
// environment. Secrets are never part of the configuration.
package config

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/agentca"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/lock"
	"github.com/ACaccel/lcm/internal/secret"
)

// Environment variable names.
const (
	EnvListen        = "LCM_LISTEN"
	EnvDataDir       = "LCM_DATA_DIR"
	EnvLogFormat     = "LCM_LOG_FORMAT"
	EnvLogLevel      = "LCM_LOG_LEVEL"
	EnvCookieSecure  = "LCM_COOKIE_SECURE"
	EnvSessionTTL    = "LCM_SESSION_TTL"
	EnvEngineWorkers = "LCM_ENGINE_WORKERS"

	EnvSecretsDir             = "LCM_SECRETS_DIR" //nolint:gosec // names an environment variable, not a credential
	EnvCalendarDir            = "LCM_CALENDAR_DIR"
	EnvSystemctl              = "LCM_SYSTEMCTL"
	EnvSystemctlPrivilege     = "LCM_SYSTEMCTL_PRIVILEGE"
	EnvDocker                 = "LCM_DOCKER"
	EnvGit                    = "LCM_GIT"
	EnvRuntimeStatusTimeout   = "LCM_RUNTIME_STATUS_TIMEOUT"
	EnvRuntimeActionTimeout   = "LCM_RUNTIME_ACTION_TIMEOUT"
	EnvLockTTL                = "LCM_LOCK_TTL"
	EnvMonitorConcurrency     = "LCM_MONITOR_CONCURRENCY"
	EnvMonitorRawRetention    = "LCM_MONITOR_RAW_RETENTION"
	EnvMonitorRollupRetention = "LCM_MONITOR_ROLLUP_RETENTION"
	EnvAlertResourceLabels    = "LCM_ALERT_RESOURCE_LABELS"
	// envAlertServiceLabelsRemoved is the name EnvAlertResourceLabels had
	// before resources replaced services; setting it is an error.
	envAlertServiceLabelsRemoved = "LCM_ALERT_SERVICE_LABELS"
	EnvTimelineRetention         = "LCM_TIMELINE_RETENTION"
	EnvRunRetentionKeep          = "LCM_RUN_RETENTION_KEEP"
	EnvRunRetentionAge           = "LCM_RUN_RETENTION_AGE"
	EnvDeploymentKeep            = "LCM_DEPLOYMENT_RETENTION_KEEP"
	EnvSelfBackupKeep            = "LCM_SELF_BACKUP_KEEP"
	EnvSelfBackupDir             = "LCM_SELF_BACKUP_DIR"
	EnvVersionKeep               = "LCM_VERSION_RETENTION_KEEP"
	EnvOperationRetention        = "LCM_OPERATION_RETENTION"
	EnvFailedLoginKeep           = "LCM_FAILED_LOGIN_RETENTION_KEEP"
	EnvMemoryLimit               = "LCM_MEMORY_LIMIT"
	EnvPprofListen               = "LCM_PPROF_LISTEN"
	EnvAutomation                = "LCM_AUTOMATION"
	EnvPruneInterval             = "LCM_PRUNE_INTERVAL"
	EnvHeartbeatURLSecret        = "LCM_HEARTBEAT_URL_SECRET" //nolint:gosec // names an environment variable, not a credential
	EnvHeartbeatInterval         = "LCM_HEARTBEAT_INTERVAL"
	EnvGitHubWebhookSecret       = "LCM_GITHUB_WEBHOOK_SECRET" //nolint:gosec // names an environment variable, not a credential
	EnvConnectionsFile           = "LCM_CONNECTIONS_FILE"
	EnvHostConfig                = "LCM_HOST_CONFIG"
	EnvTrustedProxies            = "LCM_TRUSTED_PROXIES"
	EnvAgentListen               = "LCM_AGENT_LISTEN"
	EnvAgentURL                  = "LCM_AGENT_URL"
	EnvAgentNetworks             = "LCM_AGENT_NETWORKS"
)

// DefaultAgentNetworks are the Tailscale address ranges: the binary agents
// download is served to clients there only.
var DefaultAgentNetworks = []string{"100.64.0.0/10", "fd7a:115c:a1e0::/48"}

// Defaults.
const (
	DefaultListen  = "127.0.0.1:7800"
	DefaultDataDir = "./data"
	// DefaultHostConfig is where `lcm host` keeps the host configuration.
	DefaultHostConfig = "/etc/lcm/host.json"
	DefaultLogFormat  = "text"
	DefaultLogLevel   = "info"
	DefaultSessionTTL = 7 * 24 * time.Hour

	// MaxEngineWorkers bounds the policy engine worker pool.
	MaxEngineWorkers = 1024

	// DBFileName is the SQLite file inside the data directory.
	DBFileName = "lcm.db"

	// SecretsDirName and CalendarDirName are the default directories inside
	// the data directory.
	SecretsDirName  = "secrets"
	CalendarDirName = "calendars"
	// WorkDirName holds the build checkout of every service with a source.
	WorkDirName = "work"
	// SelfBackupDirName holds LCM's own backups inside the data directory.
	SelfBackupDirName = "backups"

	// NoPrivilege disables the systemctl privilege prefix. An empty value
	// does the same in a flag, but an empty environment variable counts as
	// unset, so the environment needs an explicit word.
	NoPrivilege = "none"

	// MaxMonitorConcurrency bounds simultaneously running health probes.
	MaxMonitorConcurrency = 1024

	DefaultSystemctlPrivilege     = "sudo -n"
	DefaultRuntimeStatusTimeout   = 15 * time.Second
	DefaultRuntimeActionTimeout   = 5 * time.Minute
	DefaultLockTTL                = time.Hour
	DefaultMonitorConcurrency     = 8
	DefaultMonitorRawRetention    = 7 * 24 * time.Hour
	DefaultMonitorRollupRetention = 90 * 24 * time.Hour
	DefaultTimelineRetention      = 90 * 24 * time.Hour
	DefaultRunRetentionKeep       = 200
	DefaultRunRetentionAge        = 30 * 24 * time.Hour
	DefaultDeploymentKeep         = 100
	DefaultSelfBackupKeep         = 7
	DefaultVersionKeep            = 50
	DefaultOperationRetention     = 90 * 24 * time.Hour
	DefaultFailedLoginKeep        = 10000
	// DefaultMemoryLimit is the soft limit of the Go runtime, below the 50 MB
	// resident-memory target of the design.
	DefaultMemoryLimit   = "40MiB"
	DefaultPruneInterval = time.Hour
	// DefaultHeartbeatInterval and MinHeartbeatInterval bound the time
	// between the requests of the outbound heartbeat.
	DefaultHeartbeatInterval = 5 * time.Minute
	MinHeartbeatInterval     = time.Minute
)

// DefaultAlertResourceLabels name the alert labels that map an external
// alert to a resource. The service labels stay because existing alert rules
// use them.
var DefaultAlertResourceLabels = []string{"lcm_resource", "resource", "lcm_service", "service"}

// Config is the validated runtime configuration.
type Config struct {
	SecurityEnabled     bool
	SecurityMachineID   string
	SecurityKonataURL   string
	SecurityTokenSecret string
	// SecurityWebhookURLSecret names the secret holding the webhook channel's
	// destination URL (such URLs usually embed a token);
	// SecurityWebhookTokenSecret optionally names a bearer token secret.
	SecurityWebhookURLSecret   string
	SecurityWebhookTokenSecret string

	// HeartbeatURLSecret names the secret holding the address LCM requests
	// every HeartbeatInterval while it is healthy (the outbound dead-man
	// switch); empty turns the heartbeat off.
	HeartbeatURLSecret string
	HeartbeatInterval  time.Duration

	Journalctl   string
	MachinePower bool
	Listen       string
	DataDir      string
	LogFormat    string
	LogLevel     string
	CookieSecure bool
	SessionTTL   time.Duration
	// EngineWorkers is the policy engine worker pool size; 0 selects
	// max(GOMAXPROCS*2, 4).
	EngineWorkers int

	// SecretsDir holds secret files; empty selects <data dir>/secrets.
	SecretsDir string
	// CalendarDir confines trigger.cron calendar files; empty selects
	// <data dir>/calendars.
	CalendarDir string

	// Systemctl, Docker and Git are the binaries used for runtimes and
	// deployments. They need not exist at startup; see MissingBinaries.
	Systemctl string
	Docker    string
	Git       string
	// SystemctlPrivilege is the command prefix for system-scope systemctl
	// actions, such as "sudo -n". NoPrivilege or an empty value runs
	// systemctl directly.
	SystemctlPrivilege   string
	RuntimeStatusTimeout time.Duration
	RuntimeActionTimeout time.Duration
	// LockTTL bounds a service lock held by a crashed process. Running
	// actions renew their lock, so it need not exceed the longest action.
	LockTTL time.Duration

	MonitorConcurrency     int
	MonitorRawRetention    time.Duration
	MonitorRollupRetention time.Duration
	// AlertResourceLabels name the alert labels that map an alert to a
	// resource.
	AlertResourceLabels []string

	TimelineRetention time.Duration
	// RunRetentionKeep and RunRetentionAge together decide which finished
	// runs are pruned: a run is kept if it is among the newest
	// RunRetentionKeep of its policy or younger than RunRetentionAge.
	RunRetentionKeep int
	RunRetentionAge  time.Duration
	// DeploymentKeep is how many deployment records are kept per service.
	DeploymentKeep int
	// SelfBackupKeep is how many days of LCM's own database backups are
	// kept in the self backup directory, one per day; 0 turns the backups off:
	// the default backup policy is not deployed and the lcm.backup node
	// refuses. The policy engine decides when a backup is made.
	SelfBackupKeep int
	// SelfBackupDir is the absolute directory that holds LCM's own backups;
	// empty means <data dir>/backups, which LCM creates. A directory set
	// here, typically a mounted disk, is never created: it must exist when a
	// backup is made, so an unmounted mount point makes the backup fail
	// instead of filling the disk below it.
	SelfBackupDir string
	// VersionKeep is how many versions of each Resource, Policy and Module
	// document are kept; versions still in use are kept beyond it.
	VersionKeep int
	// OperationRetention is how long finished resource operations, security
	// host operations, notification test episodes and the routine security
	// intake audit entries of remote machine credentials are kept.
	OperationRetention time.Duration
	// FailedLoginKeep is how many failed-login audit entries are kept; the
	// rest of the audit log is kept forever.
	FailedLoginKeep int
	// MemoryLimit is the soft memory limit of the Go runtime as a size such
	// as 40MiB; "0" or "off" disables it. It makes the garbage collector work
	// harder near the limit instead of letting the heap grow.
	MemoryLimit string
	// PprofListen, when set, serves net/http/pprof on this loopback address.
	// It is off by default and never shares the API listener.
	PprofListen string
	// PruneInterval is how often the retention jobs run.
	PruneInterval time.Duration
	// AutomationOff starts the controller without resuming interrupted
	// policy runs and policy triggers (so no self-deploy
	// either); the API, observation and the retention jobs still run.
	// "lcm host upgrade" validates a migration this way.
	AutomationOff bool

	// GitHubWebhookSecret is the name (not the value) of the secret that
	// verifies GitHub push webhooks. Empty means pushes must authenticate
	// with an API token like any other ingest call.
	GitHubWebhookSecret string

	// ConnectionsFile is the YAML file of host-configured connections
	// (routers and the like); empty means no connections. It is loaded and
	// validated at startup by internal/connection.
	ConnectionsFile string
	// HostConfig is the root-owned host configuration LCM only reads, to
	// show which grants the host has given; empty selects DefaultHostConfig.
	HostConfig string

	// TrustedProxies lists the CIDR prefixes (or single addresses) of
	// reverse proxies whose X-Forwarded-For header names the client. Empty
	// trusts no proxy: the peer address is the client.
	TrustedProxies []string

	// AgentListen, when set, serves the agent routes on this address over
	// TLS with a certificate of LCM's own CA (the agent channel), next to
	// the main listener. Empty is off. It needs AgentURL.
	AgentListen string
	// AgentURL is the address remote machines reach LCM at, placed in join
	// commands; empty takes it from the request that creates the
	// enrollment. With AgentListen set it is required and names the
	// listener of the agent channel.
	AgentURL string
	// AgentNetworks are the client networks LCM's own binary is served to
	// for joining machines. The default, the Tailscale ranges, applies to the
	// main listener only; AgentNetworksSet says the operator chose the
	// networks, which then apply to the agent channel as well.
	AgentNetworks    []string
	AgentNetworksSet bool
}

// Default returns the configuration used when nothing is set.
func Default() Config {
	return Config{
		Journalctl:    "journalctl",
		Listen:        DefaultListen,
		DataDir:       DefaultDataDir,
		LogFormat:     DefaultLogFormat,
		LogLevel:      DefaultLogLevel,
		SessionTTL:    DefaultSessionTTL,
		AgentNetworks: append([]string(nil), DefaultAgentNetworks...),

		Systemctl:            "systemctl",
		Docker:               "docker",
		Git:                  "git",
		SystemctlPrivilege:   DefaultSystemctlPrivilege,
		RuntimeStatusTimeout: DefaultRuntimeStatusTimeout,
		RuntimeActionTimeout: DefaultRuntimeActionTimeout,
		LockTTL:              DefaultLockTTL,

		MonitorConcurrency:     DefaultMonitorConcurrency,
		MonitorRawRetention:    DefaultMonitorRawRetention,
		MonitorRollupRetention: DefaultMonitorRollupRetention,
		AlertResourceLabels:    slices.Clone(DefaultAlertResourceLabels),

		TimelineRetention:  DefaultTimelineRetention,
		RunRetentionKeep:   DefaultRunRetentionKeep,
		RunRetentionAge:    DefaultRunRetentionAge,
		DeploymentKeep:     DefaultDeploymentKeep,
		SelfBackupKeep:     DefaultSelfBackupKeep,
		VersionKeep:        DefaultVersionKeep,
		OperationRetention: DefaultOperationRetention,
		FailedLoginKeep:    DefaultFailedLoginKeep,
		MemoryLimit:        DefaultMemoryLimit,
		PruneInterval:      DefaultPruneInterval,
		HeartbeatInterval:  DefaultHeartbeatInterval,
	}
}

// FromEnv builds a Config from defaults overridden by environment variables.
// It reports unparsable values but does not validate semantics; call Validate
// after flags have been applied.
func FromEnv(getenv func(string) string) (Config, error) {
	// A removed variable would otherwise be ignored silently, and alerts
	// labelled the old way would stop reaching their resources.
	if getenv(envAlertServiceLabelsRemoved) != "" {
		return Config{}, fmt.Errorf("%s was removed; rename it to %s", envAlertServiceLabelsRemoved, EnvAlertResourceLabels)
	}
	c := Default()
	if v := getenv(EnvListen); v != "" {
		c.Listen = v
	}
	if v := getenv(EnvDataDir); v != "" {
		c.DataDir = v
	}
	if v := getenv(EnvLogFormat); v != "" {
		c.LogFormat = v
	}
	if v := getenv(EnvLogLevel); v != "" {
		c.LogLevel = v
	}
	if v := getenv(EnvCookieSecure); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return Config{}, fmt.Errorf("%s: invalid boolean %q", EnvCookieSecure, v)
		}
		c.CookieSecure = b
	}
	if v := getenv(EnvSessionTTL); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil {
			return Config{}, fmt.Errorf("%s: invalid duration %q", EnvSessionTTL, v)
		}
		c.SessionTTL = d
	}
	if v := getenv(EnvEngineWorkers); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return Config{}, fmt.Errorf("%s: invalid integer %q", EnvEngineWorkers, v)
		}
		c.EngineWorkers = n
	}
	if err := c.componentsFromEnv(getenv); err != nil {
		return Config{}, err
	}
	return c, nil
}

func (c *Config) componentsFromEnv(getenv func(string) string) error {
	str := func(dst *string, name string) {
		if v := getenv(name); v != "" {
			*dst = v
		}
	}
	var errs []error
	dur := func(dst *time.Duration, name string) {
		if v := getenv(name); v != "" {
			d, err := time.ParseDuration(v)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s: invalid duration %q", name, v))
				return
			}
			*dst = d
		}
	}
	num := func(dst *int, name string) {
		if v := getenv(name); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s: invalid integer %q", name, v))
				return
			}
			*dst = n
		}
	}
	str(&c.SecretsDir, EnvSecretsDir)
	str(&c.CalendarDir, EnvCalendarDir)
	str(&c.Systemctl, EnvSystemctl)
	str(&c.SystemctlPrivilege, EnvSystemctlPrivilege)
	str(&c.Docker, EnvDocker)
	str(&c.Git, EnvGit)
	str(&c.Journalctl, "LCM_JOURNALCTL")
	str(&c.SecurityMachineID, "LCM_SECURITY_MACHINE_ID")
	str(&c.SecurityKonataURL, "LCM_SECURITY_KONATA_URL")
	str(&c.SecurityTokenSecret, "LCM_SECURITY_TOKEN_SECRET")
	str(&c.SecurityWebhookURLSecret, "LCM_SECURITY_WEBHOOK_URL_SECRET")
	str(&c.SecurityWebhookTokenSecret, "LCM_SECURITY_WEBHOOK_TOKEN_SECRET")
	str(&c.HeartbeatURLSecret, EnvHeartbeatURLSecret)
	dur(&c.HeartbeatInterval, EnvHeartbeatInterval)
	if v := getenv("LCM_SECURITY_ENABLED"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, errors.New("LCM_SECURITY_ENABLED: invalid boolean"))
		} else {
			c.SecurityEnabled = b
		}
	}

	if v := getenv("LCM_MACHINE_POWER"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, fmt.Errorf("LCM_MACHINE_POWER: invalid boolean"))
		} else {
			c.MachinePower = b
		}
	}
	dur(&c.RuntimeStatusTimeout, EnvRuntimeStatusTimeout)
	dur(&c.RuntimeActionTimeout, EnvRuntimeActionTimeout)
	dur(&c.LockTTL, EnvLockTTL)
	num(&c.MonitorConcurrency, EnvMonitorConcurrency)
	dur(&c.MonitorRawRetention, EnvMonitorRawRetention)
	dur(&c.MonitorRollupRetention, EnvMonitorRollupRetention)
	if v := getenv(EnvAlertResourceLabels); v != "" {
		c.AlertResourceLabels = splitList(v)
	}
	dur(&c.TimelineRetention, EnvTimelineRetention)
	num(&c.RunRetentionKeep, EnvRunRetentionKeep)
	dur(&c.RunRetentionAge, EnvRunRetentionAge)
	num(&c.DeploymentKeep, EnvDeploymentKeep)
	num(&c.SelfBackupKeep, EnvSelfBackupKeep)
	str(&c.SelfBackupDir, EnvSelfBackupDir)
	num(&c.VersionKeep, EnvVersionKeep)
	dur(&c.OperationRetention, EnvOperationRetention)
	num(&c.FailedLoginKeep, EnvFailedLoginKeep)
	dur(&c.PruneInterval, EnvPruneInterval)
	str(&c.GitHubWebhookSecret, EnvGitHubWebhookSecret)
	str(&c.MemoryLimit, EnvMemoryLimit)
	str(&c.PprofListen, EnvPprofListen)
	if v := getenv(EnvAutomation); v != "" {
		if err := c.setAutomation(v); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", EnvAutomation, err))
		}
	}
	str(&c.ConnectionsFile, EnvConnectionsFile)
	str(&c.HostConfig, EnvHostConfig)
	if v := getenv(EnvTrustedProxies); v != "" {
		c.TrustedProxies = splitList(v)
	}
	str(&c.AgentListen, EnvAgentListen)
	str(&c.AgentURL, EnvAgentURL)
	if v := getenv(EnvAgentNetworks); v != "" {
		c.AgentNetworks = splitList(v)
		c.AgentNetworksSet = true
	}
	return errors.Join(errs...)
}

// setAutomation parses the value of LCM_AUTOMATION and --automation.
func (c *Config) setAutomation(v string) error {
	switch v {
	case "on":
		c.AutomationOff = false
	case "off":
		c.AutomationOff = true
	default:
		return fmt.Errorf("invalid value %q: want on or off", v)
	}
	return nil
}

// splitList splits a comma-separated list, trimming blanks and dropping
// empty items.
func splitList(s string) []string {
	var out []string
	for item := range strings.SplitSeq(s, ",") {
		if item = strings.TrimSpace(item); item != "" {
			out = append(out, item)
		}
	}
	return out
}

// stringList is a flag.Value for a comma-separated list.
type stringList struct{ p *[]string }

func (l stringList) String() string {
	if l.p == nil {
		return ""
	}
	return strings.Join(*l.p, ",")
}

func (l stringList) Set(s string) error {
	*l.p = splitList(s)
	return nil
}

// agentNetworksFlag is the flag of AgentNetworks; it records that the
// operator chose the networks.
type agentNetworksFlag struct{ c *Config }

func (f agentNetworksFlag) String() string {
	if f.c == nil {
		return ""
	}
	return strings.Join(f.c.AgentNetworks, ",")
}

func (f agentNetworksFlag) Set(s string) error {
	f.c.AgentNetworks = splitList(s)
	f.c.AgentNetworksSet = true
	return nil
}

// RegisterFlags registers every setting as a flag on fs. The current field
// values (defaults plus environment) become the flag defaults.
func (c *Config) RegisterFlags(fs *flag.FlagSet) {
	fs.StringVar(&c.Journalctl, "journalctl", c.Journalctl, "journalctl binary (LCM_JOURNALCTL)")
	fs.BoolVar(&c.MachinePower, "machine-power", c.MachinePower, "enable the separately installed restricted machine helper (LCM_MACHINE_POWER)")
	fs.StringVar(&c.Listen, "listen", c.Listen, "listen address ("+EnvListen+")")
	c.RegisterDataDirFlag(fs)
	fs.StringVar(&c.LogFormat, "log-format", c.LogFormat, "log format: text or json ("+EnvLogFormat+")")
	fs.StringVar(&c.LogLevel, "log-level", c.LogLevel, "log level: debug, info, warn or error ("+EnvLogLevel+")")
	fs.BoolVar(&c.CookieSecure, "cookie-secure", c.CookieSecure, "set the Secure attribute on the session cookie ("+EnvCookieSecure+")")
	fs.DurationVar(&c.SessionTTL, "session-ttl", c.SessionTTL, "session lifetime ("+EnvSessionTTL+")")
	fs.IntVar(&c.EngineWorkers, "engine-workers", c.EngineWorkers, "policy engine worker pool size, 0 for automatic ("+EnvEngineWorkers+")")

	fs.StringVar(&c.SecretsDir, "secrets-dir", c.SecretsDir, "directory of secret files, default <data-dir>/secrets ("+EnvSecretsDir+")")
	fs.StringVar(&c.CalendarDir, "calendar-dir", c.CalendarDir, "directory of cron calendar files, default <data-dir>/calendars ("+EnvCalendarDir+")")
	fs.StringVar(&c.Systemctl, "systemctl", c.Systemctl, "systemctl binary ("+EnvSystemctl+")")
	fs.StringVar(&c.SystemctlPrivilege, "systemctl-privilege", c.SystemctlPrivilege,
		"command prefix for system-scope systemctl actions; "+NoPrivilege+" or empty for none ("+EnvSystemctlPrivilege+")")
	fs.StringVar(&c.Docker, "docker", c.Docker, "docker binary ("+EnvDocker+")")
	fs.StringVar(&c.Git, "git", c.Git, "git binary ("+EnvGit+")")
	fs.DurationVar(&c.RuntimeStatusTimeout, "runtime-status-timeout", c.RuntimeStatusTimeout, "timeout of runtime status queries ("+EnvRuntimeStatusTimeout+")")
	fs.DurationVar(&c.RuntimeActionTimeout, "runtime-action-timeout", c.RuntimeActionTimeout, "timeout of start, stop and restart ("+EnvRuntimeActionTimeout+")")
	fs.DurationVar(&c.LockTTL, "lock-ttl", c.LockTTL, "expiry of a service lock whose holder crashed ("+EnvLockTTL+")")
	fs.IntVar(&c.MonitorConcurrency, "monitor-concurrency", c.MonitorConcurrency, "simultaneously running health probes ("+EnvMonitorConcurrency+")")
	fs.DurationVar(&c.MonitorRawRetention, "monitor-raw-retention", c.MonitorRawRetention, "how long raw check results are kept ("+EnvMonitorRawRetention+")")
	fs.DurationVar(&c.MonitorRollupRetention, "monitor-rollup-retention", c.MonitorRollupRetention, "how long one-minute rollups are kept ("+EnvMonitorRollupRetention+")")
	fs.Var(stringList{&c.AlertResourceLabels}, "alert-resource-labels", "comma-separated alert labels that name the resource ("+EnvAlertResourceLabels+")")
	fs.DurationVar(&c.TimelineRetention, "timeline-retention", c.TimelineRetention, "how long timeline entries are kept ("+EnvTimelineRetention+")")
	fs.IntVar(&c.RunRetentionKeep, "run-retention-keep", c.RunRetentionKeep, "finished runs kept per policy regardless of age ("+EnvRunRetentionKeep+")")
	fs.IntVar(&c.DeploymentKeep, "deployment-retention-keep", c.DeploymentKeep, "deployment records kept per service ("+EnvDeploymentKeep+")")
	fs.IntVar(&c.SelfBackupKeep, "self-backup-keep", c.SelfBackupKeep, "days of backups of LCM's own database kept in the self backup directory, 0 turns them off: no default backup policy, and the lcm.backup node refuses ("+EnvSelfBackupKeep+")")
	fs.StringVar(&c.SelfBackupDir, "self-backup-dir", c.SelfBackupDir, "absolute directory that holds the backups of LCM's own database, for example a mounted disk; it must exist and is never created (default <data dir>/backups, "+EnvSelfBackupDir+")")
	fs.DurationVar(&c.RunRetentionAge, "run-retention-age", c.RunRetentionAge, "finished runs younger than this are kept ("+EnvRunRetentionAge+")")
	fs.IntVar(&c.VersionKeep, "version-retention-keep", c.VersionKeep, "versions kept per Resource, Policy and Module document ("+EnvVersionKeep+")")
	fs.DurationVar(&c.OperationRetention, "operation-retention", c.OperationRetention, "how long finished operations are kept ("+EnvOperationRetention+")")
	fs.IntVar(&c.FailedLoginKeep, "failed-login-retention-keep", c.FailedLoginKeep, "failed-login audit entries kept ("+EnvFailedLoginKeep+")")
	fs.DurationVar(&c.PruneInterval, "prune-interval", c.PruneInterval, "how often retention jobs run ("+EnvPruneInterval+")")
	fs.StringVar(&c.MemoryLimit, "memory-limit", c.MemoryLimit, "soft memory limit such as 40MiB, 0 or off to disable ("+EnvMemoryLimit+")")
	fs.Func("automation", "on (default) or off: off keeps policy triggers and interrupted run recovery from running ("+EnvAutomation+")", c.setAutomation)
	fs.StringVar(&c.PprofListen, "pprof-listen", c.PprofListen, "serve pprof on this loopback address, off when empty ("+EnvPprofListen+")")
	fs.StringVar(&c.HostConfig, "host-config", c.HostConfig,
		"host configuration LCM reads to show the grants of the host, default "+DefaultHostConfig+" ("+EnvHostConfig+")")
	fs.StringVar(&c.ConnectionsFile, "connections-file", c.ConnectionsFile,
		"YAML file of host-configured connections such as routers, none when empty ("+EnvConnectionsFile+")")
	fs.StringVar(&c.GitHubWebhookSecret, "github-webhook-secret", c.GitHubWebhookSecret,
		"name of the secret that verifies GitHub push webhooks ("+EnvGitHubWebhookSecret+")")
	fs.Var(stringList{&c.TrustedProxies}, "trusted-proxies",
		"comma-separated CIDR prefixes of reverse proxies whose X-Forwarded-For is trusted ("+EnvTrustedProxies+")")
	fs.StringVar(&c.AgentListen, "agent-listen", c.AgentListen,
		"host:port of the TLS agent channel that remote machines reach without Tailscale; off when empty, needs the agent url ("+EnvAgentListen+")")
	fs.StringVar(&c.AgentURL, "agent-url", c.AgentURL,
		"https address remote machines reach LCM at, for join commands; empty takes the request's, required with the agent channel ("+EnvAgentURL+")")
	fs.Var(agentNetworksFlag{c}, "agent-networks",
		"comma-separated CIDR prefixes of clients that may download the agent binary; the default (the Tailscale ranges) does not apply to the agent channel ("+EnvAgentNetworks+")")
}

// RegisterDataDirFlag registers only the data directory flag, for commands
// that open the database without serving.
func (c *Config) RegisterDataDirFlag(fs *flag.FlagSet) {
	fs.StringVar(&c.DataDir, "data-dir", c.DataDir, "data directory ("+EnvDataDir+")")
}

// Validate checks the values without touching the filesystem.
func (c Config) Validate() error {
	var errs []error
	if _, err := ParseLevel(c.LogLevel); err != nil {
		errs = append(errs, err)
	}
	if c.LogFormat != "text" && c.LogFormat != "json" {
		errs = append(errs, fmt.Errorf("log format %q: must be text or json", c.LogFormat))
	}
	if _, _, err := splitListen(c.Listen); err != nil {
		errs = append(errs, err)
	}
	if strings.TrimSpace(c.DataDir) == "" {
		errs = append(errs, errors.New("data dir must not be empty"))
	}
	if c.SessionTTL <= 0 {
		errs = append(errs, fmt.Errorf("session ttl %s: must be positive", c.SessionTTL))
	}
	if c.EngineWorkers < 0 || c.EngineWorkers > MaxEngineWorkers {
		errs = append(errs, fmt.Errorf("engine workers %d: must be between 0 and %d", c.EngineWorkers, MaxEngineWorkers))
	}
	errs = append(errs, c.validateComponents()...)
	return errors.Join(errs...)
}

func (c Config) validateComponents() []error {
	var errs []error
	if strings.TrimSpace(c.Journalctl) == "" {
		errs = append(errs, errors.New("journalctl binary must not be empty"))
	}
	positive := func(name string, d time.Duration) {
		if d <= 0 {
			errs = append(errs, fmt.Errorf("%s %s: must be positive", name, d))
		}
	}
	for name, bin := range map[string]string{"systemctl": c.Systemctl, "docker": c.Docker, "git": c.Git} {
		if strings.TrimSpace(bin) == "" {
			errs = append(errs, fmt.Errorf("%s binary must not be empty", name))
		}
	}
	positive("runtime status timeout", c.RuntimeStatusTimeout)
	positive("runtime action timeout", c.RuntimeActionTimeout)
	positive("lock ttl", c.LockTTL)
	if c.LockTTL > lock.MaxTTL {
		errs = append(errs, fmt.Errorf("lock ttl %s: must not exceed %s", c.LockTTL, lock.MaxTTL))
	}
	if c.MonitorConcurrency < 1 || c.MonitorConcurrency > MaxMonitorConcurrency {
		errs = append(errs, fmt.Errorf("monitor concurrency %d: must be between 1 and %d", c.MonitorConcurrency, MaxMonitorConcurrency))
	}
	positive("monitor raw retention", c.MonitorRawRetention)
	positive("monitor rollup retention", c.MonitorRollupRetention)
	if c.MonitorRollupRetention < c.MonitorRawRetention {
		errs = append(errs, fmt.Errorf("monitor rollup retention %s: must not be shorter than raw retention %s",
			c.MonitorRollupRetention, c.MonitorRawRetention))
	}
	if len(c.AlertResourceLabels) == 0 {
		errs = append(errs, errors.New("alert resource labels must not be empty"))
	}
	positive("timeline retention", c.TimelineRetention)
	if c.RunRetentionKeep < 1 {
		errs = append(errs, fmt.Errorf("run retention keep %d: must be at least 1", c.RunRetentionKeep))
	}
	positive("run retention age", c.RunRetentionAge)
	if c.SelfBackupKeep < 0 || c.SelfBackupKeep > 366 {
		errs = append(errs, fmt.Errorf("self backup keep %d: must be between 0 and 366", c.SelfBackupKeep))
	}
	if err := c.validateSelfBackupDir(); err != nil {
		errs = append(errs, err)
	}
	if c.DeploymentKeep < 1 {
		errs = append(errs, fmt.Errorf("deployment retention keep %d: must be at least 1", c.DeploymentKeep))
	}
	if c.VersionKeep < 1 {
		errs = append(errs, fmt.Errorf("version retention keep %d: must be at least 1", c.VersionKeep))
	}
	positive("operation retention", c.OperationRetention)
	if c.FailedLoginKeep < 1 {
		errs = append(errs, fmt.Errorf("failed login retention keep %d: must be at least 1", c.FailedLoginKeep))
	}
	positive("prune interval", c.PruneInterval)
	if _, err := c.MemoryLimitBytes(); err != nil {
		errs = append(errs, err)
	}
	if c.PprofListen != "" {
		if host, _, err := splitListen(c.PprofListen); err != nil {
			errs = append(errs, fmt.Errorf("pprof listen: %w", err))
		} else if !isLoopbackHost(host) {
			errs = append(errs, fmt.Errorf("pprof listen %q: must be a loopback address", c.PprofListen))
		}
	}
	if _, err := c.TrustedProxyPrefixes(); err != nil {
		errs = append(errs, err)
	}
	if _, err := c.AgentNetworkPrefixes(); err != nil {
		errs = append(errs, err)
	}
	errs = append(errs, c.validateAgentChannel()...)
	if c.AgentURL != "" {
		if u, err := enroll.ParseServerURL(c.AgentURL); err != nil {
			errs = append(errs, fmt.Errorf("agent url: %w", err))
		} else if host, _, lerr := splitListen(c.Listen); lerr == nil && c.AgentListen == "" && isLoopbackHost(host) && !isLoopbackHost(u.Hostname()) && len(c.TrustedProxies) == 0 {
			// Machines reach a loopback-only server through a proxy, so
			// every client address is the proxy's unless it is trusted:
			// 20 wrong join codes would lock every machine out and the
			// binary download would be refused to all of them.
			errs = append(errs, fmt.Errorf("agent url %q: LCM listens on %s, so remote machines reach it through a reverse proxy; set %s to the proxy (for tailscale serve: 127.0.0.1/32,::1/128) so client addresses are read from X-Forwarded-For", c.AgentURL, c.Listen, EnvTrustedProxies))
		}
	}
	if c.GitHubWebhookSecret != "" && !secret.ValidName(c.GitHubWebhookSecret) {
		errs = append(errs, fmt.Errorf("github webhook secret %q: not a valid secret name", c.GitHubWebhookSecret))
	}
	if c.HeartbeatURLSecret != "" && !secret.ValidName(c.HeartbeatURLSecret) {
		errs = append(errs, fmt.Errorf("heartbeat URL secret %q: not a valid secret name", c.HeartbeatURLSecret))
	}
	if c.HeartbeatInterval < MinHeartbeatInterval {
		errs = append(errs, fmt.Errorf("heartbeat interval %s: must be at least %s", c.HeartbeatInterval, MinHeartbeatInterval))
	}
	if c.SecurityEnabled && strings.TrimSpace(c.SecurityMachineID) == "" {
		errs = append(errs, errors.New("security: immutable Machine id is required when enabled"))
	}
	if (c.SecurityKonataURL == "") != (c.SecurityTokenSecret == "") {
		errs = append(errs, errors.New("security: configure both Konata route and token secret, or neither"))
	}
	if c.SecurityTokenSecret != "" && !secret.ValidName(c.SecurityTokenSecret) {
		errs = append(errs, errors.New("security: invalid token secret name"))
	}
	if c.SecurityKonataURL != "" {
		u, err := url.Parse(c.SecurityKonataURL)
		if err != nil || u.Scheme != "http" || (u.Hostname() != "127.0.0.1" && u.Hostname() != "::1") || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !strings.HasPrefix(u.Path, "/notifications/") || strings.TrimPrefix(u.Path, "/notifications/") == "" || strings.Contains(strings.TrimPrefix(u.Path, "/notifications/"), "/") {
			errs = append(errs, errors.New("security: Konata URL must be a loopback HTTP notification route without credentials or query"))
		}
	}
	if c.SecurityWebhookURLSecret != "" && !secret.ValidName(c.SecurityWebhookURLSecret) {
		errs = append(errs, errors.New("security: invalid webhook URL secret name"))
	}
	if c.SecurityWebhookTokenSecret != "" && !secret.ValidName(c.SecurityWebhookTokenSecret) {
		errs = append(errs, errors.New("security: invalid webhook token secret name"))
	}
	if c.SecurityWebhookTokenSecret != "" && c.SecurityWebhookURLSecret == "" {
		errs = append(errs, errors.New("security: a webhook token secret needs a webhook URL secret"))
	}
	return errs
}

// validateAgentChannel checks the settings of the agent channel. Its listener
// is reached directly, so the rule that a loopback listener needs a trusted
// proxy for a non-loopback agent URL applies to the main listener only.
func (c Config) validateAgentChannel() []error {
	if c.AgentListen == "" {
		return nil
	}
	var errs []error
	if _, _, err := splitListen(c.AgentListen); err != nil {
		errs = append(errs, fmt.Errorf("agent listen: %w", err))
	}
	if !strings.HasSuffix(c.AgentListen, ":0") && (c.AgentListen == c.Listen || c.AgentListen == c.PprofListen) {
		errs = append(errs, fmt.Errorf("agent listen %q: must differ from the console and pprof listen addresses", c.AgentListen))
	}
	switch u, err := url.Parse(c.AgentURL); {
	case c.AgentURL == "":
		errs = append(errs, fmt.Errorf("%s is required with %s: the https address remote machines reach the channel at, whose host the certificate is issued for", EnvAgentURL, EnvAgentListen))
	case err != nil || u.Scheme != "https":
		errs = append(errs, fmt.Errorf("agent url %q: the agent channel is TLS, so it must be https://host[:port]", c.AgentURL))
	}
	return errs
}

// TrustedProxyPrefixes parses TrustedProxies. A single address stands for
// the prefix of just that address.
func (c Config) TrustedProxyPrefixes() ([]netip.Prefix, error) {
	return parsePrefixes("trusted proxies", c.TrustedProxies)
}

// AgentNetworkPrefixes parses AgentNetworks like TrustedProxyPrefixes.
func (c Config) AgentNetworkPrefixes() ([]netip.Prefix, error) {
	return parsePrefixes("agent networks", c.AgentNetworks)
}

func parsePrefixes(name string, list []string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, raw := range list {
		p, err := netip.ParsePrefix(raw)
		if err != nil {
			a, aerr := netip.ParseAddr(raw)
			if aerr != nil || a.Zone() != "" {
				return nil, fmt.Errorf("%s: %q is not a CIDR prefix or IP address", name, raw)
			}
			p = netip.PrefixFrom(a, a.BitLen())
		}
		out = append(out, p.Masked())
	}
	return out, nil
}

// Privilege returns the systemctl privilege prefix as an argv list. A
// non-nil empty list means "run without a prefix", which is how the
// runtime package distinguishes it from "use its default".
func (c Config) Privilege() []string {
	fields := strings.Fields(c.SystemctlPrivilege)
	if len(fields) == 0 || (len(fields) == 1 && strings.EqualFold(fields[0], NoPrivilege)) {
		return []string{}
	}
	return fields
}

// systemDirs are directories LCM must never write backups into.
var systemDirs = []string{"/proc", "/sys", "/dev", "/boot", "/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64"}

// validateSelfBackupDir checks an explicit backup directory without touching
// the filesystem: a clean absolute path that is neither a system directory,
// nor the data directory or a parent of it, nor inside the secrets directory.
// The directory itself is checked when a backup is made, because a mount
// may come after the server starts.
func (c Config) validateSelfBackupDir() error {
	dir := c.SelfBackupDir
	if dir == "" {
		return nil
	}
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return fmt.Errorf("self backup dir %q: must be a clean absolute path", dir)
	}
	within := func(path, root string) bool {
		rel, err := filepath.Rel(root, path)
		return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
	}
	if dir == string(filepath.Separator) {
		return fmt.Errorf("self backup dir %q: must not be the root directory", dir)
	}
	for _, sys := range systemDirs {
		if within(dir, sys) {
			return fmt.Errorf("self backup dir %q: must not be inside %s", dir, sys)
		}
	}
	data, err := filepath.Abs(c.DataDir)
	if err != nil {
		return fmt.Errorf("self backup dir %q: %w", dir, err)
	}
	if within(data, dir) {
		return fmt.Errorf("self backup dir %q: must not be the data directory %q or contain it", dir, data)
	}
	if secrets, err := filepath.Abs(c.SecretsPath()); err == nil && within(dir, secrets) {
		return fmt.Errorf("self backup dir %q: must not be inside the secrets directory %q", dir, secrets)
	}
	return nil
}

// HostConfigPath returns the effective host configuration file.
func (c Config) HostConfigPath() string {
	if c.HostConfig != "" {
		return c.HostConfig
	}
	return DefaultHostConfig
}

// SecretsPath returns the effective secrets directory.
func (c Config) SecretsPath() string {
	if c.SecretsDir != "" {
		return c.SecretsDir
	}
	return filepath.Join(c.DataDir, SecretsDirName)
}

// AgentCAPath is the directory of the agent channel's CA files.
func (c Config) AgentCAPath() string {
	return filepath.Join(c.DataDir, agentca.DirName)
}

// SecretReferences returns the secrets that server settings name, each with
// the settings that name it. The console must not write or delete these: a
// changed value could redirect security alerts or forge a webhook. Settings
// are read from the configuration, so a flag counts as much as a variable.
func (c Config) SecretReferences() map[string][]string {
	out := map[string][]string{}
	for setting, name := range map[string]string{
		"LCM_SECURITY_TOKEN_SECRET":         c.SecurityTokenSecret,
		"LCM_SECURITY_WEBHOOK_URL_SECRET":   c.SecurityWebhookURLSecret,
		"LCM_SECURITY_WEBHOOK_TOKEN_SECRET": c.SecurityWebhookTokenSecret,
		EnvGitHubWebhookSecret:              c.GitHubWebhookSecret,
		EnvHeartbeatURLSecret:               c.HeartbeatURLSecret,
	} {
		if name != "" {
			out[name] = append(out[name], setting)
		}
	}
	return out
}

// EnvSecretReferences returns the secrets that LCM_*_SECRET variables in
// environ ("NAME=value" entries) name, each with the variables naming it. It
// covers settings added after this was written, so that a new setting that
// names a secret is host-managed without being listed anywhere. Variables of
// the LCM_SECRET_ family hold secret values, not names, and are skipped.
func EnvSecretReferences(environ []string) map[string][]string {
	out := map[string][]string{}
	for _, kv := range environ {
		key, value, ok := strings.Cut(kv, "=")
		if !ok || !strings.HasPrefix(key, "LCM_") || !strings.HasSuffix(key, "_SECRET") ||
			strings.HasPrefix(key, secret.EnvPrefix) || !secret.ValidName(value) {
			continue
		}
		out[value] = append(out[value], key)
	}
	return out
}

// MergeSecretReferences returns the union of the maps; each setting list is
// sorted and free of duplicates.
func MergeSecretReferences(maps ...map[string][]string) map[string][]string {
	out := map[string][]string{}
	for _, m := range maps {
		for name, settings := range m {
			out[name] = append(out[name], settings...)
		}
	}
	for name, settings := range out {
		slices.Sort(settings)
		out[name] = slices.Compact(settings)
	}
	return out
}

// CalendarPath returns the effective calendar directory.
func (c Config) CalendarPath() string {
	if c.CalendarDir != "" {
		return c.CalendarDir
	}
	return filepath.Join(c.DataDir, CalendarDirName)
}

// WorkPath returns the absolute build directory: LCM clones the source of
// each service into <work>/<resource name> and deploys from there. It is
// absolute because documents are checked against it.
func (c Config) WorkPath() (string, error) {
	abs, err := filepath.Abs(filepath.Join(c.DataDir, WorkDirName))
	if err != nil {
		return "", fmt.Errorf("work dir: %w", err)
	}
	return abs, nil
}

// EnsureServeDirs creates the secrets and calendar
// directories (mode 0700) when missing.
func (c Config) EnsureServeDirs() error {
	dirs := map[string]string{"secrets dir": c.SecretsPath(), "calendar dir": c.CalendarPath()}
	for name, dir := range dirs {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("%s %q: %w", name, dir, err)
		}
	}
	return nil
}

// MissingBinaries lists the configured binaries that cannot be found, as
// "name (path)". Missing binaries are not errors because a host may use
// only some runtimes; callers should warn.
func (c Config) MissingBinaries() []string {
	var missing []string
	for _, b := range []struct{ name, path string }{
		{"systemctl", c.Systemctl}, {"docker", c.Docker}, {"git", c.Git},
	} {
		if _, err := exec.LookPath(b.path); err != nil {
			missing = append(missing, b.name+" ("+b.path+")")
		}
	}
	return missing
}

// EnsureDataDir creates the data directory (mode 0700) when missing and
// verifies that it is writable.
func (c Config) EnsureDataDir() error {
	if err := os.MkdirAll(c.DataDir, 0o700); err != nil {
		return fmt.Errorf("data dir %q: %w", c.DataDir, err)
	}
	f, err := os.CreateTemp(c.DataDir, ".write-check-*")
	if err != nil {
		return fmt.Errorf("data dir %q is not writable: %w", c.DataDir, err)
	}
	name := f.Name()
	if err := f.Close(); err != nil {
		return fmt.Errorf("data dir %q: %w", c.DataDir, err)
	}
	if err := os.Remove(name); err != nil {
		return fmt.Errorf("data dir %q: %w", c.DataDir, err)
	}
	return nil
}

// SelfBackupPath returns the directory of LCM's own backups: the explicit
// SelfBackupDir, else <data dir>/backups.
func (c Config) SelfBackupPath() string {
	if c.SelfBackupDir != "" {
		return c.SelfBackupDir
	}
	return filepath.Join(c.DataDir, SelfBackupDirName)
}

// DBPath returns the SQLite file path.
func (c Config) DBPath() string {
	return filepath.Join(c.DataDir, DBFileName)
}

// IsLoopback reports whether the listen address only accepts local clients.
func (c Config) IsLoopback() bool {
	host, _, err := splitListen(c.Listen)
	return err == nil && isLoopbackHost(host)
}

func isLoopbackHost(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// MemoryLimitBytes parses MemoryLimit. Zero means no limit. Accepted forms
// are a byte count or a number with a unit suffix: K, M, G (also KiB, MiB,
// GiB; all binary multiples), written like 40MiB or 64M.
func (c Config) MemoryLimitBytes() (int64, error) {
	v := strings.ToLower(strings.TrimSpace(c.MemoryLimit))
	if v == "" || v == "0" || v == "off" {
		return 0, nil
	}
	mult := int64(1)
	for _, u := range []struct {
		suffix string
		mult   int64
	}{{"kib", 1 << 10}, {"mib", 1 << 20}, {"gib", 1 << 30}, {"k", 1 << 10}, {"m", 1 << 20}, {"g", 1 << 30}, {"b", 1}} {
		if strings.HasSuffix(v, u.suffix) {
			v, mult = strings.TrimSpace(strings.TrimSuffix(v, u.suffix)), u.mult
			break
		}
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n <= 0 || n > math.MaxInt64/mult {
		return 0, fmt.Errorf("memory limit %q: want a size such as 40MiB, or off", c.MemoryLimit)
	}
	return n * mult, nil
}

// ParseLevel converts a level name to a slog level.
func ParseLevel(s string) (slog.Level, error) {
	switch s {
	case "debug":
		return slog.LevelDebug, nil
	case "info":
		return slog.LevelInfo, nil
	case "warn":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	}
	return 0, fmt.Errorf("log level %q: must be debug, info, warn or error", s)
}

// NewLogger builds the process logger writing to w. The configuration must
// have been validated.
func (c Config) NewLogger(w io.Writer) *slog.Logger {
	level, err := ParseLevel(c.LogLevel)
	if err != nil {
		level = slog.LevelInfo
	}
	opts := &slog.HandlerOptions{Level: level}
	if c.LogFormat == "json" {
		return slog.New(slog.NewJSONHandler(w, opts))
	}
	return slog.New(slog.NewTextHandler(w, opts))
}

func splitListen(addr string) (host string, port int, err error) {
	host, p, err := net.SplitHostPort(addr)
	if err != nil {
		return "", 0, fmt.Errorf("listen address %q: %w", addr, err)
	}
	port, err = strconv.Atoi(p)
	if err != nil || port < 0 || port > 65535 {
		return "", 0, fmt.Errorf("listen address %q: invalid port %q", addr, p)
	}
	return host, port, nil
}
