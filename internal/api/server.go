// Package api serves the HTTP API under /api/v1.
package api

import (
	"context"
	"log/slog"
	"net/http"
	"net/netip"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/buildinfo"
	"github.com/ACaccel/lcm/internal/catalog"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/connection"
	"github.com/ACaccel/lcm/internal/docapply"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/events"
	"github.com/ACaccel/lcm/internal/heartbeat"
	"github.com/ACaccel/lcm/internal/lock"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/modules"
	"github.com/ACaccel/lcm/internal/monitor"
	"github.com/ACaccel/lcm/internal/node"
	"github.com/ACaccel/lcm/internal/onboard"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/secretadmin"
	"github.com/ACaccel/lcm/internal/security"
	"github.com/ACaccel/lcm/internal/securityhost"
	"github.com/ACaccel/lcm/internal/state"
	"github.com/ACaccel/lcm/internal/store"
	"github.com/ACaccel/lcm/internal/sysnotify"
	"github.com/ACaccel/lcm/internal/trigger"
)

// Defaults for the login hardening settings.
const (
	defaultLoginFailDelay   = 500 * time.Millisecond
	defaultLoginMaxFailures = 10
	defaultLoginWindow      = 10 * time.Minute
)

// Deps are the collaborators and settings of a Server.
type Deps struct {
	Security     *security.Manager
	SecurityHost *securityhost.Client
	// SystemNotify holds the switches and the queue of the system
	// notifications; nil turns their routes off.
	SystemNotify *sysnotify.Manager
	// Heartbeat is the outbound heartbeat; nil when it is not configured.
	Heartbeat *heartbeat.Beat
	// Machines serves the maintenance routes of the local machine.
	Machines *machine.Manager
	// Connections are the host-configured connections, listed without
	// addresses or secrets; nil is none.
	Connections *connection.Set
	// HostStatus compares the root-owned host files with the embedded ones
	// without changing anything; nil reports no components.
	HostStatus HostStatusFunc
	// Onboarding reads what the host grants, for the plan of a new resource
	// and the grants of a stored one; nil turns both endpoints off.
	Onboarding onboard.Host
	// Agents enrolls remote machines and verifies their credentials; nil
	// turns the agent endpoints off.
	Agents *enroll.Enroller
	// AgentBinary returns LCM's own executable for joining machines; nil
	// serves none and refuses new enrollments.
	AgentBinary func() (*AgentBinary, error)
	// AgentURL is the address join commands name; empty takes the address
	// of the request that creates the enrollment.
	AgentURL string
	// AgentCAHash is the pin of the agent channel's CA, "sha256:<hex>";
	// empty when the channel is off. Join commands then always name
	// AgentURL and carry the pin.
	AgentCAHash string
	// AgentNetworks are the client networks the binary is served to on the
	// main listener.
	AgentNetworks []netip.Prefix
	// Build is the server's own build, compared with each agent's.
	Build   buildinfo.Info
	DB      *store.DB
	Auth    *auth.Service
	Audit   *audit.Log
	Logger  *slog.Logger
	Version string

	// CookieSecure sets the Secure attribute on the session cookie.
	CookieSecure bool

	// Now is the time source; defaults to Clock.Now.
	Now func() time.Time
	// Clock drives the timers of event streams (heartbeats and the end of
	// a session); defaults to the real clock.
	Clock clock.Clock

	// Login hardening. Zero values select the defaults (500ms delay after a
	// failure, 10 failures per client IP per 10 minutes).
	LoginFailDelay   time.Duration
	LoginMaxFailures int
	LoginWindow      time.Duration
	// TrustedProxies are the reverse proxies whose X-Forwarded-For names
	// the client of a login; empty trusts none.
	TrustedProxies []netip.Prefix

	// Components behind the resource endpoints. Handlers of a resource
	// need its component; the foundation endpoints (health, auth, tokens,
	// audit) work without them.
	// Resources holds every resource's identity, documents and phase;
	// ResourceTypes connects the types' state, actions and operations.
	Resources     *resource.Store
	ResourceTypes []ResourceType
	Catalog       *catalog.Catalog
	Manager       *catalog.Manager
	Monitor       *monitor.Monitor
	Engine        *engine.Engine
	Triggers      *trigger.Manager
	Modules       *modules.Store
	State         *state.Store
	Locks         *lock.Manager
	Registry      *node.Registry
	Secrets       secret.Source
	// SecretAdmin serves the secret endpoints of the console.
	SecretAdmin *secretadmin.Manager
	Events      *events.Hub
	// DocApply serves apply and export.
	DocApply *docapply.Applier

	// Context is the application lifetime. Service actions started through
	// the API run on it rather than on the request, so they outlive the
	// HTTP call and stop when the application closes.
	Context context.Context

	// EventHeartbeat is the interval of keep-alive comments on the event
	// stream; zero selects 15 seconds.
	EventHeartbeat time.Duration
	// EventBuffer is the per-client event queue; zero selects 256.
	EventBuffer int

	// GitHubWebhookSecret names the secret that verifies GitHub push
	// webhooks; empty requires an API token for them instead.
	GitHubWebhookSecret string

	// SelfBackupEnabled says LCM backs up its own database, SelfBackupDir is
	// where the backups are kept and DataDir the data directory. They only
	// describe the setting to the console, which builds the restore command
	// from them.
	SelfBackupEnabled bool
	SelfBackupDir     string
	DataDir           string
	// BackupPolicies lists the deployed policies that take LCM's own backup
	// (they contain an lcm.backup node), paused ones included.
	BackupPolicies func() []BackupPolicy
	// BackupExpectedSince returns when backups were first expected on this
	// database (the default backup policy was deployed), the baseline of the
	// "no successful backup" attention item while none has ever succeeded.
	BackupExpectedSince func(ctx context.Context) (time.Time, bool, error)
}

// BackupPolicy is a policy that takes LCM's own backup.
type BackupPolicy struct {
	Name   string
	Paused bool
}

// Server is the HTTP API.
type Server struct {
	security      *security.Manager
	securityHost  *securityhost.Client
	sysNotify     *sysnotify.Manager
	heartbeat     *heartbeat.Beat
	machines      *machine.Manager
	connections   *connection.Set
	hostStatus    HostStatusFunc
	onboardHost   onboard.Host
	agents        *enroll.Enroller
	agentBinary   func() (*AgentBinary, error)
	agentURL      string
	agentCAHash   string
	agentNetworks []netip.Prefix
	build         buildinfo.Info
	joinLimiter   *failureLimiter
	intakeLimiter *bucketLimiter
	hostCache     hostStatusCache
	db            *store.DB
	auth          *auth.Service
	audit         *audit.Log
	log           *slog.Logger
	version       string

	cookieSecure   bool
	now            func() time.Time
	clock          clock.Clock
	loginFailDelay time.Duration
	limiter        *failureLimiter
	// pwLimiter counts wrong current passwords of password changes, per
	// client address and per account, like limiter does for logins.
	pwLimiter      *failureLimiter
	trustedProxies []netip.Prefix
	cop            *http.CrossOriginProtection

	resources *resource.Store
	types     map[string]ResourceType
	catalog   *catalog.Catalog
	manager   *catalog.Manager
	monitor   *monitor.Monitor
	engine    *engine.Engine
	triggers  *trigger.Manager
	modules   *modules.Store
	state     *state.Store
	locks     *lock.Manager
	registry  *node.Registry
	secrets   secret.Source
	// secretAdmin lists, writes and deletes secrets; reauthLimiter counts
	// wrong passwords given to confirm such a change.
	secretAdmin   *secretadmin.Manager
	reauthLimiter *failureLimiter
	hub           *events.Hub
	applier       *docapply.Applier
	ctx           context.Context

	eventHeartbeat time.Duration
	eventBuffer    int
	githubSecret   string
	selfBackup     bool
	selfBackupDir  string
	dataDir        string
	backupPolicies func() []BackupPolicy
	backupSince    func(ctx context.Context) (time.Time, bool, error)
	actions        *actionTracker
	groups         *groupTracker
	// patterns lists the registered route patterns, for the OpenAPI
	// coverage test.
	patterns []string
}

// New builds a Server.
func New(d Deps) *Server {
	s := &Server{
		machines:    d.Machines,
		connections: d.Connections,
		hostStatus:  d.HostStatus,
		onboardHost: d.Onboarding,
		agents:      d.Agents, agentBinary: d.AgentBinary, agentURL: d.AgentURL, agentCAHash: d.AgentCAHash, agentNetworks: d.AgentNetworks, build: d.Build,
		security:     d.Security,
		securityHost: d.SecurityHost,
		sysNotify:    d.SystemNotify,
		heartbeat:    d.Heartbeat,
		db:           d.DB, auth: d.Auth, audit: d.Audit, log: d.Logger, version: d.Version,
		cookieSecure: d.CookieSecure, now: d.Now, loginFailDelay: d.LoginFailDelay, trustedProxies: d.TrustedProxies,
		cop:     http.NewCrossOriginProtection(),
		catalog: d.Catalog, manager: d.Manager, monitor: d.Monitor, engine: d.Engine, triggers: d.Triggers,
		modules: d.Modules, state: d.State, locks: d.Locks, registry: d.Registry, secrets: d.Secrets, secretAdmin: d.SecretAdmin,
		hub: d.Events, applier: d.DocApply, ctx: d.Context, githubSecret: d.GitHubWebhookSecret,
		selfBackup: d.SelfBackupEnabled, selfBackupDir: d.SelfBackupDir, dataDir: d.DataDir,
		backupPolicies: d.BackupPolicies, backupSince: d.BackupExpectedSince,
		actions:   newActionTracker(maxTrackedActions),
		groups:    newGroupTracker(),
		resources: d.Resources, types: map[string]ResourceType{},
	}
	for _, t := range d.ResourceTypes {
		if t.Type != nil {
			s.types[t.Type.Name()] = t
		}
	}
	s.eventBuffer = d.EventBuffer
	if s.eventBuffer <= 0 {
		s.eventBuffer = defaultEventBuffer
	}
	s.eventHeartbeat = d.EventHeartbeat
	if s.eventHeartbeat <= 0 {
		s.eventHeartbeat = defaultEventHeartbeat
	}
	if s.ctx == nil {
		s.ctx = context.Background()
	}
	if s.log == nil {
		s.log = slog.New(slog.DiscardHandler)
	}
	s.clock = d.Clock
	if s.clock == nil {
		s.clock = clock.Real()
	}
	if s.now == nil {
		s.now = s.clock.Now
	}
	if s.loginFailDelay == 0 {
		s.loginFailDelay = defaultLoginFailDelay
	}
	maxFailures, window := d.LoginMaxFailures, d.LoginWindow
	if maxFailures == 0 {
		maxFailures = defaultLoginMaxFailures
	}
	if window == 0 {
		window = defaultLoginWindow
	}
	s.limiter = newFailureLimiter(s.now, maxFailures, window)
	s.reauthLimiter = newFailureLimiter(s.now, maxFailures, window)
	s.pwLimiter = newFailureLimiter(s.now, maxFailures, window)
	s.joinLimiter = newFailureLimiter(s.now, joinMaxFailures, joinWindow)
	s.intakeLimiter = newBucketLimiter(s.now, intakeBurst, intakeRefill)
	return s
}

// Handler returns the full handler chain.
func (s *Server) Handler() http.Handler {
	return s.chain(s.routes())
}

// chain wraps routes in the middleware every listener shares.
func (s *Server) chain(h http.Handler) http.Handler {
	h = s.authenticate(h)
	h = s.crossOrigin(h)
	h = s.recoverPanic(h)
	h = s.accessLog(h)
	return withRequestID(h)
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// record writes an audit entry. A failure is logged rather than failing the
// request because the audited action has already happened.
func (s *Server) record(ctx context.Context, action, target string, outcome audit.Outcome, details map[string]any) {
	if err := s.audit.Record(ctx, action, target, outcome, details); err != nil {
		s.log.Error("audit record failed", "action", action, "target", target, "error", err, "request_id", requestID(ctx))
	}
}

func (s *Server) internalError(w http.ResponseWriter, r *http.Request, err error) {
	s.log.Error("request failed", "error", err, "method", r.Method, "path", r.URL.Path, "request_id", requestID(r.Context()))
	writeError(w, http.StatusInternalServerError, codeInternal, "internal server error", nil)
}
