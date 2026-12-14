package agentca

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"sync"

	"github.com/ACaccel/lcm/internal/clock"
)

// Pinned connects to an LCM whose CA is known only by its pin. It accepts a
// server only when the presented chain contains a CA certificate whose
// public key matches the pin and that verifies the server certificate for the
// host name. The CA it saw is kept, so the caller can store it and trust it
// from then on.
type Pinned struct {
	pin   string
	clock clock.Clock

	mu sync.Mutex
	ca *x509.Certificate
}

// NewPinned returns a verifier for pin, "sha256:<hex>".
func NewPinned(pin string, clk clock.Clock) (*Pinned, error) {
	if !ValidPin(pin) {
		return nil, fmt.Errorf("CA pin %q must be sha256: followed by 64 lowercase hexadecimal digits", pin)
	}
	if clk == nil {
		clk = clock.Real()
	}
	return &Pinned{pin: pin, clock: clk}, nil
}

// TLSConfig is the client configuration for a server named serverName.
// Verification is done here instead of by the TLS package because the CA is
// not in any trust store: it is found in the handshake and checked against
// the pin.
func (p *Pinned) TLSConfig(serverName string) *tls.Config {
	return &tls.Config{
		MinVersion: tls.VersionTLS13,
		ServerName: serverName,
		// Verification is replaced by VerifyConnection below, which checks
		// the chain against the pin and the host name.
		InsecureSkipVerify: true, //nolint:gosec // see VerifyConnection
		VerifyConnection: func(cs tls.ConnectionState) error {
			return p.verify(cs.PeerCertificates, serverName)
		},
	}
}

func (p *Pinned) verify(chain []*x509.Certificate, serverName string) error {
	if len(chain) == 0 {
		return errors.New("the server presented no certificate")
	}
	var anchor *x509.Certificate
	inter := x509.NewCertPool()
	for _, c := range chain[1:] {
		if c.IsCA && Pin(c) == p.pin {
			anchor = c
		} else {
			inter.AddCert(c)
		}
	}
	if anchor == nil {
		return fmt.Errorf("the server's chain holds no CA certificate with the pinned key %s: wrong --ca-cert-hash, or this is not the LCM that made the join command", p.pin)
	}
	roots := x509.NewCertPool()
	roots.AddCert(anchor)
	_, err := chain[0].Verify(x509.VerifyOptions{
		DNSName: serverName, Roots: roots, Intermediates: inter, CurrentTime: p.clock.Now(),
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	})
	if err != nil {
		return fmt.Errorf("the server certificate is not valid for %s under the pinned CA: %w", serverName, err)
	}
	p.mu.Lock()
	p.ca = anchor
	p.mu.Unlock()
	return nil
}

// CAPEM is the pinned CA certificate seen in a verified handshake, or nil
// when none was verified.
func (p *Pinned) CAPEM() []byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ca == nil {
		return nil
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: p.ca.Raw})
}
