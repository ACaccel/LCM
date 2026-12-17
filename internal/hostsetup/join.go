package hostsetup

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/agent"
	"github.com/ACaccel/lcm/internal/agentca"
	"github.com/ACaccel/lcm/internal/enroll"
)

// Paths of the agent on a machine that joined an LCM elsewhere.
const (
	AgentDir            = "/etc/lcm-agent"
	AgentConfig         = AgentDir + "/agent.json"
	AgentCA             = AgentDir + "/ca.pem"
	AgentCredential     = AgentDir + "/" + agent.CredentialName
	AgentRelayToken     = AgentDir + "/" + agent.RelayTokenName
	AgentLibDir         = "/usr/local/lib/lcm-agent"
	AgentBinary         = AgentLibDir + "/lcm"
	AgentUnit           = "/etc/systemd/system/lcm-agent.service"
	AgentUnitName       = "lcm-agent.service"
	AgentSocket         = "/etc/systemd/system/lcm-agent.socket"
	AgentSocketName     = "lcm-agent.socket"
	AgentStatus         = agent.DefaultStateDir + "/status.json"
	agentFirstReportMax = 60 * time.Second
)

// joinTools are the programs join runs.
var joinTools = []string{"systemctl", "systemd-analyze"}

// joinTrustedDirs must exist, be root-owned and not writable by others:
// join installs root files in them.
var joinTrustedDirs = []string{"/etc", "/etc/systemd/system", "/usr/local/lib"}

// JoinOptions control Join.
type JoinOptions struct {
	// Server is LCM's address from the join command.
	Server string
	// Code is the one-time enrollment code; the command reads it from
	// standard input, never from its arguments.
	Code string
	// Security installs the security component and the agent's relay
	// for its collector.
	Security bool
	// Version, Commit and Platform describe the running build.
	Version, Commit, Platform string
	// Exchange trades the code for the machine's credential.
	Exchange func(ctx context.Context, server, code string, info enroll.AgentInfo) (agent.Joined, error)
	// CAHash is the pin of LCM's agent channel CA, "sha256:<hex>" (--ca-cert-hash).
	// With it the server is verified against that CA, which is then stored in
	// AgentCA and trusted by the agent, and ExchangePinned replaces Exchange.
	CAHash string
	// ExchangePinned is Exchange over a connection verified against CAHash;
	// it also returns the CA certificate (PEM) the server presented, which
	// it has verified, whether or not LCM accepted the code.
	ExchangePinned func(ctx context.Context, server, pin, code string, info enroll.AgentInfo) (agent.Joined, []byte, error)
	Out            io.Writer
}

// ExchangeHTTP is the production Exchange: LCM's join route over TLS.
func ExchangeHTTP(ctx context.Context, server, code string, info enroll.AgentInfo) (agent.Joined, error) {
	c, err := agent.NewClient(server, "", nil, info.Version)
	if err != nil {
		return agent.Joined{}, err
	}
	return c.Join(ctx, code, info)
}

// ExchangeHTTPPinned is the production ExchangePinned: LCM's join route over
// TLS with the CA found in the handshake and checked against the pin, not
// against the system's authorities.
func ExchangeHTTPPinned(ctx context.Context, server, pin, code string, info enroll.AgentInfo) (agent.Joined, []byte, error) {
	u, err := enroll.ParseServerURL(server)
	if err != nil {
		return agent.Joined{}, nil, err
	}
	p, err := agentca.NewPinned(pin, nil)
	if err != nil {
		return agent.Joined{}, nil, err
	}
	c, err := agent.NewClient(server, "", agent.NewHTTPClientTLS(p.TLSConfig(u.Hostname())), info.Version)
	if err != nil {
		return agent.Joined{}, nil, err
	}
	joined, err := c.Join(ctx, code, info)
	return joined, p.CAPEM(), err
}

type joiner struct {
	*applier
	jo     JoinOptions
	conf   agent.Config
	secret string
	grants []string
	// caPEM is the pinned CA certificate to store; nil without CAHash.
	caPEM []byte
	// resumed is set when an earlier join installed the credential and the
	// code was already used.
	resumed bool
}

// Join makes this machine report to the LCM at o.Server: it validates
// everything first, exchanges the code for the machine's credential, then
// installs the binary, the root-owned agent configuration (the grants the
// administrator chose with the command's flags), the systemd unit and,
// with Security, the security component, and waits for the first report.
// Rerunning the same command after a failure converges: a used code with an
// installed credential for the same server resumes the installation.
func Join(ctx context.Context, h Host, o JoinOptions) (Result, error) {
	if o.Out == nil {
		o.Out = io.Discard
	}
	a := &applier{h: h, o: Options{Out: safeWriter{w: o.Out}}, planned: map[string]bool{}}
	j := &joiner{applier: a, jo: o, grants: []string{enroll.GrantMonitor}}
	if o.Security {
		j.grants = append(j.grants, enroll.GrantSecurity)
	}
	if err := j.preflight(); err != nil {
		return a.res, safeError{err}
	}
	if err := j.exchange(ctx); err != nil {
		return a.res, safeError{err}
	}
	steps := []namedStep{
		{"directories", j.directories},
		{"credential", j.credential},
		{"configuration", j.configuration},
		{"binary", j.binary},
		{"unit", j.unit},
	}
	if o.Security {
		steps = append(steps, namedStep{ComponentSecurity, j.security})
	}
	steps = append(steps, namedStep{"service", j.service}, namedStep{"first report", j.firstReport})
	for _, st := range steps {
		s := &step{a: a, name: st.name}
		if err := st.fn(ctx, s); err != nil {
			return a.res, safeError{fmt.Errorf("%s: %w", st.name, err)}
		}
		s.finish()
	}
	_, _ = fmt.Fprintf(a.o.Out, "\nThis machine reports to %s as %q. Stop it with: sudo systemctl disable --now %s\n", j.conf.Server, j.conf.Machine, AgentUnitName)
	return a.res, nil
}

// preflight checks everything it can before any change.
func (j *joiner) preflight() error {
	h := j.h
	if !h.Privileged {
		return errors.New("must run as root: run the join command LCM showed, which uses sudo")
	}
	if err := CheckExecutable(h.Executable); err != nil {
		return err
	}
	server, err := enroll.ParseServerURL(j.jo.Server)
	if err != nil {
		return fmt.Errorf("--server: %w", err)
	}
	if j.jo.CAHash != "" {
		if !agentca.ValidPin(j.jo.CAHash) {
			return fmt.Errorf("--ca-cert-hash %q must be sha256: followed by 64 lowercase hexadecimal digits; copy the whole join command from LCM again", j.jo.CAHash)
		}
		if server.Scheme != "https" {
			return errors.New("--ca-cert-hash needs an https --server")
		}
	}
	if !enroll.ValidCode(j.jo.Code) {
		return errors.New("the join code on standard input is not an enrollment code; copy the whole join command from LCM again")
	}
	info := enroll.AgentInfo{Version: j.jo.Version, Commit: j.jo.Commit, Platform: j.jo.Platform, Grants: j.grants}
	if err := info.Validate(); err != nil {
		return fmt.Errorf("this build cannot join: %w", err)
	}
	if _, err := h.FS.Lstat(ConfigPath); err == nil {
		return fmt.Errorf("%s exists: this machine runs LCM itself and is its local machine; it cannot join as a remote machine", ConfigPath)
	}
	var missing []string
	for _, t := range joinTools {
		if _, err := h.Runner.LookPath(t); err != nil {
			missing = append(missing, t)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("missing programs: %s (the agent needs systemd)", strings.Join(missing, ", "))
	}
	if j.jo.Security {
		if info, err := h.FS.Lstat(python3); err != nil || info.IsDir() {
			return fmt.Errorf("--security needs %s", python3)
		}
	}
	for _, d := range joinTrustedDirs {
		for _, p := range ancestry(d) {
			info, err := h.FS.Lstat(p)
			if err != nil {
				return fmt.Errorf("%s: %w", p, err)
			}
			if !info.IsDir() {
				return fmt.Errorf("%s is not a directory", p)
			}
			if err := rootOwned(p, info); err != nil {
				return err
			}
		}
	}
	// Directories join manages must be root's own, or absent.
	for _, d := range []string{AgentDir, AgentLibDir} {
		info, err := h.FS.Lstat(d)
		switch {
		case errors.Is(err, fs.ErrNotExist):
		case err != nil:
			return err
		case !info.IsDir():
			return fmt.Errorf("%s exists but is not a directory; move it away", d)
		default:
			if err := rootOwned(d, info); err != nil {
				return fmt.Errorf("%w; review its content by hand", err)
			}
		}
	}
	for _, f := range []string{AgentConfig, AgentCA, AgentCredential, AgentRelayToken, AgentBinary, AgentUnit, AgentSocket} {
		info, err := h.FS.Lstat(f)
		if err == nil && !info.IsRegular() {
			return fmt.Errorf("%s exists but is not a regular file; move it away", f)
		}
	}
	// A machine joins one LCM: an installed agent of another server stays
	// until its administrator removes it.
	if prev, err := j.installedConfig(); err != nil {
		return err
	} else if prev != nil && prev.Server != server.String() {
		return fmt.Errorf("this machine already reports to %s as %q; remove that agent first (docs/install.md#removing-a-joined-machine)", prev.Server, prev.Machine)
	}
	return nil
}

// installedConfig reads an existing agent configuration; nil when none.
func (j *joiner) installedConfig() (*agent.Config, error) {
	info, err := j.h.FS.Lstat(AgentConfig)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if info.UID != 0 {
		return nil, fmt.Errorf("%s is not owned by root; review it by hand", AgentConfig)
	}
	raw, err := readAll(j.h.FS, AgentConfig)
	if err != nil {
		return nil, err
	}
	var c agent.Config
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return nil, fmt.Errorf("%s: %w", AgentConfig, err)
	}
	if err := c.Validate(); err != nil {
		return nil, fmt.Errorf("%s: %w", AgentConfig, err)
	}
	return &c, nil
}

// exchange trades the code for the credential. A used code is no error
// when an earlier run of the same join installed a credential for this
// server: the installation resumes with it.
func (j *joiner) exchange(ctx context.Context) error {
	server, _ := enroll.ParseServerURL(j.jo.Server)
	info := enroll.AgentInfo{Version: j.jo.Version, Commit: j.jo.Commit, Platform: j.jo.Platform, Grants: j.grants}
	var joined agent.Joined
	var err error
	if j.jo.CAHash != "" {
		joined, j.caPEM, err = j.jo.ExchangePinned(ctx, server.String(), j.jo.CAHash, j.jo.Code, info)
		if err != nil && j.caPEM == nil {
			return fmt.Errorf("connect to %s and verify its CA: %w", server, err)
		}
	} else {
		joined, err = j.jo.Exchange(ctx, server.String(), j.jo.Code, info)
	}
	if err == nil {
		j.secret = joined.Credential
		j.conf = agent.Config{Server: server.String(), MachineID: joined.MachineID, Machine: joined.Machine, Grants: j.grants}
		_, _ = fmt.Fprintf(j.o.Out, "%-16s joined as %q\n", "exchange:", joined.Machine)
	} else {
		var refused agent.Response
		if !errors.As(err, &refused) || refused.Status != http.StatusUnauthorized {
			return fmt.Errorf("exchange the code with %s: %w", server, err)
		}
		prev, perr := j.installedConfig()
		secret, serr := j.readSecret(AgentCredential)
		if perr != nil || prev == nil || serr != nil || !enroll.ValidCredential(secret) {
			return fmt.Errorf("%s refused the code (it is used, expired or replaced by a newer one); create a new one in LCM: %w", server, err)
		}
		j.secret, j.resumed = secret, true
		j.conf = agent.Config{Server: server.String(), MachineID: prev.MachineID, Machine: prev.Machine, Grants: j.grants}
		_, _ = fmt.Fprintf(j.o.Out, "%-16s the code is used; resuming with the installed credential of %q\n", "exchange:", prev.Machine)
	}
	if j.jo.Security {
		j.conf.Relay = agent.DefaultRelay
	}
	if j.caPEM != nil {
		j.conf.CAFile = AgentCA
	}
	return j.conf.Validate()
}

// readSecret reads a root-owned secret file join installed.
func (j *joiner) readSecret(p string) (string, error) {
	info, err := j.h.FS.Lstat(p)
	if err != nil {
		return "", err
	}
	if !info.IsRegular() || info.UID != 0 || info.Mode.Perm()&0o077 != 0 {
		return "", fmt.Errorf("%s is not a root-only file", p)
	}
	raw, err := readAll(j.h.FS, p)
	if err != nil {
		return "", err
	}
	tok := strings.TrimSpace(string(raw))
	if tok == "" || strings.ContainsFunc(tok, func(r rune) bool { return r <= ' ' || r > '~' }) {
		return "", fmt.Errorf("%s does not hold a single token", p)
	}
	return tok, nil
}

func (j *joiner) directories(_ context.Context, s *step) error {
	if err := j.ensureDir(s, AgentDir, 0o755, 0, 0, "root:root"); err != nil {
		return err
	}
	return j.ensureDir(s, AgentLibDir, 0o755, 0, 0, "root:root")
}

// credential installs the machine credential and, for the relay, a token
// of the local collector; both are root's alone and reach the service only
// through systemd's LoadCredential.
func (j *joiner) credential(_ context.Context, s *step) error {
	if _, err := j.ensureFile(s, AgentCredential, bytesContent([]byte(j.secret+"\n")), 0o600); err != nil {
		return err
	}
	if !j.jo.Security {
		return nil
	}
	if tok, err := j.readSecret(AgentRelayToken); err == nil && len(tok) >= 32 {
		_, err := j.ensureFile(s, AgentRelayToken, bytesContent([]byte(tok+"\n")), 0o600)
		return err
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return err
	}
	_, err := j.ensureFile(s, AgentRelayToken, bytesContent([]byte(base64.RawURLEncoding.EncodeToString(raw)+"\n")), 0o600)
	return err
}

func (j *joiner) configuration(_ context.Context, s *step) error {
	if j.caPEM != nil {
		if _, err := j.ensureFile(s, AgentCA, bytesContent(j.caPEM), 0o644); err != nil {
			return err
		}
	}
	_, err := j.ensureFile(s, AgentConfig, bytesContent(j.conf.Marshal()), 0o644)
	return err
}

// binary installs the running, hash-checked binary.
func (j *joiner) binary(_ context.Context, s *step) error {
	r, err := j.h.OpenExecutable()
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.Copy(h, r)
	_ = r.Close()
	if err != nil {
		return err
	}
	c := Content{Sum: hex.EncodeToString(h.Sum(nil)), open: j.h.OpenExecutable}
	_, err = j.ensureFile(s, AgentBinary, c, 0o755)
	return err
}

// agentUnit renders the service: a dynamic user without privileges that
// may read the journal, with the credential handed over by systemd.
func agentUnit(security bool) []byte {
	var b strings.Builder
	b.WriteString(`[Unit]
Description=LCM agent: reports this machine to LCM
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
ExecStart=` + AgentBinary + ` agent run --config ` + AgentConfig + `
DynamicUser=yes
SupplementaryGroups=systemd-journal
StateDirectory=lcm-agent
StateDirectoryMode=0700
LoadCredential=` + agent.CredentialName + `:` + AgentCredential + `
`)
	if security {
		b.WriteString(`LoadCredential=` + agent.RelayTokenName + `:` + AgentRelayToken + "\n")
		// The relay socket comes from lcm-agent.socket; Sockets= pulls
		// it in with Wants=, so the agent starts without it when it fails.
		b.WriteString(`Sockets=` + AgentSocketName + "\n")
	}
	b.WriteString(`CapabilityBoundingSet=
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
RestrictNamespaces=yes
RestrictRealtime=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
Restart=on-failure
RestartSec=10s

[Install]
WantedBy=multi-user.target
`)
	return []byte(b.String())
}

// relaySocketUnit renders the socket of the collector relay. systemd
// creates it from boot in a root-owned directory under /run, owned by root
// and the collector's group with mode 0660: only the collector (and root)
// can connect, no other account can bind the path first, and the
// collector checks that root created the socket before it sends its token.
// The agent's dynamic user receives the listening socket from systemd and
// needs no access to the path.
func relaySocketUnit() []byte {
	return []byte(`[Unit]
Description=LCM agent: relay socket of the security collector

[Socket]
ListenStream=` + agent.DefaultRelay + `
FileDescriptorName=` + agent.RelaySocketName + `
Service=` + AgentUnitName + `
SocketUser=root
SocketGroup=` + SecurityAccount + `
SocketMode=0660
DirectoryMode=0755
RemoveOnStop=yes

[Install]
WantedBy=sockets.target
`)
}

// unit installs the service unit and, with Security, the relay's socket
// unit; units that do not verify are put back. Without Security a socket
// unit of an earlier join is stopped and removed.
func (j *joiner) unit(ctx context.Context, s *step) error {
	fsys := j.h.FS
	type unitFile struct {
		path string
		data []byte
	}
	units := []unitFile{{AgentUnit, agentUnit(j.jo.Security)}}
	if j.jo.Security {
		units = append(units, unitFile{AgentSocket, relaySocketUnit()})
	} else if err := j.removeSocket(ctx, s); err != nil {
		return err
	}
	prev := map[string][]byte{}
	var changed []string
	for _, u := range units {
		if info, err := fsys.Lstat(u.path); err == nil && info.IsRegular() {
			raw, err := readAll(fsys, u.path)
			if err != nil {
				return err
			}
			prev[u.path] = raw
		}
		c, err := j.ensureFile(s, u.path, bytesContent(u.data), 0o644)
		if err != nil {
			return err
		}
		if c {
			changed = append(changed, u.path)
		}
	}
	if len(changed) == 0 {
		return nil
	}
	args := []string{"verify"}
	for _, u := range units {
		args = append(args, u.path)
	}
	_, err := j.run(ctx, Command{Path: "systemd-analyze", Args: args, Timeout: time.Minute})
	if err == nil {
		return nil
	}
	for _, p := range changed {
		if old, ok := prev[p]; ok {
			err = errors.Join(err, j.writeContent(p, bytesContent(old), 0o644, 0, 0))
		} else {
			err = errors.Join(err, fsys.Remove(p))
		}
	}
	return fmt.Errorf("%s does not verify; put back the previous units: %w", strings.Join(changed, " and "), err)
}

// removeSocket stops, disables and removes the relay's socket unit of an
// earlier join with --security.
func (j *joiner) removeSocket(ctx context.Context, s *step) error {
	if _, err := j.h.FS.Lstat(AgentSocket); errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	return s.change("remove "+AgentSocket+" (no --security)", func() error {
		if err := RecordEnablement(j.h.FS, []string{AgentSocketName}, func() error {
			_, err := j.run(ctx, Command{Path: "systemctl", Args: []string{"disable", "--now", AgentSocketName}, Timeout: time.Minute})
			return err
		}); err != nil {
			return err
		}
		return j.h.FS.Remove(AgentSocket)
	})
}

// security installs the security component with the agent's relay as
// its endpoint and the relay token as its token. It installs no sudo rule
// and no LCM settings: this machine is not an LCM host.
func (j *joiner) security(ctx context.Context, s *step) error {
	tok, err := j.readSecret(AgentRelayToken)
	if err != nil {
		return err
	}
	in := securityInput{
		Version: 1, MachineID: j.conf.MachineID, Endpoint: agent.RelayEndpoint(j.conf.Relay),
		Watch: map[string][]string{"deploy": {AgentDir, AgentLibDir}}, AcceptExplained: true,
	}
	plan, err := runSecurityInstaller(ctx, j.h, "plan", in)
	if err != nil {
		return err
	}
	if len(plan.Manual) > 0 {
		s.installerReport(plan)
		return errors.New("the security installer needs a review first (see above); rerun the join command afterwards")
	}
	if len(plan.Changes) == 0 {
		s.installerReport(securityReply{Notes: plan.Notes})
		return nil
	}
	in.Token = tok
	applied, err := runSecurityInstaller(ctx, j.h, "apply", in)
	if err != nil {
		return err
	}
	for _, c := range applied.Changes {
		s.done(c)
	}
	s.installerReport(applied)
	if applied.Transaction != "" {
		s.note("recorded as transaction " + printable(applied.Transaction, 64) + "; sudo lcm host security revert undoes it")
	}
	return nil
}

// service enables the agent and (re)starts it so it runs what was just
// installed. With the relay, the socket is restarted while the agent is
// stopped (systemd refuses to restart a socket whose service runs), and
// the agent starts again even when the socket fails, so it keeps
// observing; the socket's failure is still returned.
func (j *joiner) service(ctx context.Context, s *step) error {
	systemctl := func(args ...string) error {
		run := func() error {
			_, err := j.run(ctx, Command{Path: "systemctl", Args: args, Timeout: time.Minute})
			return err
		}
		if args[0] == "enable" {
			return RecordEnablement(j.h.FS, args[1:], run)
		}
		return run()
	}
	if !j.jo.Security {
		return s.change("enable and restart "+AgentUnitName, func() error {
			for _, args := range [][]string{{"daemon-reload"}, {"enable", AgentUnitName}, {"restart", AgentUnitName}} {
				if err := systemctl(args...); err != nil {
					return err
				}
			}
			return nil
		})
	}
	return s.change("enable and restart "+AgentSocketName+" and "+AgentUnitName, func() error {
		for _, args := range [][]string{{"daemon-reload"}, {"enable", AgentSocketName, AgentUnitName}, {"stop", AgentUnitName}} {
			if err := systemctl(args...); err != nil {
				return err
			}
		}
		socketErr := systemctl("restart", AgentSocketName)
		if err := systemctl("start", AgentUnitName); err != nil {
			return errors.Join(err, socketErr)
		}
		if socketErr != nil {
			return fmt.Errorf("the agent runs, but its relay socket did not start (see: journalctl -u %s): %w", AgentSocketName, socketErr)
		}
		return nil
	})
}

// firstReport waits until the agent's status shows a report LCM accepted
// after the restart.
func (j *joiner) firstReport(ctx context.Context, s *step) error {
	start := j.h.Clock.Now().Add(-time.Second)
	deadline := start.Add(agentFirstReportMax)
	var last agent.Status
	for {
		raw, err := readAll(j.h.FS, AgentStatus)
		if err == nil && json.Unmarshal(raw, &last) == nil && last.LastReportAt.After(start) {
			s.note("LCM accepted the first report")
			if j.jo.Security && last.Relay != agent.RelayListening {
				msg := "the agent reports, but its security relay is " + printable(cmp.Or(last.Relay, "not started"), 20)
				if last.RelayError != "" {
					msg += " (" + printable(last.RelayError, 300) + ")"
				}
				return errors.New(msg + "; see: journalctl -u " + AgentUnitName)
			}
			return nil
		}
		if !j.h.Clock.Now().Before(deadline) {
			msg := "no report reached LCM within " + agentFirstReportMax.String()
			if last.LastError != "" {
				msg += " (last error: " + printable(last.LastError, 300) + ")"
			}
			return errors.New(msg + "; see: journalctl -u " + AgentUnitName)
		}
		if err := sleep(ctx, j.h.Clock, 2*time.Second); err != nil {
			return err
		}
	}
}
