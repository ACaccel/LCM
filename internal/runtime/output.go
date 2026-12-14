package runtime

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/deployhelper"
	"github.com/ACaccel/lcm/internal/execx"
	"github.com/ACaccel/lcm/internal/model"
)

// OutputRequest asks for the most recent output of one service.
type OutputRequest struct {
	// Name is the resource name, the service name of a managed service.
	Name string
	// Runtime is the validated runtime configuration of the service. Unit and
	// container names reach the command line only through it.
	Runtime model.Runtime
	// Instance selects one instance of a managed service with instances; empty
	// reads the service (every instance together).
	Instance string
	// Lines is how many of the last lines to read, 1 to
	// deployhelper.MaxOutputLines.
	Lines int
}

// Output is the text a service printed lately, oldest line first. It is the
// service's own, unfiltered: callers never log or store it.
type Output struct {
	// Source is deployhelper.SourceJournal, SourceDocker or SourceCompose.
	Source string
	// Lines carry the timestamp the source prints before the text.
	Lines []string
	// Truncated reports that lines were cut or left out to stay within the
	// bounds, besides the line count asked for.
	Truncated bool
}

// OutputReader is implemented by the adapters whose service writes output
// LCM can read. Only reading is bounded in time and size; there is no
// following and no search.
type OutputReader interface {
	Output(ctx context.Context, req OutputRequest) (Output, error)
}

// CanReadOutput reports whether the runtime configuration has output to
// read: journal units, containers and managed services that run a process.
// Command and external services have none.
func CanReadOutput(r model.Runtime) bool {
	switch r.Type {
	case model.RuntimeSystemd, model.RuntimeDocker, model.RuntimeCompose:
		return true
	case model.RuntimeManaged:
		return r.RunsProcess()
	}
	return false
}

// ErrOutputLines is matched by the error of a request for a number of lines
// outside 1 to deployhelper.MaxOutputLines.
var ErrOutputLines = fmt.Errorf("runtime: lines must be between 1 and %d", deployhelper.MaxOutputLines)

// Output reads the recent output of a service through its adapter.
func (r *Registry) Output(ctx context.Context, req OutputRequest) (Output, error) {
	return ReadOutput(ctx, r, req)
}

// Resolver finds the adapter of a runtime; *Registry implements it.
type Resolver interface {
	For(r model.Runtime) (Adapter, error)
}

// ReadOutput reads the recent output of a service through the adapter res
// finds for its runtime.
func ReadOutput(ctx context.Context, res Resolver, req OutputRequest) (Output, error) {
	if req.Lines < 1 || req.Lines > deployhelper.MaxOutputLines {
		return Output{}, ErrOutputLines
	}
	if !CanReadOutput(req.Runtime) {
		return Output{}, noOutput(req.Runtime)
	}
	a, err := res.For(req.Runtime)
	if err != nil {
		return Output{}, err
	}
	reader, ok := a.(OutputReader)
	if !ok {
		return Output{}, noOutput(req.Runtime)
	}
	return reader.Output(ctx, req)
}

func noOutput(r model.Runtime) error {
	switch r.Type {
	case model.RuntimeManaged:
		return fmt.Errorf("%w: output of a service without a process (%s)", ErrUnsupported, staticOnly)
	case model.RuntimeExternal:
		return fmt.Errorf("%w: output of an external service (LCM does not control its process)", ErrUnsupported)
	case model.RuntimeCommand:
		return fmt.Errorf("%w: output of a service controlled by commands (LCM does not know where it writes)", ErrUnsupported)
	}
	return fmt.Errorf("%w: output on a %s runtime", ErrUnsupported, r.Type)
}

// outputTimeout bounds one read of output.
const outputTimeout = 30 * time.Second

// bound makes the output of a command into Output: the last req.Lines
// lines within the protocol's size bounds.
func bound(source, text string, cut bool, lines int) Output {
	lim := deployhelper.OutputLimits
	lim.Lines = lines
	got, truncated := execx.Lines(text, cut, lim)
	if len(got) == 1 && got[0] == journalNoEntries {
		got = []string{}
	}
	return Output{Source: source, Lines: got, Truncated: truncated}
}

// journalNoEntries is what journalctl prints for a unit without entries.
const journalNoEntries = "-- No entries --"

// Output reads the journal of the unit: in user scope as the lcm account
// itself, in system scope through the deploy helper, which reads only units
// the host configuration lists in components.journal.
func (s *systemd) Output(ctx context.Context, req OutputRequest) (Output, error) {
	rt := req.Runtime
	if req.Instance != "" {
		return Output{}, fmt.Errorf("%w: an instance of a service without instances", ErrUnsupported)
	}
	if rt.EffectiveScope() == model.ScopeSystem {
		return helperOutput(ctx, s.opts.Deploy, deployhelper.Request{Unit: rt.Unit}, req.Lines)
	}
	argv := []string{s.opts.Journalctl, "--user", "-u", rt.Unit, "-n", strconv.Itoa(req.Lines), "-o", "short-iso", "--no-pager"}
	res, err := run(ctx, s.run, execx.Cmd{Argv: argv, Timeout: outputTimeout, MaxOutput: 2 * deployhelper.MaxOutputBytes})
	if err != nil {
		return Output{}, outputFailure(err)
	}
	return bound(deployhelper.SourceJournal, res.Output, res.Truncated, req.Lines), nil
}

// Output reads the container's logs.
func (d *docker) Output(ctx context.Context, req OutputRequest) (Output, error) {
	if req.Instance != "" {
		return Output{}, fmt.Errorf("%w: an instance of a container", ErrUnsupported)
	}
	argv := []string{d.opts.Docker, "logs", "--tail", strconv.Itoa(req.Lines), "--timestamps", req.Runtime.Container}
	res, err := run(ctx, d.run, execx.Cmd{Argv: argv, Timeout: outputTimeout, MaxOutput: 2 * deployhelper.MaxOutputBytes})
	if err != nil {
		if strings.Contains(res.Output, "No such") {
			return Output{}, fmt.Errorf("%w: container %s", ErrNotFound, req.Runtime.Container)
		}
		return Output{}, outputFailure(err)
	}
	return bound(deployhelper.SourceDocker, res.Output, res.Truncated, req.Lines), nil
}

// Output reads the logs of the project's containers together.
func (c *compose) Output(ctx context.Context, req OutputRequest) (Output, error) {
	if req.Instance != "" {
		return Output{}, fmt.Errorf("%w: an instance of a compose project", ErrUnsupported)
	}
	argv := c.argv(req.Runtime, "logs", "--no-color", "--tail", strconv.Itoa(req.Lines), "--timestamps")
	res, err := run(ctx, c.run, execx.Cmd{Argv: argv, Timeout: outputTimeout, MaxOutput: 2 * deployhelper.MaxOutputBytes})
	if err != nil {
		return Output{}, outputFailure(err)
	}
	return bound(deployhelper.SourceCompose, res.Output, res.Truncated, req.Lines), nil
}

// Output reads the journal of the service's units through the deploy
// helper.
func (m *managed) Output(ctx context.Context, req OutputRequest) (Output, error) {
	if !req.Runtime.RunsProcess() {
		return Output{}, noOutput(req.Runtime)
	}
	if req.Instance != "" && !containsString(req.Runtime.Instances, req.Instance) {
		return Output{}, fmt.Errorf("%w: %s has no instance %q", ErrUnsupported, req.Name, req.Instance)
	}
	return helperOutput(ctx, m.helper, deployhelper.Request{Service: req.Runtime.Service, Instance: req.Instance}, req.Lines)
}

func containsString(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// helperOutput asks the deploy helper for the lines. req names the service
// or the unit; the operation, ID and number of lines are set here. The
// helper bounds the text, and it is bounded again here so that a helper of
// another build cannot hand more on.
func helperOutput(ctx context.Context, h DeployHelper, req deployhelper.Request, lines int) (Output, error) {
	req.Op, req.OperationID, req.Lines = deployhelper.OpOutput, NewOperationID(), lines
	resp, err := CallHelper(ctx, h, req)
	if err != nil {
		return Output{}, err
	}
	if resp.Output == nil {
		return Output{}, errors.New("runtime: the deploy helper's reply has no output")
	}
	lim := deployhelper.OutputLimits
	lim.Lines = lines
	got, truncated := execx.Lines(strings.Join(resp.Output.Lines, "\n"), false, lim)
	return Output{Source: resp.Output.Source, Lines: got, Truncated: truncated || resp.Output.Truncated}, nil
}

// outputFailure keeps what a failed read printed out of the error: it may
// be the service's text.
func outputFailure(err error) error {
	switch {
	case errors.Is(err, execx.ErrTimeout):
		return fmt.Errorf("reading the output timed out: %w", execx.ErrTimeout)
	case execx.ExitCode(err) > 0:
		return fmt.Errorf("reading the output failed with exit status %d", execx.ExitCode(err))
	}
	return fmt.Errorf("reading the output failed: %w", err)
}
