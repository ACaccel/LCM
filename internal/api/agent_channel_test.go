package api_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/config"
)

const channelURL = "https://lcm.example.net:7950"

// channelSite is a server with the agent channel configured.
func channelSite(t *testing.T, more ...func(*config.Config)) (*site, []byte) {
	t.Helper()
	return newAgentSite(t, append([]func(*config.Config){func(c *config.Config) {
		c.AgentListen = "127.0.0.1:0"
		c.AgentURL = channelURL
	}}, more...)...)
}

// onChannel sends a request to the handler of the agent channel from the
// given peer.
func (x *site) onChannel(method, path, peer string, body any, opts ...opt) *httptest.ResponseRecorder {
	x.t.Helper()
	h := x.app.AgentHandler()
	if h == nil {
		x.t.Fatal("no agent channel")
	}
	var rd io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			x.t.Fatal(err)
		}
		rd = bytes.NewReader(raw)
	}
	r := httptest.NewRequest(method, path, rd)
	for _, o := range opts {
		o(r)
	}
	r.RemoteAddr = peer
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestAgentChannelServesOnlyAgentRoutes(t *testing.T) {
	x, _ := channelSite(t)
	x.remoteMachine("edge")
	code := x.enrollOnChannel("edge")

	for _, p := range []string{"/api/v1/health", "/api/v1/resources", "/api/v1/auth/login", "/api/v1/openapi.yaml", "/", "/assets/app.js"} {
		if w := x.onChannel("GET", p, "198.51.100.7:4000", nil, bearer(x.admin)); w.Code != http.StatusNotFound {
			t.Errorf("GET %s on the channel: %d, want 404", p, w.Code)
		}
	}
	if w := x.onChannel("GET", v1+"/agent/join", "198.51.100.7:4000", nil); w.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET /agent/join on the channel: %d, want 405", w.Code)
	}
	// An API token is not a machine credential.
	if w := x.onChannel("POST", v1+"/agent/report", "198.51.100.7:4000", agentReport(x.clk.Now(), 1), bearer(x.admin)); w.Code != http.StatusUnauthorized {
		t.Errorf("an API token on the agent route: %d", w.Code)
	}
	// The agent routes work from any address by default.
	w := x.onChannel("POST", v1+"/agent/join", "198.51.100.7:4000", map[string]any{"code": code, "agent": agentInfo})
	if w.Code != http.StatusCreated {
		t.Fatalf("join on the channel: %d %s", w.Code, w.Body)
	}
}

func TestAgentChannelIgnoresForwardedHeaders(t *testing.T) {
	// The main listener trusts this proxy; the channel must not. The
	// networks filter the binary download only.
	x, _ := channelSite(t, func(c *config.Config) {
		c.TrustedProxies = []string{"198.51.100.0/24"}
		c.AgentNetworks = []string{"203.0.113.0/24"}
		c.AgentNetworksSet = true
	})
	path := v1 + "/agent/binary/linux-amd64"
	// The peer is outside the allowed networks; the header does not help.
	if w := x.onChannel("GET", path, "198.51.100.7:4000", nil, header("X-Forwarded-For", "203.0.113.9")); w.Code != http.StatusForbidden {
		t.Fatalf("binary from outside the networks with a forwarded header: %d, want 403", w.Code)
	}
	// A peer inside them is accepted whatever the headers say.
	if w := x.onChannel("GET", path, "203.0.113.20:4000", nil, header("X-Forwarded-For", "10.9.9.9")); w.Code != http.StatusOK {
		t.Fatalf("binary from inside the networks: %d", w.Code)
	}
}

func TestAgentChannelBinaryNetworks(t *testing.T) {
	// Not set explicitly: the default tailnet filter belongs to the main
	// listener, the channel serves the binary to every client.
	x, _ := channelSite(t)
	x.remoteMachine("edge")
	enr := x.enrollOnChannel("edge")
	_ = enr
	path := v1 + "/agent/binary/linux-amd64"
	if w := x.onChannel("GET", path, "198.51.100.7:4000", nil); w.Code != http.StatusOK {
		t.Errorf("binary on the channel by default: %d", w.Code)
	}
	if w := x.onChannel("GET", path, "198.51.100.7:4000", nil, header("X-Forwarded-For", "100.64.0.1")); w.Code != http.StatusOK {
		t.Errorf("binary on the channel with a forwarded header: %d", w.Code)
	}
	r := httptest.NewRequest("GET", path, nil)
	r.RemoteAddr = "198.51.100.7:4000"
	w := httptest.NewRecorder()
	x.handler.ServeHTTP(w, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("binary on the main listener from outside the tailnet: %d, want 403", w.Code)
	}

	// An explicit setting applies to the channel as well.
	y, _ := channelSite(t, func(c *config.Config) {
		c.AgentNetworks = []string{"203.0.113.0/24"}
		c.AgentNetworksSet = true
	})
	if w := y.onChannel("GET", path, "198.51.100.7:4000", nil); w.Code != http.StatusForbidden {
		t.Errorf("binary outside LCM_AGENT_NETWORKS: %d, want 403", w.Code)
	}
	if w := y.onChannel("GET", path, "203.0.113.5:4000", nil); w.Code != http.StatusOK {
		t.Errorf("binary inside LCM_AGENT_NETWORKS: %d", w.Code)
	}
}

func TestAgentChannelEnrollmentRule(t *testing.T) {
	x, _ := channelSite(t)
	x.remoteMachine("edge")

	var out enrolled
	x.call("POST", v1+"/resources/edge/enrollments", map[string]any{}).want(http.StatusCreated).decode(&out)
	if !strings.Contains(out.Command, "--ca-cert-hash sha256:") || !strings.Contains(out.Command, "--insecure") ||
		!strings.Contains(out.Command, "host join --server "+channelURL) || !strings.Contains(out.Command, channelURL+"/api/v1/agent/binary/") {
		t.Fatalf("command = %s", out.Command)
	}
	x.call("POST", v1+"/resources/edge/enrollments", map[string]any{"serverUrl": channelURL}).want(http.StatusCreated)
	x.call("POST", v1+"/resources/edge/enrollments", map[string]any{"serverUrl": "https://lcm.tail1234.ts.net:9443"}).wantError(http.StatusUnprocessableEntity, "validation_failed")
}

// enrollOnChannel creates a join code the way the console does with the
// channel on: the server address is the channel's own.
func (x *site) enrollOnChannel(name string) string {
	x.t.Helper()
	var out enrolled
	x.call("POST", v1+"/resources/"+name+"/enrollments", map[string]any{}).want(http.StatusCreated).decode(&out)
	return out.Code
}
