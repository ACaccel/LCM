// Package app is the composition root: it builds every component in
// dependency order, wires the adapters between them, runs the background
// loops and shuts everything down in reverse. Components never construct
// each other; this package is the only place that knows the whole graph.
package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ACaccel/lcm/internal/agentca"
	"github.com/ACaccel/lcm/internal/api"
	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/buildinfo"
	"github.com/ACaccel/lcm/internal/catalog"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/connection"
	"github.com/ACaccel/lcm/internal/datalock"
	"github.com/ACaccel/lcm/internal/deployhelper"
	"github.com/ACaccel/lcm/internal/docapply"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/events"
	"github.com/ACaccel/lcm/internal/execx"
	"github.com/ACaccel/lcm/internal/heartbeat"
	"github.com/ACaccel/lcm/internal/hostsetup"
	"github.com/ACaccel/lcm/internal/lock"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/machine/local"
	"github.com/ACaccel/lcm/internal/machine/power"
	"github.com/ACaccel/lcm/internal/maintenance"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/modules"
	"github.com/ACaccel/lcm/internal/monitor"
	"github.com/ACaccel/lcm/internal/node"
	"github.com/ACaccel/lcm/internal/nodes/core"
	"github.com/ACaccel/lcm/internal/nodes/flow"
	"github.com/ACaccel/lcm/internal/nodes/guard"
	lcmnodes "github.com/ACaccel/lcm/internal/nodes/lcm"
	"github.com/ACaccel/lcm/internal/nodes/lifecycle"
	"github.com/ACaccel/lcm/internal/nodes/network"
	"github.com/ACaccel/lcm/internal/nodes/notify"
	"github.com/ACaccel/lcm/internal/nodes/stateful"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/retention"
	"github.com/ACaccel/lcm/internal/router"
	rt "github.com/ACaccel/lcm/internal/runtime"
	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/secretadmin"
	"github.com/ACaccel/lcm/internal/security"
	"github.com/ACaccel/lcm/internal/security/channels"
	"github.com/ACaccel/lcm/internal/securityhost"
	"github.com/ACaccel/lcm/internal/selfbackup"
	"github.com/ACaccel/lcm/internal/signal"
	"github.com/ACaccel/lcm/internal/state"
	"github.com/ACaccel/lcm/internal/store"
	"github.com/ACaccel/lcm/internal/sysnotify"
	"github.com/ACaccel/lcm/internal/trigger"
	"github.com/ACaccel/lcm/internal/webui"
)

// shutdownTimeout bounds the graceful stop of the HTTP server.
const shutdownTimeout = 10 * time.Second

// Option customizes New, mainly to substitute fakes in tests.
type Option func(*options)

type options struct {
	machineObserver machine.Observer
	machinePower    machine.PowerBackend
	deployHelper    rt.DeployHelper
	restoreSettle   time.Duration
	routerHTTP      *http.Client
	clock           clock.Clock
	log             *slog.Logger
	runner          execx.Runner
	client          *http.Client
	git             trigger.GitRunner
	connectionTrust connection.TrustCheck
	hostStatus      api.HostStatusFunc
	hostConfig      hostConfigReader
	commit          string
	agentExecutable string
	environ         func() []string
	noBackupPolicy  bool

	observers []engine.Observer
}

// WithoutBackupPolicy keeps the server from deploying the default backup
// policy at start. Tests that count or list policies use it.
func WithoutBackupPolicy() Option { return func(o *options) { o.noBackupPolicy = true } }

// WithClock replaces the real clock in every component.
func WithClock(c clock.Clock) Option { return func(o *options) { o.clock = c } }

// WithLogger replaces the logger, which otherwise follows the
// configuration and writes to stderr.
func WithLogger(l *slog.Logger) Option { return func(o *options) { o.log = l } }

// WithRunner replaces the command runner behind runtime adapters, lifecycle
// commands and command-backed health checks.
func WithRunner(r execx.Runner) Option { return func(o *options) { o.runner = r } }

// WithMachineObserver substitutes telemetry without reading the test host.
func WithMachineObserver(observer machine.Observer) Option {
	return func(o *options) { o.machineObserver = observer }
}

// WithMachinePower substitutes the privileged boundary for deterministic tests.
func WithMachinePower(backend machine.PowerBackend) Option {
	return func(o *options) { o.machinePower = backend }
}

// WithDeployHelper substitutes the deploy helper of managed services, which
// otherwise runs through its sudo wrapper when that is installed.
func WithDeployHelper(h rt.DeployHelper) Option {
	return func(o *options) { o.deployHelper = h }
}

// WithRestoreSettle sets how long a restored service gets to become active
// before the restore is undone; negative checks at once. Tests use it.
func WithRestoreSettle(d time.Duration) Option { return func(o *options) { o.restoreSettle = d } }

// WithRouterHTTPClient replaces the HTTP client that router clients use to
// reach router web interfaces.
func WithRouterHTTPClient(c *http.Client) Option { return func(o *options) { o.routerHTTP = c } }

// WithHTTPClient replaces the HTTP client of the network, notify and
// flow nodes.
func WithHTTPClient(c *http.Client) Option { return func(o *options) { o.client = c } }

// WithGitRunner replaces the git remote reader of trigger.git.
func WithGitRunner(g trigger.GitRunner) Option { return func(o *options) { o.git = g } }

// WithConnectionsTrust replaces the root ownership check of the
// connections file, for tests that cannot create root-owned files.
func WithConnectionsTrust(c connection.TrustCheck) Option {
	return func(o *options) { o.connectionTrust = c }
}

// WithCommit replaces the commit that the process reports as its own build,
// which the marker of "lcm host upgrade" is compared with.
func WithCommit(c string) Option { return func(o *options) { o.commit = c } }

// WithHostStatus replaces the read of the root-owned host files behind the
// host components endpoint, for tests that must not depend on the machine
// they run on.
func WithHostStatus(f api.HostStatusFunc) Option { return func(o *options) { o.hostStatus = f } }

// WithHostConfig replaces the read of the host configuration behind the
// grants LCM reports, for tests that cannot create root-owned files.
func WithHostConfig(f func() (hostsetup.Config, error)) Option {
	return func(o *options) { o.hostConfig = f }
}

// WithEnviron replaces os.Environ as the source of the server settings that
// name secrets; those secrets are host-managed (see internal/secretadmin).
func WithEnviron(f func() []string) Option { return func(o *options) { o.environ = f } }

// WithAgentExecutable replaces the running executable as the binary served
// to joining machines, for tests.
func WithAgentExecutable(path string) Option { return func(o *options) { o.agentExecutable = path } }

// WithObservers adds engine observers next to the ones the app installs.
func WithObservers(obs ...engine.Observer) Option {
	return func(o *options) { o.observers = append(o.observers, obs...) }
}

// App is a fully wired LCM process. The exported components are for the
// HTTP layer and tests; callers must not Close them individually.
type App struct {
	Security     *security.Manager
	SecurityHost *securityhost.Client
	// SysNotify queues and delivers the messages policies address to the
	// server with the notify node's system target, through the security
	// notification channels.
	SysNotify *sysnotify.Manager
	// Heartbeat is the outbound dead-man switch; nil unless
	// LCM_HEARTBEAT_URL_SECRET is set.
	Heartbeat *heartbeat.Beat
	Machines  *machine.Manager
	// Agents enrolls remote machines and holds their credentials.
	Agents *enroll.Enroller
	// Routers observes and reboots router resources through Connections,
	// the host-configured connections.
	Routers     *router.Manager
	Connections *connection.Set
	Maintenance *maintenance.Gate
	// Resources holds the identity, documents and phase of every resource.
	Resources      *resource.Store
	controllerLock *os.File
	Config         config.Config
	DB             *store.DB
	Audit          *audit.Log
	Auth           *auth.Service
	Bus            *signal.Bus
	Events         *events.Hub
	Secrets        *secret.Resolver
	State          *state.Store
	Locks          *lock.Manager
	Runtimes       *rt.Registry
	Catalog        *catalog.Catalog
	Manager        *catalog.Manager
	Routes         *catalog.RouteSync
	Monitor        *monitor.Monitor
	Modules        *modules.Store
	Registry       *node.Registry
	Engine         *engine.Engine
	Triggers       *trigger.Manager
	// DocApply applies and exports documents.
	DocApply *docapply.Applier
	// Retention bounds document versions, finished operations and
	// failed-login audit entries across components.
	Retention *retention.Pruner
	// SelfBackup backs up LCM's own database and secrets for the lcm.backup
	// node; nil when self-backup-keep is 0.
	SelfBackup *selfbackup.Backuper
	Clock      clock.Clock

	log      *slog.Logger
	listener net.Listener
	server   *http.Server
	// The agent channel exists only when LCM_AGENT_LISTEN is set: its own
	// listener and server, and the CA that signs the server certificate.
	agentListener net.Listener
	agentServer   *http.Server
	agentCA       *agentca.CA
	agentTLS      *agentca.Server
	// pprofListener and pprofServer exist only when profiling is enabled.
	pprofListener net.Listener
	pprofServer   *http.Server
	api           *api.Server
	agentBinary   *selfBinary
	syncer        *monitorSyncer
	follower      *catalog.Follower
	releaser      *stateful.Releaser

	// ctx ends when Close starts, which stops loops that Run started.
	ctx    context.Context
	cancel context.CancelFunc
	// loops tracks the goroutines Run starts; Close waits for them.
	loops            sync.WaitGroup
	started          atomic.Bool
	closeOnce        sync.Once
	closeErr         error
	recoveryDeferred atomic.Bool
	// loopBeat is the Unix millisecond time the reconcile loop last ran;
	// the heartbeat reads it to tell whether the background loops live.
	loopBeat        atomic.Int64
	automationReady chan struct{}
	automationOnce  sync.Once
}

// New validates cfg, builds and recovers all components and binds the
// listen address. It starts no background loops other than the ones the
// components own (engine workers, timeline follower); Run starts the rest.
// On error everything built so far is released.
func New(ctx context.Context, cfg config.Config, opts ...Option) (_ *App, err error) {
	var o options
	for _, opt := range opts {
		opt(&o)
	}
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	if err := cfg.EnsureDataDir(); err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	if err := cfg.EnsureServeDirs(); err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	if o.clock == nil {
		o.clock = clock.Real()
	}
	if o.log == nil {
		o.log = cfg.NewLogger(os.Stderr)
	}
	if o.hostStatus == nil {
		// Only the filesystem is set: status reads files and runs nothing.
		o.hostStatus = func() ([]hostsetup.ComponentStatus, error) {
			return hostsetup.Status(hostsetup.Host{FS: hostsetup.OS{}})
		}
	}
	if o.runner == nil {
		o.runner = execx.New()
	}
	log, clk := o.log, o.clock

	if !cfg.IsLoopback() {
		log.Warn("listening on a non-loopback address; the API is served over plain HTTP, put a TLS proxy in front",
			"listen", cfg.Listen, "cookie_secure", cfg.CookieSecure)
	}
	if missing := cfg.MissingBinaries(); len(missing) > 0 {
		log.Warn("configured programs not found; the runtimes that need them will fail", "missing", missing)
	}

	a := &App{Config: cfg, Clock: clk, log: log}
	a.ctx, a.cancel = context.WithCancel(context.Background())
	// Unwinding on a failed New uses the same path as Close, so a half-built
	// App can never leak a database handle or goroutine.
	defer func() {
		if err != nil {
			closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
			defer cancel()
			_ = a.Close(closeCtx)
		}
	}()

	if a.controllerLock, err = datalock.Acquire(cfg.DataDir); err != nil {
		return nil, err
	}

	// Binding first makes a port conflict fail before recovery restarts
	// runs or touches services.
	if a.listener, err = net.Listen("tcp", cfg.Listen); err != nil {
		return nil, fmt.Errorf("listen: %w", err)
	}

	if cfg.AgentListen != "" {
		// The CA is opened before anything else is built, so a CA that
		// cannot be used stops the start with its own message.
		if err = a.openAgentChannel(); err != nil {
			return nil, err
		}
	}

	if cfg.PprofListen != "" {
		if a.pprofListener, err = net.Listen("tcp", cfg.PprofListen); err != nil {
			return nil, fmt.Errorf("pprof listen: %w", err)
		}
		a.pprofServer = newPprofServer()
		log.Warn("pprof is enabled; it exposes runtime internals", "listen", a.pprofListener.Addr().String())
	}

	workDir, err := cfg.WorkPath()
	if err != nil {
		return nil, err
	}
	if a.DB, err = store.Open(ctx, cfg.DBPath(), store.WithGit(cfg.Git), store.WithWorkDir(workDir)); err != nil {
		return nil, err
	}
	ready := func(component string, attrs ...any) {
		log.Info("component ready", append([]any{"component", component}, attrs...)...)
	}
	ready("store", "path", cfg.DBPath())
	a.Audit = audit.New(a.DB, audit.WithClock(clk.Now))
	if a.Auth, err = auth.NewService(a.DB, a.Audit, cfg.SessionTTL, auth.WithClock(clk.Now)); err != nil {
		return nil, err
	}
	a.Bus = signal.NewBus(log.With("component", "signal"), clk.Now)
	a.Events = events.NewHub(log.With("component", "events"), clk.Now)
	a.Events.FollowBus(a.Bus)
	// Strict: a secret file other users can read is refused, not used.
	a.Secrets = secret.New(cfg.SecretsPath(), secret.WithStrict(), secret.WithLogger(log.With("component", "secret")))
	// Connections are host configuration: a broken file or an unresolvable
	// password secret stops the server instead of failing later.
	var connOpts []connection.LoadOption
	if o.connectionTrust != nil {
		connOpts = append(connOpts, connection.WithTrustCheck(o.connectionTrust))
	}
	if a.Connections, err = connection.Load(cfg.ConnectionsFile, a.Secrets, connOpts...); err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	a.State = state.New(a.DB, state.WithClock(clk.Now))
	if a.Retention, err = retention.New(retention.Config{
		DB: a.DB, Clock: clk, VersionKeep: cfg.VersionKeep, OperationAge: cfg.OperationRetention, FailedLoginKeep: cfg.FailedLoginKeep,
	}); err != nil {
		return nil, err
	}
	a.Locks = lock.New(a.DB, lock.WithClock(clk), lock.WithAudit(a.Audit))
	a.Maintenance = maintenance.New(a.DB)
	// The monitor comes first: the resource store validates every saved
	// document's checks against its check types, and the machine type feeds
	// it native health.
	a.Monitor, err = monitor.New(ctx, monitor.Config{
		DB: a.DB, Bus: a.Bus, Logger: log.With("component", "monitor"), Clock: clk,
		Runner:      monitorRunner{run: o.runner, binaries: map[string]string{"systemctl": cfg.Systemctl, "docker": cfg.Docker}},
		Concurrency: cfg.MonitorConcurrency, RawRetention: cfg.MonitorRawRetention,
		RollupRetention: cfg.MonitorRollupRetention, PruneInterval: cfg.PruneInterval,
		AlertResourceLabels: cfg.AlertResourceLabels,
	})
	if err != nil {
		return nil, err
	}
	ready("monitor", "concurrency", cfg.MonitorConcurrency)

	a.Resources, err = resource.New(resource.Config{
		DB: a.DB, Gate: a.Maintenance, Audit: a.Audit, Clock: clk, Log: log.With("component", "resource"),
		Checks: a.Monitor,
	})
	if err != nil {
		return nil, err
	}
	logMigrationWarnings(ctx, a.DB, log)

	observer := o.machineObserver
	if observer == nil {
		observer = local.Observer{Runner: local.Runner{Runner: o.runner, Systemctl: cfg.Systemctl, Journalctl: cfg.Journalctl}, Clock: clk}
	}
	backend := o.machinePower
	if backend == nil {
		backend = machinePower{enabled: cfg.MachinePower, client: power.Client{Runner: o.runner}, runner: o.runner, pending: "/run/lcm-self-install.pending"}
	}
	if a.Agents, err = enroll.New(enroll.Config{DB: a.DB, Audit: a.Audit, Clock: clk}); err != nil {
		return nil, err
	}
	a.Machines, err = machine.New(machine.Config{
		DB: a.DB, Resources: a.Resources, Native: a.Monitor, Audit: a.Audit, Clock: clk, Gate: a.Maintenance,
		Observer: observer, Power: backend, MaintenancePreflight: controllerUpdatePending, Log: log.With("component", "machine"),
		OnEvent: func(e machine.Event) { publishObservation(a.Events, a.Resources, e) },
		// An unmanaged remote machine must not keep a working credential.
		Unmanaged: func(ctx context.Context, tx *sql.Tx, id string) error {
			_, err := a.Agents.RevokeTx(ctx, tx, id, "machine unmanaged")
			if errors.Is(err, enroll.ErrNothingToRevoke) || errors.Is(err, enroll.ErrNotAgent) {
				return nil
			}
			return err
		},
	})
	if err != nil {
		return nil, err
	}
	a.Routers, err = router.New(router.Config{
		DB: a.DB, Resources: a.Resources, Audit: a.Audit, Gate: a.Maintenance, Connections: a.Connections,
		Secrets: a.Secrets, Native: a.Monitor, Clock: clk, Log: log.With("component", "router"), HTTP: o.routerHTTP,
		OnEvent: func(e resource.Event) { publishObservation(a.Events, a.Resources, e) },
	})
	if err != nil {
		return nil, err
	}
	a.syncer = newMonitorSyncer(a.Resources, a.Monitor, log.With("component", "monitor"))
	// Subscribed before anything writes. A committed resource change is
	// announced on the event stream before the control events the machine
	// type's hooks staged for it; it also wakes the router loops and the
	// monitor sync, which first forgets a resource that left observation.
	a.Resources.Subscribe(func(c resource.Change) {
		a.Events.ResourceChanged(c)
		a.Machines.Changed(c)
	})
	a.Resources.Subscribe(a.Routers.Changed)
	a.Resources.Subscribe(a.syncer.Changed)
	ready("connections", "count", len(a.Connections.List()))
	ready("secrets", "dir", cfg.SecretsPath())

	helper := o.deployHelper
	if helper == nil {
		helper = deployHelper{client: deployhelper.Client{Runner: o.runner}, wrapper: deployhelper.WrapperPath, workDir: workDir}
	}
	a.Runtimes = rt.NewRegistry(o.runner, rt.Options{
		Systemctl: cfg.Systemctl, Privilege: cfg.Privilege(), Docker: cfg.Docker,
		StatusTimeout: cfg.RuntimeStatusTimeout, ActionTimeout: cfg.RuntimeActionTimeout, Deploy: helper,
	})
	a.Catalog, err = catalog.New(catalog.Config{
		Gate: a.Maintenance, DB: a.DB, Audit: a.Audit, Resources: a.Resources, Bus: a.Bus, Clock: clk,
		Log: log.With("component", "catalog"), OnTimeline: a.Events.Timeline,
	})
	if err != nil {
		return nil, err
	}
	ready("runtimes", "systemctl", cfg.Systemctl, "docker", cfg.Docker, "privilege", cfg.Privilege())
	a.Manager, err = catalog.NewManager(catalog.ManagerConfig{
		Catalog: a.Catalog, Runtimes: a.Runtimes, Runner: o.runner, Locker: lockAdapter{m: a.Locks},
		Log: log.With("component", "lifecycle"), LockTTL: cfg.LockTTL, Git: cfg.Git, WorkDir: workDir, Monitor: a.Monitor,
		Deploy: helper, RestoreSettle: o.restoreSettle, OnInstances: func(string) { a.syncer.request() },
	})
	if err != nil {
		return nil, err
	}
	a.syncer.stopped = a.Manager.StoppedInstances
	// Hooks before anything writes: every save and phase change of a
	// service or machine passes through its type.
	a.Resources.RegisterHooks(model.ResourceService, a.Manager.Hooks())
	a.Resources.RegisterHooks(model.ResourceMachine, a.Machines.Hooks())
	a.Resources.RegisterHooks(model.ResourceRouter, a.Routers.Hooks())
	// A saved service document whose route changed is sent to the host in
	// the background (Run); the write itself never waits for the helper.
	a.Routes = catalog.NewRouteSync(a.Manager)
	a.Resources.Subscribe(a.Routes.Changed)
	a.follower = a.Catalog.FollowSignals(a.ctx, a.Bus)
	ready("catalog", "work", workDir)
	if cfg.SelfBackupKeep > 0 {
		if a.SelfBackup, err = selfbackup.New(selfbackup.Config{
			DB: a.DB, Dir: cfg.SelfBackupPath(), DirMustExist: cfg.SelfBackupDir != "", SecretsDir: cfg.SecretsPath(), CADir: cfg.AgentCAPath(), Keep: cfg.SelfBackupKeep,
			Recorder: a.Catalog, Audit: a.Audit, Clock: clk, Log: log.With("component", "selfbackup"),
		}); err != nil {
			return nil, err
		}
	}

	if err = a.Machines.Reconcile(ctx); err != nil {
		return nil, fmt.Errorf("machine recovery: %w", err)
	}
	if err = a.Routers.Reconcile(ctx); err != nil {
		return nil, fmt.Errorf("router recovery: %w", err)
	}
	// The channels serve both the security incidents and the system
	// notifications, so they are built whether or not the security
	// component is enabled; a broken channel stops the server at start.
	chans, err := channels.Build(channels.Config{
		KonataURL: cfg.SecurityKonataURL, KonataTokenSecret: cfg.SecurityTokenSecret,
		WebhookURLSecret: cfg.SecurityWebhookURLSecret, WebhookTokenSecret: cfg.SecurityWebhookTokenSecret,
	}, channels.Deps{Client: o.client, Secrets: a.Secrets, Clock: clk, MachineName: func(ctx context.Context, id string) string {
		rec, err := a.Resources.Get(ctx, "@"+id)
		if err != nil {
			return ""
		}
		return rec.Name
	}})
	if err != nil {
		return nil, err
	}
	securityCfg := security.Config{DB: a.DB, Audit: a.Audit, Clock: clk, Enabled: cfg.SecurityEnabled, MachineID: cfg.SecurityMachineID}
	if cfg.SecurityEnabled {
		securityCfg.Channels = chans
	}
	if a.Security, err = security.New(securityCfg); err != nil {
		return nil, err
	}
	if a.SysNotify, err = sysnotify.New(sysnotify.Config{
		DB: a.DB, Audit: a.Audit, Clock: clk, Channels: chans, MachineID: cfg.SecurityMachineID,
	}); err != nil {
		return nil, err
	}
	if cfg.HeartbeatURLSecret != "" {
		if a.Heartbeat, err = heartbeat.New(heartbeat.Config{
			URLSecret: cfg.HeartbeatURLSecret, Secrets: a.Secrets, Interval: cfg.HeartbeatInterval, Client: o.client, Clock: clk, Healthy: a.healthy,
		}); err != nil {
			return nil, err
		}
	}
	if cfg.SecurityMachineID != "" {
		if a.SecurityHost, err = securityhost.New(securityhost.Config{DB: a.DB, Audit: a.Audit, Clock: clk, MachineID: cfg.SecurityMachineID}); err != nil {
			return nil, err
		}
	}
	// One registration per resource type: its state, actions and phase
	// changes, and the optional observation and operation backends.
	resourceTypes := []api.ResourceType{
		{Type: a.Manager.Type()},
		{Type: a.Machines.Type(), Observations: machineObservations{m: a.Machines}, Operations: machineOperations{m: a.Machines}},
		{Type: a.Routers.Type(), Observations: routerObservations{m: a.Routers}, Operations: routerOperations{m: a.Routers}},
	}

	if a.Modules, err = modules.New(a.DB, a.Audit, clk, modules.WithGate(a.Maintenance)); err != nil {
		return nil, err
	}
	a.Registry = node.NewRegistry()
	core.Register(a.Registry)
	lifecycle.Register(a.Registry, a.Manager)
	trigger.Register(a.Registry, trigger.Deps{WorkDir: workDir})
	flow.Register(a.Registry, flow.Deps{Client: o.client, Secrets: a.Secrets})
	guard.Register(a.Registry)
	network.Register(a.Registry, network.Deps{Client: o.client, Secrets: a.Secrets})
	notify.Register(a.Registry, notify.Deps{Client: o.client, Secrets: a.Secrets, State: a.State, System: a.SysNotify})
	lcmnodes.Register(a.Registry, a.selfBackupDeps())
	stateful.Register(a.Registry, stateful.Deps{State: a.State, Locks: a.Locks})

	ready("nodes", "types", len(a.Registry.Schemas()))
	a.releaser = stateful.NewReleaser(a.Locks, clk, log.With("component", "locks"))
	a.Engine, err = engine.New(engine.Config{
		Gate: a.Maintenance,
		DB:   a.DB, Registry: a.Registry, Modules: a.Modules, Workers: cfg.EngineWorkers, Clock: clk, Audit: a.Audit,
		Logger:    log.With("component", "engine"),
		Observers: []engine.Observer{a.releaser, a.Events.Observer()},
		Vars:      []engine.Var{a.State.Var(), resourceVar(a.Resources, stateTypes(resourceTypes), a.Monitor)},
	})
	if err != nil {
		return nil, err
	}
	git := o.git
	if git == nil {
		git = trigger.ExecGit{Binary: cfg.Git, Runner: o.runner, Clock: clk}
	}
	a.Triggers, err = trigger.NewManager(trigger.Config{
		Engine: a.Engine, DB: a.DB, Bus: a.Bus, Clock: clk, Git: git, Secrets: a.Secrets,
		CalendarDir: cfg.CalendarPath(), Logger: log.With("component", "trigger"),
	})
	if err != nil {
		return nil, err
	}
	// The trigger manager needs the engine, so it observes deployments from
	// here on; nothing has been deployed or recovered yet. Observers passed
	// as options come last, after every component's observer.
	a.Engine.AddObserver(a.Triggers)
	for _, ob := range o.observers {
		a.Engine.AddObserver(ob)
	}
	ready("engine", "policies", len(a.Engine.Plans()))

	a.DocApply, err = docapply.New(docapply.Config{
		Resources: a.Resources, Gate: a.Maintenance, Audit: a.Audit, Modules: a.Modules, Engine: a.Engine,
		Checks: a.Monitor, Log: log.With("component", "docapply"),
	})
	if err != nil {
		return nil, err
	}

	// Reconcile first: it corrects lifecycle states that a crash left
	// untrue, and runs recovered by the engine act on those states at once.
	// Neither failure keeps the server down; both are logged and the rest
	// of the process stays usable.
	if changes, err := a.Manager.Reconcile(ctx); err != nil {
		log.Error("service reconciliation incomplete", "error", err)
	} else if len(changes) > 0 {
		log.Info("reconciled service states", "changes", len(changes))
	}
	commit := o.commit
	if commit == "" {
		commit = buildinfo.Get().Commit
	}
	reconcileHostUpgrade(ctx, log, a.Catalog, cfg.DataDir, commit)
	a.automationReady = make(chan struct{})
	if cfg.AutomationOff {
		// Neither interrupted runs nor deployed policies are restored, and
		// automationReady stays open, so triggers (and with
		// them self-deploy) never start.
		log.Warn("automation is off (" + config.EnvAutomation + "=off): policies and triggers do not run")
	} else if err := a.Engine.Recover(ctx); errors.Is(err, engine.ErrRecoveryDeferred) {
		a.recoveryDeferred.Store(true)
		log.Info("automation recovery deferred until maintenance exits")
	} else if err != nil {
		log.Error("engine recovery incomplete", "error", err)
		a.automationOnce.Do(func() { close(a.automationReady) })
	} else {
		a.automationOnce.Do(func() { close(a.automationReady) })
	}

	if !o.noBackupPolicy {
		a.seedBackupPolicy(ctx)
	}

	proxies, err := cfg.TrustedProxyPrefixes()
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	agentNetworks, err := cfg.AgentNetworkPrefixes()
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	executable := o.agentExecutable
	if executable == "" {
		executable = selfExecutable
	}
	if a.agentBinary, err = openSelfBinary(executable, currentPlatform()); err != nil {
		// Remote machines can still report; only new joins need the binary.
		log.Warn("own executable unavailable; remote machines cannot join", "error", err)
	}
	var agentBinary func() (*api.AgentBinary, error)
	if a.agentBinary != nil {
		agentBinary = a.agentBinary.load
	}
	info := buildinfo.Get()
	hostConfig := o.hostConfig
	if hostConfig == nil {
		hostConfig = osHostConfig(cfg.HostConfigPath())
	}
	environ := o.environ
	if environ == nil {
		environ = os.Environ
	}
	secretAdmin, err := secretadmin.New(secretadmin.Config{
		Store: secret.NewStore(cfg.SecretsPath()), DB: a.DB, Audit: a.Audit,
		Connections: a.Connections, Resources: a.Resources,
		// The security channels, the GitHub webhook key and every other
		// setting that names a secret stay host-only.
		Protected: config.MergeSecretReferences(cfg.SecretReferences(), config.EnvSecretReferences(environ())),
	})
	if err != nil {
		return nil, err
	}
	a.api = api.New(api.Deps{
		SecretAdmin:    secretAdmin,
		TrustedProxies: proxies,
		Agents:         a.Agents, AgentBinary: agentBinary, AgentURL: cfg.AgentURL, AgentNetworks: agentNetworks, AgentCAHash: a.agentCAHash(),
		Build:         buildinfo.Info{Version: buildinfo.Get().Version, Commit: commit},
		Machines:      a.Machines,
		Connections:   a.Connections,
		HostStatus:    withIngressStatus(o.hostStatus, helper),
		Onboarding:    onboardHost{config: hostConfig, connections: a.Connections, machinePower: cfg.MachinePower, secretsDir: cfg.SecretsPath()},
		Resources:     a.Resources,
		ResourceTypes: resourceTypes,
		Security:      a.Security,
		SecurityHost:  a.SecurityHost,
		SystemNotify:  a.SysNotify,
		Heartbeat:     a.Heartbeat,
		DB:            a.DB, Auth: a.Auth, Audit: a.Audit, Logger: log,
		Version: info.Version, CookieSecure: cfg.CookieSecure, Now: clk.Now, Clock: clk,
		Catalog: a.Catalog, Manager: a.Manager, Monitor: a.Monitor, Engine: a.Engine, Triggers: a.Triggers,
		Modules: a.Modules, State: a.State, Locks: a.Locks, Registry: a.Registry, Secrets: a.Secrets,
		DocApply: a.DocApply, Events: a.Events, Context: a.ctx, GitHubWebhookSecret: cfg.GitHubWebhookSecret,
		SelfBackupEnabled: cfg.SelfBackupKeep > 0, SelfBackupDir: cfg.SelfBackupPath(), DataDir: cfg.DataDir,
		BackupPolicies: a.backupPolicies,
		BackupExpectedSince: func(ctx context.Context) (time.Time, bool, error) {
			return a.DB.Marker(ctx, backupPolicyMarker)
		},
	})
	// The API keeps its own middleware chain; the console is static files
	// and needs none of it.
	root := http.NewServeMux()
	root.Handle("/api/", a.api.Handler())
	root.Handle("/", webui.Handler())
	a.server = &http.Server{
		Handler:           root,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelError),
	}
	// Event streams never go idle on their own, so a graceful shutdown would
	// wait for them until its timeout; closing the hub ends them at once.
	a.server.RegisterOnShutdown(a.Events.Close)
	if a.agentListener != nil {
		// The default networks (the tailnet) describe the main listener
		// only: on the channel the binary goes to every client unless the
		// operator named networks.
		var binaryNetworks []netip.Prefix
		if cfg.AgentNetworksSet {
			binaryNetworks = agentNetworks
		}
		a.agentServer = &http.Server{
			Handler:           a.api.AgentHandler(binaryNetworks),
			TLSConfig:         a.agentTLS.TLSConfig(),
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       30 * time.Second,
			WriteTimeout:      60 * time.Second,
			IdleTimeout:       120 * time.Second,
			ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelError),
		}
	}
	return a, nil
}

// openAgentChannel opens the CA, issues the first server certificate for the
// host of LCM_AGENT_URL and binds the channel's address.
func (a *App) openAgentChannel() error {
	cfg := a.Config
	u, err := enroll.ParseServerURL(cfg.AgentURL)
	if err != nil {
		return fmt.Errorf("invalid configuration: agent url: %w", err)
	}
	if a.agentCA, err = agentca.Open(cfg.AgentCAPath(), a.Clock); err != nil {
		return err
	}
	if a.agentTLS, err = agentca.NewServer(a.agentCA, u.Hostname()); err != nil {
		return err
	}
	if a.agentListener, err = net.Listen("tcp", cfg.AgentListen); err != nil {
		return fmt.Errorf("agent listen: %w", err)
	}
	a.log.Info("agent channel ready", "listen", a.agentListener.Addr().String(), "url", cfg.AgentURL,
		"ca_pin", a.agentCA.Pin(), "server_certificate_until", a.agentTLS.NotAfter().UTC().Format(time.DateOnly))
	return nil
}

// agentCAHash is the pin join commands carry; empty without the channel.
func (a *App) agentCAHash() string {
	if a.agentCA == nil {
		return ""
	}
	return a.agentCA.Pin()
}

// AgentHandler returns the handler of the agent channel, or nil when it is
// off, for tests that drive it without a TLS listener.
func (a *App) AgentHandler() http.Handler {
	if a.agentServer == nil {
		return nil
	}
	return a.agentServer.Handler
}

// AgentAddr returns the bound address of the agent channel, or nil when it
// is off.
func (a *App) AgentAddr() net.Addr {
	if a.agentListener == nil {
		return nil
	}
	return a.agentListener.Addr()
}

// AgentCAPEM is the CA certificate of the agent channel in PEM form, or nil
// when it is off.
func (a *App) AgentCAPEM() []byte {
	if a.agentCA == nil {
		return nil
	}
	return a.agentCA.CertPEM()
}

// Handler returns the HTTP handler of the whole server (API and web console),
// for tests that drive it without a listener.
func (a *App) Handler() http.Handler { return a.server.Handler }

// Addr returns the bound listen address.
func (a *App) Addr() net.Addr { return a.listener.Addr() }

// PprofAddr returns the address of the profiling listener, or nil when
// profiling is not enabled.
func (a *App) PprofAddr() net.Addr {
	if a.pprofListener == nil {
		return nil
	}
	return a.pprofListener.Addr()
}

// SyncMonitor applies the managed resources' checks to the monitor now. The
// resource change subscription does this in the background; callers that
// need the checks scheduled before they continue use this.
func (a *App) SyncMonitor(ctx context.Context) error {
	// Committed changes are delivered first, so that the monitor has
	// forgotten a resource that left observation before the sync.
	if err := a.Resources.Flush(ctx); err != nil {
		return err
	}
	return a.syncer.Sync(ctx)
}

// SyncRoutes sends the route options of changed service documents to the
// deploy helper now. The resource change subscription does this in the
// background; callers that need the outcome before they continue use this.
func (a *App) SyncRoutes(ctx context.Context) error {
	if err := a.Resources.Flush(ctx); err != nil {
		return err
	}
	a.Routes.Drain(ctx)
	return nil
}

// Run starts the background loops and serves HTTP until ctx ends or the
// server fails, then stops them. It may be called once. Stopping the
// components themselves is Close's job.
func (a *App) Run(ctx context.Context) error {
	if !a.started.CompareAndSwap(false, true) {
		return errors.New("app: Run called twice")
	}
	if a.ctx.Err() != nil {
		return errors.New("app: closed")
	}
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	// The reconcile loop below renews this; until its first pass the loops
	// count as alive.
	a.loopBeat.Store(a.Clock.Now().UnixMilli())
	go func() {
		// Close during Run ends the loops as well.
		select {
		case <-a.ctx.Done():
			cancel()
		case <-runCtx.Done():
		}
	}()

	spawn := func(name string, fn func()) {
		a.loops.Add(1)
		go func() {
			defer a.loops.Done()
			defer func() {
				if r := recover(); r != nil {
					a.log.Error("background loop panicked", "loop", name, "panic", r)
				}
			}()
			fn()
		}()
	}
	a.log.Info("starting background loops", "loops", []string{"triggers", "machines", "routers", "system notifications", "lock releaser", "monitor sync", "retention", "reconcile", "ingress routes"})
	afterRecovery := func(fn func(context.Context)) {
		select {
		case <-runCtx.Done():
			return
		case <-a.automationReady:
			fn(runCtx)
		}
	}
	spawn("triggers", func() { afterRecovery(a.Triggers.Run) })
	spawn("machines", func() { a.Machines.Run(runCtx) })
	spawn("routers", func() { a.Routers.Run(runCtx) })
	if a.Config.SecurityEnabled {
		spawn("security observations", func() {
			every(runCtx, a.Clock, time.Minute, nil, func(ctx context.Context) {
				actorCtx := auth.WithActor(ctx, auth.Actor{Kind: auth.KindSystem, ID: "security", Name: "security"})
				if err := a.Security.Poll(actorCtx, a.Machines); err != nil && ctx.Err() == nil {
					a.log.Warn("security observation reconciliation failed", "error", err)
				}
				if err := a.Security.EndQuiet(actorCtx); err != nil && ctx.Err() == nil {
					a.log.Warn("ending quiet security incidents failed", "error", err)
				}
			})
		})
		spawn("security delivery", func() {
			every(runCtx, a.Clock, time.Minute, nil, func(ctx context.Context) {
				actorCtx := auth.WithActor(ctx, auth.Actor{Kind: auth.KindSystem, ID: "security", Name: "security"})
				if err := a.Security.Deliver(actorCtx); err != nil && ctx.Err() == nil {
					a.log.Warn("security delivery processing failed", "error", err)
				}
			})
		})
	}
	spawn("system notifications", func() {
		every(runCtx, a.Clock, systemNoticeInterval, nil, func(ctx context.Context) {
			actorCtx := auth.WithActor(ctx, auth.Actor{Kind: auth.KindSystem, ID: "system-notifications", Name: "system-notifications"})
			if err := a.SysNotify.Deliver(actorCtx); err != nil && ctx.Err() == nil {
				a.log.Warn("system notification delivery failed", "error", err)
			}
		})
	})
	if a.Heartbeat != nil {
		spawn("heartbeat", func() {
			every(runCtx, a.Clock, a.Heartbeat.Interval(), nil, func(ctx context.Context) {
				if err := a.Heartbeat.Tick(ctx); err != nil && ctx.Err() == nil {
					a.log.Warn("heartbeat not delivered", "error", err)
				}
			})
		})
	}
	spawn("lock releaser", func() { a.releaser.Run(runCtx, a.Engine) })
	spawn("monitor sync", func() {
		every(runCtx, a.Clock, monitorSyncInterval, a.syncer.kick, a.syncer.syncQuietly)
	})
	spawn("retention", func() {
		every(runCtx, a.Clock, a.Config.PruneInterval, nil, a.retentionJobs)
	})
	spawn("reconcile", func() {
		every(runCtx, a.Clock, reconcileInterval, nil, a.reconcileStates)
	})
	spawn("ingress routes", func() {
		// The first pass also retries routes the host refused or could not
		// take before this start.
		if err := a.Routes.EnqueueAll(runCtx); err != nil && runCtx.Err() == nil {
			a.log.Warn("queue routes failed", "error", err)
		}
		every(runCtx, a.Clock, reconcileInterval, a.Routes.Kick(), a.Routes.Drain)
	})

	serveErr := make(chan error, 1)
	go func() { serveErr <- a.server.Serve(a.listener) }()
	// A nil channel never fires: without the agent channel nothing is waited for.
	var agentServeErr chan error
	if a.agentServer != nil {
		agentServeErr = make(chan error, 1)
		go func() { agentServeErr <- a.agentServer.ServeTLS(a.agentListener, "", "") }()
		spawn("agent certificate", func() {
			every(runCtx, a.Clock, agentCertificateCheck, nil, func(context.Context) {
				renewed, err := a.agentTLS.Renew()
				switch {
				case err != nil:
					a.log.Error("renew the agent channel certificate failed", "error", err)
				case renewed:
					a.log.Info("agent channel certificate renewed", "until", a.agentTLS.NotAfter().UTC().Format(time.DateOnly))
				}
			})
		})
		a.log.Info("agent channel started", "addr", a.agentListener.Addr().String())
	}
	if a.pprofServer != nil {
		spawn("pprof", func() {
			if err := a.pprofServer.Serve(a.pprofListener); err != nil && !errors.Is(err, http.ErrServerClosed) {
				a.log.Error("pprof server stopped", "error", err)
			}
		})
	}
	info := buildinfo.Get()
	a.log.Info("server started", "addr", a.listener.Addr().String(), "version", info.String(), "data_dir", a.Config.DataDir)

	var result error
	select {
	case err := <-serveErr:
		result = fmt.Errorf("serve: %w", err)
	case err := <-agentServeErr:
		result = fmt.Errorf("serve the agent channel: %w", err)
	case <-runCtx.Done():
		a.log.Info("shutting down", "timeout", shutdownTimeout)
		shutdownCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
		defer stop()
		if a.agentServer != nil {
			if err := a.agentServer.Shutdown(shutdownCtx); err != nil {
				_ = a.agentServer.Close()
				result = fmt.Errorf("shutdown the agent channel: %w", err)
			}
		}
		if err := a.server.Shutdown(shutdownCtx); err != nil {
			_ = a.server.Close()
			result = errors.Join(result, fmt.Errorf("shutdown: %w", err))
		} else if err := <-serveErr; err != nil && !errors.Is(err, http.ErrServerClosed) {
			result = errors.Join(result, fmt.Errorf("serve: %w", err))
		}
	}
	if a.agentServer != nil {
		_ = a.agentServer.Close()
	}

	if a.pprofServer != nil {
		_ = a.pprofServer.Close()
	}
	// HTTP is down; stop the loops (triggers stop starting runs) before the
	// caller closes the engine.
	cancel()
	a.loops.Wait()
	if result == nil {
		a.log.Info("server stopped")
	}
	return result
}

// Close releases everything in reverse build order: loops, HTTP listener,
// engine (in-flight nodes are cancelled when ctx ends first; their runs
// resume after the next start), monitor, timeline follower and finally the
// database. It is safe to call more than once and after a failed Run.
func (a *App) Close(ctx context.Context) error {
	a.closeOnce.Do(func() {
		a.cancel()
		a.loops.Wait()

		var errs []error
		if a.server != nil {
			if err := a.server.Close(); err != nil {
				errs = append(errs, fmt.Errorf("close http server: %w", err))
			}
		}
		if a.agentServer != nil {
			_ = a.agentServer.Close()
		}
		if a.agentListener != nil {
			_ = a.agentListener.Close()
		}
		if a.pprofServer != nil {
			_ = a.pprofServer.Close()
		}
		if a.pprofListener != nil {
			_ = a.pprofListener.Close()
		}
		if a.listener != nil {
			// Serve closes the listener; closing it again is only needed when
			// Run never started, and its error then is harmless.
			_ = a.listener.Close()
		}
		// Service actions started through the API were cancelled with a.ctx;
		// wait for them while the database is still open. Event streams end
		// when the hub closes.
		if a.api != nil {
			a.api.Close()
		}
		if a.agentBinary != nil {
			_ = a.agentBinary.Close()
		}
		if a.Events != nil {
			a.Events.Close()
		}
		if a.Triggers != nil {
			a.Triggers.Close()
		}
		if a.Engine != nil {
			if err := a.Engine.Close(ctx); err != nil {
				errs = append(errs, fmt.Errorf("close engine: %w", err))
			}
		}
		// Queued resource changes still reach the monitor and the machine
		// type, which need the database.
		if a.Resources != nil {
			a.Resources.Close()
		}
		if a.Monitor != nil {
			if err := a.Monitor.Close(); err != nil {
				errs = append(errs, fmt.Errorf("close monitor: %w", err))
			}
		}
		if a.follower != nil {
			a.follower.Close()
		}
		if a.DB != nil {
			if err := a.DB.Close(); err != nil {
				errs = append(errs, fmt.Errorf("close database: %w", err))
			}
		}
		a.closeErr = errors.Join(errs...)
		if a.controllerLock != nil {
			if err := a.controllerLock.Close(); err != nil {
				a.closeErr = errors.Join(a.closeErr, err)
			}
		}
	})
	return a.closeErr
}
