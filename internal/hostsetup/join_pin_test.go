package hostsetup

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/agent"
	"github.com/ACaccel/lcm/internal/agentca"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/enroll"
)

const joinPinServer = "https://lcm.example.org:7950"

var joinPin = agentca.PinPrefix + strings.Repeat("ab", 32)

// pinnedExchange stands in for ExchangeHTTPPinned and records its inputs.
func (jh *joinHost) pinnedExchange(caPEM string) func(context.Context, string, string, string, enroll.AgentInfo) (agent.Joined, []byte, error) {
	return func(_ context.Context, server, pin, code string, info enroll.AgentInfo) (agent.Joined, []byte, error) {
		if server != joinPinServer || pin != joinPin || code != joinCode {
			return agent.Joined{}, nil, context.DeadlineExceeded
		}
		jh.exchanged = append(jh.exchanged, info)
		if jh.refuse {
			return agent.Joined{}, []byte(caPEM), agent.Response{Status: http.StatusUnauthorized, Code: "unauthenticated", Message: "used"}
		}
		return agent.Joined{Credential: joinCredential, MachineID: "m-7", Machine: "edge"}, []byte(caPEM), nil
	}
}

func (jh *joinHost) joinPinned(caPEM string, o JoinOptions) (Result, string, error) {
	jh.t.Helper()
	o.Server, o.CAHash, o.ExchangePinned = joinPinServer, joinPin, jh.pinnedExchange(caPEM)
	o.Exchange = func(context.Context, string, string, enroll.AgentInfo) (agent.Joined, error) {
		jh.t.Error("the unpinned exchange was used with a CA pin")
		return agent.Joined{}, context.Canceled
	}
	return jh.join(o)
}

func TestJoinWithACAPinStoresTheCA(t *testing.T) {
	jh := newJoinHost(t)
	jh.reported()
	const pem = "-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n"
	if _, out, err := jh.joinPinned(pem, JoinOptions{}); err != nil {
		t.Fatalf("join: %v\n%s", err, out)
	}
	ca := jh.fs.get(AgentCA)
	if ca == nil || ca.uid != 0 || ca.gid != 0 || ca.mode.Perm() != 0o644 || string(ca.data) != pem {
		t.Fatalf("ca.pem = %+v", ca)
	}
	var cfg agent.Config
	if err := json.Unmarshal([]byte(jh.fs.content(AgentConfig)), &cfg); err != nil || cfg.Validate() != nil || cfg.CAFile != AgentCA || cfg.Server != joinPinServer {
		t.Fatalf("agent.json = %+v, %v", cfg, err)
	}

	// A rerun after the code was used resumes and keeps the pin.
	jh.refuse = true
	jh.fs.resetOps()
	jh.reported()
	if _, out, err := jh.joinPinned(pem, JoinOptions{}); err != nil || !strings.Contains(out, "resuming") {
		t.Fatalf("rerun: %v\n%s", err, out)
	}
	if err := json.Unmarshal([]byte(jh.fs.content(AgentConfig)), &cfg); err != nil || cfg.CAFile != AgentCA {
		t.Fatalf("agent.json after the rerun = %+v, %v", cfg, err)
	}
}

func TestJoinWithoutAPinUsesTheSystemAuthorities(t *testing.T) {
	jh := newJoinHost(t)
	jh.reported()
	if _, out, err := jh.join(JoinOptions{}); err != nil {
		t.Fatalf("join: %v\n%s", err, out)
	}
	if jh.fs.get(AgentCA) != nil || strings.Contains(jh.fs.content(AgentConfig), "caFile") {
		t.Error("a CA was recorded without --ca-cert-hash")
	}
}

func TestJoinWithACAPinRefusesBeforeChangingAnything(t *testing.T) {
	for name, tc := range map[string]struct {
		o    JoinOptions
		want string
	}{
		"malformed pin": {JoinOptions{CAHash: "sha256:xyz", Server: joinPinServer}, "--ca-cert-hash"},
		"plain http":    {JoinOptions{CAHash: joinPin, Server: "http://127.0.0.1:7950"}, "needs an https --server"},
	} {
		jh := newJoinHost(t)
		tc.o.Exchange = jh.exchange
		tc.o.ExchangePinned = jh.pinnedExchange("x")
		tc.o.Code, tc.o.Version, tc.o.Platform = joinCode, "1.4.0", "linux-amd64"
		if _, err := Join(context.Background(), jh.host, tc.o); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: %v, want %q", name, err, tc.want)
		}
		if len(jh.exchanged) != 0 || len(jh.fs.writes()) != 0 {
			t.Errorf("%s: the code was spent or files were written", name)
		}
	}
}

// lcmChannel serves the join route over TLS with a certificate of a new agent
// CA for host, on a loopback port; it returns the CA and the port.
func lcmChannel(t *testing.T, host string) (*agentca.CA, string) {
	t.Helper()
	clk := clock.Real()
	ca, err := agentca.Open(filepath.Join(t.TempDir(), "ca"), clk)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := agentca.NewServer(ca, host)
	if err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/agent/join", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"credential":"` + joinCredential + `","machineId":"m-7","machine":"edge"}`))
	})
	hs := &http.Server{TLSConfig: srv.TLSConfig(), Handler: mux, ReadHeaderTimeout: time.Second}
	go func() { _ = hs.ServeTLS(l, "", "") }()
	t.Cleanup(func() { _ = hs.Close() })
	_, port, _ := net.SplitHostPort(l.Addr().String())
	return ca, port
}

func TestExchangeHTTPPinnedVerifiesTheServer(t *testing.T) {
	ca, port := lcmChannel(t, "127.0.0.1")
	other, otherPort := lcmChannel(t, "127.0.0.1")
	info := enroll.AgentInfo{Version: "1.4.0", Platform: "linux-amd64", Grants: []string{enroll.GrantMonitor}}
	exchange := func(server, pin string) ([]byte, error) {
		_, pem, err := ExchangeHTTPPinned(context.Background(), server, pin, joinCode, info)
		return pem, err
	}

	pem, err := exchange("https://127.0.0.1:"+port, ca.Pin())
	if err != nil || string(pem) != string(ca.CertPEM()) {
		t.Fatalf("matching pin: %v", err)
	}
	// The wrong hash: the code is never sent, and no CA is returned.
	pem, err = exchange("https://127.0.0.1:"+port, other.Pin())
	if err == nil || pem != nil || !strings.Contains(err.Error(), "pinned key") {
		t.Errorf("wrong hash: %v (CA %q)", err, pem)
	}
	// A server that holds a chain of another CA than the pinned one.
	if pem, err = exchange("https://127.0.0.1:"+otherPort, ca.Pin()); err == nil || pem != nil {
		t.Errorf("a chain signed by another CA: %v", err)
	}
	// The right CA, but the certificate does not name the host asked for.
	if pem, err = exchange("https://localhost:"+port, ca.Pin()); err == nil || pem != nil || !strings.Contains(err.Error(), "not valid for localhost") {
		t.Errorf("wrong host name: %v", err)
	}
	if _, err = exchange("https://127.0.0.1:"+port, "sha256:12"); err == nil {
		t.Error("a malformed pin was accepted")
	}
}

func TestJoinStopsWhenTheServerFailsTheCAPin(t *testing.T) {
	jh := newJoinHost(t)
	jh.fs.resetOps()
	_, _, err := jh.join(JoinOptions{
		Server: joinPinServer, CAHash: joinPin,
		ExchangePinned: func(context.Context, string, string, string, enroll.AgentInfo) (agent.Joined, []byte, error) {
			return agent.Joined{}, nil, errors.New("the server's chain holds no CA certificate with the pinned key")
		},
	})
	if err == nil || !strings.Contains(err.Error(), "verify its CA") || !strings.Contains(err.Error(), "pinned key") {
		t.Fatalf("err = %v", err)
	}
	if w := jh.fs.writes(); len(w) != 0 || jh.fs.get(AgentCA) != nil {
		t.Errorf("a failed pin changed the machine: %v", w)
	}
}
