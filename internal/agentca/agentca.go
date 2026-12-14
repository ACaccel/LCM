// Package agentca is the certificate authority of LCM's agent channel: the
// TLS listener that remote machines reach LCM on without Tailscale or a
// public certificate. LCM creates one CA key and certificate once, issues
// its server certificate from it and renews that certificate before it
// expires. Remote machines trust exactly that CA, which they learn from the
// SHA-256 of its public key in the join command (the convention of
// "kubeadm join --discovery-token-ca-cert-hash").
//
// There are no client certificates: a machine authenticates with its own
// bearer credential over this channel. The CA is never replaced
// automatically, because every joined machine pins it.
package agentca

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"math/big"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"

	"github.com/ACaccel/lcm/internal/clock"
)

// Names of the directory below the data directory and of its files.
const (
	DirName  = "agent-ca"
	CertFile = "ca.pem"
	KeyFile  = "ca.key"
)

const (
	// CAValidity is how long the CA certificate is valid.
	CAValidity = 10 * 365 * 24 * time.Hour
	// ServerValidity is how long an issued server certificate is valid,
	// and RenewBefore how long before its end it is replaced.
	ServerValidity = 90 * 24 * time.Hour
	RenewBefore    = 30 * 24 * time.Hour
	// backdate covers clock differences between LCM and the machines.
	backdate = 5 * time.Minute

	// PinPrefix starts a pin: "sha256:" and the hex digest.
	PinPrefix = "sha256:"
)

var pinPattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// ValidPin reports whether s has the form of a CA pin.
func ValidPin(s string) bool { return pinPattern.MatchString(s) }

// Pin returns the pin of a CA certificate: the SHA-256 of its
// SubjectPublicKeyInfo, which stays the same when the certificate is reissued
// for the same key.
func Pin(cert *x509.Certificate) string {
	sum := sha256.Sum256(cert.RawSubjectPublicKeyInfo)
	return PinPrefix + hex.EncodeToString(sum[:])
}

// CA is LCM's agent CA.
type CA struct {
	cert    *x509.Certificate
	certPEM []byte
	key     *ecdsa.PrivateKey
	clock   clock.Clock
}

// Open loads the CA from dir, or creates it when neither file exists. A
// missing, unreadable, expired or inconsistent CA is an error that names the
// files to remove to start over: LCM never replaces a CA by itself, since
// joined machines trust it by its key.
func Open(dir string, clk clock.Clock) (*CA, error) {
	if clk == nil {
		clk = clock.Real()
	}
	certPath, keyPath := filepath.Join(dir, CertFile), filepath.Join(dir, KeyFile)
	_, certErr := os.Stat(certPath)
	_, keyErr := os.Stat(keyPath)
	switch {
	case errors.Is(certErr, fs.ErrNotExist) && errors.Is(keyErr, fs.ErrNotExist):
		return create(dir, clk)
	case errors.Is(certErr, fs.ErrNotExist) != errors.Is(keyErr, fs.ErrNotExist):
		return nil, fmt.Errorf("agent CA: only one of %s and %s exists; restore the missing file from a backup, or remove the other to start over (remote machines then need to join again)", certPath, keyPath)
	}
	ca, err := load(certPath, keyPath, clk)
	if err != nil {
		return nil, fmt.Errorf("agent CA: %w; restore both files from a backup, or remove %s and %s to start over (remote machines then need to join again)", err, certPath, keyPath)
	}
	return ca, nil
}

func create(dir string, clk clock.Clock) (*CA, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("agent CA: %w", err)
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, err := newSerial()
	if err != nil {
		return nil, err
	}
	now := clk.Now()
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "LCM agent CA"},
		NotBefore:             now.Add(-backdate),
		NotAfter:              now.Add(CAValidity),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLen:            0,
		MaxPathLenZero:        true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, fmt.Errorf("agent CA: %w", err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	// The certificate is written last: a crash in between leaves a key
	// alone, which Open reports instead of silently replacing.
	if err := writeNew(filepath.Join(dir, KeyFile), keyPEM); err != nil {
		return nil, err
	}
	if err := writeNew(filepath.Join(dir, CertFile), certPEM); err != nil {
		return nil, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, err
	}
	return &CA{cert: cert, certPEM: certPEM, key: key, clock: clk}, nil
}

// writeNew creates a file with mode 0600 and never replaces one.
func writeNew(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) //nolint:gosec // a fixed name below the CA directory
	if err != nil {
		return fmt.Errorf("agent CA: %w", err)
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("agent CA: write %s: %w", path, err)
	}
	return nil
}

func load(certPath, keyPath string, clk clock.Clock) (*CA, error) {
	certPEM, err := os.ReadFile(certPath) //nolint:gosec // the CA file below the data directory
	if err != nil {
		return nil, err
	}
	keyPEM, err := os.ReadFile(keyPath) //nolint:gosec // the CA file below the data directory
	if err != nil {
		return nil, err
	}
	certBlock, _ := pem.Decode(certPEM)
	if certBlock == nil || certBlock.Type != "CERTIFICATE" {
		return nil, fmt.Errorf("%s holds no PEM certificate", certPath)
	}
	cert, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", certPath, err)
	}
	keyBlock, _ := pem.Decode(keyPEM)
	if keyBlock == nil || keyBlock.Type != "EC PRIVATE KEY" {
		return nil, fmt.Errorf("%s holds no PEM EC private key", keyPath)
	}
	key, err := x509.ParseECPrivateKey(keyBlock.Bytes)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", keyPath, err)
	}
	pub, ok := cert.PublicKey.(*ecdsa.PublicKey)
	switch {
	case !cert.IsCA:
		return nil, fmt.Errorf("%s is not a CA certificate", certPath)
	case !ok || !pub.Equal(&key.PublicKey):
		return nil, fmt.Errorf("%s does not belong to %s", certPath, keyPath)
	case !clk.Now().Before(cert.NotAfter):
		return nil, fmt.Errorf("the CA certificate expired on %s", cert.NotAfter.UTC().Format(time.DateOnly))
	}
	return &CA{cert: cert, certPEM: certPEM, key: key, clock: clk}, nil
}

// CertPEM is the CA certificate in PEM form, as remote machines store it.
func (c *CA) CertPEM() []byte { return append([]byte(nil), c.certPEM...) }

// Pin is the pin remote machines check the CA against.
func (c *CA) Pin() string { return Pin(c.cert) }

// NotAfter is when the CA certificate expires.
func (c *CA) NotAfter() time.Time { return c.cert.NotAfter }

func newSerial() (*big.Int, error) {
	n, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		return nil, err
	}
	return n.Add(n, big.NewInt(1)), nil
}

// Server holds the listener's current certificate, issued by the CA for one
// host name or IP address, and replaces it before it expires.
type Server struct {
	ca   *CA
	host string

	mu       sync.RWMutex
	current  *tls.Certificate
	notAfter time.Time
}

// NewServer issues the first server certificate for host, a DNS name or an
// IP address, the host of LCM_AGENT_URL.
func NewServer(ca *CA, host string) (*Server, error) {
	s := &Server{ca: ca, host: host}
	if err := s.issue(); err != nil {
		return nil, err
	}
	return s, nil
}

// issue creates a certificate with a fresh key; the key is never stored.
func (s *Server) issue() error {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	serial, err := newSerial()
	if err != nil {
		return err
	}
	now := s.ca.clock.Now()
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: s.host},
		NotBefore:             now.Add(-backdate),
		NotAfter:              now.Add(ServerValidity),
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
	}
	if ip, err := netip.ParseAddr(s.host); err == nil {
		tmpl.IPAddresses = append(tmpl.IPAddresses, ip.AsSlice())
	} else {
		tmpl.DNSNames = []string{s.host}
	}
	if tmpl.NotAfter.After(s.ca.cert.NotAfter) {
		tmpl.NotAfter = s.ca.cert.NotAfter
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, s.ca.cert, &key.PublicKey, s.ca.key)
	if err != nil {
		return fmt.Errorf("agent CA: issue the server certificate: %w", err)
	}
	// The CA certificate follows the leaf, so a client that has only the pin
	// can read the CA from the handshake.
	cert := &tls.Certificate{Certificate: [][]byte{der, s.ca.cert.Raw}, PrivateKey: key}
	s.mu.Lock()
	s.current, s.notAfter = cert, tmpl.NotAfter
	s.mu.Unlock()
	return nil
}

// Renew replaces the server certificate when less than RenewBefore of its
// validity remains. It reports whether it did.
func (s *Server) Renew() (bool, error) {
	s.mu.RLock()
	left := s.notAfter.Sub(s.ca.clock.Now())
	s.mu.RUnlock()
	if left >= RenewBefore {
		return false, nil
	}
	return true, s.issue()
}

// NotAfter is when the current server certificate expires.
func (s *Server) NotAfter() time.Time {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.notAfter
}

// TLSConfig is the listener's configuration; a renewed certificate is used
// by the next handshake without a restart.
func (s *Server) TLSConfig() *tls.Config {
	return &tls.Config{
		MinVersion: tls.VersionTLS13,
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
			s.mu.RLock()
			defer s.mu.RUnlock()
			return s.current, nil
		},
	}
}
