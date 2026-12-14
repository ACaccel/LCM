package hostsetup

import (
	"fmt"
	"maps"
	"slices"
	"strings"
)

// AllowCommandPrefix starts every command AllowCommand renders: root runs a
// reviewed build, never the self-deployed binary (CheckExecutable).
const AllowCommandPrefix = "sudo bin/lcm host allow"

// AllowArgs renders the arguments of "lcm host allow" that set the entry
// services.<name> to g. They are what the command's flag set parses back
// into g, in a stable order, so that a command shown to an operator is
// exactly the grant it describes.
func AllowArgs(name string, g ServiceGrant) []string {
	args := []string{name}
	flag := func(f, v string) { args = append(args, f, v) }
	if g.Port != 0 {
		flag("--port", fmt.Sprint(g.Port))
	}
	for _, r := range g.Runtimes {
		flag("--runtime", r)
	}
	for _, k := range sortedKeys(g.Inputs) {
		flag("--input", k+"="+g.Inputs[k])
	}
	for _, k := range sortedKeys(g.Instances) {
		in := g.Instances[k]
		v := k
		if in.Port != 0 {
			v = fmt.Sprintf("%s:%d", k, in.Port)
		}
		flag("--instance", v)
	}
	for _, k := range sortedKeys(g.Instances) {
		for _, grp := range g.Instances[k].Groups {
			flag("--instance-group", k+"="+grp)
		}
	}
	for _, grp := range g.Groups {
		flag("--group", grp)
	}
	for _, u := range g.After {
		flag("--after", u)
	}
	for _, u := range g.Wants {
		flag("--wants", u)
	}
	if g.External {
		args = append(args, "--external")
	}
	if g.Route != nil {
		flag("--route", g.Route.Prefix)
		switch {
		case g.Route.Static == "":
		case !g.External && g.Route.Static == ServicePublishDir(name):
			args = append(args, "--publish")
		default:
			flag("--static", g.Route.Static)
		}
	}
	return args
}

// AllowCommand is the shell line an administrator runs as root to set the
// grant of service name to g.
func AllowCommand(name string, g ServiceGrant) string {
	return AllowCommandPrefix + " " + ShellJoin(AllowArgs(name, g))
}

// ShellJoin quotes each word for a POSIX shell and joins them with spaces.
func ShellJoin(words []string) string {
	q := make([]string, len(words))
	for i, w := range words {
		q[i] = ShellQuote(w)
	}
	return strings.Join(q, " ")
}

// ShellQuote returns w as one POSIX shell word: unchanged when it holds only
// characters a shell never interprets, else in single quotes.
func ShellQuote(w string) string {
	if w != "" && !strings.ContainsFunc(w, func(r rune) bool { return !safeShellRune(r) }) {
		return w
	}
	return "'" + strings.ReplaceAll(w, "'", `'\''`) + "'"
}

func safeShellRune(r rune) bool {
	switch {
	case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		return true
	}
	return strings.ContainsRune("-_./:=@%+,", r)
}

func sortedKeys[V any](m map[string]V) []string { return slices.Sorted(maps.Keys(m)) }

// MergeGrant returns want added to have, the entry a widening "host allow"
// must set because the command replaces the whole entry: the port, route and
// external flag come from want when it sets them, lists and maps are
// unions, and everything else of have stays. changes names what differs
// from an existing entry; it is empty when have already holds everything.
func MergeGrant(have ServiceGrant, existed bool, want ServiceGrant) (merged ServiceGrant, changes []string) {
	merged = have
	merged.Runtimes = slices.Clone(have.Runtimes)
	merged.Inputs = maps.Clone(have.Inputs)
	if want.Port != 0 && want.Port != have.Port {
		merged.Port = want.Port
		changes = append(changes, fmt.Sprintf("port %d", want.Port))
	}
	for _, r := range want.Runtimes {
		if !slices.Contains(merged.Runtimes, r) {
			merged.Runtimes = append(merged.Runtimes, r)
			changes = append(changes, "runtime "+r)
		}
	}
	for k, v := range want.Inputs {
		if merged.Inputs[k] != v {
			if merged.Inputs == nil {
				merged.Inputs = map[string]string{}
			}
			merged.Inputs[k] = v
			changes = append(changes, "input "+k)
		}
	}
	if want.External != have.External && (want.External || !existed) {
		merged.External = want.External
		if want.External {
			changes = append(changes, "external")
		}
	}
	if want.Route != nil && (have.Route == nil || *have.Route != *want.Route) {
		r := *want.Route
		merged.Route = &r
		changes = append(changes, "route "+r.Prefix)
	}
	slices.Sort(changes)
	return merged, changes
}
