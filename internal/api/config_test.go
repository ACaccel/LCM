package api_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestApplyEndpoint(t *testing.T) {
	x := newSite(t)
	body := policyDoc("echo", manualPolicyNodes) + "---\n" + serviceDoc("web", "") + "---\n" + "kind: Nope\n"

	// A dry run reports and writes nothing.
	r := x.call("POST", v1+"/apply?dryRun=true", body, yamlBody()).want(http.StatusOK).obj()
	items := r["items"].([]any)
	if r["dryRun"] != true || len(items) != 3 {
		t.Fatalf("dry run = %v", r)
	}
	// Results follow the order of the documents in the body.
	first := items[1].(map[string]any)
	if first["kind"] != "Resource" || first["action"] != "create" || !strings.Contains(first["diff"].(string), "+kind: Resource") || first["index"] != float64(1) {
		t.Fatalf("service result = %v", first)
	}
	if items[2].(map[string]any)["action"] != "failed" || len(items[2].(map[string]any)["issues"].([]any)) == 0 {
		t.Fatalf("bad document = %v", items[2])
	}
	x.call("GET", v1+"/resources/web", nil).wantError(http.StatusNotFound, "not_found")

	// For real; the failed document does not stop the others (still a 200).
	r = x.call("POST", v1+"/apply", body, yamlBody()).want(http.StatusOK).obj()
	if r["dryRun"] != false {
		t.Fatalf("apply = %v", r)
	}
	x.call("GET", v1+"/resources/web", nil).want(http.StatusOK)
	x.call("GET", v1+"/policies/echo", nil).want(http.StatusOK)
	again := x.call("POST", v1+"/apply", body, yamlBody()).want(http.StatusOK).items()
	if again[0]["action"] != "unchanged" || again[1]["action"] != "unchanged" || again[2]["action"] != "failed" {
		t.Fatalf("second apply = %v", again)
	}

	// Malformed requests.
	x.call("POST", v1+"/apply", "", yamlBody()).wantError(http.StatusBadRequest, "bad_request")
	x.call("POST", v1+"/apply", body, header("Content-Type", "text/plain")).wantError(http.StatusBadRequest, "bad_request")
	x.call("POST", v1+"/apply?dryRun=maybe", body, yamlBody()).wantError(http.StatusBadRequest, "bad_request")
	x.call("POST", v1+"/apply", "# only a comment\n", yamlBody()).wantError(http.StatusUnprocessableEntity, "validation_failed")
	x.call("POST", v1+"/apply", "a: [\n", yamlBody()).wantError(http.StatusUnprocessableEntity, "validation_failed")

	// Admin only.
	x.call("POST", v1+"/apply", body, yamlBody(), bearer(x.ingest)).wantError(http.StatusForbidden, "forbidden")
	x.anon("POST", v1+"/apply", body, yamlBody()).wantError(http.StatusUnauthorized, "unauthenticated")
}

func TestExportEndpoint(t *testing.T) {
	x := newSite(t)
	x.createService(serviceDoc("web", ""))
	x.createService(serviceDoc("api", "  relations: [{ type: dependsOn, target: web }]\n"))
	x.putPolicy("echo", manualPolicyNodes)

	r := x.call("GET", v1+"/export", nil).want(http.StatusOK)
	if ct := r.Head.Get("Content-Type"); ct != "application/yaml" {
		t.Fatalf("Content-Type = %q", ct)
	}
	all := r.String()
	if strings.Index(all, "name: api") > strings.Index(all, "name: web") || !strings.Contains(all, "kind: Policy") {
		t.Fatalf("export =\n%s", all)
	}
	// What was exported applies back unchanged.
	for _, it := range x.call("POST", v1+"/apply", all, yamlBody()).want(http.StatusOK).items() {
		if it["action"] != "unchanged" {
			t.Fatalf("round trip = %v", it)
		}
	}

	one := x.call("GET", v1+"/export?kind=resources&name=web", nil).want(http.StatusOK).String()
	if strings.Count(one, "kind:") != 1 || !strings.Contains(one, "name: web") {
		t.Fatalf("export web =\n%s", one)
	}
	if got := x.call("GET", v1+"/export?kind=Policy", nil).want(http.StatusOK).String(); !strings.Contains(got, "kind: Policy") || strings.Contains(got, "kind: Resource") {
		t.Fatalf("export policies =\n%s", got)
	}
	x.call("GET", v1+"/export?kind=host", nil).wantError(http.StatusBadRequest, "bad_request")
	x.call("GET", v1+"/export?name=web", nil).wantError(http.StatusBadRequest, "bad_request")
	x.call("GET", v1+"/export?kind=resource&name=ghost", nil).wantError(http.StatusNotFound, "not_found")
	x.call("GET", v1+"/export", nil, bearer(x.ingest)).wantError(http.StatusForbidden, "forbidden")
}

func TestAnnotationsSurviveStoreAndExport(t *testing.T) {
	x := newSite(t)
	const annot = "lcm.dev/layout"
	doc := "apiVersion: lcm/v2\nkind: Policy\nmetadata:\n  name: laid-out\n  annotations:\n    " + annot + ` : '{"start":{"x":10,"y":20}}'` + "\nspec:\n  nodes:\n" + manualPolicyNodes
	x.call("PUT", v1+"/policies/laid-out", doc, yamlBody()).want(http.StatusCreated)

	got := x.call("GET", v1+"/policies/laid-out", nil).want(http.StatusOK).obj()
	meta := got["document"].(map[string]any)["metadata"].(map[string]any)
	if a, _ := meta["annotations"].(map[string]any); a[annot] != `{"start":{"x":10,"y":20}}` {
		t.Fatalf("stored annotations = %v", meta["annotations"])
	}

	exported := x.call("GET", v1+"/export?kind=policy&name=laid-out", nil).want(http.StatusOK).String()
	if !strings.Contains(exported, annot) {
		t.Fatalf("export lost the annotation:\n%s", exported)
	}
	for _, it := range x.call("POST", v1+"/apply", exported, yamlBody()).want(http.StatusOK).items() {
		if it["action"] != "unchanged" {
			t.Fatalf("round trip = %v", it)
		}
	}
}
