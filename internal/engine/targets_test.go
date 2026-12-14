package engine_test

import (
	"context"
	"reflect"
	"testing"

	"github.com/ACaccel/lcm/internal/engine/enginetest"
	"github.com/ACaccel/lcm/internal/node"
)

type actProps struct {
	Resource string `json:"resource"`
}

func TestResourceTargets(t *testing.T) {
	h := enginetest.New(t)
	node.Register(h.Registry, node.Spec[actProps]{
		Type: "test.act", Category: "test", ResourceProp: "resource",
		Run: func(context.Context, *node.RunContext, actProps) (node.Result, error) { return node.Result{}, nil },
	})
	h.AddModule(module("acts", `
  params: [{ name: target }]
  nodes:
    - { id: in, type: module.input, next: { out: [a] } }
    - { id: a, type: test.act, props: { resource: "{{ params.target }}" }, next: { out: [o] } }
    - { id: o, type: module.output, props: { port: ok } }
`))
	p, err := compile(t, h, policy("p", `
  params: { svc: web }
  nodes:
    - { id: start, type: trigger.manual, next: { out: [lit, par, dyn, mod, mdyn] } }
    - { id: lit, type: test.act, props: { resource: api } }
    - { id: par, type: test.act, props: { resource: "{{ params.svc }}" } }
    - { id: dyn, type: test.act, props: { resource: "{{ trigger.resource }}" } }
    - { id: mod, type: module, props: { module: acts, params: { target: "{{ params.svc }}-2" } } }
    - { id: mdyn, type: module, props: { module: acts, params: { target: "{{ trigger.name }}" } } }
`))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, tg := range p.ResourceTargets() {
		if tg.Type != "test.act" {
			t.Errorf("target %+v has the wrong type", tg)
		}
		got[tg.Node] = tg.Resource
	}
	want := map[string]string{"lit": "api", "par": "web", "dyn": "", "mod/a": "web-2", "mdyn/a": ""}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("targets = %v, want %v", got, want)
	}

	plain, err := compile(t, h, policy("q", `
  nodes:
    - { id: start, type: trigger.manual, next: { out: [x] } }
    - { id: x, type: test.echo }
`))
	if err != nil {
		t.Fatal(err)
	}
	if ts := plain.ResourceTargets(); len(ts) != 0 {
		t.Fatalf("a policy without resource nodes has targets %v", ts)
	}
}

func TestStaticNodes(t *testing.T) {
	h := enginetest.New(t)
	node.Register(h.Registry, node.Spec[actProps]{
		Type: "test.act", Category: "test",
		Run: func(context.Context, *node.RunContext, actProps) (node.Result, error) { return node.Result{}, nil },
	})
	p, err := compile(t, h, policy("p", `
  params: { svc: web }
  nodes:
    - { id: start, type: trigger.manual, next: { out: [lit, par, dyn, none] } }
    - { id: lit, type: test.act, props: { resource: api } }
    - { id: par, type: test.act, props: { resource: "{{ params.svc }}" } }
    - { id: dyn, type: test.act, props: { resource: "{{ trigger.resource }}" } }
    - { id: none, type: test.act }
`))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]any{}
	known := map[string]bool{}
	for _, n := range p.StaticNodes("test.act", "resource") {
		v, ok := n.Props["resource"]
		got[n.Node], known[n.Node] = v, ok
	}
	want := map[string]any{"lit": "api", "par": "web", "dyn": nil, "none": nil}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("values = %v, want %v", got, want)
	}
	if !known["lit"] || !known["par"] || known["dyn"] || !known["none"] {
		t.Fatalf("known = %v: a run-time value must be absent, an unset prop known", known)
	}
	if n := len(p.StaticNodes("data.set")); n != 0 {
		t.Fatalf("nodes of another type = %d", n)
	}
}
