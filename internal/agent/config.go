// Package agent is the agent of a remote machine: it observes the machine
// it runs on and pushes the observations to LCM with the machine's own
// credential, and relays the security collector's reports. It changes
// nothing on the machine and needs no privileges beyond reading the
// journal.
package agent

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/ACaccel/lcm/internal/enroll"
)

// Default locations of an agent installed by `lcm host join`.
const (
	DefaultConfigPath = "/etc/lcm-agent/agent.json"
	DefaultStateDir   = "/var/lib/lcm-agent"
	// CredentialName and RelayTokenName are the file names in the
	// configuration directory and, through LoadCredential, in the
	// service's $CREDENTIALS_DIRECTORY.
	CredentialName = "credential"
	RelayTokenName = "relay-token"
	// DefaultRelay is the Unix socket of the collector relay on a machine
	// that joined with `lcm host join --security`. systemd creates it
	// (lcm-agent.socket) in a root-owned directory, owned by root and the
	// collector's group, and hands it to the agent.
	DefaultRelay = "/run/lcm-agent/relay.sock"
	// RelaySocketName is the name systemd gives the relay socket
	// (FileDescriptorName=).
	RelaySocketName = "relay"
	// maxSecretBytes bounds the credential and token files.
	maxSecretBytes = 4096
)

// Config is the root-owned agent configuration `lcm host join` writes. It
// names what the machine's administrator granted; LCM can read it but
// never widen it.
type Config struct {
	// Server is LCM's address, https://host[:port].
	Server string `json:"server"`
	// MachineID and Machine are the machine resource the credential
	// belongs to, for display and for the security collector.
	MachineID string `json:"machineId"`
	Machine   string `json:"machine"`
	// Relay is the absolute path of the Unix socket the collector relay
	// serves on; empty runs no relay.
	Relay string `json:"relay,omitempty"`
	// Grants are the management items granted on this machine.
	Grants []string `json:"grants"`
	// CAFile is the absolute path of the CA certificate the agent trusts
	// instead of the system's authorities: the CA of LCM's agent channel,
	// pinned when the machine joined. Empty uses the system's authorities.
	CAFile string `json:"caFile,omitempty"`
}

// Validate checks the configuration before anything uses it.
func (c Config) Validate() error {
	var errs []error
	if _, err := enroll.ParseServerURL(c.Server); err != nil {
		errs = append(errs, err)
	}
	if c.MachineID == "" || len(c.MachineID) > 100 || strings.ContainsFunc(c.MachineID, func(r rune) bool { return r <= ' ' || r > '~' }) {
		errs = append(errs, errors.New("machineId must be 1 to 100 printable characters"))
	}
	if len(c.Machine) > 253 {
		errs = append(errs, errors.New("machine name is too long"))
	}
	if c.CAFile != "" && (!filepath.IsAbs(c.CAFile) || filepath.Clean(c.CAFile) != c.CAFile || strings.ContainsFunc(c.CAFile, func(r rune) bool { return r <= ' ' || r > '~' })) {
		errs = append(errs, fmt.Errorf("caFile %q must be an absolute, clean path of plain characters", c.CAFile))
	}
	if c.Relay != "" {
		if err := validRelay(c.Relay); err != nil {
			errs = append(errs, err)
		}
	}
	info := enroll.AgentInfo{Version: "x", Platform: "linux-x", Grants: c.Grants}
	if err := info.Validate(); err != nil {
		errs = append(errs, fmt.Errorf("grants: %w", err))
	}
	if c.Relay != "" && !slices.Contains(c.Grants, enroll.GrantSecurity) {
		errs = append(errs, errors.New("a relay needs the security grant"))
	}
	return errors.Join(errs...)
}

// relayPath is an absolute, clean socket path of plain characters.
var relayPath = regexp.MustCompile(`^(/[A-Za-z0-9._-]+)+$`)

// maxRelayPath leaves room for the terminating NUL in sun_path.
const maxRelayPath = 107

// validRelay accepts an absolute, clean path that fits a Unix socket
// address.
func validRelay(path string) error {
	if len(path) > maxRelayPath || !relayPath.MatchString(path) || filepath.Clean(path) != path {
		return fmt.Errorf("relay %q must be an absolute, clean socket path of at most %d characters", path, maxRelayPath)
	}
	return nil
}

// RelayEndpoint is the security collector's endpoint for the relay at
// path, in the form the security installer accepts.
func RelayEndpoint(path string) string {
	return "unix:" + path
}

// LoadConfig reads and validates a configuration file strictly.
func LoadConfig(path string) (Config, error) {
	raw, err := os.ReadFile(path) //nolint:gosec // the configured file of the agent
	if err != nil {
		return Config{}, err
	}
	var c Config
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return Config{}, fmt.Errorf("%s: %w", path, err)
	}
	if err := c.Validate(); err != nil {
		return Config{}, fmt.Errorf("%s: %w", path, err)
	}
	return c, nil
}

// Marshal renders the configuration as the file holds it.
func (c Config) Marshal() []byte {
	if c.Grants == nil {
		c.Grants = []string{}
	}
	raw, _ := json.MarshalIndent(c, "", "  ")
	return append(raw, '\n')
}

// ReadSecret reads a credential or token file: one line of printable
// characters without spaces.
func ReadSecret(path string) (string, error) {
	f, err := os.Open(path) //nolint:gosec // the configured secret file of the agent
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	raw, err := io.ReadAll(io.LimitReader(f, maxSecretBytes+1))
	if err != nil {
		return "", err
	}
	s := strings.TrimSpace(string(raw))
	if s == "" || len(raw) > maxSecretBytes || strings.ContainsFunc(s, func(r rune) bool { return r <= ' ' || r > '~' }) {
		return "", fmt.Errorf("%s: not a single line of printable characters", filepath.Base(path))
	}
	return s, nil
}
