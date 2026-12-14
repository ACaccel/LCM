package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"

	"golang.org/x/term"

	"github.com/ACaccel/lcm/internal/agent"
	"github.com/ACaccel/lcm/internal/buildinfo"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/execx"
	"github.com/ACaccel/lcm/internal/machine/local"
)

// Environment variables systemd sets for the agent's unit.
const (
	envCredentialsDirectory = "CREDENTIALS_DIRECTORY"
	envStateDirectory       = "STATE_DIRECTORY"
)

func (a *app) agent(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return usagef("agent: expected subcommand run, enroll or status")
	}
	sub, rest := args[0], args[1:]
	fs := flag.NewFlagSet("agent "+sub, flag.ContinueOnError)
	fs.SetOutput(a.stderr)
	switch sub {
	case "run":
		return a.agentRun(ctx, fs, rest)
	case "enroll":
		return a.agentEnroll(ctx, fs, rest)
	case "status":
		return a.agentStatus(fs, rest)
	}
	return usagef("agent: unknown subcommand %q", sub)
}

// agentBuild describes the running build the way LCM's agent routes
// accept it.
func agentBuild() (version, commit, platform string) {
	bi := buildinfo.Get()
	commit = bi.Commit
	if !regexp.MustCompile(`^[0-9a-f]{0,64}$`).MatchString(commit) {
		commit = ""
	}
	return bi.Version, commit, enroll.Platform(runtime.GOOS, runtime.GOARCH)
}

// secretDefault is the default path of a secret file: the copy systemd's
// LoadCredential= provides, else the file in the configuration directory.
func (a *app) secretDefault(name string) string {
	if d := a.getenv(envCredentialsDirectory); d != "" {
		return filepath.Join(d, name)
	}
	return filepath.Join(filepath.Dir(agent.DefaultConfigPath), name)
}

// stateDefault is the default state directory: systemd's StateDirectory=,
// else the installed location.
func (a *app) stateDefault() string {
	if d := a.getenv(envStateDirectory); d != "" {
		return d
	}
	return agent.DefaultStateDir
}

func (a *app) agentRun(ctx context.Context, fs *flag.FlagSet, args []string) error {
	path := fs.String("config", agent.DefaultConfigPath, "agent configuration written by lcm host join or lcm agent enroll")
	credFile := fs.String("credential-file", a.secretDefault(agent.CredentialName), "file holding the machine credential")
	tokenFile := fs.String("relay-token-file", a.secretDefault(agent.RelayTokenName), "file holding the collector relay's token (with a relay only)")
	stateDir := fs.String("state-dir", a.stateDefault(), "writable directory for the configuration cache, journal cursor and status")
	systemctl := fs.String("systemctl", "systemctl", "systemctl binary for unit states")
	journalctl := fs.String("journalctl", "journalctl", "journalctl binary for journal events")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usagef("agent run: unexpected argument %q", pos[0])
	}
	conf, err := agent.LoadConfig(*path)
	if err != nil {
		return err
	}
	cred, err := agent.ReadSecret(*credFile)
	if err != nil {
		return fmt.Errorf("credential: %w", err)
	}
	if !isDir(*stateDir) {
		return fmt.Errorf("state directory %s does not exist", *stateDir)
	}
	version, commit, platform := agentBuild()
	log := slog.New(slog.NewTextHandler(a.stderr, nil))
	clk := clock.Real()
	hc, err := agent.NewHTTPClientFor(conf)
	if err != nil {
		return err
	}
	ag, err := agent.New(agent.Options{
		Config: conf, Credential: cred, StateDir: *stateDir,
		Observer: local.Observer{Runner: local.Runner{Runner: execx.New(), Systemctl: *systemctl, Journalctl: *journalctl}, Clock: clk},
		Clock:    clk, HTTP: hc, Log: log, Version: version, Commit: commit, Platform: platform,
	})
	if err != nil {
		return err
	}
	log.Info("agent started", "server", conf.Server, "machine", conf.Machine, "grants", conf.Grants, "relay", conf.Relay, "version", version)
	if conf.Relay == "" {
		return ag.Run(ctx)
	}
	client, err := agent.NewClient(conf.Server, cred, hc, version)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	relayDone := a.startRelay(ctx, conf.Relay, *tokenFile, client, ag, log)
	runErr := ag.Run(ctx)
	cancel()
	<-relayDone
	return runErr
}

// startRelay serves the security collector's relay at path. A relay that
// cannot start or stops is logged and shown in the agent's status, never
// fatal: observing and reporting the machine go on without it. The
// returned channel closes when the relay has stopped.
func (a *app) startRelay(ctx context.Context, path, tokenFile string, client *agent.Client, ag *agent.Agent, log *slog.Logger) <-chan struct{} {
	done := make(chan struct{})
	unavailable := func(err error) {
		log.Warn("security relay unavailable; observing and reporting go on", "socket", path, "error", err)
		ag.SetRelay(err)
	}
	ln, err := a.relayListener(path)
	if err != nil {
		unavailable(err)
		close(done)
		return done
	}
	token, err := agent.ReadSecret(tokenFile)
	if err != nil {
		_ = ln.Close()
		unavailable(fmt.Errorf("relay token: %w", err))
		close(done)
		return done
	}
	ag.SetRelay(nil)
	log.Info("security relay listening", "socket", path)
	go func() {
		defer close(done)
		if err := agent.ServeRelay(ctx, ln, agent.Relay{Token: token, Client: client, Log: log}); err != nil {
			unavailable(err)
		}
	}()
	return done
}

// relayListener takes the relay socket systemd passed (lcm-agent.socket),
// else creates it in a private directory of this account (an agent run by
// hand for a test or preview).
func (a *app) relayListener(path string) (net.Listener, error) {
	ln, err := agent.InheritedRelay(path, a.getenv, os.Getpid())
	for _, name := range []string{"LISTEN_PID", "LISTEN_FDS", "LISTEN_FDNAMES"} {
		_ = os.Unsetenv(name)
	}
	if err != nil || ln != nil {
		return ln, err
	}
	if ln, err = agent.BindRelay(path); err != nil {
		return nil, fmt.Errorf("systemd passed no relay socket and the agent cannot create one: %w", err)
	}
	return ln, nil
}

// agentEnroll trades a join code for a credential without root, for an
// agent run by an ordinary account (a test machine or a preview); `lcm host
// join` is the installed way.
func (a *app) agentEnroll(ctx context.Context, fs *flag.FlagSet, args []string) error {
	server := fs.String("server", "", "LCM's address, https://host[:port] (required)")
	path := fs.String("config", "", "agent configuration file to create (required)")
	credFile := fs.String("credential-file", "", "credential file to create (required)")
	stateDir := fs.String("state-dir", "", "existing state directory of the agent (required)")
	security := fs.Bool("security", false, "grant the security item and run the collector relay")
	relay := fs.String("relay", "", "socket path of the collector relay, in a private directory of this account (with --security; default relay.sock in --state-dir)")
	tokenFile := fs.String("relay-token-file", "", "relay token file to create (required with --security)")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usagef("agent enroll: unexpected argument %q", pos[0])
	}
	switch {
	case *server == "" || *path == "" || *credFile == "" || *stateDir == "":
		return usagef("agent enroll: --server, --config, --credential-file and --state-dir are required (the join code comes on standard input)")
	case *security && *tokenFile == "":
		return usagef("agent enroll: --security needs --relay-token-file")
	case !*security && (*tokenFile != "" || *relay != ""):
		return usagef("agent enroll: --relay-token-file and --relay need --security")
	}
	code, err := a.readJoinCode()
	if err != nil {
		return err
	}
	if !enroll.ValidCode(code) {
		return errors.New("the join code on standard input is not valid; create a new one in LCM")
	}
	if !isDir(*stateDir) {
		return fmt.Errorf("state directory %s does not exist", *stateDir)
	}
	files := []string{*path, *credFile}
	if *security {
		files = append(files, *tokenFile)
	}
	for _, f := range files {
		if _, err := os.Lstat(f); err == nil { //nolint:gosec // a path the operator named, only tested for existence
			return fmt.Errorf("%s already exists; enrolling never overwrites a file", f)
		}
	}
	grants := []string{enroll.GrantMonitor}
	conf := agent.Config{Server: *server}
	if *security {
		grants = append(grants, enroll.GrantSecurity)
		conf.Relay = *relay
		if conf.Relay == "" {
			abs, err := filepath.Abs(filepath.Join(*stateDir, "relay.sock"))
			if err != nil {
				return err
			}
			conf.Relay = abs
		}
	}
	slices.Sort(grants)
	conf.Grants = grants
	// Check what can be checked before the code is spent.
	conf.MachineID = "pending"
	if err := conf.Validate(); err != nil {
		return err
	}
	version, commit, platform := agentBuild()
	info := enroll.AgentInfo{Version: version, Commit: commit, Platform: platform, Grants: grants}
	if err := info.Validate(); err != nil {
		return fmt.Errorf("this build: %w", err)
	}
	client, err := agent.NewClient(*server, "", agent.NewHTTPClient(), version)
	if err != nil {
		return err
	}
	joined, err := client.Join(ctx, code, info)
	if err != nil {
		return fmt.Errorf("join: %w", err)
	}
	conf.MachineID, conf.Machine = joined.MachineID, joined.Machine
	if err := conf.Validate(); err != nil {
		return fmt.Errorf("LCM's join answer: %w", err)
	}
	if err := createFile(*credFile, []byte(joined.Credential+"\n")); err != nil {
		return err
	}
	if *security {
		token := make([]byte, 32)
		_, _ = rand.Read(token)
		if err := createFile(*tokenFile, []byte(base64.RawURLEncoding.EncodeToString(token)+"\n")); err != nil {
			return err
		}
	}
	if err := createFile(*path, conf.Marshal()); err != nil {
		return err
	}
	if joined.DocumentVersion > 0 {
		if err := agent.SaveConfigCache(*stateDir, joined.AgentConfig); err != nil {
			return err
		}
	}
	run := fmt.Sprintf("lcm agent run --config %s --credential-file %s --state-dir %s", *path, *credFile, *stateDir)
	if *security {
		run += " --relay-token-file " + *tokenFile
	}
	_, err = fmt.Fprintf(a.stdout, "Enrolled as machine %q. Start the agent with:\n  %s\n", joined.Machine, run)
	return err
}

// maxCodeInput bounds what is read from standard input for a join code.
const maxCodeInput = 1024

// readJoinCode reads the one-time join code from standard input: without
// echo from a terminal, else the first line. The code never travels as an
// argument, where every local user could read it in /proc/<pid>/cmdline
// while the command runs.
func (a *app) readJoinCode() (string, error) {
	if f, ok := a.stdin.(*os.File); ok && term.IsTerminal(int(f.Fd())) { //nolint:gosec // file descriptors fit in int
		_, _ = fmt.Fprint(a.stderr, "Join code: ")
		raw, err := term.ReadPassword(int(f.Fd())) //nolint:gosec // file descriptors fit in int
		_, _ = fmt.Fprintln(a.stderr)
		if err != nil {
			return "", fmt.Errorf("read the join code: %w", err)
		}
		return strings.TrimSpace(string(raw)), nil
	}
	line, err := bufio.NewReader(io.LimitReader(a.stdin, maxCodeInput)).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", fmt.Errorf("read the join code from standard input: %w", err)
	}
	if line = strings.TrimSpace(line); line == "" {
		return "", errors.New("no join code on standard input; run the whole command LCM showed")
	}
	return line, nil
}

// isDir reports whether path is a directory.
func isDir(path string) bool {
	st, err := os.Stat(path) //nolint:gosec // a path the operator named
	return err == nil && st.IsDir()
}

// createFile writes a new file readable by its owner only.
func createFile(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) //nolint:gosec // a path the operator named
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

func (a *app) agentStatus(fs *flag.FlagSet, args []string) error {
	stateDir := fs.String("state-dir", a.stateDefault(), "state directory of the agent")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usagef("agent status: unexpected argument %q", pos[0])
	}
	st, err := agent.ReadStatus(*stateDir)
	if err != nil {
		return fmt.Errorf("no agent status in %s: %w", *stateDir, err)
	}
	enc := json.NewEncoder(a.stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(st)
}
