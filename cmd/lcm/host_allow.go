package main

import (
	"context"
	"flag"
	"fmt"
	"strconv"
	"strings"

	"github.com/ACaccel/lcm/internal/hostsetup"
)

// listFlag collects a repeated flag.
type listFlag []string

func (l *listFlag) String() string { return strings.Join(*l, ",") }

func (l *listFlag) Set(v string) error {
	*l = append(*l, v)
	return nil
}

// nameValues parses the values of a repeatable NAME=VALUE flag into a map;
// it returns nil when the flag was not given.
func nameValues(cmd, flagName string, values []string) (map[string]string, error) {
	var out map[string]string
	for _, v := range values {
		name, value, ok := strings.Cut(v, "=")
		if !ok || name == "" || value == "" {
			return nil, usagef("%s: --%s must be NAME=PATH (got %q)", cmd, flagName, v)
		}
		if out == nil {
			out = map[string]string{}
		}
		if _, dup := out[name]; dup {
			return nil, usagef("%s: --%s %q is given twice", cmd, flagName, name)
		}
		out[name] = value
	}
	return out, nil
}

// allowRequest is what the arguments of "host allow" ask for.
type allowRequest struct {
	name   string
	grant  hostsetup.ServiceGrant
	check  bool
	config string
}

// parseAllow reads the arguments of "host allow" into the grant they
// describe; the generated commands of the onboarding flow are tested
// against it.
func parseAllow(fs *flag.FlagSet, args []string) (allowRequest, error) {
	port := fs.Int("port", 0, "port the service listens on, on 127.0.0.1 (1024-65535); optional with --external --static, and with --publish for a service that only publishes static content")
	route := fs.String("route", "", "publish the service through the ingress component at this path prefix (\"/\" or ending with \"/\")")
	static := fs.String("static", "", "root-owned directory the route serves (needs --route)")
	external := fs.Bool("external", false, "LCM does not own the service's process or accounts; only its route is published (needs --route)")
	publish := fs.Bool("publish", false, "the route serves the managed service's publish directory /opt/<service>/www, where the deploy helper publishes its static content (needs --route; the only --static a managed service may have)")
	var runtimes, inputs, instances, instanceGroups, groups, after, wants listFlag
	fs.Var(&runtimes, "runtime", "runtime of the host configuration the service may use (repeatable)")
	fs.Var(&inputs, "input", "read-only build input as NAME=PATH (repeatable)")
	fs.Var(&instances, "instance", "instance the service runs as <service>@NAME.service, as NAME or NAME:PORT (repeatable; replaces --port)")
	fs.Var(&instanceGroups, "instance-group", "supplementary group of one instance's unit as NAME=GROUP (repeatable; the instance must be given with --instance)")
	fs.Var(&groups, "group", "supplementary group of every unit of the service: a dedicated system group (repeatable)")
	fs.Var(&after, "after", "system unit the service's units start after, such as db.service (repeatable)")
	fs.Var(&wants, "wants", "system unit the service's units pull in, such as db.service (repeatable)")
	check := fs.Bool("check", false, "report what would change without changing anything (exit status 3 when something would)")
	path := fs.String("config", hostsetup.ConfigPath, "host configuration file")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return allowRequest{}, err
	}
	if len(pos) != 1 {
		return allowRequest{}, usagef("host allow: expected one service name")
	}
	switch {
	case *static != "" && *route == "":
		return allowRequest{}, usagef("host allow: --static needs --route")
	case *external && *route == "":
		return allowRequest{}, usagef("host allow: --external needs --route")
	case *publish && (*route == "" || *external):
		return allowRequest{}, usagef("host allow: --publish needs --route and is only for a managed service, not with --external")
	case *publish && *static != "" && *static != hostsetup.ServicePublishDir(pos[0]):
		return allowRequest{}, usagef("host allow: --publish serves %s; leave out --static", hostsetup.ServicePublishDir(pos[0]))
	case len(instances) > 0 && *port != 0:
		return allowRequest{}, usagef("host allow: --port and --instance exclude each other: each instance has its own port")
	case len(instances) > 0 && *external:
		return allowRequest{}, usagef("host allow: --instance is not for an --external service")
	case len(instanceGroups) > 0 && len(instances) == 0:
		return allowRequest{}, usagef("host allow: --instance-group needs --instance")
	case *port == 0 && len(instances) == 0 && !*publish && (!*external || *static == ""):
		return allowRequest{}, usagef("host allow: --port or --instance is required (unless --external with --static, or --publish for a service that only publishes static content)")
	}
	grant := hostsetup.ServiceGrant{Port: *port, Runtimes: runtimes, External: *external, Groups: groups, After: after, Wants: wants}
	for _, in := range instances {
		name, p, hasPort := strings.Cut(in, ":")
		ig := hostsetup.InstanceGrant{}
		if hasPort {
			n, err := strconv.Atoi(p)
			if err != nil || n <= 0 {
				return allowRequest{}, usagef("host allow: --instance must be NAME or NAME:PORT (got %q)", in)
			}
			ig.Port = n
		}
		if grant.Instances == nil {
			grant.Instances = map[string]hostsetup.InstanceGrant{}
		}
		if _, dup := grant.Instances[name]; dup || name == "" {
			return allowRequest{}, usagef("host allow: instance %q is empty or given twice", name)
		}
		grant.Instances[name] = ig
	}
	for _, ig := range instanceGroups {
		name, group, ok := strings.Cut(ig, "=")
		in, listed := grant.Instances[name]
		switch {
		case !ok || group == "":
			return allowRequest{}, usagef("host allow: --instance-group must be NAME=GROUP (got %q)", ig)
		case !listed:
			return allowRequest{}, usagef("host allow: --instance-group names %q, which is not given with --instance", name)
		}
		in.Groups = append(in.Groups, group)
		grant.Instances[name] = in
	}
	if *route != "" {
		grant.Route = &hostsetup.RouteGrant{Prefix: *route, Static: *static}
		if *publish {
			grant.Route.Static = hostsetup.ServicePublishDir(pos[0])
		}
	}
	inputMap, err := nameValues("host allow", "input", inputs)
	if err != nil {
		return allowRequest{}, err
	}
	grant.Inputs = inputMap
	return allowRequest{name: pos[0], grant: grant, check: *check, config: *path}, nil
}

func (a *app) hostAllow(ctx context.Context, fs *flag.FlagSet, args []string) error {
	req, err := parseAllow(fs, args)
	if err != nil {
		return err
	}
	h, err := a.hostEnv()
	if err != nil {
		return err
	}
	res, err := hostsetup.Allow(ctx, h, hostsetup.AllowOptions{ConfigPath: req.config, Name: req.name, Grant: req.grant, Check: req.check, Out: a.stdout})
	if err != nil {
		return err
	}
	switch {
	case req.check && res.Changes+res.Manual > 0:
		return problemError{fmt.Sprintf("%d changes pending and %d differences that need manual action", res.Changes, res.Manual)}
	case res.Manual > 0:
		return fmt.Errorf("%d differences need manual action; see the lines above", res.Manual)
	}
	return nil
}

// hostJournal adds a system unit to components.journal, or takes it out.
func (a *app) hostJournal(ctx context.Context, fs *flag.FlagSet, args []string) error {
	remove := fs.Bool("remove", false, "take the unit out of components.journal")
	check := fs.Bool("check", false, "report what would change without changing anything")
	path := fs.String("config", hostsetup.ConfigPath, "host configuration file")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return usagef("host journal: expected one unit name such as app.service")
	}
	h, err := a.hostEnv()
	if err != nil {
		return err
	}
	res, err := hostsetup.Journal(ctx, h, hostsetup.JournalOptions{ConfigPath: *path, Unit: pos[0], Remove: *remove, Check: *check, Out: a.stdout})
	if err != nil {
		return err
	}
	if *check && res.Changes > 0 {
		return problemError{fmt.Sprintf("%d changes pending", res.Changes)}
	}
	return nil
}
