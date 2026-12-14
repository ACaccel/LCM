package flow_test

import (
	"context"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/engine"
)

// A handled failure still fails the run: the error edge runs the notify
// stand-in first, then flow.fail records the message as the run error.
func TestFlowFailEndsRunFailedAfterHandledError(t *testing.T) {
	h, e := setup(t, nil)
	h.Deploy(e, policy("f", `
    - { id: start, type: trigger.manual, next: { out: [act] } }
    - { id: act, type: test.fail, props: { message: kaput, permanent: true }, next: { out: [fine], error: [alert] } }
    - { id: fine, type: test.echo, props: { value: ok } }
    - { id: alert, type: test.write, props: { value: "told" }, next: { out: [stop] } }
    - { id: stop, type: flow.fail, props: { message: "act failed: {{ nodes.act.message }}" } }
`))
	v := h.Wait(e, h.Start(e, "f", nil))
	if v.Status != engine.RunFailed {
		t.Fatalf("status = %s (%s)", v.Status, v.Error)
	}
	if !strings.HasPrefix(v.Error, "node stop failed: act failed: kaput") {
		t.Fatalf("run error = %q", v.Error)
	}
	if n, ok := v.Node("alert"); !ok || n.Status != engine.NodeCompleted {
		t.Fatalf("alert node = %+v", n)
	}
	if n, ok := v.Node("stop"); !ok || n.Status != engine.NodeFailed || n.Attempts != 1 {
		t.Fatalf("stop node = %+v", n)
	}
}

func TestFlowFailMessageIsOneBoundedLine(t *testing.T) {
	h, e := setup(t, nil)
	h.Deploy(e, policy("long", `
    - { id: start, type: trigger.manual, next: { out: [stop] } }
    - { id: stop, type: flow.fail, props: { message: "{{ trigger.text }}" } }
`))
	id, err := e.Start(context.Background(), "long", "start", map[string]any{"text": "first\nsecond\t" + strings.Repeat("x", 2000)}, engine.ModeLive)
	if err != nil {
		t.Fatal(err)
	}
	v := h.Wait(e, id)
	if v.Status != engine.RunFailed {
		t.Fatalf("status = %s", v.Status)
	}
	if strings.ContainsAny(v.Error, "\n\t") || !strings.HasPrefix(v.Error, "node stop failed: first second ") || !strings.HasSuffix(v.Error, "...") || len([]rune(strings.TrimPrefix(v.Error, "node stop failed: "))) != 500 {
		t.Fatalf("run error = %q (%d runes)", v.Error, len([]rune(v.Error)))
	}
}

func TestFlowFailCancelsNodesInFlight(t *testing.T) {
	h, e := setup(t, nil)
	h.Deploy(e, policy("par", `
    - { id: start, type: trigger.manual, next: { out: [slow, gated] } }
    - { id: slow, type: test.read, props: { gate: never } }
    - { id: gated, type: test.echo, props: { gate: go }, next: { out: [stop] } }
    - { id: stop, type: flow.fail, props: { message: enough } }
`))
	id := h.Start(e, "par", nil)
	h.Entered("never")
	h.Entered("go")
	h.Release("go")
	v := h.Wait(e, id)
	if v.Status != engine.RunFailed || v.Error != "node stop failed: enough" {
		t.Fatalf("status = %s, error = %q", v.Status, v.Error)
	}
	if n, _ := v.Node("slow"); n.Status != engine.NodeFailed {
		t.Fatalf("slow = %+v", n)
	}
}

func TestFlowFailRejectsEmptyMessage(t *testing.T) {
	h, e := setup(t, nil)
	_, err := e.Deploy(h.Ctx, []byte(policy("bad", `
    - { id: start, type: trigger.manual, next: { out: [stop] } }
    - { id: stop, type: flow.fail, props: { message: "  " } }
`)), engine.AnyVersion)
	if err == nil || !strings.Contains(err.Error(), "message") {
		t.Fatalf("deploy error = %v", err)
	}
}

func TestFlowFailHasNoOutputPort(t *testing.T) {
	h, e := setup(t, nil)
	_, err := e.Deploy(h.Ctx, []byte(policy("port", `
    - { id: start, type: trigger.manual, next: { out: [stop] } }
    - { id: stop, type: flow.fail, props: { message: x }, next: { out: [after] } }
    - { id: after, type: test.echo, props: { value: 1 } }
`)), engine.AnyVersion)
	if err == nil {
		t.Fatal("deploy accepted an out edge on flow.fail")
	}
}
