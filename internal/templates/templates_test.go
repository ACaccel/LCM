package templates_test

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/expr"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/templates"
)

// minimal returns the parameters each template cannot do without.
func minimal(id string) map[string]any {
	switch id {
	case "auto-deploy":
		return map[string]any{"resource": "web", "repo": "git@host:me/web.git", "requireCI": false}
	default:
		return map[string]any{"resource": "web"}
	}
}

func TestCatalogIsCompleteAndSorted(t *testing.T) {
	var ids []string
	for _, tpl := range templates.List() {
		ids = append(ids, tpl.ID)
		if tpl.Title == "" || tpl.Description == "" || len(tpl.Params) == 0 {
			t.Errorf("%s: incomplete descriptor", tpl.ID)
		}
		if !strings.Contains(tpl.Document(), "kind: Policy") {
			t.Errorf("%s: document is not a policy", tpl.ID)
		}
	}
	want := []string{"auto-deploy", "cert-expiry", "post-deploy-verify", "restart-on-down", "scheduled-backup"}
	if !slices.Equal(ids, want) {
		t.Fatalf("templates = %v, want %v", ids, want)
	}
	if _, ok := templates.Get("nope"); ok {
		t.Fatal("unknown template found")
	}
}

func TestRenderProducesADecodablePolicy(t *testing.T) {
	for _, tpl := range templates.List() {
		t.Run(tpl.ID, func(t *testing.T) {
			out, err := tpl.Render("web-"+tpl.ID, minimal(tpl.ID))
			if err != nil {
				t.Fatal(err)
			}
			pol, err := model.DecodePolicy(out)
			if err != nil {
				t.Fatalf("%v\n%s", err, out)
			}
			if pol.Metadata.Name != "web-"+tpl.ID || pol.Metadata.Labels["resource"] != "web" || pol.Metadata.Annotations[templates.Annotation] != tpl.ID {
				t.Errorf("metadata = %+v", pol.Metadata)
			}
			if pol.Spec.Params["resource"] != "web" {
				t.Errorf("params = %v", pol.Spec.Params)
			}
			for _, n := range pol.Spec.Nodes {
				if strings.HasPrefix(n.Type, "trigger.") && strings.Contains(string(out), "trigger.") {
					for k, v := range n.Props {
						if s, ok := v.(string); ok && strings.Contains(s, "{{") {
							t.Errorf("trigger prop %s still holds %q", k, s)
						}
					}
				}
			}
		})
	}
}

func TestRenderSubstitutesTriggerPropsAndKeepsOthersAsParams(t *testing.T) {
	tpl, _ := templates.Get("scheduled-backup")
	out, err := tpl.Render("nightly", map[string]any{
		"resource": "db", "schedule": "30 2 * * *", "timezone": "UTC", "heartbeatCheck": "dump", "notifySecret": "discord-ops",
	})
	if err != nil {
		t.Fatal(err)
	}
	pol, err := model.DecodePolicy(out)
	if err != nil {
		t.Fatal(err)
	}
	tick := pol.Spec.Nodes[0]
	if tick.Props["schedule"] != "30 2 * * *" || tick.Props["timezone"] != "UTC" || tick.Props["catchUp"] != "once" {
		t.Fatalf("trigger props = %v", tick.Props)
	}
	// Schedule and timezone live only in the trigger; the rest stays editable.
	if _, ok := pol.Spec.Params["schedule"]; ok {
		t.Errorf("trigger-only parameter kept in spec.params: %v", pol.Spec.Params)
	}
	if pol.Spec.Params["heartbeatCheck"] != "dump" || pol.Spec.Params["notifySecret"] != "discord-ops" || pol.Spec.Params["heartbeatTimeout"] != "30m" {
		t.Errorf("params = %v", pol.Spec.Params)
	}
	// A parameter used by both a trigger and other nodes appears in both.
	dep, _ := templates.Get("restart-on-down")
	out, _ = dep.Render("r", map[string]any{"resource": "web"})
	pol, _ = model.DecodePolicy(out)
	if got := pol.Spec.Nodes[0].Props["resources"]; !slices.Equal(toStrings(got), []string{"web"}) {
		t.Errorf("trigger resources = %v", got)
	}
	if pol.Spec.Params["resource"] != "web" {
		t.Errorf("resource missing from spec.params: %v", pol.Spec.Params)
	}
}

func TestCertExpiryWatchesTLSChecksOfOneResource(t *testing.T) {
	tpl, ok := templates.Get("cert-expiry")
	if !ok {
		t.Fatal("cert-expiry missing")
	}
	out, err := tpl.Render("site-cert", map[string]any{"resource": "site"})
	if err != nil {
		t.Fatal(err)
	}
	pol, err := model.DecodePolicy(out)
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	trig := pol.Spec.Nodes[0]
	if trig.Type != "trigger.signal" || !slices.Equal(toStrings(trig.Props["kinds"]), []string{"check.changed"}) ||
		!slices.Equal(toStrings(trig.Props["resources"]), []string{"site"}) || !slices.Equal(toStrings(trig.Props["statuses"]), []string{"down"}) {
		t.Errorf("trigger = %+v", trig)
	}
	// The default destination is the system notification channels, named in
	// the document; no secret is set.
	if pol.Spec.Params["notifyTarget"] != "system" || pol.Spec.Params["notifySecret"] != "" {
		t.Errorf("params = %v", pol.Spec.Params)
	}
}

func toStrings(v any) []string {
	var out []string
	for _, e := range v.([]any) {
		out = append(out, e.(string))
	}
	return out
}

func TestRenderRejectsBadParameters(t *testing.T) {
	tpl, _ := templates.Get("auto-deploy")
	tests := []struct {
		name   string
		values map[string]any
		path   string
	}{
		{"required missing", map[string]any{"resource": "web"}, "params.repo"},
		{"resource missing", map[string]any{"repo": "x"}, "params.resource"},
		{"unknown", map[string]any{"resource": "web", "repo": "x", "nope": 1}, "params.nope"},
		{"bad resource name", map[string]any{"resource": "Web App", "repo": "x"}, "params.resource"},
		{"wrong type", map[string]any{"resource": "web", "repo": "x", "requireCI": "yes"}, "params.requireCI"},
		{"bad duration", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "healthTimeout": "soon"}, "params.healthTimeout"},
		{"negative duration", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "healthTimeout": "-5m"}, "params.healthTimeout"},
		{"bad secret name", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "notifySecret": "../etc"}, "params.notifySecret"},
		{"list of numbers", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "ciWorkflows": []any{1}}, "params.ciWorkflows"},
		{"ciRepo needed while requireCI", map[string]any{"resource": "web", "repo": "x"}, "params.ciRepo"},
		{"value outside the enum", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "notifyTarget": "slack"}, "params.notifyTarget"},
		{"no windows", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "windows": []any{}}, "params.windows"},
		{"window without end", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "windows": []any{map[string]any{"start": "09:00"}}}, "params.windows"},
		{"window with a bad day", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "windows": []any{map[string]any{"days": []any{"monday"}, "start": "09:00", "end": "17:00"}}}, "params.windows"},
		{"window with an unknown field", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "windows": []any{map[string]any{"start": "09:00", "end": "17:00", "tz": "UTC"}}}, "params.windows"},
		{"windows not a list", map[string]any{"resource": "web", "repo": "x", "ciRepo": "a/b", "windows": "09:00-17:00"}, "params.windows"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := tpl.Render("p", tt.values)
			var is model.Issues
			if !errors.As(err, &is) {
				t.Fatalf("err = %v, want issues", err)
			}
			if !slices.ContainsFunc(is, func(i model.Issue) bool { return i.Path == tt.path }) {
				t.Fatalf("issues = %v, want one at %s", is, tt.path)
			}
		})
	}
}

func TestRenderEmptyValuesFallBackOrOverride(t *testing.T) {
	tpl, _ := templates.Get("auto-deploy")
	out, err := tpl.Render("p", map[string]any{
		"resource": "web", "repo": "x", "requireCI": false, "branch": "", "healthTimeout": "", "notifySecret": "",
	})
	if err != nil {
		t.Fatal(err)
	}
	pol, _ := model.DecodePolicy(out)
	if pol.Spec.Params["healthTimeout"] != "5m" || pol.Spec.Params["notifySecret"] != "" || pol.Spec.Nodes[0].Props["branch"] != "main" {
		t.Fatalf("params = %v trigger = %v", pol.Spec.Params, pol.Spec.Nodes[0].Props)
	}
}

func TestDescriptorGuidesTheForm(t *testing.T) {
	tpl, _ := templates.Get("auto-deploy")
	byName := map[string]templates.Param{}
	for _, p := range tpl.Params {
		byName[p.Name] = p
	}
	if p := byName["notifyTarget"]; !slices.Equal(p.Enum, []string{"system", "discord", "konata", "none"}) || p.Default != "system" {
		t.Errorf("notifyTarget = %+v", p)
	}
	if p := byName["windows"]; p.Type != templates.TypeWindows {
		t.Errorf("windows = %+v", p)
	}
	if p := byName["branch"]; p.Prefill != "source.branch" {
		t.Errorf("branch = %+v", p)
	}
	// The repository trigger.git watches is where the service's new
	// versions come from.
	if p := byName["repo"]; p.Prefill != "source.url" {
		t.Errorf("repo = %+v", p)
	}
	// Only the fields of the chosen notification target are shown.
	for name, target := range map[string]string{"notifySecret": "discord", "notifyUrl": "konata", "notifyTokenSecret": "konata"} {
		if c := byName[name].VisibleIf; c == nil || c.Param != "notifyTarget" || c.Equals != target {
			t.Errorf("%s.visibleIf = %+v", name, c)
		}
	}
	if byName["notifyTarget"].VisibleIf != nil || byName["repo"].VisibleIf != nil {
		t.Error("unconditional fields have visibleIf")
	}

	windows := []any{map[string]any{"days": []any{"mon", "fri"}, "start": "22:00", "end": "24:00"}}
	out, err := tpl.Render("p", map[string]any{"resource": "web", "repo": "x", "requireCI": false, "notifyTarget": "konata", "windows": windows})
	if err != nil {
		t.Fatal(err)
	}
	pol, _ := model.DecodePolicy(out)
	got, _ := pol.Spec.Params["windows"].([]any)
	if pol.Spec.Params["notifyTarget"] != "konata" || len(got) != 1 || got[0].(map[string]any)["end"] != "24:00" {
		t.Fatalf("params = %v", pol.Spec.Params)
	}
}

func TestEveryParameterIsUsed(t *testing.T) {
	// load panics at init when a described parameter is unused or missing,
	// so reaching this point already proves it; check the converse too.
	for _, tpl := range templates.List() {
		for _, p := range tpl.Params {
			if p.Required && p.Default != nil {
				t.Errorf("%s.%s: required parameter exposes a default", tpl.ID, p.Name)
			}
			if !p.Required && p.RequiredIf == "" && p.Default == nil {
				t.Errorf("%s.%s: optional parameter has no default", tpl.ID, p.Name)
			}
		}
	}
}

// restart-on-down restarts at most once per cooldown: a failure inside it
// takes the gave_up branch, which notifies.
func TestRestartOnDownGate(t *testing.T) {
	tpl, ok := templates.Get("restart-on-down")
	if !ok {
		t.Fatal("restart-on-down missing")
	}
	out, err := tpl.Render("r", map[string]any{"resource": "web", "cooldown": "10m"})
	if err != nil {
		t.Fatal(err)
	}
	pol, err := model.DecodePolicy(out)
	if err != nil {
		t.Fatal(err)
	}
	nodes := map[string]model.Node{}
	for _, n := range pol.Spec.Nodes {
		nodes[n.ID] = n
	}
	gate, ok := nodes["may_restart"]
	if !ok {
		t.Fatal("may_restart node missing")
	}
	if got := gate.Next["false"]; !slices.Equal(got, []string{"gave_up"}) {
		t.Fatalf("false port = %v, want gave_up", got)
	}
	if _, ok := nodes["gave_up"]; !ok || nodes["gave_up"].Type != "notify" {
		t.Fatal("gave_up must be a notify node")
	}
	cond, err := expr.Compile(gate.Props["condition"].(string), nil)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		name string
		last int64
		want bool
	}{
		{"never restarted", 0, true},
		{"inside the cooldown", at.Add(-9 * time.Minute).UnixMilli(), false},
		{"after the cooldown", at.Add(-11 * time.Minute).UnixMilli(), true},
	} {
		env := expr.NewEnv(expr.Base{
			Trigger: map[string]any{"time": at.Format(time.RFC3339Nano)},
			Nodes:   map[string]any{"last_restart": map[string]any{"value": c.last}},
			Params:  pol.Spec.Params,
		}, nil)
		got, err := cond.Eval(env)
		if err != nil || got != c.want {
			t.Errorf("%s: condition = %v, %v; want %v", c.name, got, err, c.want)
		}
	}
}

// failurePorts are the output ports, by node type, that report a problem
// besides the implicit error port every node has.
var failurePorts = map[string][]string{
	"wait.until":   {"timeout"},
	"ci.status":    {"failure", "pending"},
	"guard.window": {"blocked"},
}

// checkFailurePathsNotify fails for every failure port of a policy that is
// unwired or whose path ends without a notify step. A step that cannot fail
// quietly is the point: whoever owns the policy hears about every failure.
func checkFailurePathsNotify(t *testing.T, pol *model.Policy) {
	t.Helper()
	nodes := map[string]model.Node{}
	for _, n := range pol.Spec.Nodes {
		nodes[n.ID] = n
	}
	reachesNotify := func(start string) bool {
		seen := map[string]bool{}
		queue := []string{start}
		for len(queue) > 0 {
			id := queue[0]
			queue = queue[1:]
			if seen[id] {
				continue
			}
			seen[id] = true
			n := nodes[id]
			if n.Type == "notify" {
				return true
			}
			for _, next := range n.Next {
				queue = append(queue, next...)
			}
		}
		return false
	}
	for _, n := range pol.Spec.Nodes {
		if strings.HasPrefix(n.Type, "trigger.") || n.Type == "notify" || n.Type == "flow.fail" {
			continue
		}
		for _, port := range append([]string{"error"}, failurePorts[n.Type]...) {
			targets := n.Next[port]
			if len(targets) == 0 {
				t.Errorf("node %s (%s): port %s is not wired to a notify step", n.ID, n.Type, port)
				continue
			}
			for _, target := range targets {
				if !reachesNotify(target) {
					t.Errorf("node %s (%s): port %s leads to %s, which never reaches a notify step", n.ID, n.Type, port, target)
				}
			}
		}
	}
}

func TestEveryFailurePathOfATemplateNotifies(t *testing.T) {
	for _, tpl := range templates.List() {
		t.Run(tpl.ID, func(t *testing.T) {
			out, err := tpl.Render("web-"+tpl.ID, minimal(tpl.ID))
			if err != nil {
				t.Fatal(err)
			}
			pol, err := model.DecodePolicy(out)
			if err != nil {
				t.Fatal(err)
			}
			checkFailurePathsNotify(t, pol)
		})
	}
}

// failedNotifies are, per template, the notify steps that report a real
// failure: each is followed by a flow.fail node, so the run ends failed and
// Home lists the policy. The notify steps outside the lists report a state
// that is not a failure of the policy (success, a deploy blocked by its time
// window, a commit whose CI did not pass, a monitored condition) and the run
// ends succeeded.
var failedNotifies = map[string][]string{
	"auto-deploy":        {"rolled_back", "rollback_failed", "backup_failed", "needs_upgrade", "ci_error", "step_failed"},
	"restart-on-down":    {"still_down", "gave_up", "restart_failed", "failed"},
	"scheduled-backup":   {"backup_failed", "heartbeat_missing", "failed"},
	"post-deploy-verify": {"rolled_back", "rollback_failed", "failed"},
	"cert-expiry":        {"failed"},
}

func TestFailureNotifiesEndInFlowFail(t *testing.T) {
	for _, tpl := range templates.List() {
		t.Run(tpl.ID, func(t *testing.T) {
			out, err := tpl.Render("web-"+tpl.ID, minimal(tpl.ID))
			if err != nil {
				t.Fatal(err)
			}
			pol, err := model.DecodePolicy(out)
			if err != nil {
				t.Fatal(err)
			}
			nodes := map[string]model.Node{}
			for _, n := range pol.Spec.Nodes {
				nodes[n.ID] = n
			}
			want := map[string]bool{}
			for _, id := range failedNotifies[tpl.ID] {
				want[id] = true
			}
			for _, n := range pol.Spec.Nodes {
				if n.Type != "notify" {
					continue
				}
				var next []string
				for _, targets := range n.Next {
					next = append(next, targets...)
				}
				ends := len(next) == 1 && nodes[next[0]].Type == "flow.fail"
				switch {
				case want[n.ID] && !ends:
					t.Errorf("notify %s reports a failure but does not continue to flow.fail", n.ID)
				case !want[n.ID] && ends:
					t.Errorf("notify %s ends in flow.fail but is not listed as a failure", n.ID)
				}
				delete(want, n.ID)
			}
			for id := range want {
				t.Errorf("listed failure notify %s does not exist", id)
			}
			for _, n := range pol.Spec.Nodes {
				if n.Type == "flow.fail" && (len(n.Next) != 0 || strings.TrimSpace(n.Props["message"].(string)) == "") {
					t.Errorf("flow.fail %s needs a message and no edges", n.ID)
				}
			}
		})
	}
}

// destinationChoices are the explicit destinations a template offers, with the
// parameters that select each one.
var destinationChoices = []struct {
	name   string
	params map[string]any
}{
	{"system", map[string]any{"notifyTarget": "system"}},
	{"webhook", map[string]any{"notifyTarget": "discord", "notifySecret": "ops"}},
	{"none", map[string]any{"notifyTarget": "none"}},
	{"webhook without a secret", map[string]any{"notifyTarget": "discord"}},
}

// notifyProps evaluates the destination props of one notify node of a
// rendered policy the way the engine does.
func notifyProps(t *testing.T, pol *model.Policy, n model.Node) (target, urlSecret, url string, optional bool) {
	t.Helper()
	eval := func(key string) string {
		v, ok := n.Props[key]
		if !ok {
			return ""
		}
		text, isString := v.(string)
		if !isString {
			t.Fatalf("node %s: %s = %v is not a string", n.ID, key, v)
		}
		ev, err := expr.ParseTemplate(text, nil)
		if err != nil {
			t.Fatalf("node %s: %s: %v", n.ID, key, err)
		}
		got, err := ev.Eval(expr.NewEnv(expr.Base{Params: pol.Spec.Params}, nil))
		if err != nil {
			t.Fatalf("node %s: %s: %v", n.ID, key, err)
		}
		return fmt.Sprint(got)
	}
	optional, _ = n.Props["optional"].(bool)
	return eval("target"), eval("urlSecret"), eval("url"), optional
}

// Every template renders with each destination choice, and what the document
// says is what happens: the chosen channels, the named secret, or nothing.
// An empty destination never turns into another one.
func TestEveryTemplateRendersWithEachDestinationChoice(t *testing.T) {
	for _, tpl := range templates.List() {
		for _, choice := range destinationChoices {
			t.Run(tpl.ID+"/"+choice.name, func(t *testing.T) {
				params := map[string]any{}
				for k, v := range minimal(tpl.ID) {
					params[k] = v
				}
				for k, v := range choice.params {
					params[k] = v
				}
				out, err := tpl.Render("r", params)
				if err != nil {
					t.Fatal(err)
				}
				pol, err := model.DecodePolicy(out)
				if err != nil {
					t.Fatal(err)
				}
				notifies := 0
				for _, n := range pol.Spec.Nodes {
					if n.Type != "notify" {
						continue
					}
					notifies++
					target, secretName, url, optional := notifyProps(t, pol, n)
					progress := tpl.ID == "auto-deploy" && slices.Contains([]string{"announce", "deploying", "verifying", "rolling_back", "done"}, n.ID)
					switch {
					case choice.name == "system" && !progress:
						if target != "system" || secretName != "" || url != "" {
							t.Errorf("node %s: target %q secret %q url %q, want system with no address", n.ID, target, secretName, url)
						}
					case choice.name == "webhook":
						if target != "discord" || secretName != "ops" {
							t.Errorf("node %s: target %q secret %q, want discord with the named secret", n.ID, target, secretName)
						}
					default:
						// None, an empty secret, and the progress messages of the system
						// choice: no destination at all, and the step is optional so it succeeds.
						if target == "system" || secretName != "" || url != "" || !optional {
							t.Errorf("node %s: target %q secret %q url %q optional %v, want an optional step without a destination", n.ID, target, secretName, url, optional)
						}
					}
				}
				if notifies == 0 {
					t.Error("the template has no notify step")
				}
			})
		}
	}
}

func TestAutoDeployRelaysTheKonataDestination(t *testing.T) {
	tpl, _ := templates.Get("auto-deploy")
	out, err := tpl.Render("r", map[string]any{"resource": "web", "repo": "x", "requireCI": false,
		"notifyTarget": "konata", "notifyUrl": "http://127.0.0.1:4100/n", "notifyTokenSecret": "key", "notifySecret": "ignored"})
	if err != nil {
		t.Fatal(err)
	}
	pol, _ := model.DecodePolicy(out)
	for _, n := range pol.Spec.Nodes {
		if n.Type != "notify" {
			continue
		}
		target, secretName, url, _ := notifyProps(t, pol, n)
		if target != "konata" || secretName != "" || url != "http://127.0.0.1:4100/n" {
			t.Errorf("node %s: target %q secret %q url %q", n.ID, target, secretName, url)
		}
	}
}

func TestNotifyTargetOutsideTheChoicesIsRefused(t *testing.T) {
	tpl, _ := templates.Get("restart-on-down")
	for _, target := range []string{"konata", "slack", ""} {
		_, err := tpl.Render("r", map[string]any{"resource": "web", "notifyTarget": target})
		if target == "" {
			if err != nil {
				t.Errorf("empty target: %v", err)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), "params.notifyTarget") {
			t.Errorf("notifyTarget %q: %v", target, err)
		}
	}
}
