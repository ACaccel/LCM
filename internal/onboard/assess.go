package onboard

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/ACaccel/lcm/internal/connection"
	"github.com/ACaccel/lcm/internal/hostsetup"
	"github.com/ACaccel/lcm/internal/message"
	"github.com/ACaccel/lcm/internal/model"
)

// routerURLPlaceholder stands for the router address in the connections
// snippet until a draft supplies one.
const routerURLPlaceholder = "http://ROUTER_ADDRESS"

// Item keys: the management items LCM can be given for a resource.
const (
	ItemMonitor     = "monitor"
	ItemRun         = "run"
	ItemDeploy      = "deploy"
	ItemBackup      = "backup"
	ItemRoute       = "route"
	ItemControl     = "control"
	ItemOutput      = "output"
	ItemSecurity    = "security"
	ItemMaintenance = "maintenance"
	ItemPower       = "power"
	ItemReboot      = "reboot"
)

// State says whether LCM may use an item now.
type State string

// Item states.
const (
	// StateNotRequired: the item needs nothing from the host.
	StateNotRequired State = "notRequired"
	// StateGranted: the host grants everything the item needs.
	StateGranted State = "granted"
	// StateWaiting: the operator wants the item and the host does not
	// grant it yet.
	StateWaiting State = "waiting"
	// StateOff: not wanted and not granted.
	StateOff State = "off"
	// StateUnused: granted by the host but not used by the resource.
	StateUnused State = "unused"
	// StateManual: a host setting LCM cannot read, such as a sudoers rule.
	StateManual State = "manual"
	// StateUnknown: the host configuration could not be read.
	StateUnknown State = "unknown"
)

// Via names the mechanism that opens an item on the host.
type Via string

// Mechanisms.
const (
	ViaNone        Via = "none"
	ViaHostAllow   Via = "hostAllow"
	ViaComponent   Via = "component"
	ViaConnection  Via = "connection"
	ViaSudoers     Via = "sudoers"
	ViaDockerGroup Via = "dockerGroup"
	// ViaJoin: the root join command run on a remote machine.
	ViaJoin Via = "join"
)

// CommandHostAllow is the ID of the one "lcm host allow" command of a plan.
const CommandHostAllow = "hostAllow"

// CommandJournal is the ID of the "lcm host journal" command that opens the
// output of a plain system unit.
const CommandJournal = "journal"

// Item is one management item and its state on this host.
type Item struct {
	Key   string `json:"key"`
	State State  `json:"state"`
	Via   Via    `json:"via"`
	// Command names the command in Assessment.Commands that opens the
	// item.
	Command string `json:"command,omitempty"`
	// Detail adds what the state alone does not say: a host component that
	// is off, a rule LCM cannot read.
	Detail *message.Message `json:"detail,omitempty"`
	// Revoke says how to take the item back; absent while it is not
	// granted.
	Revoke *Revoke `json:"revoke,omitempty"`
}

// Revoke is how a granted item is taken back: a narrower "host allow" for
// the part of the entry that is the item, or removing the whole entry.
type Revoke struct {
	Kind    string `json:"kind"` // "command" or "entry"
	Command string `json:"command,omitempty"`
}

// Command is text the operator runs as root.
type Command struct {
	ID   string `json:"id"`
	Line string `json:"line"`
	// Items are the items it opens.
	Items []string `json:"items"`
	// Changes name what it adds to an existing entry; empty for a new one.
	Changes []string `json:"changes"`
	// Existing: the command replaces an entry that exists. LCM could not
	// tell when the host configuration is unreadable.
	Existing bool `json:"existing"`
}

// HostInfo says whether the host configuration could be read.
type HostInfo struct {
	Readable bool             `json:"readable"`
	Reason   *message.Message `json:"reason,omitempty"`
}

// ConnectionPlan is what a router needs in the host's connections file.
type ConnectionPlan struct {
	Name string `json:"name"`
	// State is ok, missing, resourceNotAllowed or actionNotAllowed.
	State string `json:"state"`
	// Snippet is the YAML to add (a missing connection) or the two lists
	// to change; it never holds a password.
	Snippet string `json:"snippet,omitempty"`
	// SecretFile is the secret the connection names, and SecretCommand
	// the command that stores it: the operator types the password into it,
	// so it never reaches LCM's API or logs.
	SecretFile    string `json:"secretFile,omitempty"`
	SecretCommand string `json:"secretCommand,omitempty"`
	// RestartCommand makes LCM read the connections file again.
	RestartCommand string `json:"restartCommand,omitempty"`
}

// Assessment compares what a resource asks for with what the host grants.
type Assessment struct {
	Host       HostInfo        `json:"host"`
	Items      []Item          `json:"items"`
	Commands   []Command       `json:"commands"`
	Connection *ConnectionPlan `json:"connection,omitempty"`
}

// Host is what the planner reads about the machine it runs on. Every
// method only reads.
type Host interface {
	// Config reads the host configuration, /etc/lcm/host.json. An error
	// means the grants are unknown, not that there are none.
	Config() (hostsetup.Config, error)
	// Connection returns a host-configured connection.
	Connection(name string) (connection.Connection, bool)
	// MachinePower reports whether LCM's own machine power switch is on.
	MachinePower() bool
	// SecretsDir is where LCM reads secret files from.
	SecretsDir() string
}

// Agent is what LCM knows about the agent of a remote machine.
type Agent struct {
	// State is the enrollment state: notEnrolled, pending, active or
	// revoked.
	State string
	// Reported: the active credential has delivered a report.
	Reported bool
	// Grants are the items the machine's root-owned agent configuration
	// grants, as its agent reports them.
	Grants []string
}

// assessor holds one assessment in progress.
type assessor struct {
	h       Host
	agent   Agent
	doc     *model.Resource
	name    string
	req     grantRequest
	wanted  map[string]bool
	cfg     hostsetup.Config
	readErr error
	out     Assessment
}

// Assess reads a stored document: the grant it asked for and the optional
// items chosen at creation come from its annotations, the rest from the
// document itself.
func Assess(doc *model.Resource, h Host) Assessment {
	return AssessRemote(doc, h, Agent{})
}

// AssessRemote is Assess for a remote machine, whose grants come from its
// agent rather than from this host.
func AssessRemote(doc *model.Resource, h Host, ag Agent) Assessment {
	var req grantRequest
	if raw := doc.Metadata.Annotations[AnnotationGrant]; raw != "" {
		_ = json.Unmarshal([]byte(raw), &req)
	}
	wanted := map[string]bool{}
	for _, it := range strings.Split(doc.Metadata.Annotations[AnnotationItems], ",") {
		if it != "" {
			wanted[it] = true
		}
	}
	return assess(doc, req, wanted, h, ag)
}

func assess(doc *model.Resource, req grantRequest, wanted map[string]bool, h Host, ag Agent) Assessment {
	a := &assessor{h: h, agent: ag, doc: doc, name: doc.Metadata.Name, req: req, wanted: wanted}
	a.out = Assessment{Items: []Item{}, Commands: []Command{}, Host: HostInfo{Readable: true}}
	if _, ok := doc.Spec.Config.(*model.MachineConfig); ok && doc.Spec.Adapter == model.AdapterAgent {
		// A remote machine's grants do not depend on this host.
		a.remoteMachine()
		return a.out
	}
	a.cfg, a.readErr = h.Config()
	a.out.Host = HostInfo{Readable: a.readErr == nil}
	if a.readErr != nil {
		m := message.New("onboard.host.unreadable", "the host configuration cannot be read: "+a.readErr.Error(), "reason", a.readErr.Error())
		a.out.Host.Reason = &m
	}
	switch cfg := doc.Spec.Config.(type) {
	case *model.ServiceConfig:
		a.service(cfg)
	case *model.MachineConfig:
		a.machine()
	case *model.RouterConfig:
		a.router()
	}
	return a.out
}

func (a *assessor) add(it Item) { a.out.Items = append(a.out.Items, it) }

func (a *assessor) detail(code, text string, kv ...string) *message.Message {
	m := message.New(code, text, kv...)
	return &m
}

func (a *assessor) disabled(component string) *message.Message {
	return a.detail("onboard.component.disabled", component+" is not enabled in the host configuration", "component", component)
}

// grantItem is one item that depends on the entry services.<name>.
type grantItem struct {
	key    string
	wanted bool
	// have reports whether the existing entry holds what the item needs.
	have func(g hostsetup.ServiceGrant) bool
	// component names a host component the item also needs and whether the
	// configuration enables it.
	component string
	enabled   bool
	// narrow returns the entry without the item's part, or false when
	// only removing the whole entry takes the item back.
	narrow func(g hostsetup.ServiceGrant) (hostsetup.ServiceGrant, bool)
}

func (a *assessor) serviceItems(items []grantItem) {
	have, existed := a.cfg.Services[a.name]
	merged, changes := hostsetup.MergeGrant(have, existed, a.req.grant())
	var opens []string
	needsCommand := false
	for _, gi := range items {
		it := Item{Key: gi.key, Via: ViaHostAllow}
		satisfied := a.readErr == nil && existed && gi.have(have)
		switch {
		case a.readErr != nil:
			it.State = StateUnknown
		case gi.wanted && !satisfied:
			it.State = StateWaiting
			it.Command = CommandHostAllow
			opens = append(opens, gi.key)
			needsCommand = true
		case gi.wanted && gi.component != "" && !gi.enabled:
			it.State, it.Via = StateWaiting, ViaComponent
		case gi.wanted:
			it.State = StateGranted
		case satisfied:
			it.State = StateUnused
		default:
			it.State = StateOff
		}
		if gi.component != "" && !gi.enabled && a.readErr == nil && (gi.wanted || satisfied) {
			it.Detail = a.disabled(gi.component)
		}
		if satisfied && (it.State == StateGranted || it.State == StateUnused) {
			it.Revoke = &Revoke{Kind: "entry"}
			if gi.narrow != nil {
				if n, ok := gi.narrow(have); ok {
					it.Revoke = &Revoke{Kind: "command", Command: hostsetup.AllowCommand(a.name, n)}
				}
			}
		}
		a.add(it)
	}
	if needsCommand || (a.readErr != nil && !a.req.empty()) {
		if a.readErr != nil {
			opens = nil
			for _, gi := range items {
				if gi.wanted {
					opens = append(opens, gi.key)
				}
			}
		}
		if !existed {
			changes = nil
		}
		a.out.Commands = append(a.out.Commands, Command{
			ID: CommandHostAllow, Line: hostsetup.AllowCommand(a.name, merged),
			Items: opens, Changes: nilToEmpty(changes), Existing: existed,
		})
	}
}

func nilToEmpty(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func (a *assessor) service(cfg *model.ServiceConfig) {
	a.add(Item{Key: ItemMonitor, State: StateNotRequired, Via: ViaNone})
	routeWanted := a.req.Route != nil || cfg.Route != nil
	switch a.doc.Spec.Adapter {
	case "managed":
		runOK := func(g hostsetup.ServiceGrant) bool {
			portOK := g.MultiInstance() || g.Port != 0 && (a.req.Port == 0 || a.req.Port == g.Port)
			return !g.External && portOK
		}
		deployOn := a.cfg.Components.Deploy
		backupDir := a.cfg.Backup != nil && a.cfg.Backup.Dir != ""
		items := []grantItem{
			{key: ItemRun, wanted: true, have: runOK, component: "deploy", enabled: deployOn},
			{key: ItemDeploy, wanted: true, component: "deploy", enabled: deployOn,
				have: func(g hostsetup.ServiceGrant) bool {
					return runOK(g) && a.containsAll(g.Runtimes, a.req.Runtimes)
				},
				narrow: func(g hostsetup.ServiceGrant) (hostsetup.ServiceGrant, bool) {
					g.Runtimes, g.Inputs = nil, nil
					return g, len(a.cfg.Services[a.name].Runtimes)+len(a.cfg.Services[a.name].Inputs) > 0
				}},
		}
		if cfg.Backup != nil {
			items = append(items, grantItem{key: ItemBackup, wanted: true, have: runOK, component: "backup", enabled: backupDir && deployOn})
		}
		if routeWanted || a.hasRoute() {
			items = append(items, a.routeItem(routeWanted))
		}
		a.serviceItems(items)
		a.managedOutput(cfg)
	default:
		a.control(cfg)
		if routeWanted || a.hasRoute() {
			a.serviceItems([]grantItem{a.routeItem(routeWanted)})
		}
		a.output(cfg)
	}
}

func (a *assessor) hasRoute() bool {
	g, ok := a.cfg.Services[a.name]
	return a.readErr == nil && ok && g.Route != nil
}

func (a *assessor) containsAll(have, want []string) bool {
	for _, w := range want {
		if !slices.Contains(have, w) {
			return false
		}
	}
	return true
}

func (a *assessor) routeItem(wanted bool) grantItem {
	return grantItem{
		key: ItemRoute, wanted: wanted, component: "ingress", enabled: a.cfg.Components.Ingress != nil,
		have: func(g hostsetup.ServiceGrant) bool {
			if g.Route == nil || (a.req.Route != nil && g.Route.Prefix != a.req.Route.Prefix) {
				return false
			}
			// A service LCM does not run is published to its port.
			return a.doc.Spec.Adapter == "managed" || g.External && (a.req.Port == 0 || g.Port == a.req.Port)
		},
		narrow: func(g hostsetup.ServiceGrant) (hostsetup.ServiceGrant, bool) {
			g.Route = nil
			return g, a.doc.Spec.Adapter == "managed"
		},
	}
}

// control states how LCM may start, stop and restart a service it does not
// deploy. Sudoers rules and the docker group are outside what LCM can read,
// so they are instructions, never a generated command.
func (a *assessor) control(cfg *model.ServiceConfig) {
	it := Item{Key: ItemControl, State: StateNotRequired, Via: ViaNone}
	switch a.doc.Spec.Adapter {
	case "systemd":
		if cfg.Scope != "user" {
			it.State, it.Via = StateManual, ViaSudoers
			it.Detail = a.detail("onboard.sudoers", "start, stop and restart of "+cfg.Unit+" need a sudoers rule", "unit", cfg.Unit)
		}
	case "docker", "compose":
		it.State, it.Via = StateManual, ViaDockerGroup
		it.Detail = a.detail("onboard.dockerGroup", "the lcm account must be in the docker group to control containers")
	case "external":
		return
	}
	a.add(it)
}

// managedOutput states the output item of a managed service that runs a
// process. The deploy helper reads the journal of the units it wrote, so the
// item follows the grant to run the service and has no command of its own.
func (a *assessor) managedOutput(cfg *model.ServiceConfig) {
	if !cfg.Runtime("managed").RunsProcess() {
		return
	}
	it := Item{Key: ItemOutput, Via: ViaComponent, State: StateUnknown}
	for _, run := range a.out.Items {
		if run.Key == ItemRun {
			it.State, it.Detail = run.State, run.Detail
		}
	}
	a.add(it)
}

// output states what reading the service's own output needs. User units and
// containers are read with the access LCM already has for them; a plain
// system unit needs the host to list it in components.journal, which root
// does with "lcm host journal". Services LCM only runs by commands, or does
// not run at all, have no output to read.
func (a *assessor) output(cfg *model.ServiceConfig) {
	it := Item{Key: ItemOutput, Via: ViaNone, State: StateNotRequired}
	switch a.doc.Spec.Adapter {
	case "systemd":
		if cfg.Scope != "user" {
			a.systemOutput(cfg.Unit)
			return
		}
		it.Detail = a.detail("onboard.output.userUnit", "the journal of "+cfg.Unit+" is read as the lcm account", "unit", cfg.Unit)
	case "docker", "compose":
		it.Detail = a.detail("onboard.output.container", "the logs are read with the docker access LCM controls the container with")
	default:
		return
	}
	a.add(it)
}

func (a *assessor) systemOutput(unit string) {
	it := Item{Key: ItemOutput, Via: ViaComponent}
	listed := a.readErr == nil && slices.Contains(a.cfg.Components.Journal, unit)
	deployOn := a.cfg.Components.Deploy
	switch {
	case a.readErr != nil:
		it.State = StateUnknown
	case listed && deployOn:
		it.State = StateGranted
		it.Revoke = &Revoke{Kind: "command", Command: hostsetup.JournalCommand(unit, true)}
	case !deployOn:
		it.State, it.Detail = StateWaiting, a.disabled("deploy")
	default:
		it.State = StateWaiting
		it.Command = CommandJournal
		a.out.Commands = append(a.out.Commands, Command{
			ID: CommandJournal, Line: hostsetup.JournalCommand(unit, false),
			Items: []string{ItemOutput}, Changes: []string{}, Existing: false,
		})
	}
	a.add(it)
}

func (a *assessor) machine() {
	a.add(Item{Key: ItemMonitor, State: StateNotRequired, Via: ViaNone})
	a.add(Item{Key: ItemMaintenance, State: StateNotRequired, Via: ViaNone})
	sec := a.componentItem(ItemSecurity, "security", a.cfg.Components.Security != nil)
	power := a.componentItem(ItemPower, "machinePower", a.cfg.Components.MachinePower)
	if power.State == StateGranted && !a.h.MachinePower() {
		power.State, power.Detail = StateWaiting, a.disabled("powerSwitch")
		if !a.wanted[ItemPower] {
			power.State = StateOff
		}
	}
	a.add(sec)
	a.add(power)
}

// remoteMachine states the items of a machine that reports through an
// agent. The join command run as root on that machine grants them; this
// host's configuration plays no part.
func (a *assessor) remoteMachine() {
	ag := a.agent
	var detail *message.Message
	switch {
	case ag.State == "active" && !ag.Reported:
		detail = a.detail("onboard.agent.noReport", "the agent has joined but has not reported yet")
	case ag.State == "active":
	case ag.State == "pending":
		detail = a.detail("onboard.agent.pending", "run the join command on the machine")
	case ag.State == "revoked":
		detail = a.detail("onboard.agent.revoked", "the agent's credential is revoked; create a new join code")
	default:
		detail = a.detail("onboard.agent.notEnrolled", "create a join code and run its command on the machine")
	}
	joined := ag.State == "active" && ag.Reported
	for _, key := range []string{ItemMonitor, ItemSecurity} {
		it := Item{Key: key, Via: ViaJoin}
		granted := joined && slices.Contains(ag.Grants, key)
		wanted := key == ItemMonitor || a.wanted[key]
		switch {
		case wanted && granted:
			it.State = StateGranted
		case wanted:
			it.State, it.Detail = StateWaiting, detail
			if joined {
				it.Detail = a.detail("onboard.agent.notGranted", "the machine did not grant "+key+"; run a new join command that grants it", "item", key)
			}
		case granted:
			it.State = StateUnused
		default:
			it.State = StateOff
		}
		a.add(it)
	}
}

// componentItem is an item that needs one optional host component.
func (a *assessor) componentItem(key, component string, enabled bool) Item {
	it := Item{Key: key, Via: ViaComponent}
	switch {
	case a.readErr != nil:
		it.State = StateUnknown
	case enabled:
		it.State = StateGranted
	case a.wanted[key]:
		it.State, it.Detail = StateWaiting, a.disabled(component)
	default:
		it.State = StateOff
	}
	return it
}

func (a *assessor) router() {
	name := a.doc.Spec.Connection
	c, found := a.h.Connection(name)
	plan := &ConnectionPlan{Name: name, State: "ok"}
	reboot := a.wanted[ItemReboot]
	monitor := Item{Key: ItemMonitor, Via: ViaConnection, State: StateGranted}
	rebootItem := Item{Key: ItemReboot, Via: ViaConnection, State: StateOff}
	switch {
	case !found:
		plan.State = "missing"
		monitor.State = StateWaiting
		if reboot {
			rebootItem.State = StateWaiting
		}
	default:
		if !c.AllowsResource(a.name) {
			plan.State = "resourceNotAllowed"
			monitor.State = StateWaiting
		}
		switch {
		case c.Allows("reboot") && plan.State == "ok":
			rebootItem.State = StateGranted
		case c.Allows("reboot"):
			rebootItem.State = StateWaiting
		case reboot:
			rebootItem.State = StateWaiting
			if plan.State == "ok" {
				plan.State = "actionNotAllowed"
			}
		}
	}
	a.add(monitor)
	a.add(rebootItem)
	if plan.State != "ok" {
		a.connectionSnippet(plan, c, found, reboot || c.Allows("reboot"))
	}
	a.out.Connection = plan
}

func (a *assessor) connectionSnippet(plan *ConnectionPlan, c connection.Connection, found, reboot bool) {
	resources := append(slices.Clone(c.AllowResources), a.name)
	slices.Sort(resources)
	resources = slices.Compact(resources)
	actions := slices.Clone(c.AllowActions)
	if reboot && !slices.Contains(actions, "reboot") {
		actions = append(actions, "reboot")
	}
	slices.Sort(actions)
	var b strings.Builder
	secret := plan.Name + "-password"
	if found {
		secret = c.PasswordSecret
		fmt.Fprintf(&b, "# in the connection %q of the connections file\n", plan.Name)
	} else {
		fmt.Fprintf(&b, "connections:\n  - name: %s\n    type: xiaomi\n    url: %s\n    passwordSecret: %s\n", plan.Name, routerURLPlaceholder, secret)
	}
	indent := "    "
	fmt.Fprintf(&b, "%sallowResources: [%s]\n", indent, strings.Join(resources, ", "))
	if len(actions) > 0 {
		fmt.Fprintf(&b, "%sallowActions: [%s]\n", indent, strings.Join(actions, ", "))
	}
	plan.Snippet = b.String()
	if !found {
		file := strings.TrimRight(a.h.SecretsDir(), "/") + "/" + secret
		plan.SecretFile = file
		plan.SecretCommand = hostsetup.ShellJoin([]string{"sudo", "-u", "lcm", "sh", "-c", "umask 077; cat > " + hostsetup.ShellQuote(file)})
	}
	plan.RestartCommand = "sudo systemctl restart lcm"
}
