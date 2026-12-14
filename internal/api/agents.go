package api

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/buildinfo"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/machine"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/security"
)

// Join attempts with a wrong code are limited per client address, like
// failed logins. Codes are 256-bit random values, so this only keeps a
// misbehaving client from filling the log.
const (
	joinMaxFailures = 20
	joinWindow      = 10 * time.Minute
	maxRevokeReason = 200
)

// A machine's collector sends a few items a minute. Its credential may send
// a burst of intakeBurst security items, then one every intakeRefill (two a
// second): well above what a collector delivers when it catches up after an
// outage, far below what a compromised machine needs to keep the single
// writer busy. Over the limit the collector keeps the item and retries.
const (
	intakeBurst  = 120
	intakeRefill = 500 * time.Millisecond
)

// AgentBinary is LCM's own executable, served to machines that join.
type AgentBinary struct {
	// Platform is linux-<arch> of the executable.
	Platform string
	// SHA256 is the lowercase hexadecimal digest the join command checks.
	SHA256  string
	Size    int64
	ModTime time.Time
	Content io.ReaderAt
}

// agentRoute is a route that remote machines call.
type agentRoute struct {
	method, path string
	handler      http.HandlerFunc
}

// agentRoutes are the routes of remote machines: the join code, the
// machine credential and the binary download. The main listener serves them
// with the rest of the API, and the agent channel serves only these.
func (s *Server) agentRoutes() []agentRoute {
	const v1 = "/api/v1"
	return []agentRoute{
		{"POST", v1 + "/agent/join", s.handleAgentJoin},
		{"POST", v1 + "/agent/report", s.requireAgent(s.handleAgentReport)},
		{"POST", v1 + "/agent/security/events", s.requireAgent(s.handleAgentSecurityEvent)},
		{"POST", v1 + "/agent/security/traffic", s.requireAgent(s.handleAgentSecurityTraffic)},
		{"GET", v1 + "/agent/binary/{platform}", s.handleAgentBinary},
	}
}

// channelKey marks a request that came in on the agent channel.
type channelKey struct{}

// channelInfo is what the agent channel changes for its requests: the
// client is the direct peer, whatever forwarding headers say, and the
// binary is served to the networks the operator named, or to everyone when
// there are none.
type channelInfo struct{ binaryNetworks []netip.Prefix }

// AgentHandler is the handler of the agent channel: the agent routes of
// the API behind the same middleware, and 404 for everything else. A
// request is never forwarded by a proxy of ours, so the peer address is the
// client address and X-Forwarded-For is ignored. binaryNetworks limits who
// downloads the binary; empty allows every client, because the default
// networks (the tailnet) describe the main listener only.
func (s *Server) AgentHandler(binaryNetworks []netip.Prefix) http.Handler {
	mux := http.NewServeMux()
	methods := map[string][]string{}
	for _, r := range s.agentRoutes() {
		mux.HandleFunc(r.method+" "+r.path, r.handler)
		methods[r.path] = append(methods[r.path], r.method)
	}
	for path, ms := range methods {
		if contains(ms, "GET") {
			ms = append(ms, "HEAD")
		}
		sort.Strings(ms)
		mux.HandleFunc(path, methodNotAllowedHandler(strings.Join(ms, ", ")))
	}
	mux.HandleFunc("/", notFoundHandler)
	h := s.chain(mux)
	info := channelInfo{binaryNetworks: binaryNetworks}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), channelKey{}, info)))
	})
}

// agentsAvailable answers 503 when the server has no enroller.
func (s *Server) agentsAvailable(w http.ResponseWriter) bool {
	if s.agents == nil || s.machines == nil {
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "remote machines are not available on this server", nil)
		return false
	}
	return true
}

// requireAgent authenticates a machine credential. Agent routes accept
// nothing else: API tokens and sessions are refused, and the global
// authentication never accepts a machine credential, so a credential
// cannot reach any other route.
func (s *Server) requireAgent(h func(http.ResponseWriter, *http.Request, enroll.Principal)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		scheme, credential, found := strings.Cut(r.Header.Get("Authorization"), " ")
		credential = strings.TrimSpace(credential)
		if !found || !strings.EqualFold(scheme, "Bearer") || !enroll.ValidCredential(credential) {
			writeError(w, http.StatusUnauthorized, codeUnauthenticated, "a machine credential is required", nil)
			return
		}
		if !s.agentsAvailable(w) {
			return
		}
		p, err := s.agents.Verify(r.Context(), credential)
		if errors.Is(err, enroll.ErrUnauthenticated) {
			writeError(w, http.StatusUnauthorized, codeUnauthenticated, publicMessage(err), nil)
			return
		}
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		actor := p.Actor()
		if st, _ := r.Context().Value(requestStateKey).(*requestState); st != nil {
			st.actor, st.known = actor, true
		}
		h(w, r.WithContext(auth.WithActor(r.Context(), actor)), p)
	}
}

type enrollmentRequest struct {
	// ServerURL is the address the machine reaches LCM at; empty takes
	// LCM_AGENT_URL, then the address of this request.
	ServerURL string `json:"serverUrl"`
	// Security adds --security to the join command.
	Security bool `json:"security"`
}

type agentBinaryDTO struct {
	Platform string `json:"platform"`
	SHA256   string `json:"sha256"`
	Size     int64  `json:"size"`
}

type enrollmentResponse struct {
	Resource   string            `json:"resource"`
	Enrollment enroll.Enrollment `json:"enrollment"`
	// Code is the one-time code, returned only here.
	Code      string         `json:"code"`
	ServerURL string         `json:"serverUrl"`
	Binary    agentBinaryDTO `json:"binary"`
	// Command is the one root command to run on the machine.
	Command string `json:"command"`
}

func (s *Server) handleCreateEnrollment(w http.ResponseWriter, r *http.Request) {
	if !s.agentsAvailable(w) {
		return
	}
	rec, _, ok := s.writableRef(w, r)
	if !ok {
		return
	}
	var req enrollmentRequest
	if r.ContentLength != 0 && !decodeJSON(w, r, &req) {
		return
	}
	server, err := s.agentServerURL(r, req.ServerURL)
	if err != nil {
		msg := err.Error()
		if !errors.Is(err, errChannelURL) {
			msg += "; pass serverUrl or set LCM_AGENT_URL"
		}
		s.fail(w, r, model.Issues{{Path: "serverUrl", Message: msg}}, nil)
		return
	}
	bin, ok := s.binary(w, r)
	if !ok {
		return
	}
	en, code, err := s.agents.Create(r.Context(), rec.ID)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	command, err := enroll.JoinCommand(server, bin.Platform, bin.SHA256, code, enroll.JoinOptions{Security: req.Security, CAHash: s.agentCAHash})
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, enrollmentResponse{
		Resource: rec.Name, Enrollment: en, Code: code, ServerURL: server.String(), Command: command,
		Binary: agentBinaryDTO{Platform: bin.Platform, SHA256: bin.SHA256, Size: bin.Size},
	})
}

// errChannelURL marks a serverUrl the agent channel cannot serve.
var errChannelURL = errors.New("the agent channel is on")

// agentServerURL picks the address a joining machine reaches LCM at.
// With the agent channel on it is always LCM_AGENT_URL, the address of the
// channel: the command carries the pin of the channel's CA, which no other
// address presents, so a serverUrl is accepted only when it names the same
// address. Otherwise it is the request's choice, then LCM_AGENT_URL, then
// the address this request came to. The scheme is https when the request is TLS or a trusted proxy
// says so. A loopback address is never taken from the request: it would
// name the joining machine itself, where a local user could answer in
// LCM's place and receive the code (an administrator who reaches LCM
// through an SSH tunnel sends such a request).
func (s *Server) agentServerURL(r *http.Request, requested string) (*url.URL, error) {
	if s.agentCAHash != "" {
		channel, err := enroll.ParseServerURL(s.agentURL)
		if err != nil {
			return nil, err
		}
		if requested != "" {
			if u, err := enroll.ParseServerURL(requested); err != nil || u.String() != channel.String() {
				return nil, fmt.Errorf("%w, so machines join at %s (LCM_AGENT_URL); leave serverUrl out or pass that address", errChannelURL, channel)
			}
		}
		return channel, nil
	}
	switch {
	case requested != "":
		return enroll.ParseServerURL(requested)
	case s.agentURL != "":
		return enroll.ParseServerURL(s.agentURL)
	}
	scheme := "http"
	if r.TLS != nil || (s.fromTrustedProxy(r) && strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")) {
		scheme = "https"
	}
	u, err := enroll.ParseServerURL(scheme + "://" + strings.ToLower(r.Host))
	if err == nil && isLoopbackName(u.Hostname()) {
		return nil, errors.New("the request came to a loopback address, which a joining machine would resolve to itself")
	}
	return u, err
}

func isLoopbackName(host string) bool {
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	a, err := netip.ParseAddr(host)
	return err == nil && a.Unmap().IsLoopback()
}

func (s *Server) fromTrustedProxy(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer, err := netip.ParseAddr(host)
	return err == nil && s.trustedProxy(peer)
}

type agentStateResponse struct {
	Resource string `json:"resource"`
	enroll.State
	// Server is LCM's own build; VersionMatches compares it with the
	// agent's (commits when both have one, else versions) and is null
	// without a credential.
	Server         buildRef `json:"server"`
	VersionMatches *bool    `json:"versionMatches"`
}

type buildRef struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
}

// versionMatches compares an agent's build with the server's. Commits
// match when one is a prefix of the other: release builds carry a short
// commit, toolchain metadata the full one.
func versionMatches(server buildinfo.Info, agent enroll.AgentInfo) bool {
	if server.Commit != "" && agent.Commit != "" {
		short, long := server.Commit, agent.Commit
		if len(short) > len(long) {
			short, long = long, short
		}
		return len(short) >= 7 && strings.HasPrefix(long, short)
	}
	return server.Version == agent.Version
}

func (s *Server) handleAgentState(w http.ResponseWriter, r *http.Request) {
	if !s.agentsAvailable(w) {
		return
	}
	rec, _, ok := s.resourceRef(w, r)
	if !ok {
		return
	}
	if rec.Type != "machine" {
		s.fail(w, r, unsupported(rec, "agent"), nil)
		return
	}
	st, err := s.agents.State(r.Context(), rec.ID)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	out := agentStateResponse{Resource: rec.Name, State: st, Server: buildRef{Version: s.build.Version, Commit: s.build.Commit}}
	if st.Credential != nil {
		m := versionMatches(s.build, st.Credential.Agent)
		out.VersionMatches = &m
	}
	writeJSON(w, http.StatusOK, out)
}

type revokeAgentResponse struct {
	Resource string `json:"resource"`
	enroll.Revoked
}

func (s *Server) handleRevokeAgent(w http.ResponseWriter, r *http.Request) {
	if !s.agentsAvailable(w) {
		return
	}
	rec, _, ok := s.writableRef(w, r)
	if !ok {
		return
	}
	var req struct {
		Reason string `json:"reason"`
	}
	if r.ContentLength != 0 && !decodeJSON(w, r, &req) {
		return
	}
	if utf8.RuneCountInString(req.Reason) > maxRevokeReason || strings.ContainsFunc(req.Reason, func(c rune) bool { return !unicode.IsPrint(c) }) {
		s.fail(w, r, model.Issues{{Path: "reason", Message: "use at most 200 printable characters"}}, nil)
		return
	}
	out, err := s.agents.Revoke(r.Context(), rec.ID, req.Reason)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	writeJSON(w, http.StatusOK, revokeAgentResponse{Resource: rec.Name, Revoked: out})
}

type joinRequest struct {
	Code  string           `json:"code"`
	Agent enroll.AgentInfo `json:"agent"`
}

type joinResponse struct {
	// Credential is the machine's secret, returned only here.
	Credential string `json:"credential"`
	MachineID  string `json:"machineId"`
	Machine    string `json:"machine"`
	machine.AgentConfig
}

func (s *Server) handleAgentJoin(w http.ResponseWriter, r *http.Request) {
	if !s.agentsAvailable(w) {
		return
	}
	ip := s.clientIP(r)
	if retry, blocked := s.joinLimiter.blocked(ip); blocked {
		secs := int(retry.Seconds()) + 1
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		writeError(w, http.StatusTooManyRequests, codeRateLimited, "too many failed join attempts",
			map[string]any{"retryAfterSeconds": secs})
		return
	}
	var req joinRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	joined, err := s.agents.Exchange(r.Context(), req.Code, req.Agent)
	if errors.Is(err, enroll.ErrInvalidCode) {
		s.joinLimiter.fail(ip)
		attrs := []any{"ip", ip, "request_id", requestID(r.Context())}
		if a, perr := netip.ParseAddr(ip); perr == nil && a.IsLoopback() && len(s.trustedProxies) == 0 {
			attrs = append(attrs, "hint", "the client address is loopback: if LCM runs behind a proxy such as tailscale serve, set LCM_TRUSTED_PROXIES, or every machine shares one join limit")
		}
		s.log.Warn("agent join refused", attrs...)
		writeError(w, http.StatusUnauthorized, codeUnauthenticated, publicMessage(err), nil)
		return
	}
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	s.joinLimiter.reset(ip)
	ctx := auth.WithActor(r.Context(), joined.Actor())
	cfg, err := s.machines.AgentConfigOf(ctx, joined.ResourceID)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	writeJSON(w, http.StatusCreated, joinResponse{Credential: joined.Credential, MachineID: joined.ResourceID, Machine: joined.Name, AgentConfig: cfg})
}

type agentReportRequest struct {
	Agent  enroll.AgentInfo    `json:"agent"`
	Report machine.AgentReport `json:"report"`
}

// handleAgentReport stores a report of the machine the credential belongs
// to. A report taken with an outdated document is answered with 409
// version_conflict and the current configuration, so the agent can adopt
// it; one not newer than the stored observation gets 409 conflict and is
// dropped by the agent.
func (s *Server) handleAgentReport(w http.ResponseWriter, r *http.Request, p enroll.Principal) {
	r.Body = http.MaxBytesReader(w, r.Body, machine.MaxReportBytes)
	var req agentReportRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if err := s.agents.Seen(r.Context(), p, req.Agent); err != nil {
		s.fail(w, r, err, nil)
		return
	}
	cfg, err := s.machines.Report(r.Context(), p.ResourceID, req.Report)
	var limited *machine.RateLimitError
	current := map[string]any{"documentVersion": cfg.DocumentVersion, "config": cfg.Config}
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, cfg)
	case errors.Is(err, machine.ErrConflict):
		writeError(w, http.StatusConflict, codeVersionConflict, "the machine document changed; observe with the returned configuration", current)
	case errors.Is(err, machine.ErrStale), errors.Is(err, machine.ErrTooClose):
		writeError(w, http.StatusConflict, codeConflict, publicMessage(err), current)
	case errors.As(err, &limited):
		s.rateLimited(w, limited.RetryAfter, limited.Error())
	default:
		s.fail(w, r, err, nil)
	}
}

// handleAgentSecurityEvent accepts a security collector event relayed by
// the agent. The event's machine is always the credential's machine.
func (s *Server) handleAgentSecurityEvent(w http.ResponseWriter, r *http.Request, p enroll.Principal) {
	if !s.securityAvailable(w) || !s.intakeAllowed(w, p) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, security.MaxBodyBytes)
	var e security.Event
	if !decodeJSON(w, r, &e) {
		return
	}
	receipt, err := s.security.IngestFor(r.Context(), p.ResourceID, e)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	writeJSON(w, http.StatusAccepted, receipt)
}

// intakeAllowed takes one security item from the credential's budget, or
// answers 429 with Retry-After.
func (s *Server) intakeAllowed(w http.ResponseWriter, p enroll.Principal) bool {
	retry, ok := s.intakeLimiter.allow(p.CredentialID)
	if !ok {
		s.rateLimited(w, retry, "too many security items from this machine; retry later")
	}
	return ok
}

// rateLimited answers 429 with the time to wait.
func (s *Server) rateLimited(w http.ResponseWriter, retry time.Duration, message string) {
	secs := int(retry.Seconds()) + 1
	w.Header().Set("Retry-After", strconv.Itoa(secs))
	writeError(w, http.StatusTooManyRequests, codeRateLimited, message, map[string]any{"retryAfterSeconds": secs})
}

// handleAgentSecurityTraffic is handleAgentSecurityEvent for traffic
// observations.
func (s *Server) handleAgentSecurityTraffic(w http.ResponseWriter, r *http.Request, p enroll.Principal) {
	if !s.securityAvailable(w) || !s.intakeAllowed(w, p) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, security.MaxBodyBytes)
	var v security.Traffic
	if !decodeJSON(w, r, &v) {
		return
	}
	receipt, err := s.security.IngestTrafficFor(r.Context(), p.ResourceID, v)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	writeJSON(w, http.StatusAccepted, receipt)
}

// handleAgentBinary serves LCM's own executable to clients in the agent
// networks (the tailnet by default). It is public otherwise: the join
// command checks the SHA-256 it was given before running the file.
func (s *Server) handleAgentBinary(w http.ResponseWriter, r *http.Request) {
	client, err := netip.ParseAddr(s.clientIP(r))
	if err != nil || !s.agentNetwork(r, client) {
		writeError(w, http.StatusForbidden, codeForbidden, "the binary is served to the agent networks only", nil)
		return
	}
	bin, ok := s.binary(w, r)
	if !ok {
		return
	}
	if r.PathValue("platform") != bin.Platform {
		writeError(w, http.StatusNotFound, codeNotFound, "no binary for this platform", nil)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "lcm", bin.ModTime, io.NewSectionReader(bin.Content, 0, bin.Size))
}

// binary returns the served executable, or answers 503 when there is none.
func (s *Server) binary(w http.ResponseWriter, r *http.Request) (*AgentBinary, bool) {
	if s.agentBinary == nil {
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "this server cannot serve its own binary to joining machines", nil)
		return nil, false
	}
	bin, err := s.agentBinary()
	if err != nil {
		s.internalError(w, r, err)
		return nil, false
	}
	return bin, true
}

// agentNetwork reports whether a may download the binary. On the agent
// channel that is every client unless the operator named networks.
func (s *Server) agentNetwork(r *http.Request, a netip.Addr) bool {
	a = a.Unmap()
	networks := s.agentNetworks
	if ch, ok := r.Context().Value(channelKey{}).(channelInfo); ok {
		if len(ch.binaryNetworks) == 0 {
			return true
		}
		networks = ch.binaryNetworks
	}
	for _, p := range networks {
		if p.Contains(a) {
			return true
		}
	}
	return false
}
