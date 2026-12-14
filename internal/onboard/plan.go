package onboard

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/ACaccel/lcm/internal/hostsetup"
	"github.com/ACaccel/lcm/internal/model"
)

// Document is one document a plan would create.
type Document struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	YAML string `json:"yaml"`
}

// Validation is the outcome of the checks a save would run.
type Validation struct {
	Valid    bool         `json:"valid"`
	Issues   model.Issues `json:"issues"`
	Warnings model.Issues `json:"warnings"`
}

// Plan is the answer to a draft: the documents, whether they would be
// accepted, and what the host still has to grant.
type Plan struct {
	Documents  []Document `json:"documents"`
	Validation Validation `json:"validation"`
	Assessment
}

// Planner turns drafts into plans. It writes nothing.
type Planner struct {
	Host Host
	// Validate runs the checks a saved resource gets besides its
	// structure: check types, connections and the like.
	Validate func(*model.Resource) model.Issues
	// InUse reports whether an active resource already has the name.
	InUse func(ctx context.Context, name string) (bool, error)
}

// Plan builds the documents of a draft and compares what they ask for with
// the host. A draft that cannot be built still gets a plan: its validation
// lists what to fix.
func (p *Planner) Plan(ctx context.Context, d Draft) (Plan, error) {
	out := Plan{Documents: []Document{}, Validation: Validation{Issues: model.Issues{}, Warnings: model.Issues{}}}
	b, issues := build(d)
	out.Validation.Issues = append(out.Validation.Issues, issues...)
	wanted := map[string]bool{}
	for _, it := range d.Items {
		wanted[it] = true
	}
	if len(issues) > 0 {
		// Without a document there is nothing to compare; the first
		// answer still tells whether the host can be read.
		out.Assessment = Assessment{Items: []Item{}, Commands: []Command{}}
		_, err := p.Host.Config()
		out.Host = HostInfo{Readable: err == nil}
		return out, nil
	}
	text, err := model.EncodeYAML(b.doc)
	if err != nil {
		return out, fmt.Errorf("onboard: render document: %w", err)
	}
	decoded, derr := model.DecodeResource(text)
	if derr == nil {
		// The stored document has its defaults filled in; show that one,
		// so that the preview is what the resource will hold.
		if canonical, err := model.EncodeYAML(decoded); err == nil {
			text = canonical
		}
	}
	out.Documents = append(out.Documents, Document{Kind: string(model.KindResource), Name: d.Name, YAML: string(text)})
	if derr != nil {
		var is model.Issues
		if !errors.As(derr, &is) {
			return out, derr
		}
		out.Validation.Issues = append(out.Validation.Issues, is...)
	} else if p.Validate != nil {
		out.Validation.Issues = append(out.Validation.Issues, p.Validate(decoded)...)
	}
	if p.InUse != nil {
		used, err := p.InUse(ctx, d.Name)
		if err != nil {
			return out, err
		}
		if used {
			out.Validation.Issues = append(out.Validation.Issues, issue("metadata.name", "a resource named %q already exists", d.Name))
		}
	}
	out.Assessment = assess(b.doc, b.request, wanted, p.Host, Agent{})
	if c := out.Connection; c != nil && d.Kind == KindRouter {
		if u, _ := routerURL(d.Address); u != "" {
			c.Snippet = strings.Replace(c.Snippet, routerURLPlaceholder, u, 1)
		}
	}
	if c := out.Connection; c != nil && c.State != "ok" && c.State != "actionNotAllowed" {
		// Saving a router is refused until its connection allows it.
		msg := fmt.Sprintf("connection %q is not configured on this host", c.Name)
		if c.State == "resourceNotAllowed" {
			msg = fmt.Sprintf("connection %q does not allow resource %q", c.Name, d.Name)
		}
		out.Validation.Issues = append(out.Validation.Issues, issue("spec.connection", "%s", msg))
	}
	out.Validation.Issues = append(out.Validation.Issues, p.grantIssues(d, b)...)
	out.Validation.Valid = len(out.Validation.Issues) == 0
	return out, nil
}

// grantIssues checks the entry the command would write against the host
// configuration, so that a port taken by another service or a runtime the
// host does not know shows in the preview, not as an error of the command.
func (p *Planner) grantIssues(d Draft, b built) model.Issues {
	if b.request.empty() {
		return nil
	}
	cfg, err := p.Host.Config()
	if err != nil {
		return nil
	}
	have, existed := cfg.Services[d.Name]
	merged, _ := hostsetup.MergeGrant(have, existed, b.request.grant())
	next := cfg
	next.Services = make(map[string]hostsetup.ServiceGrant, len(cfg.Services)+1)
	for k, v := range cfg.Services {
		next.Services[k] = v
	}
	next.Services[d.Name] = merged
	err = next.Validate()
	if err == nil {
		return nil
	}
	var is model.Issues
	for _, line := range strings.Split(err.Error(), "\n") {
		if strings.TrimSpace(line) != "" {
			is = append(is, model.Issue{Path: "host.services." + d.Name, Message: strings.TrimSpace(line)})
		}
	}
	return is
}
