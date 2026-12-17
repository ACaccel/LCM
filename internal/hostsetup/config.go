package hostsetup

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// ConfigPath is the default host configuration file.
const ConfigPath = "/etc/lcm/host.json"

// DefaultRepository is the repository LCM deploys itself from unless the
// configuration names another.
const DefaultRepository = "https://github.com/ACaccel/LCM.git"

// maxConfigSize bounds the configuration file.
const maxConfigSize = 64 << 10

// Config is the host configuration, /etc/lcm/host.json. It holds no secrets
// and nothing that names the host: the tailnet name comes from Tailscale.
type Config struct {
	// Operator is the administrator account that owns the toolchains to
	// copy and receives the first API token.
	Operator   string     `json:"operator"`
	Repository string     `json:"repository"`
	Toolchains Toolchains `json:"toolchains"`
	// Tailscale publishes LCM on the tailnet. Nil (null or absent) installs
	// no tailnet proxy: LCM then stays on 127.0.0.1 and reaching it is the
	// operator's job.
	Tailscale  *Tailscale `json:"tailscale,omitempty"`
	Components Components `json:"components"`
	// Runtimes are the named execution environments that managed services
	// may use, by name, with the directory host setup copies to
	// /opt/lcm/runtimes/<name>.
	Runtimes map[string]string `json:"runtimes,omitempty"`
	Backup   *Backup           `json:"backup,omitempty"`
	// Services is the allowlist of the deploy helper: only services named
	// here can be built, installed and run, with what their grant says.
	Services map[string]ServiceGrant `json:"services,omitempty"`
}

// Backup configures where service backups are kept.
type Backup struct {
	Dir string `json:"dir"`
	// Tools names the database tools the deploy helper uses, by tool name,
	// instead of searching /usr/bin and /usr/local/bin for them.
	Tools map[string]string `json:"tools,omitempty"`
}

// ServiceGrant is what one managed service may use. Documents name a
// service but can never widen its grant.
type ServiceGrant struct {
	// Port is where the service listens on 127.0.0.1; an external grant
	// with a static route needs none.
	Port     int      `json:"port,omitempty"`
	Runtimes []string `json:"runtimes,omitempty"`
	// Inputs are read-only directories outside the repository that a build
	// may read, by name.
	Inputs map[string]string `json:"inputs,omitempty"`
	// External marks a service whose process and accounts LCM does not
	// own: host setup creates nothing for it and the deploy helper refuses
	// its deploy and backup operations; only its route is used.
	External bool `json:"external,omitempty"`
	// Route publishes the service through the ingress component.
	Route *RouteGrant `json:"route,omitempty"`
	// Groups are supplementary groups of every unit of the service.
	Groups []string `json:"groups,omitempty"`
	// After and Wants are system units the service's units are ordered
	// after and pull in; Wants= can start a unit as root, so only the host
	// configuration names them.
	After []string `json:"after,omitempty"`
	Wants []string `json:"wants,omitempty"`
	// Instances are the processes the service may run from one release, by
	// instance name, each with its own unit <name>@<instance>.service. A
	// grant with instances has no port of its own.
	Instances map[string]InstanceGrant `json:"instances,omitempty"`
}

// InstanceGrant is what one instance of a service may use besides the
// service's grant.
type InstanceGrant struct {
	// Port is where the instance listens on 127.0.0.1; zero binds none.
	Port int `json:"port,omitempty"`
	// Groups are supplementary groups of this instance's unit only.
	Groups []string `json:"groups,omitempty"`
}

// MultiInstance reports whether the grant runs instances instead of a
// single unit.
func (g ServiceGrant) MultiInstance() bool { return len(g.Instances) > 0 }

// usesInstanceKeys reports whether the grant uses a key that a deploy
// helper older than multi-instance support cannot parse.
func (g ServiceGrant) usesInstanceKeys() bool {
	return g.Instances != nil || g.Groups != nil || g.After != nil || g.Wants != nil
}

// RouteGrant is the part of a route only the host configuration decides.
type RouteGrant struct {
	// Prefix is the path below the domain, "/" or ending with "/".
	Prefix string `json:"prefix"`
	// Static is a root-owned directory served at the prefix.
	Static string `json:"static,omitempty"`
}

// Toolchains are the Go and Node.js installations that self-deploy builds
// with; host setup copies them under /opt/lcm/toolchain.
type Toolchains struct {
	Go   string `json:"go"`
	Node string `json:"node"`
}

// Tailscale configures the tailnet-only HTTPS proxy to LCM.
type Tailscale struct {
	Port int `json:"port"`
}

// ownsPort reports whether port is one of LCM's own listening ports: the
// local console and, when configured, the tailnet proxy.
func (c Config) ownsPort(port int) bool {
	return port == ServePort || (c.Tailscale != nil && port == c.Tailscale.Port)
}

// Components selects the optional host components. Turning one off never
// removes it, except the security component with "host apply --remove".
type Components struct {
	MachinePower bool `json:"machinePower"`
	// Security installs the security component: audit watches, AIDE, the
	// sanitized collector, Nginx observation and the restricted helper.
	Security *Security `json:"security"`
	// LegacySecurityHost is the key earlier versions used for the security
	// helper; only null is accepted, so that their files keep loading.
	LegacySecurityHost json.RawMessage `json:"securityHost,omitempty"`
	// Deploy installs the deploy helper, its sudoers rule and the build
	// account.
	Deploy bool `json:"deploy"`
	// Ingress renders and applies LCM's nginx site for the services'
	// routes; nil leaves nginx alone.
	Ingress *Ingress `json:"ingress,omitempty"`
	// Journal lists the system units whose journal the deploy helper may
	// read for LCM's console ("lcm host journal"): services LCM does not
	// deploy, so no grant names them. It needs the deploy component, whose
	// helper does the reading.
	Journal []string `json:"journal,omitempty"`
}

// Security configures the security component.
type Security struct {
	// MachineID is the immutable ID of the registered Machine resource the
	// collector reports for.
	MachineID string `json:"machineId"`
	// Watch adds absolute paths to the fixed watched categories. The
	// directories of every granted service are watched as deploy already.
	Watch map[string][]string `json:"watch,omitempty"`
	// AcceptExplained lets the integrity check advance its baseline when
	// LCM's own writes and the package manager explain every difference.
	// Unset means true; false keeps every baseline update manual.
	AcceptExplained *bool `json:"acceptExplained,omitempty"`
}

// SecurityWatchCategories are the categories Security.Watch may extend.
var SecurityWatchCategories = []string{"accounts", "ssh", "sudoers", "cron", "systemd", "deploy", "nginx", "auth", "packages", "login", "firewall", "code"}

// maxSecurityWatch bounds the extra paths of one category.
const maxSecurityWatch = 32

var (
	accountName = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)
	httpsURL    = regexp.MustCompile(`^https://[A-Za-z0-9./_-]+$`)
	machineID   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$`)
)

// Validate checks every field and reports all problems at once.
func (c Config) Validate() error {
	var errs []error
	if !accountName.MatchString(c.Operator) || c.Operator == "root" {
		errs = append(errs, fmt.Errorf("operator must name a non-root account (got %q)", c.Operator))
	}
	if !httpsURL.MatchString(c.Repository) || strings.Contains(c.Repository, "..") {
		errs = append(errs, fmt.Errorf("repository must be an https URL without credentials (got %q)", c.Repository))
	}
	for _, tc := range []struct{ name, dir string }{{"toolchains.go", c.Toolchains.Go}, {"toolchains.node", c.Toolchains.Node}} {
		if !filepath.IsAbs(tc.dir) || filepath.Clean(tc.dir) != tc.dir || tc.dir == "/" || strings.ContainsAny(tc.dir, "\n\x00") {
			errs = append(errs, fmt.Errorf("%s must be an absolute, clean directory path (got %q)", tc.name, tc.dir))
		}
	}
	if c.Tailscale != nil && (c.Tailscale.Port < 1 || c.Tailscale.Port > 65535) {
		errs = append(errs, fmt.Errorf("tailscale.port must be between 1 and 65535 (got %d)", c.Tailscale.Port))
	}
	if len(c.Components.LegacySecurityHost) > 0 && string(c.Components.LegacySecurityHost) != "null" {
		errs = append(errs, errors.New(`components.securityHost was replaced by components.security: move {"machineId": ...} there and remove securityHost`))
	}
	if sec := c.Components.Security; sec != nil {
		errs = append(errs, sec.validate()...)
	}
	errs = append(errs, c.validateDeploy()...)
	errs = append(errs, c.validateIngress()...)
	errs = append(errs, c.validateJournal()...)
	return errors.Join(errs...)
}

func (s *Security) validate() []error {
	var errs []error
	if !machineID.MatchString(s.MachineID) {
		errs = append(errs, fmt.Errorf("components.security.machineId must be the Machine's immutable ID (got %q)", s.MachineID))
	}
	for category, paths := range s.Watch {
		if !slices.Contains(SecurityWatchCategories, category) {
			errs = append(errs, fmt.Errorf("components.security.watch: %q is not a watched category (%s)", category, strings.Join(SecurityWatchCategories, ", ")))
			continue
		}
		if len(paths) > maxSecurityWatch {
			errs = append(errs, fmt.Errorf("components.security.watch.%s: at most %d paths", category, maxSecurityWatch))
		}
		seen := map[string]bool{}
		for _, p := range paths {
			if err := checkHostPath(p); err != nil {
				errs = append(errs, fmt.Errorf("components.security.watch.%s: %w", category, err))
			}
			if seen[p] {
				errs = append(errs, fmt.Errorf("components.security.watch.%s: %s is listed twice", category, p))
			}
			seen[p] = true
		}
	}
	return errs
}

// Encode returns the configuration as the indented JSON file content.
func (c Config) Encode() []byte {
	b, _ := json.MarshalIndent(c, "", "  ") // plain structs always marshal
	return append(b, '\n')
}

// keys is the expected object layout of the configuration: each key maps to
// the layout of its object value, or nil for a scalar.
type keys map[string]keys

var configKeys = keys{
	"operator":   nil,
	"repository": nil,
	"toolchains": {"go": nil, "node": nil},
	"tailscale":  {"port": nil},
	"components": {
		"machinePower": nil, "deploy": nil,
		"security":     {"machineId": nil, "watch": {anyKey: nil}, "acceptExplained": nil},
		"securityHost": {"machineId": nil},
		"ingress": {
			"domain": nil, "listen": nil, "acmeWebroot": nil, "tls": {"email": nil, "keyType": nil}, "hsts": nil,
			"wellKnown": {anyKey: nil}, "adopt": nil, "legacyLock": nil,
		},
		"journal": nil,
	},
	"runtimes": {anyKey: nil},
	"backup":   {"dir": nil, "tools": {anyKey: nil}},
	"services": {anyKey: {
		"port": nil, "runtimes": nil, "inputs": {anyKey: nil}, "external": nil,
		"route": {"prefix": nil, "static": nil}, "extraPaths": reservedKey,
		"groups": nil, "after": nil, "wants": nil,
		"instances": {anyKey: {
			"port": nil, "groups": nil,
			"account": reservedKey, "credentials": reservedKey, "runtimeDir": reservedKey, "module": reservedKey,
		}},
	}},
}

// anyKey in a layout accepts every key of a map-like object; its names are
// validated with the values.
const anyKey = "*"

// reservedKey marks a key that a later version will accept, so that it is
// refused with a message that says so rather than as a mistyped key.
var reservedKey = keys{reservedMark: nil}

// reservedMark is not a valid JSON object key of any layout.
const reservedMark = "\x00reserved"

func isReserved(k keys) bool {
	_, ok := k[reservedMark]
	return ok
}

// ParseConfig decodes and validates a configuration. Decoding is strict:
// unknown, duplicate or differently cased keys and trailing data are
// refused, because a mistyped key would otherwise be ignored silently.
func ParseConfig(data []byte) (Config, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	if err := checkKeys(dec, configKeys, ""); err != nil {
		return Config{}, err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return Config{}, errors.New("unexpected data after the configuration object")
	}
	var c Config
	strict := json.NewDecoder(bytes.NewReader(data))
	strict.DisallowUnknownFields()
	if err := strict.Decode(&c); err != nil {
		return Config{}, err
	}
	if string(c.Components.LegacySecurityHost) == "null" {
		c.Components.LegacySecurityHost = nil
	}
	return c, c.Validate()
}

// checkKeys reads one JSON object (or null below the top level) from dec and
// verifies its keys against want.
func checkKeys(dec *json.Decoder, want keys, at string) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	if tok == nil && at != "" {
		return nil
	}
	if d, ok := tok.(json.Delim); !ok || d != '{' {
		if at == "" {
			return errors.New("the configuration must be a JSON object")
		}
		return fmt.Errorf("%s must be an object", at)
	}
	seen := map[string]bool{}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		key, _ := tok.(string)
		name := strings.TrimPrefix(at+"."+key, ".")
		sub, known := want[key]
		if !known {
			sub, known = want[anyKey]
		}
		switch {
		case !known:
			return fmt.Errorf("unknown key %q", name)
		case isReserved(sub):
			return fmt.Errorf("%q is reserved for a later version; remove it", name)
		case seen[key]:
			return fmt.Errorf("duplicate key %q", name)
		}
		seen[key] = true
		if sub != nil {
			if err := checkKeys(dec, sub, name); err != nil {
				return err
			}
			continue
		}
		var skip json.RawMessage
		if err := dec.Decode(&skip); err != nil {
			return err
		}
	}
	_, err = dec.Token()
	return err
}

// LoadConfig reads the configuration file. It must be a regular file owned
// by root, not writable by group or others, in root-owned directories that
// are not symbolic links and not writable by group or others.
func LoadConfig(fsys FS, path string) (Config, error) {
	if err := trusted(fsys, path); err != nil {
		return Config{}, err
	}
	f, err := fsys.Open(path)
	if err != nil {
		return Config{}, err
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, maxConfigSize+1))
	if err != nil {
		return Config{}, err
	}
	if len(data) > maxConfigSize {
		return Config{}, fmt.Errorf("%s is larger than %d bytes", path, maxConfigSize)
	}
	c, err := ParseConfig(data)
	if err != nil {
		return Config{}, fmt.Errorf("%s: %w", path, err)
	}
	return c, nil
}

// trusted checks that path and each of its ancestors exist, are owned by
// root, are not symbolic links and are not writable by group or others.
func trusted(fsys FS, path string) error {
	for _, p := range ancestry(path) {
		info, err := fsys.Lstat(p)
		if errors.Is(err, fs.ErrNotExist) && p == path {
			return fmt.Errorf("%s does not exist", path)
		}
		if err != nil {
			return err
		}
		if err := rootOwned(p, info); err != nil {
			return err
		}
	}
	return nil
}

// rootOwned refuses files that someone other than root could change.
func rootOwned(path string, info Info) error {
	switch {
	case info.IsLink():
		return fmt.Errorf("%s is a symbolic link; host files and their directories must not be", path)
	case info.UID != 0:
		return fmt.Errorf("%s is not owned by root", path)
	case info.Mode.Perm()&0o022 != 0:
		return fmt.Errorf("%s is writable by group or others", path)
	}
	return nil
}

// ancestry returns "/", each ancestor of path and path itself, in order.
func ancestry(path string) []string {
	var out []string
	for p := path; ; p = filepath.Dir(p) {
		out = append(out, p)
		if p == "/" {
			break
		}
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out
}
