package agent

import (
	"context"
	"errors"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

type scripted struct {
	status int
	err    error
	got    *http.Request
}

func (s *scripted) RoundTrip(r *http.Request) (*http.Response, error) {
	s.got = r
	if s.err != nil {
		return nil, s.err
	}
	w := httptest.NewRecorder()
	w.WriteHeader(s.status)
	_, _ = w.WriteString(`{"accepted":true,"duplicate":false}`)
	return w.Result(), nil
}

func relayWith(t *testing.T, up *scripted) Relay {
	t.Helper()
	c, err := NewClient("https://lcm.example:9443", testCredential, &http.Client{Transport: up}, "1")
	if err != nil {
		t.Fatal(err)
	}
	return Relay{Token: "relay-token-1", Client: c}
}

func relayPost(rl Relay, path, token, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	rl.ServeHTTP(w, r)
	return w
}

func TestRelayForwardsWithTheMachineCredential(t *testing.T) {
	up := &scripted{status: http.StatusAccepted}
	rl := relayWith(t, up)
	w := relayPost(rl, "/api/v1/hooks/security", "relay-token-1", `{"eventId":"e"}`)
	if w.Code != http.StatusAccepted || up.got.URL.String() != "https://lcm.example:9443/api/v1/agent/security/events" ||
		up.got.Header.Get("Authorization") != "Bearer "+testCredential || !strings.Contains(w.Body.String(), `"accepted":true`) {
		t.Fatalf("forward: %d %s to %v", w.Code, w.Body.String(), up.got.URL)
	}
	relayPost(rl, "/api/v1/hooks/security/traffic", "relay-token-1", `{}`)
	if up.got.URL.Path != "/api/v1/agent/security/traffic" {
		t.Fatalf("traffic went to %s", up.got.URL.Path)
	}
}

func TestRelayRefusesBeforeForwarding(t *testing.T) {
	up := &scripted{status: http.StatusAccepted}
	rl := relayWith(t, up)
	for name, tc := range map[string]struct {
		path, token, body string
		want              int
	}{
		"no token":    {"/api/v1/hooks/security", "", "{}", http.StatusUnauthorized},
		"wrong token": {"/api/v1/hooks/security", "relay-token-2", "{}", http.StatusUnauthorized},
		"credential":  {"/api/v1/hooks/security", testCredential, "{}", http.StatusUnauthorized},
		"too large":   {"/api/v1/hooks/security", "relay-token-1", strings.Repeat("a", relayMaxBody+1), http.StatusRequestEntityTooLarge},
		"other path":  {"/api/v1/agent/report", "relay-token-1", "{}", http.StatusNotFound},
	} {
		if w := relayPost(rl, tc.path, tc.token, tc.body); w.Code != tc.want {
			t.Errorf("%s: %d, want %d", name, w.Code, tc.want)
		}
	}
	if up.got != nil {
		t.Fatal("a refused request was forwarded")
	}
	if w := relayPost(Relay{Client: rl.Client}, "/api/v1/hooks/security", "", "{}"); w.Code != http.StatusUnauthorized {
		t.Fatal("a relay without a token accepted a request without one")
	}
	r := httptest.NewRequest("GET", "/api/v1/hooks/security", nil)
	w := httptest.NewRecorder()
	rl.ServeHTTP(w, r)
	if w.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET = %d", w.Code)
	}
}

func TestRelayKeepsTheCollectorsQueueOnFailures(t *testing.T) {
	// Permanent refusals pass through, so the collector drops the item;
	// everything else is 503, so it retries later.
	for status, want := range map[int]int{
		http.StatusConflict: http.StatusConflict, http.StatusUnprocessableEntity: http.StatusUnprocessableEntity,
		http.StatusBadRequest: http.StatusBadRequest, http.StatusRequestEntityTooLarge: http.StatusRequestEntityTooLarge,
		http.StatusUnauthorized: http.StatusServiceUnavailable, http.StatusForbidden: http.StatusServiceUnavailable,
		http.StatusInternalServerError: http.StatusServiceUnavailable, http.StatusTooManyRequests: http.StatusServiceUnavailable,
	} {
		if w := relayPost(relayWith(t, &scripted{status: status}), "/api/v1/hooks/security", "relay-token-1", "{}"); w.Code != want {
			t.Errorf("upstream %d: relay %d, want %d", status, w.Code, want)
		}
	}
	if w := relayPost(relayWith(t, &scripted{err: errors.New("down")}), "/api/v1/hooks/security", "relay-token-1", "{}"); w.Code != http.StatusServiceUnavailable {
		t.Errorf("unreachable: %d", w.Code)
	}
}

// socketDir is a private directory with a path short enough for a Unix
// socket address.
func socketDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "lcmr")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	if len(dir) > 80 {
		t.Skipf("temporary directory %s is too long for a socket path", dir)
	}
	return dir
}

func unixClient(path string) *http.Client {
	return &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "unix", path)
	}}}
}

func TestServeRelayOnAPrivateSocket(t *testing.T) {
	up := &scripted{status: http.StatusAccepted}
	rl := relayWith(t, up)
	path := filepath.Join(socketDir(t), "relay.sock")
	ln, err := BindRelay(path)
	if err != nil {
		t.Fatal(err)
	}
	if info, err := os.Lstat(path); err != nil || info.Mode().Type() != fs.ModeSocket || info.Mode().Perm() != 0o600 {
		t.Fatalf("socket = %v, %v", info, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ServeRelay(ctx, ln, rl) }()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "http://relay/api/v1/hooks/security", strings.NewReader(`{"eventId":"e"}`))
	req.Header.Set("Authorization", "Bearer relay-token-1")
	resp, err := unixClient(path).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted || up.got == nil || up.got.URL.Path != "/api/v1/agent/security/events" {
		t.Fatalf("relayed %d to %v", resp.StatusCode, up.got)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("serve: %v", err)
	}
	if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("the socket stayed: %v", err)
	}
	ln, err = BindRelay(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := ServeRelay(context.Background(), ln, Relay{Client: rl.Client}); err == nil {
		t.Error("served without a token")
	}
}

func TestBindRelayRefusesPlacesOthersReach(t *testing.T) {
	dir := socketDir(t)
	open := filepath.Join(dir, "open")
	if err := os.Mkdir(open, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(open, 0o755); err != nil { //nolint:gosec // a directory others can enter is what the test refuses
		t.Fatal(err)
	}
	private := filepath.Join(dir, "private")
	if err := os.Mkdir(private, 0o700); err != nil {
		t.Fatal(err)
	}
	linked := filepath.Join(dir, "linked")
	if err := os.Symlink(private, linked); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(private, "file"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		filepath.Join(open, "relay.sock"), filepath.Join(linked, "relay.sock"), filepath.Join(private, "file"),
		filepath.Join(private, "missing", "relay.sock"), "relay.sock", private + "/../private/relay.sock",
	} {
		if ln, err := BindRelay(path); err == nil {
			_ = ln.Close()
			t.Errorf("%s accepted", path)
		}
	}
	// A stale socket of this account is replaced.
	path := filepath.Join(private, "relay.sock")
	stale, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	stale.(*net.UnixListener).SetUnlinkOnClose(false)
	_ = stale.Close()
	ln, err := BindRelay(path)
	if err != nil {
		t.Fatalf("stale socket: %v", err)
	}
	_ = ln.Close()
}

func TestInheritedRelay(t *testing.T) {
	path := filepath.Join(socketDir(t), "relay.sock")
	env := func(vars map[string]string) func(string) string {
		return func(k string) string { return vars[k] }
	}
	const pid = 4242
	for name, vars := range map[string]map[string]string{
		"none":          {},
		"other process": {"LISTEN_PID": "1", "LISTEN_FDS": "1", "LISTEN_FDNAMES": RelaySocketName},
	} {
		if ln, err := InheritedRelay(path, env(vars), pid); ln != nil || err != nil {
			t.Errorf("%s: %v, %v", name, ln, err)
		}
	}
	// The socket systemd would pass, at a descriptor of this process.
	ul, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ul.Close() }()
	// pass puts a duplicate of the socket at a fresh descriptor, as
	// systemd would; InheritedRelay owns it once it gets to the socket.
	pass := func() int {
		f, err := ul.File()
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = f.Close() }()
		fd, err := syscall.Dup(int(f.Fd()))
		if err != nil {
			t.Fatal(err)
		}
		listenFDsStart = fd
		return fd
	}
	defer func(prev int) { listenFDsStart = prev }(listenFDsStart)
	for name, tc := range map[string]struct {
		vars  map[string]string
		path  string
		taken bool
	}{
		"count":      {map[string]string{"LISTEN_PID": "4242", "LISTEN_FDS": "x"}, path, false},
		"no name":    {map[string]string{"LISTEN_PID": "4242", "LISTEN_FDS": "1", "LISTEN_FDNAMES": "other"}, path, false},
		"other path": {map[string]string{"LISTEN_PID": "4242", "LISTEN_FDS": "1", "LISTEN_FDNAMES": RelaySocketName}, "/run/other/relay.sock", true},
	} {
		fd := pass()
		if ln, err := InheritedRelay(tc.path, env(tc.vars), pid); err == nil {
			_ = ln.Close()
			t.Errorf("%s: accepted", name)
		}
		if !tc.taken {
			_ = syscall.Close(fd)
		}
	}
	pass()
	ln, err := InheritedRelay(path, env(map[string]string{"LISTEN_PID": "4242", "LISTEN_FDS": "1", "LISTEN_FDNAMES": RelaySocketName}), pid)
	if err != nil || ln == nil || ln.Addr().String() != path {
		t.Fatalf("inherited = %v, %v", ln, err)
	}
	_ = ln.Close()
	if _, err := os.Lstat(path); err != nil {
		t.Fatal("closing the inherited socket removed systemd's path")
	}
}

func TestConfigValidation(t *testing.T) {
	good := Config{Server: "https://lcm.example:9443", MachineID: "m-1", Machine: "edge", Relay: DefaultRelay, Grants: []string{"monitor", "security"}}
	if err := good.Validate(); err != nil {
		t.Fatal(err)
	}
	for name, mod := range map[string]func(*Config){
		"server":         func(c *Config) { c.Server = "http://lcm.example" },
		"machine id":     func(c *Config) { c.MachineID = "a b" },
		"relay address":  func(c *Config) { c.Relay = "127.0.0.1:7801" },
		"relative relay": func(c *Config) { c.Relay = "run/relay.sock" },
		"unclean relay":  func(c *Config) { c.Relay = "/run/lcm-agent/../relay.sock" },
		"long relay":     func(c *Config) { c.Relay = "/" + strings.Repeat("a", 107) },
		"odd relay":      func(c *Config) { c.Relay = "/run/lcm agent/relay.sock" },
		"relay grant":    func(c *Config) { c.Grants = []string{"monitor"} },
		"unknown grant":  func(c *Config) { c.Grants = []string{"monitor", "root"} },
		"repeated grant": func(c *Config) { c.Grants = []string{"monitor", "monitor"} },
	} {
		c := good
		mod(&c)
		if err := c.Validate(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "agent.json")
	if err := os.WriteFile(path, good.Marshal(), 0o600); err != nil {
		t.Fatal(err)
	}
	if c, err := LoadConfig(path); err != nil || c.Relay != DefaultRelay {
		t.Fatalf("load = %+v, %v", c, err)
	}
	if err := os.WriteFile(path, []byte(`{"server":"https://lcm.example","machineId":"m","grants":[],"extra":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadConfig(path); err == nil {
		t.Fatal("unknown field accepted")
	}
	if RelayEndpoint(DefaultRelay) != "unix:/run/lcm-agent/relay.sock" {
		t.Fatal(RelayEndpoint(DefaultRelay))
	}
}

func TestReadSecret(t *testing.T) {
	dir := t.TempDir()
	for content, ok := range map[string]bool{
		testCredential + "\n": true, "": false, "two words": false, strings.Repeat("a", maxSecretBytes+1): false, "bad\x00byte": false,
	} {
		path := filepath.Join(dir, "s")
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		if s, err := ReadSecret(path); (err == nil) != ok || (ok && s != testCredential) {
			t.Errorf("%q: %q, %v", content, s, err)
		}
	}
}

func TestClientFollowsNoRedirectAndNoProxy(t *testing.T) {
	hc := NewHTTPClient()
	if hc.Transport.(*http.Transport).Proxy != nil {
		t.Fatal("the agent must not use a proxy from the environment")
	}
	if hc.CheckRedirect(nil, nil) != http.ErrUseLastResponse { //nolint:errorlint // the sentinel itself is returned
		t.Fatal("the agent must not follow redirects")
	}
	if _, err := NewClient("http://lcm.example", testCredential, nil, "1"); err == nil {
		t.Fatal("plain http to a remote server accepted")
	}
}
