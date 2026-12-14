package agentca

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/clock"
)

var epoch = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

func readFile(p string) ([]byte, error) {
	return os.ReadFile(p) //nolint:gosec // a file of the test's own temporary tree
}

func writeFile(p string, b []byte, m os.FileMode) error {
	return os.WriteFile(p, b, m) //nolint:gosec // a file of the test's own temporary tree
}

func open(t *testing.T, clk clock.Clock) (*CA, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), DirName)
	ca, err := Open(dir, clk)
	if err != nil {
		t.Fatal(err)
	}
	return ca, dir
}

func TestOpenCreatesOnceAndReuses(t *testing.T) {
	clk := clock.NewFake(epoch)
	ca, dir := open(t, clk)
	for path, mode := range map[string]os.FileMode{dir: 0o700, filepath.Join(dir, CertFile): 0o600, filepath.Join(dir, KeyFile): 0o600} {
		info, err := os.Stat(path)
		if err != nil || info.Mode().Perm() != mode {
			t.Errorf("%s: %v %v, want %04o", path, info, err, mode)
		}
	}
	if !ca.cert.IsCA || ca.cert.NotAfter.Sub(epoch) < 9*365*24*time.Hour || ca.cert.KeyUsage&x509.KeyUsageCertSign == 0 {
		t.Errorf("CA certificate %+v", ca.cert)
	}
	if !ValidPin(ca.Pin()) {
		t.Errorf("pin %q", ca.Pin())
	}
	again, err := Open(dir, clk)
	if err != nil {
		t.Fatal(err)
	}
	if again.Pin() != ca.Pin() || string(again.CertPEM()) != string(ca.CertPEM()) {
		t.Error("a second open replaced the CA")
	}
	// Years later the same files are still used until they expire.
	clk.Advance(5 * 365 * 24 * time.Hour)
	if again, err = Open(dir, clk); err != nil || again.Pin() != ca.Pin() {
		t.Fatalf("reopen after five years: %v", err)
	}
}

func TestOpenRefusesBadFiles(t *testing.T) {
	clk := clock.NewFake(epoch)
	_, dir := open(t, clk)
	cert, key := filepath.Join(dir, CertFile), filepath.Join(dir, KeyFile)
	good, _ := readFile(cert)
	goodKey, _ := readFile(key)
	_, otherDir := open(t, clk)
	otherKey, _ := readFile(filepath.Join(otherDir, KeyFile))

	for name, tc := range map[string]struct {
		mutate func()
		want   string
	}{
		"certificate is garbage": {func() { _ = writeFile(cert, []byte("nope"), 0o600) }, "holds no PEM certificate"},
		"key is garbage":         {func() { _ = writeFile(key, []byte("nope"), 0o600) }, "holds no PEM EC private key"},
		"key of another CA":      {func() { _ = writeFile(key, otherKey, 0o600) }, "does not belong to"},
		"only the key":           {func() { _ = os.Remove(cert) }, "only one of"},
		"only the certificate":   {func() { _ = os.Remove(key) }, "only one of"},
		"expired": {func() {
			clk.Advance(CAValidity + 24*time.Hour)
		}, "expired on"},
	} {
		_ = writeFile(cert, good, 0o600)
		_ = writeFile(key, goodKey, 0o600)
		clk = clock.NewFake(epoch)
		tc.mutate()
		_, err := Open(dir, clk)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: %v, want %q", name, err, tc.want)
			continue
		}
		if !strings.Contains(err.Error(), cert) || !strings.Contains(err.Error(), key) || !strings.Contains(err.Error(), "join again") {
			t.Errorf("%s: the message does not name the files and the consequence: %v", name, err)
		}
	}
	// A failed open never touches the files.
	_ = writeFile(cert, []byte("nope"), 0o600)
	_, _ = Open(dir, clock.NewFake(epoch))
	if got, _ := readFile(cert); string(got) != "nope" {
		t.Error("a bad CA certificate was replaced")
	}
}

func leaf(t *testing.T, s *Server) *x509.Certificate {
	t.Helper()
	c, err := s.TLSConfig().GetCertificate(nil)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(c.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	return cert
}

func TestServerCertificateNames(t *testing.T) {
	ca, _ := open(t, clock.NewFake(epoch))
	s, err := NewServer(ca, "lcm.example.org")
	if err != nil {
		t.Fatal(err)
	}
	c := leaf(t, s)
	if len(c.DNSNames) != 1 || c.DNSNames[0] != "lcm.example.org" || len(c.IPAddresses) != 0 {
		t.Errorf("DNS SAN: %v %v", c.DNSNames, c.IPAddresses)
	}
	if c.NotAfter.Sub(epoch) > ServerValidity+time.Minute || c.NotAfter.Sub(epoch) < ServerValidity-time.Minute {
		t.Errorf("validity until %s", c.NotAfter)
	}
	for _, host := range []string{"192.0.2.7", "2001:db8::7"} {
		s, err := NewServer(ca, host)
		if err != nil {
			t.Fatal(err)
		}
		c := leaf(t, s)
		if len(c.DNSNames) != 0 || len(c.IPAddresses) != 1 || !c.IPAddresses[0].Equal(net.ParseIP(host)) {
			t.Errorf("%s: %v %v", host, c.DNSNames, c.IPAddresses)
		}
	}
}

func TestServerRenewal(t *testing.T) {
	clk := clock.NewFake(epoch)
	ca, _ := open(t, clk)
	s, err := NewServer(ca, "lcm.example.org")
	if err != nil {
		t.Fatal(err)
	}
	first := leaf(t, s)

	clk.Advance(59 * 24 * time.Hour) // 31 days left
	if renewed, err := s.Renew(); err != nil || renewed {
		t.Fatalf("renewed with 31 days left: %v %v", renewed, err)
	}
	clk.Advance(2 * 24 * time.Hour) // 29 days left
	if renewed, err := s.Renew(); err != nil || !renewed {
		t.Fatalf("not renewed with 29 days left: %v %v", renewed, err)
	}
	second := leaf(t, s)
	if second.SerialNumber.Cmp(first.SerialNumber) == 0 || !second.NotAfter.After(first.NotAfter) {
		t.Errorf("the certificate did not change: %s -> %s", first.NotAfter, second.NotAfter)
	}
	if !s.NotAfter().Equal(second.NotAfter) {
		t.Error("NotAfter does not follow the certificate")
	}
	if renewed, _ := s.Renew(); renewed {
		t.Error("renewed twice in a row")
	}
}

// serveTLS accepts connections on loopback with cfg and completes their
// handshakes; httptest would add its own certificate.
func serveTLS(t *testing.T, cfg *tls.Config) string {
	t.Helper()
	l, err := tls.Listen("tcp", "127.0.0.1:0", cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				_ = c.(*tls.Conn).Handshake()
				_ = c.Close()
			}()
		}
	}()
	return l.Addr().String()
}

func get(t *testing.T, cfg *tls.Config, addr string) error {
	t.Helper()
	conn, err := tls.Dial("tcp", addr, cfg)
	if err != nil {
		return err
	}
	return conn.Close()
}

func TestPinnedVerification(t *testing.T) {
	clk := clock.NewFake(epoch)
	ca, _ := open(t, clk)
	s, err := NewServer(ca, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	addr := serveTLS(t, s.TLSConfig())

	p, err := NewPinned(ca.Pin(), clk)
	if err != nil {
		t.Fatal(err)
	}
	if p.CAPEM() != nil {
		t.Error("a CA before any handshake")
	}
	if err := get(t, p.TLSConfig("127.0.0.1"), addr); err != nil {
		t.Fatalf("matching pin: %v", err)
	}
	block, _ := pem.Decode(p.CAPEM())
	if block == nil || string(block.Bytes) != string(ca.cert.Raw) {
		t.Error("the CA seen in the handshake is not the CA")
	}

	wrong, _ := NewPinned(PinPrefix+strings.Repeat("0", 64), clk)
	if err := get(t, wrong.TLSConfig("127.0.0.1"), addr); err == nil || !strings.Contains(err.Error(), "pinned key") {
		t.Errorf("wrong pin: %v", err)
	}
	if wrong.CAPEM() != nil {
		t.Error("a CA was kept after a failed verification")
	}
	if err := get(t, p.TLSConfig("lcm.example.org"), addr); err == nil || !strings.Contains(err.Error(), "not valid for lcm.example.org") {
		t.Errorf("wrong host name: %v", err)
	}

	// A server that presents a CA with the pinned name but another key, and
	// one whose certificate another CA signed.
	otherCA, _ := open(t, clk)
	otherSrv, _ := NewServer(otherCA, "127.0.0.1")
	if err := get(t, p.TLSConfig("127.0.0.1"), serveTLS(t, otherSrv.TLSConfig())); err == nil {
		t.Error("a chain of another CA was accepted")
	}

	// A leaf the pinned CA signed but whose chain carries no CA at all.
	leafOnly := s.TLSConfig()
	bare := &tls.Config{MinVersion: tls.VersionTLS13, GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
		c, _ := leafOnly.GetCertificate(nil)
		return &tls.Certificate{Certificate: c.Certificate[:1], PrivateKey: c.PrivateKey}, nil
	}}
	bareAddr := serveTLS(t, bare)
	if err := get(t, p.TLSConfig("127.0.0.1"), bareAddr); err == nil || !strings.Contains(err.Error(), "pinned key") {
		t.Errorf("chain without the CA: %v", err)
	}

	// An expired server certificate fails even under the right CA.
	clk.Advance(ServerValidity + 24*time.Hour)
	if err := get(t, p.TLSConfig("127.0.0.1"), addr); err == nil {
		t.Error("an expired certificate was accepted")
	}

	if _, err := NewPinned("sha256:abc", clk); err == nil {
		t.Error("a malformed pin was accepted")
	}
}
