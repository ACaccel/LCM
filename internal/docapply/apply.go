package docapply

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/resource"
)

// Action is what happened (or, in a dry run, would happen) to a document.
type Action string

// Actions.
const (
	ActionCreate    Action = "create"
	ActionUpdate    Action = "update"
	ActionUnchanged Action = "unchanged"
	ActionFailed    Action = "failed"
)

// Options tune Apply.
type Options struct {
	// DryRun validates and diffs without writing anything.
	DryRun bool
}

// Result is the outcome for one document.
type Result struct {
	// Index is the position of the document in the input of Apply, so that
	// callers can map a result back to the file it came from.
	Index  int
	Kind   model.Kind
	Name   string
	Path   string
	Action Action
	// Version is the resource version after the apply; zero when nothing
	// was written or known.
	Version int
	// Diff is a unified diff of the canonical YAML, current to new.
	Diff string
	// Reason explains failed results and notable successes.
	Reason string
	// Issues are the validation problems of a failed document.
	Issues model.Issues
	// Warnings are non-fatal findings, such as unreachable policy nodes.
	Warnings model.Issues
}

// Ref returns the resource the result is about.
func (r Result) Ref() Ref { return Ref{r.Kind, r.Name} }

// item is a document after decoding.
type item struct {
	doc   Document
	index int
	Ref
	parsed model.Document
	// canon is the canonical JSON of the decoded document.
	canon string
	err   error
}

func parseItem(d Document) *item {
	it := &item{doc: d}
	parsed, err := model.Decode(d.Data)
	if err != nil {
		it.Kind, it.Name = Head(d.Data)
		it.err = err
		return it
	}
	b, err := model.Encode(parsed)
	if err != nil {
		it.Kind, it.Name = parsed.DocKind(), parsed.DocName()
		it.err = err
		return it
	}
	it.parsed, it.canon = parsed, string(b)
	it.Kind, it.Name = parsed.DocKind(), parsed.DocName()
	return it
}

func issuesOf(err error) model.Issues {
	var is model.Issues
	if errors.As(err, &is) {
		return is
	}
	return model.Issues{{Message: err.Error()}}
}

func actorOf(ctx context.Context) (auth.Actor, bool) { return auth.ActorFrom(ctx) }

// overlayModules resolves modules from a pending set before the store, so
// that a dry run can compile a policy against modules the same batch
// creates.
type overlayModules struct {
	pending map[string]*model.Module
	next    engine.ModuleResolver
}

func (o overlayModules) ResolveModule(ctx context.Context, name string) (*model.Module, error) {
	if m, ok := o.pending[name]; ok {
		return m, nil
	}
	return o.next.ResolveModule(ctx, name)
}

// validate runs the checks that need the running system on top of the
// structural ones Decode already did.
func (s *Applier) validate(ctx context.Context, it *item, overlay engine.ModuleResolver) (issues, warnings model.Issues) {
	switch d := it.parsed.(type) {
	case *model.Resource:
		if s.checks != nil {
			issues = append(issues, s.checks.ValidateChecks(d.Spec.Checks, "spec.checks")...)
		}
		issues = append(issues, s.res.ValidateHost(d)...)
	case *model.Policy:
		var res engine.ModuleResolver = s.mods
		if overlay != nil {
			res = overlay
		}
		w, err := s.eng.ValidateWith(ctx, it.doc.Data, res)
		if err != nil {
			return issuesOf(err), nil
		}
		warnings = w
	}
	return issues, warnings
}

// write stores a document through its component, which audits the change
// under the actor in ctx. expected is the current version, 0 to create.
func (s *Applier) write(ctx context.Context, it *item, expected int) (int, error) {
	ctx, release, err := s.gate.Acquire(ctx)
	if err != nil {
		return 0, err
	}
	defer release()
	switch it.Kind {
	case model.KindResource:
		res, err := s.res.Put(ctx, it.doc.Data, expected)
		return res.Version, err
	case model.KindModule:
		res, err := s.mods.Put(ctx, it.doc.Data, expected)
		return res.Version, err
	case model.KindPolicy:
		return s.eng.Deploy(ctx, it.doc.Data, expected)
	}
	return 0, fmt.Errorf("docapply: unsupported kind %q", it.Kind)
}

// diff renders the change from one canonical document to another; either
// may be empty.
func diff(ref Ref, from, to string) (string, error) {
	render := func(canon string) (string, error) {
		if canon == "" {
			return "", nil
		}
		b, err := canonicalYAML([]byte(canon))
		return string(b), err
	}
	a, err := render(from)
	if err != nil {
		return "", err
	}
	b, err := render(to)
	if err != nil {
		return "", err
	}
	return unifiedDiff(ref.String(), ref.String(), a, b), nil
}

// batch is the state shared by the documents of one apply.
type batch struct {
	o Options
	// moduleChanged is set once a module was created or updated, so that
	// policies that did not change themselves are recompiled against it.
	moduleChanged bool
	overlay       engine.ModuleResolver
}

// Apply validates and applies documents: modules first, then resources,
// then policies. It is not transactional; every document gets its own
// result, and a failure does not stop the others. The error is only for
// problems with the call itself, such as a missing actor.
func (s *Applier) Apply(ctx context.Context, docs []Document, opts Options) ([]Result, error) {
	if _, ok := actorOf(ctx); !ok {
		return nil, audit.ErrNoActor
	}
	if !opts.DryRun {
		var release func()
		var err error
		ctx, release, err = s.gate.Acquire(ctx)
		if err != nil {
			return nil, err
		}
		defer release()
	}
	s.applyMu.Lock()
	defer s.applyMu.Unlock()

	items := make([]*item, len(docs))
	for i, d := range docs {
		items[i] = parseItem(d)
		items[i].index = i
	}
	rank := func(it *item) int {
		if it.err != nil {
			return 0
		}
		return kindRank(it.Kind)
	}
	sort.SliceStable(items, func(i, j int) bool { return rank(items[i]) < rank(items[j]) })

	b := &batch{o: opts}
	if opts.DryRun {
		pending := map[string]*model.Module{}
		for _, it := range items {
			if m, ok := it.parsed.(*model.Module); ok && it.err == nil {
				pending[m.Metadata.Name] = m
			}
		}
		b.overlay = overlayModules{pending: pending, next: s.mods}
	}

	seen := map[Ref]string{}
	results := make([]Result, 0, len(items))
	for _, it := range items {
		var res Result
		switch {
		case it.err != nil:
			res = Result{Kind: it.Kind, Name: it.Name, Path: it.doc.Path, Action: ActionFailed, Reason: "invalid document", Issues: issuesOf(it.err)}
		case seen[it.Ref] != "":
			res = Result{Kind: it.Kind, Name: it.Name, Path: it.doc.Path, Action: ActionFailed,
				Reason: fmt.Sprintf("%s is defined twice; the other definition is in %s", it.Ref, seen[it.Ref])}
		default:
			seen[it.Ref] = it.doc.Path
			res = s.applyOne(ctx, it, b)
		}
		res.Index = it.index
		results = append(results, res)
	}
	if !opts.DryRun {
		s.auditApply(ctx, results)
	}
	// Documents were processed in dependency order; callers read the results
	// in the order they supplied the documents.
	sort.SliceStable(results, func(i, j int) bool { return results[i].Index < results[j].Index })
	return results, nil
}

func (s *Applier) auditApply(ctx context.Context, results []Result) {
	counts := map[string]any{}
	quiet := true
	for _, r := range results {
		n, _ := counts[string(r.Action)].(int)
		counts[string(r.Action)] = n + 1
		quiet = quiet && r.Action == ActionUnchanged
	}
	if quiet {
		return
	}
	target, outcome := "manual", audit.OutcomeOK
	if counts[string(ActionFailed)] != nil {
		outcome = audit.OutcomeError
	}
	s.record(ctx, "config.apply", target, outcome, counts)
}

// applyOne decides and performs the apply of one valid document.
func (s *Applier) applyOne(ctx context.Context, it *item, b *batch) Result {
	res := Result{Kind: it.Kind, Name: it.Name, Path: it.doc.Path}
	fail := func(reason string, err error) Result {
		res.Action, res.Reason = ActionFailed, reason
		if err != nil {
			var is model.Issues
			if errors.As(err, &is) {
				res.Issues = is
			} else if reason == "" {
				res.Reason = err.Error()
			} else {
				res.Reason = reason + ": " + err.Error()
			}
		}
		return res
	}

	issues, warnings := s.validate(ctx, it, b.overlay)
	res.Warnings = warnings
	if len(issues) > 0 {
		res.Issues = issues
		return fail("validation failed", nil)
	}
	cur, err := s.currentOf(ctx, it.Ref)
	if err != nil {
		return fail("cannot read the current resource", err)
	}
	curCanon := ""
	if cur != nil {
		curCanon = cur.canon
	}
	if res.Diff, err = diff(it.Ref, curCanon, it.canon); err != nil {
		return fail("cannot render the diff", err)
	}
	version := 0
	if cur != nil {
		version = cur.version
	}

	switch {
	case cur != nil && cur.canon == it.canon:
		res.Action = ActionUnchanged
		// A policy whose own document is unchanged still has to pick up a
		// module that changed in this batch.
		if it.Kind == model.KindPolicy && b.moduleChanged && !b.o.DryRun {
			v, err := s.write(ctx, it, version)
			if err != nil {
				return fail("deploy failed", err)
			}
			if v != version {
				res.Action, res.Reason = ActionUpdate, joinReason(res.Reason, "recompiled against a changed module")
				version = v
			}
		}
	case b.o.DryRun:
		res.Action = ActionUpdate
		if cur == nil {
			res.Action = ActionCreate
		}
	default:
		res.Action = ActionUpdate
		if cur == nil {
			res.Action = ActionCreate
		}
		v, err := s.write(ctx, it, version)
		if err != nil {
			return fail("apply failed", err)
		}
		version = v
	}
	res.Version = version
	if it.Kind == model.KindModule && res.Action != ActionUnchanged {
		b.moduleChanged = true
	}
	return res
}

func joinReason(a, b string) string {
	if a == "" {
		return b
	}
	return a + "; " + b
}

// Selector picks what Export writes. The zero value selects everything.
type Selector struct {
	Kind model.Kind
	// Name narrows Kind to one resource.
	Name string
}

// Export returns the canonical YAML of existing resources as one
// multi-document stream, in apply order (modules, resources, policies) and
// by name within a kind, so repeated exports of an unchanged system are
// identical. Only document fields are written; versions and state are not
// part of a document. Applying the output back changes nothing.
func (s *Applier) Export(ctx context.Context, sel Selector) ([]byte, error) {
	if sel.Name != "" && sel.Kind == "" {
		return nil, model.Issues{{Path: "kind", Message: "a name needs a kind"}}
	}
	var docs []string
	add := func(ref Ref, canon string) error {
		y, err := canonicalYAML([]byte(canon))
		if err != nil {
			return fmt.Errorf("export %s: %w", ref, err)
		}
		docs = append(docs, string(y))
		return nil
	}
	want := func(kind model.Kind, name string) bool {
		return (sel.Kind == "" || sel.Kind == kind) && (sel.Name == "" || sel.Name == name)
	}

	mods, err := s.mods.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, m := range mods {
		if !want(model.KindModule, m.Name) {
			continue
		}
		b, err := model.Encode(m.Spec)
		if err == nil {
			err = add(Ref{model.KindModule, m.Name}, string(b))
		}
		if err != nil {
			return nil, err
		}
	}
	// Retired resources are exported too: they still have a document.
	recs, err := s.res.List(ctx, resource.Filter{IncludeRetired: true})
	if err != nil {
		return nil, err
	}
	for _, r := range recs {
		if !want(model.KindResource, r.Name) {
			continue
		}
		b, err := model.Encode(r.Document)
		if err == nil {
			err = add(Ref{model.KindResource, r.Name}, string(b))
		}
		if err != nil {
			return nil, err
		}
	}
	pols, err := s.eng.Policies(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range pols {
		if !want(model.KindPolicy, p.Name) {
			continue
		}
		cur, err := s.currentOf(ctx, Ref{model.KindPolicy, p.Name})
		if err == nil && cur != nil {
			err = add(Ref{model.KindPolicy, p.Name}, cur.canon)
		}
		if err != nil {
			return nil, err
		}
	}
	if len(docs) == 0 && sel.Name != "" {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, Ref(sel))
	}
	return []byte(strings.Join(docs, "---\n")), nil
}
