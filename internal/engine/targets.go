package engine

import "github.com/ACaccel/lcm/internal/expr"

// ResourceTarget is a node of a plan that acts on a resource, found
// through its type's node.Spec.ResourceProp.
type ResourceTarget struct {
	// Node is the scoped node id, Type its node type.
	Node string
	Type string
	// Resource is the resource the node acts on, or "" when that is decided
	// only while the policy runs (it depends on the trigger event, another
	// node's output or a runtime variable).
	Resource string
}

// ResourceTargets lists the nodes that act on a resource, in document order.
// A target is resolved when its prop is a literal or an expression over
// params alone (as the built-in templates write it), including module
// parameters that are themselves static.
func (p *Plan) ResourceTargets() []ResourceTarget {
	var out []ResourceTarget
	for _, n := range p.nodes {
		prop := n.def.ResourceProp()
		if prop == "" {
			continue
		}
		out = append(out, ResourceTarget{Node: n.id, Type: n.typ, Resource: p.staticString(n, prop)})
	}
	return out
}

// StaticNode is a node of a given type with the values of some of its
// top-level props, as far as they are known before a run.
type StaticNode struct {
	// Node is the scoped node id.
	Node string
	// Props holds each requested prop that is known without running: a
	// literal or an expression over params alone. A prop the node leaves
	// out is known to be unset and maps to nil. A prop decided while the
	// policy runs is absent.
	Props map[string]any
}

// StaticNodes lists the nodes of one type, in document order, with the
// statically known values of the named top-level props. It lets a caller
// describe what a policy will do (for example where a notify node sends)
// without running it.
func (p *Plan) StaticNodes(typ string, props ...string) []StaticNode {
	var out []StaticNode
	for _, n := range p.nodes {
		if n.typ != typ {
			continue
		}
		sn := StaticNode{Node: n.id, Props: map[string]any{}}
		for _, prop := range props {
			if v, ok := p.staticValue(n, prop); ok {
				sn.Props[prop] = v
			}
		}
		out = append(out, sn)
	}
	return out
}

// staticString returns the value of a top-level string prop when it can be
// known without running, and "" otherwise.
func (p *Plan) staticString(n *planNode, prop string) string {
	v, _ := p.staticValue(n, prop)
	s, _ := v.(string)
	return s
}

// staticValue returns the value of a top-level prop when it can be known
// without running; ok is false when it depends on the run. A prop the node
// does not set is known: nil.
func (p *Plan) staticValue(n *planNode, prop string) (v any, ok bool) {
	for _, l := range n.props.leaves {
		if len(l.path) != 1 || l.path[0] != prop {
			continue
		}
		if !paramsOnly(l.ev) {
			return nil, false
		}
		params, known := p.staticParams(n.evalScope)
		if !known {
			return nil, false
		}
		v, err := l.ev.Eval(expr.NewEnv(expr.Base{Params: params}, nil))
		if err != nil {
			return nil, false
		}
		return v, true
	}
	return n.props.raw[prop], true
}

// staticParams returns the params visible in sc when they are known before
// a run: the policy's params, or a module's parameters when every value the
// module node passes is static or uses params alone.
func (p *Plan) staticParams(sc *scope) (any, bool) {
	if sc == nil || sc.input < 0 {
		return p.params, true
	}
	in := p.nodes[sc.input]
	for _, l := range in.props.leaves {
		if !paramsOnly(l.ev) {
			return nil, false
		}
	}
	params, ok := p.staticParams(in.evalScope)
	if !ok {
		return nil, false
	}
	resolved, _, err := in.props.resolve(expr.NewEnv(expr.Base{Params: params}, nil))
	if err != nil {
		return nil, false
	}
	return resolved, true
}

// paramsOnly reports whether an expression reads nothing but params.
func paramsOnly(ev evaluator) bool {
	if len(ev.Refs()) > 0 {
		return false
	}
	for _, v := range ev.Vars() {
		if v != expr.VarParams {
			return false
		}
	}
	return true
}
