package deployhelper

import (
	"context"
	"slices"
	"strconv"
	"time"

	"github.com/ACaccel/lcm/internal/execx"
	"github.com/ACaccel/lcm/internal/hostsetup"
)

// journalctl is the program output reads the journal with.
const journalctl = "/usr/bin/journalctl"

// journalTimeout bounds one journalctl run.
const journalTimeout = 30 * time.Second

// noEntries is what journalctl prints for a unit without entries.
const noEntries = "-- No entries --"

// output answers an output request: the last lines of the journal of a
// service's units, or of a unit that components.journal lists. It reads
// only, writes no record and puts none of the text into the helper's own
// logs.
func (h *Helper) output(ctx context.Context, req Request) Response {
	resp := reply(req)
	var units []string
	if req.Unit != "" {
		cfg, err := h.Config()
		if err != nil {
			return refuse(resp, CodeRefused, "the host configuration cannot be used: %v", err)
		}
		if !slices.Contains(cfg.Components.Journal, req.Unit) {
			return refuse(resp, CodeRefused, "%s is not in components.journal of %s; an administrator adds it with %s",
				req.Unit, hostsetup.ConfigPath, hostsetup.JournalCommand(req.Unit, false))
		}
		units = []string{req.Unit}
	} else {
		_, g, refused := h.grant(req)
		if refused != nil {
			return *refused
		}
		var r *Response
		if units, r = h.outputUnits(resp, req, g); r != nil {
			return *r
		}
	}
	argv := []string{journalctl}
	for _, u := range units {
		argv = append(argv, "-u", u)
	}
	argv = append(argv, "-n", strconv.Itoa(req.Lines), "-o", "short-iso", "--no-pager")
	res, err := h.Runner.Run(ctx, execx.Cmd{Argv: argv, Dir: "/", Env: commandEnv, Timeout: journalTimeout, MaxOutput: 2 * MaxOutputBytes})
	if err != nil {
		// What journalctl printed on failure is its own message, not the
		// unit's text, but it is not repeated here: the exit status says
		// enough to look at the host.
		return refuse(resp, CodeFailed, "%s", commandFailure("journalctl", "", err))
	}
	lines, truncated := execx.Lines(res.Output, res.Truncated, OutputLimits)
	if n := len(lines); n == 1 && lines[0] == noEntries {
		lines = []string{}
	}
	resp.Output = &OutputResult{Source: SourceJournal, Lines: lines, Truncated: truncated}
	return resp
}

// outputUnits names the units of a granted service that output reads: its
// unit, or the unit of the named instance, or the units of every granted
// instance. A unit the helper did not write is refused like for status.
func (h *Helper) outputUnits(resp Response, req Request, g hostsetup.ServiceGrant) ([]string, *Response) {
	svc := req.Service
	if !g.MultiInstance() {
		if req.Instance != "" {
			r := refuse(resp, CodeRefused, "services.%s has no instances in %s", svc, hostsetup.ConfigPath)
			return nil, &r
		}
		return []string{unitName(svc)}, h.ownUnit(resp, svc)
	}
	units, e := h.instanceConflict(svc, g)
	if e != nil {
		r := respond(resp, e)
		return nil, &r
	}
	if _, ok := g.Instances[req.Instance]; req.Instance != "" && !ok {
		r := refuse(resp, CodeRefused, "the instance %s is not granted to %s in %s", req.Instance, svc, hostsetup.ConfigPath)
		return nil, &r
	}
	var out []string
	for _, in := range units.instances {
		if _, granted := g.Instances[in]; !granted || (req.Instance != "" && in != req.Instance) {
			continue
		}
		out = append(out, hostsetup.InstanceUnitName(svc, in))
	}
	switch {
	case len(out) == 0 && req.Instance != "":
		r := refuse(resp, CodeNotFound, "the instance %s of %s has no unit yet; deploy the service first", req.Instance, svc)
		return nil, &r
	case len(out) == 0:
		r := refuse(resp, CodeNotFound, "%s has no instance unit yet; deploy the service first", svc)
		return nil, &r
	}
	slices.Sort(out)
	return out, nil
}
