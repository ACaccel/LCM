package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"text/tabwriter"

	"golang.org/x/term"

	"github.com/ACaccel/lcm/internal/hostsetup"
)

func (a *app) host(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return usagef("host: expected subcommand init, apply, allow, journal, upgrade, status, cert, ingress, security or join")
	}
	sub, rest := args[0], args[1:]
	fs := flag.NewFlagSet("host "+sub, flag.ContinueOnError)
	fs.SetOutput(a.stderr)
	switch sub {
	case "init":
		return a.hostInit(ctx, fs, rest)
	case "apply":
		return a.hostApply(ctx, fs, rest)
	case "upgrade":
		return a.hostUpgrade(ctx, fs, rest)
	case "status":
		return a.hostStatus(ctx, fs, rest)
	case "allow":
		return a.hostAllow(ctx, fs, rest)
	case "journal":
		return a.hostJournal(ctx, fs, rest)
	case "cert":
		return a.hostCert(ctx, fs, rest)
	case "ingress":
		return a.hostIngress(ctx, fs, rest)
	case "security":
		return a.hostSecurity(ctx, rest)
	case "join":
		return a.hostJoin(ctx, fs, rest)
	}
	return usagef("host: unknown subcommand %q", sub)
}

// hostEnv returns the host that the host commands act on.
func (a *app) hostEnv() (hostsetup.Host, error) {
	if a.hostSetup != nil {
		return a.hostSetup()
	}
	return hostsetup.OSHost()
}

func (a *app) hostInit(ctx context.Context, fs *flag.FlagSet, args []string) error {
	operator := fs.String("operator", a.getenv("SUDO_USER"), "administrator account that owns the toolchains and gets the first API token (default: the user who ran sudo)")
	repository := fs.String("repository", hostsetup.DefaultRepository, "repository LCM deploys itself from (https, no credentials)")
	goRoot := fs.String("go-root", "", "Go toolchain to copy (default: ~OPERATOR/.local/go)")
	nodeRoot := fs.String("node-root", "", "Node.js toolchain to copy (default: ~OPERATOR/.local/node)")
	port := fs.Int("ts-port", hostsetup.DefaultTailscalePort, "HTTPS port of tailscale serve")
	noTailscale := fs.Bool("no-tailscale", false, "install without Tailscale: LCM stays on 127.0.0.1 and you provide the way to reach it (excludes --ts-port)")
	power := fs.Bool("machine-power", false, "install the machine power helper component")
	machineID := fs.String("security-machine-id", "", "install the security component for the Machine with this immutable ID")
	deploy := fs.Bool("deploy", false, "install the deploy helper and the build account, which managed services need")
	backupDir := fs.String("backup-dir", "", "directory of its own where service backups are kept (needs --deploy)")
	var backupTools, runtimes listFlag
	fs.Var(&backupTools, "backup-tool", "database tool the backup worker runs as NAME=PATH, such as pg_dump=/usr/bin/pg_dump (repeatable; needs --backup-dir)")
	fs.Var(&runtimes, "runtime", "runtime managed services may use as NAME=DIR, such as node24=/home/alice/.local/node (repeatable)")
	domain := fs.String("ingress-domain", "", "enable the ingress component for this domain (needs --ingress-email)")
	email := fs.String("ingress-email", "", "email address for certbot (needs --ingress-domain)")
	webroot := fs.String("ingress-webroot", "", "ACME webroot (default "+hostsetup.DefaultACMEWebroot+"; needs --ingress-domain)")
	path := fs.String("config", hostsetup.ConfigPath, "host configuration file to write")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usagef("host init: unexpected argument %q", pos[0])
	}
	if *operator == "" {
		return usagef("host init: --operator is required")
	}
	tsPortGiven := false
	fs.Visit(func(f *flag.Flag) { tsPortGiven = tsPortGiven || f.Name == "ts-port" })
	switch {
	case *noTailscale && tsPortGiven:
		return usagef("host init: --no-tailscale and --ts-port exclude each other")
	case *backupDir != "" && !*deploy:
		return usagef("host init: --backup-dir needs --deploy: only the deploy component runs backups")
	case len(backupTools) > 0 && *backupDir == "":
		return usagef("host init: --backup-tool needs --backup-dir")
	case (*domain == "") != (*email == ""):
		return usagef("host init: --ingress-domain and --ingress-email go together")
	case *webroot != "" && *domain == "":
		return usagef("host init: --ingress-webroot needs --ingress-domain")
	}
	toolMap, err := nameValues("host init", "backup-tool", backupTools)
	if err != nil {
		return err
	}
	runtimeMap, err := nameValues("host init", "runtime", runtimes)
	if err != nil {
		return err
	}
	h, err := a.hostEnv()
	if err != nil {
		return err
	}
	if !h.Privileged {
		return errors.New("must run as root, from a reviewed build: sudo bin/lcm host init")
	}
	cfg, err := hostsetup.DefaultConfig(ctx, h, *operator)
	if err != nil {
		return err
	}
	cfg.Repository = *repository
	if *noTailscale {
		cfg.Tailscale = nil
	} else {
		cfg.Tailscale = &hostsetup.Tailscale{Port: *port}
	}
	cfg.Components.MachinePower = *power
	if *goRoot != "" {
		cfg.Toolchains.Go = *goRoot
	}
	if *nodeRoot != "" {
		cfg.Toolchains.Node = *nodeRoot
	}
	if *machineID != "" {
		cfg.Components.Security = &hostsetup.Security{MachineID: *machineID}
	}
	cfg.Components.Deploy = *deploy
	cfg.Runtimes = runtimeMap
	if *backupDir != "" {
		cfg.Backup = &hostsetup.Backup{Dir: *backupDir, Tools: toolMap}
	}
	if *domain != "" {
		cfg.Components.Ingress = &hostsetup.Ingress{Domain: *domain, ACMEWebroot: *webroot, TLS: hostsetup.IngressTLS{Email: *email}}
	}
	if err := hostsetup.Init(h, *path, cfg); err != nil {
		return err
	}
	_, err = fmt.Fprintf(a.stdout, "Wrote %s; review it, then run: sudo bin/lcm host apply --check\n", *path)
	return err
}

func (a *app) hostApply(ctx context.Context, fs *flag.FlagSet, args []string) error {
	check := fs.Bool("check", false, "report what would change without changing anything (exit status 3 when something would)")
	path := fs.String("config", hostsetup.ConfigPath, "host configuration file")
	replace := fs.Bool("replace-binary", false, "install this executable as /usr/local/bin/lcm even if one is installed")
	remove := fs.Bool("remove", false, "remove the security component when components.security is null (baseline, reports and journal are kept)")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usagef("host apply: unexpected argument %q", pos[0])
	}
	h, err := a.hostEnv()
	if err != nil {
		return err
	}
	opts := hostsetup.Options{ConfigPath: *path, Check: *check, ReplaceBinary: *replace, Remove: *remove, Out: a.stdout}
	if f, ok := a.stdin.(*os.File); ok && a.interactive() {
		opts.Password = func() (string, error) { return a.promptRestoring(f) }
	}
	res, err := hostsetup.Apply(ctx, h, opts)
	if err != nil {
		return err
	}
	switch {
	case *check && res.Changes+res.Manual > 0:
		return problemError{fmt.Sprintf("%d changes pending and %d differences that need manual action", res.Changes, res.Manual)}
	case res.Manual > 0:
		return fmt.Errorf("%d differences need manual action; see the lines above", res.Manual)
	}
	return nil
}

func (a *app) hostJoin(ctx context.Context, fs *flag.FlagSet, args []string) error {
	server := fs.String("server", "", "LCM's address from the join command, https://host[:port] (required)")
	security := fs.Bool("security", false, "also install the security component, whose collector reports through the agent")
	caHash := fs.String("ca-cert-hash", "", "pin of LCM's agent channel CA, sha256:<hex> of its public key (from the join command): the server must present a chain that ends in it; without it the system's certificate authorities apply")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usagef("host join: unexpected argument %q", pos[0])
	}
	if *server == "" {
		return usagef("host join: --server is required (the join code comes on standard input)")
	}
	code, err := a.readJoinCode()
	if err != nil {
		return err
	}
	h, err := a.hostEnv()
	if err != nil {
		return err
	}
	version, commit, platform := agentBuild()
	_, err = hostsetup.Join(ctx, h, hostsetup.JoinOptions{
		Server: *server, Code: code, Security: *security,
		Version: version, Commit: commit, Platform: platform,
		Exchange: hostsetup.ExchangeHTTP, CAHash: *caHash, ExchangePinned: hostsetup.ExchangeHTTPPinned, Out: a.stdout,
	})
	return err
}

func (a *app) hostStatus(ctx context.Context, fs *flag.FlagSet, args []string) error {
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usagef("host status: unexpected argument %q", pos[0])
	}
	h, err := a.hostEnv()
	if err != nil {
		return err
	}
	components, err := hostsetup.Status(h)
	if err != nil {
		return err
	}
	tw := tabwriter.NewWriter(a.stdout, 0, 4, 2, ' ', 0)
	pending := false
	var limits []string
	for _, c := range components {
		writeComponentStatus(tw, c)
		pending = pending || c.State == hostsetup.StateOutdated || c.State == hostsetup.StateMissing
		if c.Name == hostsetup.ComponentDeploy && c.State != hostsetup.StateNotInstalled {
			limits = hostsetup.SandboxLimits(ctx, h)
		}
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	for _, l := range limits {
		_, _ = fmt.Fprintln(a.stdout, "\nnote: "+l)
	}
	if pending {
		_, err = fmt.Fprintln(a.stdout, "\nTo install the versions of this build: sudo bin/lcm host apply (from a reviewed checkout, after make build)")
	}
	return err
}

// writeComponentStatus prints a component, its files and, for the deploy
// component, the units whose journal the console may show.
func writeComponentStatus(w io.Writer, c hostsetup.ComponentStatus) {
	_, _ = fmt.Fprintf(w, "%s\t%s\n", c.Name, c.State)
	for _, f := range c.Files {
		var parts []string
		if f.Installed != "" {
			parts = append(parts, "installed "+short(f.Installed))
		}
		if f.Embedded != "" {
			parts = append(parts, "embedded "+short(f.Embedded))
		}
		detail := strings.Join(parts, ", ")
		if f.Detail != "" {
			detail = strings.TrimSpace(detail + " (" + f.Detail + ")")
		}
		if detail == "" {
			_, _ = fmt.Fprintf(w, "  %s\t%s\n", f.Path, f.State)
			continue
		}
		_, _ = fmt.Fprintf(w, "  %s\t%s\t%s\n", f.Path, f.State, detail)
	}
	if len(c.Journal) > 0 {
		_, _ = fmt.Fprintf(w, "  service output (components.journal)\t%s\n", strings.Join(c.Journal, ", "))
	}
}

// promptRestoring asks for a new password with echo off, like admin
// set-password, and puts the terminal back even when a signal ends the
// command during the prompt.
func (a *app) promptRestoring(f *os.File) (string, error) {
	fd := int(f.Fd()) //nolint:gosec // file descriptors fit in int
	state, err := term.GetState(fd)
	if err != nil {
		return "", fmt.Errorf("read the terminal state: %w", err)
	}
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGQUIT)
	done := make(chan struct{})
	defer func() {
		signal.Stop(sigs)
		close(done)
	}()
	go func() {
		select {
		case <-sigs:
			_ = term.Restore(fd, state)
			_, _ = fmt.Fprintln(a.stderr)
			os.Exit(130)
		case <-done:
		}
	}()
	return a.promptPassword(f)
}

// hostSecurity runs the security component's maintenance: "revert" undoes
// the last recorded installer transaction.
func (a *app) hostSecurity(ctx context.Context, args []string) error {
	if len(args) == 0 || args[0] != "revert" {
		return usagef("host security: expected subcommand revert")
	}
	fs := flag.NewFlagSet("host security revert", flag.ContinueOnError)
	fs.SetOutput(a.stderr)
	check := fs.Bool("check", false, "report what would change without changing anything (exit status 3 when something would)")
	apply := fs.Bool("apply", false, "make the changes")
	transaction := fs.String("transaction", "", "the transaction to undo (default: the last applied one)")
	pos, err := parseArgs(fs, args[1:])
	if err != nil {
		return err
	}
	if len(pos) > 0 {
		return usagef("host security revert: unexpected argument %q", pos[0])
	}
	if *check == *apply {
		return usagef("host security revert: give exactly one of --check and --apply")
	}
	h, err := a.hostEnv()
	if err != nil {
		return err
	}
	res, err := hostsetup.SecurityRevert(ctx, h, hostsetup.SecurityOptions{Check: *check, Transaction: *transaction, Out: a.stdout})
	if err != nil {
		return err
	}
	switch {
	case *check && res.Changes+res.Manual > 0:
		return problemError{fmt.Sprintf("%d changes pending and %d differences that need manual action", res.Changes, res.Manual)}
	case res.Manual > 0:
		return fmt.Errorf("%d differences need manual action; see the lines above", res.Manual)
	}
	return nil
}
