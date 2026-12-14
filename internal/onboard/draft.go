// Package onboard plans how a resource is added to LCM: it turns a short
// draft into the Resource document, names the management items the document
// asks for, compares them with what the host grants and renders the one
// root command that closes the difference. It reads and renders only. A
// document or a plan never grants anything; the generated command is text
// the operator runs as root, and the restricted helpers still check every
// request against /etc/lcm/host.json themselves.
package onboard

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"

	"github.com/ACaccel/lcm/internal/hostsetup"
	"github.com/ACaccel/lcm/internal/model"
)

// Kind is what the operator adds.
type Kind string

// The kinds of resources the onboarding flow offers.
const (
	// KindManaged is a service LCM builds from source, installs and runs
	// through the deploy helper.
	KindManaged Kind = "managed"
	// KindExisting is a service that already runs under systemd or Docker.
	KindExisting Kind = "existing"
	// KindExternal is a service LCM only watches.
	KindExternal Kind = "external"
	// KindMachine is the machine LCM runs on, or with Remote another Linux
	// machine that reports through an agent.
	KindMachine Kind = "machine"
	// KindRouter is a Xiaomi router reached through a host connection.
	KindRouter Kind = "router"
)

// Kinds lists the kinds in the order the wizard offers them.
var Kinds = []Kind{KindManaged, KindExisting, KindExternal, KindMachine, KindRouter}

// Annotations that keep what a document cannot say: the items the operator
// chose and the grant they asked the host for. They carry no privileges; the
// host decides, and the detail page uses them to show what is still waiting.
const (
	AnnotationItems = "lcm.dev/management-items"
	AnnotationGrant = "lcm.dev/host-grant"
)

// Draft is the operator's input. Fields that do not belong to the kind are
// ignored; Plan reports the ones that are missing or wrong.
type Draft struct {
	Kind Kind   `json:"kind"`
	Name string `json:"name"`

	// Managed service.
	Repository string `json:"repository,omitempty"`
	Branch     string `json:"branch,omitempty"`
	Build      string `json:"build,omitempty"`
	Artifact   string `json:"artifact,omitempty"`
	Start      string `json:"start,omitempty"`
	// PublishDir names the release directory of a static-only service,
	// which has no process and no start file.
	PublishDir string `json:"publishDir,omitempty"`
	Runtime    string `json:"runtime,omitempty"`
	// BackupPaths are directories below /var/lib/<name> saved as a
	// "files" backup source.
	BackupPaths []string `json:"backupPaths,omitempty"`

	// Existing service.
	Adapter   string `json:"adapter,omitempty"`
	Unit      string `json:"unit,omitempty"`
	Scope     string `json:"scope,omitempty"`
	Container string `json:"container,omitempty"`

	// Services: the port the service listens on and what is watched.
	Port         int    `json:"port,omitempty"`
	CheckURL     string `json:"checkUrl,omitempty"`
	CheckAddress string `json:"checkAddress,omitempty"`
	// RoutePrefix publishes the service at this path of the host's site.
	RoutePrefix string `json:"routePrefix,omitempty"`

	// Machine. Remote adds another machine, which reports through an
	// agent, instead of the one LCM runs on.
	Units   []string `json:"units,omitempty"`
	Journal bool     `json:"journal,omitempty"`
	Remote  bool     `json:"remote,omitempty"`

	// Router: the connection the host configures, and its address, which
	// only shapes the snippet the plan shows and is never stored.
	Connection string `json:"connection,omitempty"`
	Address    string `json:"address,omitempty"`

	// Items are the optional management items to open: security and power
	// for a machine, reboot for a router.
	Items []string `json:"items,omitempty"`
}

// Optional item keys a draft may list.
var optionalItems = map[Kind][]string{
	KindMachine: {ItemSecurity, ItemPower},
	KindRouter:  {ItemReboot},
}

// remoteItems are the optional items of a remote machine: the join command
// grants them, and remote machines have no power control yet.
var remoteItems = []string{ItemSecurity}

var (
	servicePrefix = regexp.MustCompile(`^/([A-Za-z0-9._-]+/)*$`)
)

// grantRequest is what the draft asks the host's services allowlist for.
type grantRequest struct {
	Port     int      `json:"port,omitempty"`
	Runtimes []string `json:"runtimes,omitempty"`
	External bool     `json:"external,omitempty"`
	Route    *struct {
		Prefix string `json:"prefix"`
		Static string `json:"static,omitempty"`
	} `json:"route,omitempty"`
}

func (r grantRequest) grant() hostsetup.ServiceGrant {
	g := hostsetup.ServiceGrant{Port: r.Port, Runtimes: slices.Clone(r.Runtimes), External: r.External}
	if r.Route != nil {
		g.Route = &hostsetup.RouteGrant{Prefix: r.Route.Prefix, Static: r.Route.Static}
	}
	return g
}

func (r grantRequest) empty() bool {
	return r.Port == 0 && len(r.Runtimes) == 0 && !r.External && r.Route == nil
}

// built is a draft turned into a document and the grant it asks for.
type built struct {
	doc     *model.Resource
	request grantRequest
}

func issue(path, format string, args ...any) model.Issue {
	return model.Issue{Path: path, Message: fmt.Sprintf(format, args...)}
}

// build turns the draft into a document. The returned issues name the
// fields of the draft that cannot be used; the document is only complete
// when there are none. Structural rules of the document itself are left to
// the model's validation, run on the rendered text.
func build(d Draft) (built, model.Issues) {
	var is model.Issues
	if d.Name == "" {
		is = append(is, issue("draft.name", "a name is required"))
	}
	b := built{doc: &model.Resource{}}
	b.doc.APIVersion, b.doc.Kind, b.doc.Metadata.Name = model.APIVersion, model.KindResource, d.Name
	sp := &b.doc.Spec

	switch d.Kind {
	case KindManaged:
		is = append(is, buildManaged(d, &b)...)
	case KindExisting:
		is = append(is, buildExisting(d, &b)...)
	case KindExternal:
		is = append(is, buildExternal(d, &b)...)
	case KindMachine:
		sp.Type, sp.Adapter = "machine", "local"
		if d.Remote {
			sp.Adapter = model.AdapterAgent
		}
		cfg := &model.MachineConfig{Units: slices.Clone(d.Units), Journal: d.Journal}
		if d.Journal && len(d.Units) == 0 {
			is = append(is, issue("draft.units", "journal collection needs at least one unit to read"))
		}
		sp.Config = cfg
	case KindRouter:
		sp.Type, sp.Adapter = "router", "xiaomi"
		sp.Connection = d.Connection
		if sp.Connection == "" {
			sp.Connection = d.Name
		}
		sp.Config = &model.RouterConfig{}
		if _, err := routerURL(d.Address); err != nil {
			is = append(is, issue("draft.address", "%s", err.Error()))
		}
	default:
		is = append(is, issue("draft.kind", "kind must be one of managed, existing, external, machine, router (got %q)", d.Kind))
		return b, is
	}

	items, bad := cleanItems(d)
	is = append(is, bad...)
	if len(items) > 0 {
		setAnnotation(b.doc, AnnotationItems, strings.Join(items, ","))
	}
	if !b.request.empty() {
		raw, _ := json.Marshal(b.request)
		setAnnotation(b.doc, AnnotationGrant, string(raw))
	}
	return b, is
}

func setAnnotation(doc *model.Resource, key, value string) {
	if doc.Metadata.Annotations == nil {
		doc.Metadata.Annotations = map[string]string{}
	}
	doc.Metadata.Annotations[key] = value
}

func cleanItems(d Draft) ([]string, model.Issues) {
	var is model.Issues
	var out []string
	allowed, kind := optionalItems[d.Kind], string(d.Kind)
	if d.Kind == KindMachine && d.Remote {
		allowed, kind = remoteItems, "remote machine"
	}
	for _, it := range d.Items {
		switch {
		case !slices.Contains(allowed, it):
			is = append(is, issue("draft.items", "%q is not an optional item of a %s", it, kind))
		case !slices.Contains(out, it):
			out = append(out, it)
		}
	}
	slices.Sort(out)
	return out, is
}

func buildManaged(d Draft, b *built) model.Issues {
	var is model.Issues
	if err := hostsetup.ValidServiceName(d.Name); d.Name != "" && err != nil {
		is = append(is, issue("draft.name", "%v", err))
	}
	sp := &b.doc.Spec
	sp.Type, sp.Adapter = "service", "managed"
	staticOnly := d.Start == "" && d.PublishDir != ""
	if d.Repository == "" {
		is = append(is, issue("draft.repository", "the repository URL is required"))
	}
	if d.Build == "" {
		is = append(is, issue("draft.build", "the build command is required: the deploy helper builds the service"))
	}
	if d.Start == "" && d.PublishDir == "" {
		is = append(is, issue("draft.start", "the file that starts the service is required, or a directory to publish for a static-only service"))
	}
	if d.Start != "" && d.PublishDir != "" {
		is = append(is, issue("draft.publishDir", "a service either runs a start file or only publishes a directory, not both"))
	}
	branch := d.Branch
	if branch == "" {
		branch = "main"
	}
	artifact := d.Artifact
	if artifact == "" {
		artifact = "."
	}
	cfg := &model.ServiceConfig{
		Source:      &model.Source{URL: d.Repository, Branch: branch, Build: d.Build},
		Artifact:    artifact,
		Start:       d.Start,
		RuntimeName: d.Runtime,
	}
	if staticOnly {
		cfg.Publish = &model.Publish{Dir: d.PublishDir}
	}
	if len(d.BackupPaths) > 0 {
		bk := &model.Backup{}
		for _, p := range d.BackupPaths {
			if err := cleanBackupPath(p); err != nil {
				is = append(is, issue("draft.backupPaths", "%v", err))
			}
			bk.Sources = append(bk.Sources, model.BackupSource{Type: model.BackupFiles, Path: p})
		}
		cfg.Backup = bk
	}
	sp.Config = cfg
	switch {
	case staticOnly && d.Port != 0:
		is = append(is, issue("draft.port", "a static-only service listens on no port"))
	case !staticOnly && d.Port == 0:
		is = append(is, issue("draft.port", "the port the service listens on is required"))
	}
	b.request.Port, b.request.External = d.Port, false
	if d.Runtime != "" {
		b.request.Runtimes = []string{d.Runtime}
	}
	is = append(is, routeRequest(d, b, staticOnly)...)
	switch {
	case d.CheckURL != "":
		sp.Checks = httpCheck(d.CheckURL)
	case d.Port != 0:
		sp.Checks = httpCheck(fmt.Sprintf("http://127.0.0.1:%d/", d.Port))
	}
	return append(is, urlIssues(d)...)
}

func buildExisting(d Draft, b *built) model.Issues {
	var is model.Issues
	sp := &b.doc.Spec
	sp.Type, sp.Adapter = "service", d.Adapter
	cfg := &model.ServiceConfig{}
	switch d.Adapter {
	case "systemd":
		cfg.Unit, cfg.Scope = d.Unit, d.Scope
		if d.Unit == "" {
			is = append(is, issue("draft.unit", "the systemd unit is required, such as web.service"))
		}
	case "docker":
		cfg.Container = d.Container
		if d.Container == "" {
			is = append(is, issue("draft.container", "the container name is required"))
		}
	default:
		is = append(is, issue("draft.adapter", "an existing service runs under systemd or docker (got %q)", d.Adapter))
	}
	sp.Config = cfg
	if d.CheckURL != "" {
		sp.Checks = httpCheck(d.CheckURL)
	} else if d.Port != 0 {
		sp.Checks = httpCheck(fmt.Sprintf("http://127.0.0.1:%d/", d.Port))
	}
	is = append(is, routeRequest(d, b, false)...)
	return append(is, urlIssues(d)...)
}

func buildExternal(d Draft, b *built) model.Issues {
	var is model.Issues
	sp := &b.doc.Spec
	sp.Type, sp.Adapter = "service", "external"
	sp.Config = &model.ServiceConfig{}
	switch {
	case d.CheckURL != "":
		sp.Checks = httpCheck(d.CheckURL)
	case d.CheckAddress != "":
		sp.Checks = []model.Check{{Name: "tcp", Type: "tcp", Props: map[string]any{"address": d.CheckAddress}}}
		if _, _, err := net.SplitHostPort(d.CheckAddress); err != nil {
			is = append(is, issue("draft.checkAddress", "the address must be host:port"))
		}
	default:
		is = append(is, issue("draft.checkUrl", "a watched service needs something to check: an HTTP URL or a host:port address"))
	}
	is = append(is, routeRequest(d, b, false)...)
	return append(is, urlIssues(d)...)
}

func httpCheck(u string) []model.Check {
	return []model.Check{{Name: "http", Type: "http", Props: map[string]any{"url": u}}}
}

func urlIssues(d Draft) model.Issues {
	var is model.Issues
	if d.CheckURL != "" {
		if u, err := url.Parse(d.CheckURL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			is = append(is, issue("draft.checkUrl", "the check URL must be an http or https URL"))
		}
	}
	return is
}

// routeRequest adds the route of the draft to the grant request: a
// managed service is proxied (or, when it only publishes, serves its
// publish directory); any other service is external to the host, so LCM
// only publishes the route to the port it listens on.
func routeRequest(d Draft, b *built, staticOnly bool) model.Issues {
	if d.RoutePrefix == "" {
		return nil
	}
	var is model.Issues
	if !servicePrefix.MatchString(d.RoutePrefix) || strings.Contains(d.RoutePrefix, "/.") {
		is = append(is, issue("draft.routePrefix", "the route path must be / or an absolute path ending with / (letters, digits and ._-)"))
	}
	r := &struct {
		Prefix string `json:"prefix"`
		Static string `json:"static,omitempty"`
	}{Prefix: d.RoutePrefix}
	switch {
	case d.Kind != KindManaged:
		b.request.External = true
		b.request.Port = d.Port
		if d.Port == 0 {
			is = append(is, issue("draft.port", "a route to a service needs the port it listens on"))
		}
	case staticOnly:
		r.Static = hostsetup.ServicePublishDir(d.Name)
	}
	b.request.Route = r
	return is
}

// cleanBackupPath reports why a backup path is not a relative path below the
// service's data directory; the document validation checks it again.
func cleanBackupPath(p string) error {
	if p == "" || path.IsAbs(p) || path.Clean(p) != p || p == "." || strings.HasPrefix(p, "../") {
		return fmt.Errorf("%q must be a clean relative path below /var/lib/<name>", p)
	}
	return nil
}

// routerURL turns the address typed for a router into the `url` of its
// connection: a bare host gets http://. The address only shapes the snippet
// shown to the operator; it is never stored. Credentials in it are refused,
// so that a password cannot travel through a draft by mistake.
func routerURL(address string) (string, error) {
	address = strings.TrimSpace(address)
	if address == "" {
		return "", nil
	}
	if !strings.Contains(address, "://") {
		address = "http://" + address
	}
	u, err := url.Parse(address)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", errors.New("the address must be a host or an http(s) URL")
	}
	if u.User != nil {
		return "", errors.New("the address must not contain a user name or password")
	}
	if strings.ContainsAny(address, " \t#\"'") {
		return "", errors.New("the address must not contain spaces or quotes")
	}
	return address, nil
}
