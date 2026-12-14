package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/client"
	"github.com/ACaccel/lcm/internal/onboard"
)

const addUsage = `Usage: lcm add [kind] [name] [flags]

Add a resource: LCM builds the document from what you give, lists the
management items it needs from this host and prints the one root command that
grants what is missing. Nothing is created before you confirm.

Kinds:
  managed    a service LCM builds from source and runs (needs --repo, --build, --start or
             --publish-dir, --port)
  existing   a service already running under systemd or docker (--adapter, --unit or --container)
  external   a service LCM only watches (--check-url or --check-address)
  machine    this machine (--watch-unit, --journal), or with --remote another Linux
             machine: after creating it, the command to run there as root is printed
  router     a Xiaomi router reached through a host connection (--connection)

On a terminal, missing fields are asked for; without one they are errors.
`

// addFlags are the fields of a draft as command-line flags.
type addFlags struct {
	d        onboard.Draft
	backups  listFlag
	units    listFlag
	with     listFlag
	yes      bool
	dry      bool
	wait     bool
	waitFor  time.Duration
	portText string
	// serverURL is LCM's address in a remote machine's join command.
	serverURL string
}

func (a *app) add(ctx context.Context, args []string) error {
	fs, conn := a.clientFlags("add")
	var f addFlags
	d := &f.d
	fs.StringVar(&d.Repository, "repo", "", "managed: Git URL of the source")
	fs.StringVar(&d.Branch, "branch", "", "managed: branch to deploy (default main)")
	fs.StringVar(&d.Build, "build", "", "managed: command the deploy helper runs to build")
	fs.StringVar(&d.Artifact, "artifact", "", "managed: build output directory installed as a release (default .)")
	fs.StringVar(&d.Start, "start", "", "managed: release-relative file that starts the service")
	fs.StringVar(&d.PublishDir, "publish-dir", "", "managed: release directory of a service that only publishes static content (instead of --start)")
	fs.StringVar(&d.Runtime, "runtime", "", "managed: runtime named in the host configuration")
	fs.Var(&f.backups, "backup-path", "managed: directory below /var/lib/<name> to back up (repeatable)")
	fs.StringVar(&d.Adapter, "adapter", "", "existing: systemd or docker")
	fs.StringVar(&d.Unit, "unit", "", "existing: systemd unit, such as web.service")
	fs.StringVar(&d.Scope, "scope", "", "existing: systemd scope, system (default) or user")
	fs.StringVar(&d.Container, "container", "", "existing: docker container")
	fs.StringVar(&f.portText, "port", "", "port the service listens on")
	fs.StringVar(&d.CheckURL, "check-url", "", "HTTP URL to check (default http://127.0.0.1:<port>/ when a port is given)")
	fs.StringVar(&d.CheckAddress, "check-address", "", "external: host:port to check")
	fs.StringVar(&d.RoutePrefix, "route", "", "publish the service at this path of the host's site, such as /web/")
	fs.Var(&f.units, "watch-unit", "machine: systemd unit to watch (repeatable)")
	fs.BoolVar(&d.Journal, "journal", false, "machine: collect the journal of the watched units")
	fs.BoolVar(&d.Remote, "remote", false, "machine: another Linux machine that reports through an agent, not this one")
	fs.StringVar(&f.serverURL, "server-url", "", "remote machine: LCM's address in the join command, https://host[:port] (default: the server's setting)")
	fs.StringVar(&d.Connection, "connection", "", "router: name of the host connection (default the resource name)")
	fs.StringVar(&d.Address, "address", "", "router: address shown in the connections file snippet only; it is never stored")
	fs.Var(&f.with, "with", "optional item to open: security, power (machine) or reboot (router); repeatable")
	fs.BoolVar(&f.yes, "yes", false, "create without asking")
	fs.BoolVar(&f.dry, "dry-run", false, "show the plan and stop")
	fs.BoolVar(&f.wait, "wait", false, "after creating, wait until the host has granted every item")
	fs.DurationVar(&f.waitFor, "wait-timeout", 10*time.Minute, "how long --wait waits")
	fs.Usage = func() { _, _ = io.WriteString(a.stderr, addUsage); fs.PrintDefaults() }
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 2 {
		return usagef("add: expected [kind] [name], got %q", pos[2])
	}
	if len(pos) > 0 {
		d.Kind = onboard.Kind(pos[0])
	}
	if len(pos) > 1 {
		d.Name = pos[1]
	}
	if f.serverURL != "" && !d.Remote {
		return usagef("add: --server-url needs --remote")
	}
	if f.portText != "" {
		n, err := strconv.Atoi(f.portText)
		if err != nil || n <= 0 {
			return usagef("add: --port must be a number (got %q)", f.portText)
		}
		d.Port = n
	}
	d.BackupPaths, d.Units, d.Items = []string(f.backups), []string(f.units), []string(f.with)

	in := bufio.NewReader(a.stdin)
	if a.interactive() {
		if err := a.askDraft(in, d); err != nil {
			return err
		}
	} else if d.Kind == "" || d.Name == "" {
		return usagef("add: the kind and the name are required (lcm add <kind> <name>)")
	}

	cl, err := a.newClient(conn)
	if err != nil {
		return err
	}
	var plan onboard.Plan
	if err := cl.JSON(ctx, "POST", "/onboarding/plan", nil, d, &plan); err != nil {
		return apiError(err)
	}
	a.printPlan(plan)
	if !plan.Validation.Valid {
		return problemError{fmt.Sprintf("%d problems in the draft; nothing was created", len(plan.Validation.Issues))}
	}
	if f.dry {
		return nil
	}
	if err := a.confirmAdd(in, f.yes, d.Name); err != nil {
		return err
	}
	if _, err := cl.Do(ctx, client.Request{Method: "POST", Path: "/resources", Body: []byte(plan.Documents[0].YAML), ContentType: "application/yaml"}); err != nil {
		return apiError(err)
	}
	_, _ = fmt.Fprintf(a.stdout, "created resource/%s\n", d.Name)
	if d.Kind == onboard.KindMachine && d.Remote {
		return a.enrollRemote(ctx, cl, f)
	}
	if !hasWaiting(plan.Items) {
		return nil
	}
	if !f.wait {
		_, _ = fmt.Fprintln(a.stdout, "Waiting for the host: run the steps above; the resource page of the console shows each item as granted once the host has it (add --wait to wait here).")
		return nil
	}
	return a.waitGrants(ctx, cl, d.Name, f.waitFor)
}

// enrollRemote creates the join code of a remote machine just created and
// prints the command to run on it.
func (a *app) enrollRemote(ctx context.Context, cl *client.Client, f addFlags) error {
	body := map[string]any{"security": slices.Contains(f.d.Items, onboard.ItemSecurity)}
	if f.serverURL != "" {
		body["serverUrl"] = f.serverURL
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	resp, err := cl.Do(ctx, client.Request{Method: "POST", Path: client.Path("resources", f.d.Name, "enrollments"), Body: raw, ContentType: "application/json"})
	if err != nil {
		return fmt.Errorf("%w; create the join command later with: lcm resource enroll %s", apiError(err), f.d.Name)
	}
	if err := a.printEnrollment(resp.Body); err != nil {
		return err
	}
	if !f.wait {
		_, _ = fmt.Fprintf(a.stdout, "Check the agent with: lcm resource agent %s (add --wait to wait here).\n", f.d.Name)
		return nil
	}
	return a.waitGrants(ctx, cl, f.d.Name, f.waitFor)
}

func hasWaiting(items []onboard.Item) bool {
	return slices.ContainsFunc(items, func(it onboard.Item) bool { return it.State == onboard.StateWaiting })
}

// confirmAdd asks before the resource is created. A stdin that is not a
// terminal needs --yes, so that a script never creates what nobody read.
func (a *app) confirmAdd(in *bufio.Reader, yes bool, name string) error {
	if yes {
		return nil
	}
	if !a.interactive() {
		return usagef("add: stdin is not a terminal; review the plan above and add --yes to create the resource")
	}
	_, _ = fmt.Fprintf(a.stderr, "Create resource %s? [y/N] ", name)
	line, err := in.ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("read answer: %w", err)
	}
	if ans := strings.ToLower(strings.TrimSpace(line)); ans != "y" && ans != "yes" {
		return errors.New("cancelled; nothing was created")
	}
	return nil
}

var stateWords = map[onboard.State]string{
	onboard.StateNotRequired: "no host grant needed",
	onboard.StateGranted:     "granted",
	onboard.StateWaiting:     "waiting for the host",
	onboard.StateOff:         "off",
	onboard.StateUnused:      "granted, not used",
	onboard.StateManual:      "manual host setting",
	onboard.StateUnknown:     "unknown",
}

// stateWord describes an item's state; a remote machine's items wait for
// that machine, not for this host.
func stateWord(it onboard.Item) string {
	if it.Via == onboard.ViaJoin && it.State == onboard.StateWaiting {
		return "waiting for the machine"
	}
	return stateWords[it.State]
}

// printPlan writes what a plan found: the document, the problems, the items
// and what the host still has to do.
func (a *app) printPlan(p onboard.Plan) {
	w := a.stdout
	for _, d := range p.Documents {
		_, _ = fmt.Fprintf(w, "--- %s/%s\n%s\n", strings.ToLower(d.Kind), d.Name, strings.TrimRight(d.YAML, "\n"))
	}
	for _, is := range p.Validation.Issues {
		_, _ = fmt.Fprintf(w, "problem: %s\n", is.String())
	}
	if !p.Host.Readable && p.Host.Reason != nil {
		_, _ = fmt.Fprintf(w, "note: %s\n", p.Host.Reason.Message)
	}
	if len(p.Items) > 0 {
		_, _ = fmt.Fprintln(w, "\nManagement items:")
		for _, it := range p.Items {
			line := fmt.Sprintf("  %-12s %s", it.Key, stateWord(it))
			if it.Detail != nil {
				line += " (" + it.Detail.Message + ")"
			}
			_, _ = fmt.Fprintln(w, line)
		}
	}
	if c := p.Connection; c != nil && c.State != "ok" {
		_, _ = fmt.Fprintf(w, "\nThe connections file of this host needs changes (connection %s):\n%s", c.Name, indent(c.Snippet, "  "))
		if c.SecretCommand != "" {
			_, _ = fmt.Fprintf(w, "Store the router password (type it, press Enter, then Ctrl-D; it never goes through LCM):\n  %s\n", c.SecretCommand)
		}
		if c.RestartCommand != "" {
			_, _ = fmt.Fprintf(w, "Then restart LCM:\n  %s\n", c.RestartCommand)
		}
	}
	for _, c := range p.Commands {
		_, _ = fmt.Fprintf(w, "\nRun this as root on the host to grant what is missing (from a reviewed build of LCM):\n  %s\n", c.Line)
		if c.Existing && len(c.Changes) > 0 {
			_, _ = fmt.Fprintf(w, "It replaces the existing entry and adds: %s\n", strings.Join(c.Changes, ", "))
		}
	}
}

func indent(text, prefix string) string {
	var sb strings.Builder
	for _, l := range lines(text) {
		sb.WriteString(prefix + l + "\n")
	}
	return sb.String()
}

// waitGrants polls the grants of a created resource until none waits.
func (a *app) waitGrants(ctx context.Context, cl *client.Client, name string, limit time.Duration) error {
	interval := a.poll
	if interval == 0 {
		interval = 2 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	seen := map[string]onboard.State{}
	for {
		var g onboard.Assessment
		if err := cl.JSON(ctx, "GET", "/resources/"+name+"/grants", nil, nil, &g); err != nil {
			if ctx.Err() != nil {
				return problemError{"timed out waiting for the host to grant the items"}
			}
			return apiError(err)
		}
		for _, it := range g.Items {
			if seen[it.Key] != it.State {
				seen[it.Key] = it.State
				if it.State != onboard.StateNotRequired {
					_, _ = fmt.Fprintf(a.stdout, "%s: %s\n", it.Key, stateWord(it))
				}
			}
		}
		if !hasWaiting(g.Items) {
			_, _ = fmt.Fprintln(a.stdout, "every item is granted")
			return nil
		}
		select {
		case <-ctx.Done():
			return problemError{"timed out waiting for the host to grant the items"}
		case <-time.After(interval):
		}
	}
}

// askField is one question of the interactive flow.
type askField struct {
	label    string
	target   *string
	fallback string
	// only asks the field when it returns true.
	only func() bool
}

// askDraft asks for what the flags did not give.
func (a *app) askDraft(in *bufio.Reader, d *onboard.Draft) error {
	ask := func(label, def string) (string, error) {
		prompt := label
		if def != "" {
			prompt += " [" + def + "]"
		}
		_, _ = fmt.Fprint(a.stderr, prompt+": ")
		line, err := in.ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return "", fmt.Errorf("read answer: %w", err)
		}
		if v := strings.TrimSpace(line); v != "" {
			return v, nil
		}
		return def, nil
	}
	if d.Kind == "" {
		_, _ = fmt.Fprintln(a.stderr, "What do you want to add?")
		for i, k := range onboard.Kinds {
			_, _ = fmt.Fprintf(a.stderr, "  %d. %s\n", i+1, kindWords[k])
		}
		v, err := ask("Number or kind", "")
		if err != nil {
			return err
		}
		if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= len(onboard.Kinds) {
			d.Kind = onboard.Kinds[n-1]
		} else {
			d.Kind = onboard.Kind(v)
		}
	}
	if d.Name == "" {
		v, err := ask("Name", "")
		if err != nil {
			return err
		}
		d.Name = v
	}
	var fields []askField
	switch d.Kind {
	case onboard.KindManaged:
		fields = []askField{
			{label: "Repository URL", target: &d.Repository},
			{label: "Branch", target: &d.Branch, fallback: "main"},
			{label: "Build command", target: &d.Build},
			{label: "Release directory to install", target: &d.Artifact, fallback: "."},
			{label: "File that starts the service (empty for a static-only service)", target: &d.Start},
			{label: "Directory to publish", target: &d.PublishDir, only: func() bool { return d.Start == "" }},
			{label: "Runtime named in the host configuration (empty for none)", target: &d.Runtime},
			{label: "Public route path, such as /web/ (empty for none)", target: &d.RoutePrefix},
		}
	case onboard.KindExisting:
		fields = []askField{
			{label: "Runs under (systemd or docker)", target: &d.Adapter, fallback: "systemd"},
			{label: "systemd unit", target: &d.Unit, only: func() bool { return d.Adapter == "systemd" }},
			{label: "Docker container", target: &d.Container, only: func() bool { return d.Adapter == "docker" }},
			{label: "Health URL (empty for none)", target: &d.CheckURL},
			{label: "Public route path, such as /web/ (empty for none)", target: &d.RoutePrefix},
		}
	case onboard.KindExternal:
		fields = []askField{
			{label: "HTTP URL to check", target: &d.CheckURL, only: func() bool { return d.CheckAddress == "" }},
			{label: "Public route path, such as /web/ (empty for none)", target: &d.RoutePrefix},
		}
	case onboard.KindRouter:
		fields = []askField{{label: "Connection name", target: &d.Connection, fallback: d.Name}}
	}
	for _, f := range fields {
		if *f.target != "" || (f.only != nil && !f.only()) {
			continue
		}
		v, err := ask(f.label, f.fallback)
		if err != nil {
			return err
		}
		*f.target = v
	}
	if d.Port == 0 && (d.Kind == onboard.KindManaged && d.Start != "" || (d.Kind == onboard.KindExisting || d.Kind == onboard.KindExternal) && d.RoutePrefix != "") {
		v, err := ask("Port the service listens on", "")
		if err != nil {
			return err
		}
		if n, err := strconv.Atoi(v); err == nil {
			d.Port = n
		}
	}
	return nil
}

var kindWords = map[onboard.Kind]string{
	onboard.KindManaged:  "managed: a service LCM builds from source and runs",
	onboard.KindExisting: "existing: a service already running under systemd or docker",
	onboard.KindExternal: "external: a service LCM only watches",
	onboard.KindMachine:  "machine: this machine",
	onboard.KindRouter:   "router: a Xiaomi router",
}
