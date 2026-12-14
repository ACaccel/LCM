package agent_test

import (
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/agent"
	"github.com/ACaccel/lcm/internal/agentca"
	"github.com/ACaccel/lcm/internal/clock"
)

// channel serves "ok" over TLS on loopback with a certificate of a fresh
// agent CA, and returns the server's port and the CA file.
func channel(t *testing.T, host string) (port, caFile string) {
	t.Helper()
	dir := t.TempDir()
	ca, err := agentca.Open(filepath.Join(dir, "ca"), clock.Real())
	if err != nil {
		t.Fatal(err)
	}
	srv, err := agentca.NewServer(ca, host)
	if err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", "0"))
	if err != nil {
		t.Fatal(err)
	}
	hs := &http.Server{
		TLSConfig:         srv.TLSConfig(),
		ReadHeaderTimeout: time.Second,
		Handler:           http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) }),
	}
	go func() { _ = hs.ServeTLS(l, "", "") }()
	t.Cleanup(func() { _ = hs.Close() })
	caFile = filepath.Join(dir, "ca.pem")
	if err := os.WriteFile(caFile, ca.CertPEM(), 0o600); err != nil {
		t.Fatal(err)
	}
	_, port, _ = net.SplitHostPort(l.Addr().String())
	return port, caFile
}

func TestClientTrustsOnlyTheConfiguredCA(t *testing.T) {
	port, caFile := channel(t, "127.0.0.1")
	url := "https://127.0.0.1:" + port + "/"

	hc, err := agent.NewHTTPClientFor(agent.Config{CAFile: caFile})
	if err != nil {
		t.Fatal(err)
	}
	resp, err := hc.Get(url) //nolint:noctx // a loopback test server
	if err != nil {
		t.Fatalf("with the CA: %v", err)
	}
	_ = resp.Body.Close()

	// The system's authorities do not know the CA.
	if _, err := agent.NewHTTPClient().Get(url); err == nil { //nolint:noctx,bodyclose // fails before a response
		t.Error("the system roots accepted a private CA")
	}

	// Another CA's file does not make this server trusted.
	_, otherCA := channel(t, "127.0.0.1")
	other, err := agent.NewHTTPClientFor(agent.Config{CAFile: otherCA})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Get(url); err == nil { //nolint:noctx,bodyclose // fails before a response
		t.Error("a certificate of another CA was accepted")
	}

	// The host name is still checked: this certificate is for 127.0.0.1.
	if _, err := hc.Get("https://localhost:" + port + "/"); err == nil { //nolint:noctx,bodyclose // fails before a response
		t.Error("a certificate for another host name was accepted")
	}

	// No redirects are followed and no proxy is used, as without a CA.
	if hc.CheckRedirect == nil || hc.Transport.(*http.Transport).Proxy != nil {
		t.Error("redirects or the environment's proxy are not disabled")
	}

	if _, err := agent.NewHTTPClientFor(agent.Config{CAFile: filepath.Join(t.TempDir(), "missing.pem")}); err == nil {
		t.Error("a missing CA file was accepted")
	}
	bad := filepath.Join(t.TempDir(), "bad.pem")
	if err := os.WriteFile(bad, []byte("not pem"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := agent.NewHTTPClientFor(agent.Config{CAFile: bad}); err == nil || !strings.Contains(err.Error(), "no PEM certificate") {
		t.Errorf("a file without a certificate: %v", err)
	}
}

func TestConfigValidatesCAFile(t *testing.T) {
	base := agent.Config{Server: "https://lcm.example.org:7950", MachineID: "m-1", Grants: []string{"monitor"}}
	if err := base.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"ca.pem", "/etc/lcm-agent/../ca.pem", "/etc/lcm agent/ca.pem"} {
		c := base
		c.CAFile = p
		if err := c.Validate(); err == nil || !strings.Contains(err.Error(), "caFile") {
			t.Errorf("%q: %v", p, err)
		}
	}
	c := base
	c.CAFile = "/etc/lcm-agent/ca.pem"
	if err := c.Validate(); err != nil || !strings.Contains(string(c.Marshal()), `"caFile": "/etc/lcm-agent/ca.pem"`) {
		t.Errorf("a good path: %v\n%s", err, c.Marshal())
	}
	if strings.Contains(string(base.Marshal()), "caFile") {
		t.Error("an empty caFile is written")
	}
}
