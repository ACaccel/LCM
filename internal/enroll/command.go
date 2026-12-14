package enroll

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/ACaccel/lcm/internal/agentca"
)

// BinaryPath is where LCM serves its own binary for a platform; the
// platform follows the last slash.
const BinaryPath = "/api/v1/agent/binary/"

// hostName is a lowercase DNS name, which includes IPv4 literals.
var hostName = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*$`)

var sha256Hex = regexp.MustCompile(`^[0-9a-f]{64}$`)

// unames maps the platforms LCM serves to what "uname -m" prints there.
var unames = map[string]string{"linux-amd64": "x86_64", "linux-arm64": "aarch64"}

// ParseServerURL checks the address agents and join commands use for LCM:
// https://host[:port], or http:// with a loopback IP address for tests and
// previews on one machine. It has no path (other than "/"), query,
// fragment or user information, and the host is a lowercase DNS name or
// an IP address, so the URL can be placed in a shell command unquoted.
func ParseServerURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("server URL: %w", err)
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" || (u.Path != "" && u.Path != "/") || u.ForceQuery {
		return nil, errors.New("server URL must be scheme://host[:port] without user, path, query or fragment")
	}
	host := u.Hostname()
	addr, ipErr := netip.ParseAddr(host)
	switch {
	case ipErr == nil && addr.Zone() != "":
		return nil, errors.New("server URL must not carry an IPv6 zone")
	case ipErr != nil && !hostName.MatchString(host):
		return nil, fmt.Errorf("server URL host %q is not a lowercase DNS name or IP address", host)
	}
	if p := u.Port(); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != p {
			return nil, fmt.Errorf("server URL port %q is invalid", p)
		}
	}
	switch u.Scheme {
	case "https":
	case "http":
		if ipErr != nil || !addr.IsLoopback() {
			return nil, errors.New("server URL must use https; plain http is accepted for a loopback address only")
		}
	default:
		return nil, errors.New("server URL must use https")
	}
	out := &url.URL{Scheme: u.Scheme, Host: u.Host}
	if ipErr == nil && addr.Is6() {
		out.Host = net.JoinHostPort(addr.String(), u.Port())
		if u.Port() == "" {
			out.Host = "[" + addr.String() + "]"
		}
	}
	return out, nil
}

// JoinOptions are the management items the join command grants on the
// machine, chosen by the administrator.
type JoinOptions struct {
	// Security installs the security component and relays its reports.
	Security bool
	// CAHash is the pin of LCM's agent channel CA, "sha256:<hex>". The
	// machine then checks the server against that CA (host join
	// --ca-cert-hash) instead of the system's authorities, and the binary
	// download skips certificate verification: it carries no code or
	// credential and is checked by its SHA-256 before it runs.
	CAHash string
}

// JoinCommand renders the one root command an administrator runs on the
// machine that joins. It downloads LCM's binary, refuses it unless its
// SHA-256 matches, and only then runs it to join. Every value is checked
// before it is placed, so nothing in it needs quoting inside the single
// quotes.
//
// The code reaches `lcm host join` on its standard input, through a pipe
// from echo, which every common shell runs as a builtin: it never appears
// in a process's arguments (readable by every local user in
// /proc/<pid>/cmdline while the binary downloads), in an environment or
// in sudo's log. Nothing in the script before `lcm host join` reads
// standard input.
//
// With o.CAHash the server presents a certificate of LCM's own CA, which curl
// cannot verify before the binary that knows the pin is there. The download
// is therefore made with --insecure: the request has no body, no cookie and
// no Authorization header, so it discloses nothing and an impostor can only
// serve a file whose SHA-256 differs, which the next step refuses before
// anything runs. The join itself, which sends the code, verifies the CA.
func JoinCommand(server *url.URL, platform, sha256, code string, o JoinOptions) (string, error) {
	checked, err := ParseServerURL(server.String())
	if err != nil {
		return "", err
	}
	base := checked.String()
	uname, ok := unames[platform]
	if !ok {
		return "", fmt.Errorf("unsupported platform %q", platform)
	}
	if !sha256Hex.MatchString(sha256) {
		return "", errors.New("the binary hash must be a lowercase hexadecimal SHA-256")
	}
	if !ValidCode(code) {
		return "", errors.New("invalid enrollment code")
	}
	proto := "=" + checked.Scheme
	join := []string{`"$d/lcm"`, "host", "join", "--server", base}
	curl := "curl -q -fsS --proto " + proto
	if o.CAHash != "" {
		if checked.Scheme != "https" || !agentca.ValidPin(o.CAHash) {
			return "", errors.New("the CA pin needs an https server address and the form sha256:<64 hexadecimal digits>")
		}
		curl += " --insecure"
		join = append(join, "--ca-cert-hash", o.CAHash)
	}
	if o.Security {
		join = append(join, "--security")
	}
	script := strings.Join([]string{
		"set -eu",
		fmt.Sprintf(`[ "$(uname -m)" = %s ] || { echo "lcm: this machine is not %s" >&2; exit 1; }`, uname, platform),
		"d=$(mktemp -d)",
		`trap "rm -rf $d" EXIT`,
		fmt.Sprintf(`%s -o "$d/lcm" %s%s%s </dev/null`, curl, base, BinaryPath, platform),
		fmt.Sprintf(`echo "%s  $d/lcm" | sha256sum -c --quiet -`, sha256),
		`chmod 0700 "$d/lcm"`,
		strings.Join(join, " "),
	}, "; ")
	return "echo " + code + " | sudo sh -c '" + script + "'", nil
}

// Platform returns the platform name of a GOOS and GOARCH pair that LCM can
// serve, or "" for one it cannot.
func Platform(goos, goarch string) string {
	p := goos + "-" + goarch
	if _, ok := unames[p]; ok {
		return p
	}
	return ""
}
