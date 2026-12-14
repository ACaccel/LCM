package api_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"
)

func dockerServiceDoc(name string) string {
	return "apiVersion: lcm/v2\nkind: Resource\nmetadata: { name: " + name + " }\nspec:\n  type: service\n  adapter: docker\n  config:\n    container: " + name + "-1\n"
}

func userUnitDoc(name string) string {
	return "apiVersion: lcm/v2\nkind: Resource\nmetadata: { name: " + name + " }\nspec:\n  type: service\n  adapter: systemd\n  config:\n    unit: " + name + ".service\n    scope: user\n"
}

func TestServiceOutput(t *testing.T) {
	x := newSite(t)
	x.createService(dockerServiceDoc("blog"))
	x.runner.Reply("docker logs", "2026-03-01T12:00:00.000000000Z listening\n2026-03-01T12:00:01.000000000Z token=abc123\n", 0)

	r := x.call("GET", v1+"/resources/blog/output", nil).want(http.StatusOK)
	body := r.obj()
	if body["source"] != "docker" || body["truncated"] != false || len(body["lines"].([]any)) != 2 || len(body) != 3 {
		t.Fatalf("body = %v", body)
	}
	if r.Head.Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q", r.Head.Get("Cache-Control"))
	}
	var logs []string
	for _, c := range x.runner.Calls() {
		if strings.Contains(c.Display(), "docker logs") {
			logs = append(logs, c.Display())
		}
	}
	if len(logs) != 1 || logs[0] != "docker logs --tail 200 --timestamps blog-1" {
		t.Fatalf("commands = %q", logs)
	}

	x.call("GET", v1+"/resources/blog/output?lines=500", nil).want(http.StatusOK)
	for _, bad := range []string{"lines=0", "lines=501", "lines=x", "instance=A"} {
		x.call("GET", v1+"/resources/blog/output?"+bad, nil).wantError(http.StatusBadRequest, "bad_request")
	}
	// The instances of a service are the document's.
	x.call("GET", v1+"/resources/blog/output?instance=a", nil).wantError(http.StatusUnprocessableEntity, "validation_failed")

	// The read is audited with its size, never its text.
	entries := x.call("GET", v1+"/audit?limit=50", nil).want(http.StatusOK).items()
	n := 0
	for _, e := range entries {
		if e["action"] != "service.output" {
			continue
		}
		n++
		if e["target"] != "blog" || e["outcome"] != "ok" {
			t.Errorf("audit entry %v", e)
		}
		if d, _ := e["details"].(map[string]any); d["lines"] != float64(2) || d["source"] != "docker" {
			t.Errorf("audit details %v", d)
		}
	}
	if n != 2 || strings.Contains(string(x.call("GET", v1+"/audit?limit=50", nil).Body), "abc123") {
		t.Fatalf("%d audit entries, or the output reached them", n)
	}

	x.call("GET", v1+"/resources/blog/output", nil, bearer(x.ingest)).wantError(http.StatusForbidden, "forbidden")
	x.call("GET", v1+"/resources/blog/output", nil, bearer("")).want(http.StatusUnauthorized)
	x.call("GET", v1+"/resources/nope/output", nil).wantError(http.StatusNotFound, "not_found")
}

func TestServiceOutputOfAUserUnit(t *testing.T) {
	x := newSite(t)
	x.createService(userUnitDoc("tool"))
	x.runner.Reply("journalctl", "2026-03-01T12:00:00+0000 host tool[1]: up\n", 0)
	body := x.call("GET", v1+"/resources/tool/output?lines=5", nil).want(http.StatusOK).obj()
	if body["source"] != "journal" || !slices.Equal(toStrings(body["lines"]), []string{"2026-03-01T12:00:00+0000 host tool[1]: up"}) {
		t.Fatalf("body = %v", body)
	}
	if got := x.runner.Displays(); !slices.Contains(got, "journalctl --user -u tool.service -n 5 -o short-iso --no-pager") {
		t.Fatalf("commands = %q", got)
	}
}

func TestServiceOutputRefusals(t *testing.T) {
	x := newSite(t)
	// A service controlled by commands has no known source of output.
	x.createService(serviceDoc("cmd", ""))
	x.call("GET", v1+"/resources/cmd/output", nil).wantError(http.StatusConflict, "precondition_failed")
	// A system unit is read through the deploy helper, which is not
	// installed here: the answer says so instead of failing.
	x.createService(strings.Replace(userUnitDoc("sys"), "    scope: user\n", "", 1))
	x.call("GET", v1+"/resources/sys/output", nil).wantError(http.StatusConflict, "precondition_failed")
	for _, c := range x.runner.Displays() {
		if strings.Contains(c, "journalctl") || strings.Contains(c, "docker logs") {
			t.Fatalf("a refused read ran %q", c)
		}
	}
}

func toStrings(v any) []string {
	var out []string
	for _, s := range v.([]any) {
		out = append(out, s.(string))
	}
	return out
}
