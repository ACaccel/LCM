English | [繁體中文](zh-TW/console.md)

# Console

The console is LCM's web interface. This page describes what each page shows and how to do the common tasks in it. What the actions do, and the rules behind them, are described on the pages for each resource type: [services](services.md), [machines](machines.md), [routers](routers.md), [policies](policies.md) and [security](security.md). Labels below are the English ones, in italics.

## Overview

The console is a single-page application served by the `lcm` binary. It talks to the REST API and listens to one server-sent-event stream ([events](api.md#events)); changes made elsewhere, for example by the CLI, appear without reloading.

Sign in with the administrator account on *Sign in to LCM*. There is one account. Change its password in [*Settings > Account and preferences*](#account-and-preferences); if it is lost, set a new one on the host with `lcm admin set-password`.

### Sections

A fixed navigation on the left lists six sections in three groups. *Overview* and *Resources* come first, a divider follows, then *Automation*, *Security* and *History*. *Settings* sits at the bottom, above the live indicator and the account.

| Section | Use it to |
|---|---|
| *Overview* | See what needs attention and how things stand ([Home](#home)). |
| *Resources* | List, filter and operate services, machines and routers; open a resource. |
| *Automation* | Write and run policies, follow runs, edit shared modules, create policies from templates. |
| *Security* | Review security incidents, traffic and host protection across hosts. |
| *History* | Read the activity of all resources and the audit log. |
| *Settings* | Manage the account, the language, API tokens, secrets, the addresses outside systems call and where notifications go. |

Most pages have tabs under the page title; each tab has its own address, so a link opens the same tab.

### Navigation badges

A number beside a section is the count of open items in it, by the same rules as the page it leads to. It is red when any item is failing and amber when all are warnings. A section with nothing open shows no number.

- *Resources*: resources that are failing or have a warning, plus one when a host component is behind this build ([Config tab](#config-tab)).
- *Automation*: policies whose last run failed.
- *Security*: security incidents waiting for handling.
- *Overview*, *History* and *Settings* have no number.

### Search, live state and appearance

At the top of the navigation, *Search or run an action* (*Ctrl K*) opens the palette; see [Keyboard search](#keyboard-search). At the bottom, below *Settings*, the live indicator reads *Live*, *Connecting…* or *Reconnecting…*, followed by the signed-in name and *Sign out*.

The console is dark only and designed for desktop widths; there is no light theme and no separate narrow-screen layout. The language is English or Traditional Chinese; see [Switch the language](#switch-the-language).

### Keyboard search

Press Ctrl K (Cmd K on macOS) anywhere to open *Search and quick actions*. Results are grouped as *Resources*, *Actions*, *Policies* and *Pages*; the pages include the five sections above *Settings* and each *Settings* tab.

Type an action word followed by a resource name, for example `restart web`, to get a quick action. The actions are deploy, restart, start, stop, backup and rollback.

*Back up* runs immediately and reports the result in a toast. Every other action opens the resource's confirmation dialog, which shows the steps and impact before anything runs (the same dialog as the `?action=` deep link in [Resource detail](#resource-detail)).

## Rules you meet everywhere

The same few rules hold on every page, so a status, a time or a confirmation reads the same wherever it appears.

### Status words

An object (a resource or a policy) has one of five states, always shown as a dot and a word, and the word is the same in the navigation, lists, headers and the home page.

| State | Word | Meaning |
|---|---|---|
| Red | *Failing* | Unavailable: a check fails, the machine is offline or its heartbeat is overdue. |
| Amber | *Warning* | Usable but wrong, or waiting for a decision: some checks fail, external alerts fire, an operation is unconfirmed. |
| Green | *Healthy* | Nothing to do. |
| Blue | *In progress* | LCM is running an operation. |
| Grey | *Unknown* | No data yet, or deliberately idle: *Maintenance*, *Paused*, *Retired*, *Unmanaged*, *Stopped*, *Disabled*. |

One rule computes the state of a resource everywhere. A retired or unmanaged resource and a machine in maintenance are grey. An unconfirmed operation is amber, an operation in progress or a deployment blue, a failed, down or offline resource red, a degraded one or one with external alerts amber, a healthy one green.

A record that happened once shows its result in the same colors: *Succeeded*, *Failed*, *Waiting*, *In progress*, *Cancelled*, *Ended*.

Security incidents never change a resource's state, so one problem is not counted twice. They show as a red number: *Security N* beside the name in the resource list, a count in the page sentence and on the *Security* tab of the resource.

### Records open in a drawer

A record that happened (a deployment, a backup, a run, an incident, an alert, an audit entry) opens in a drawer on the right and the list stays where it is. The record is in the address, so a reload or a shared link reopens it.

| Parameter | Where |
|---|---|
| `?record=<kind>:<id>` | The *Records* tab of a resource. |
| `?run=<id>` | *Automation > Runs*. |
| `?incident=<id>` | *Security > Incidents* and the *Security* tab of a machine. |
| `?entry=<id>` | *History* tabs. |

The arrow keys step to the previous and next record, and Esc or *Close* closes the drawer. Things you manage (resources, policies, modules) open as full pages; dialogs are only for confirming an action.

### Confirmation levels

An action asks before it acts, and how much it asks depends on the risk. A button that needs a confirmation ends in an ellipsis. The dialog names its level at the top.

| Level | Actions |
|---|---|
| Runs at once | *Observe now*, *Check now* of the file integrity check, copying a command, pausing or resuming a policy, *Back up* from the palette. |
| *Confirm after preview* | Deploy, restart, stop, start, back up, restore, roll back and run job; batch actions; retire, resume and unmanage; cancel, continue and run again a policy run; undeploy a policy; delete policy state; force release a lock; revoke an API token; delete a secret that nothing names. |
| *Confirm after diff* | Save a resource document, restore an older version of it, deploy a policy over a running version, save a module as a new version. |
| *Reason required* | Enter or exit maintenance, handle a security incident, change security notification settings or send a test notification, change host protection (after a preview), revoke a remote agent, close an unconfirmed operation by hand. |
| *Reason and typed name* | Reboot or shut down a machine, reboot a router, accept a changed device identity, delete a secret that policies or connections still name. Restoring MongoDB users asks for the typed service name. |

A preview shows the steps that will run and the resources affected. A disabled confirm button says why it is disabled. A dialog with unsaved input does not close on a click outside it.

### Impact

When an action would affect other resources that depend on it, the dialog lists them. There is no separate checkbox: pressing the confirm button is the acknowledgement, and the button names the number of affected resources, for example *Confirm restart (affects 3 resources)*. If the server cannot determine the impact, confirmation is unavailable. Impact rules are in [relations and impact](resources.md#relations-and-impact).

### Times and durations

A time within the last 24 hours is relative (12 minutes ago); an older one is a date and time (`12/10 14:05`, with the year when it is not the current one: `2025/12/10 14:05`). Hovering shows the full time with seconds.

A finished duration reads `850 ms`, `48 s`, `3 min 12 s` or `2 d 5 h`; one that has not ended reads `running for 16 min`. Only chart axes use the compact style (`1m16s`). Numbers carry their unit and, where there is one, their limit, such as CPU against its threshold.

### Messages and conflicts

A result shows as a short toast; an error that needs a decision stays in a banner or in the dialog. Text that comes from the server is translated, and the original English message is kept folded under it.

Saving a document over a newer version shows a conflict dialog (see [Config tab](#config-tab)). Leaving a page with unsaved changes asks first. Empty lists say in one line what is missing and offer the one action that fixes it.

## Home

The *Overview* entry opens the home page. Its title line says how many items need attention or *Nothing needs attention*, how many resources are healthy, and when the page was last updated.

Three cards open the areas: *Resources*, *Automation* and *Security*. The big number of each is its open count, the same number the navigation shows: it is red or amber when above zero and green at zero. Beneath it is one line of context, such as how many resources there are, or whether security monitoring works.

### Needs attention

*Needs attention* collects items from every component, most severe first. Each row has a status (*Failing* or *Warning*), what is wrong, a tag for the kind, its age and one button.

| Tag | Meaning | Button |
|---|---|---|
| *Resource* | A managed resource that is failing or has a warning by the status rule. An external alert about it is folded into the same row. | *View* opens the resource. |
| *Resource* (*Host components need an update*) | Helper files on the host differ from this LCM version; the row lists the components. It is always a warning and counts once on *Resources*. | *View* opens the *Config* tab of the local machine ([Config tab](#config-tab)), or *Settings > API and integrations* while no machine resource stands for the host. |
| *LCM backup* (*No successful backup of LCM's own database for more than 48 hours*) | Backups are on but none succeeded for two days, for example because the backup policy was paused or deleted, or fails every day. Counted from the last successful backup, or from the deployment of the default policy while there is none ([self backups](operations.md#self-backups)). It leaves the list when a backup succeeds. | *View* opens *Settings > Account and preferences*. |
| *Security* | An unacknowledged immediate security incident. | *Handle…* opens the incident drawer. |
| *Automation* | A deployed policy whose latest run failed, including one that handled the failure and ended in `flow.fail` ([policies.md](policies.md#failed-runs-and-flowfail)). A failed backup of LCM's own database is the run of the `lcm-backup` policy, with the reason as its detail, for example that the backup directory is missing ([backup location](operations.md#backup-location)). Any later run, including one in progress, clears it. | *View run* opens the run. |
| *External alert* | A firing alert from Alertmanager or a generic webhook that names no resource with a row. | *View* opens the resource, or the activity filtered to external alerts. |

Run and alert rows have a row menu with *Hide*, which hides the item in this browser only; it returns if the same thing happens again. The list shows eight rows with *Show N more* and *Show less*, and at most 200 items.

### Resource status and today

*Resource status* shows the resources that have a problem as tiles with their reason, then *Healthy (N)* and *Stopped, unknown or in progress (N)* as compact chips. *All resources* opens the list. With no resources the page shows *No resources yet.* and a button *Add the first resource*.

*Today* folds the day's events into one line per deployment series, backup round or health episode, with a link *All activity*.

## Resources

*Resources* lists resources of every type. The line under the title says how many there are and how many have problems. The page header has *+ Add resource* and a menu with *Import a YAML document*.

Resources are grouped by type with the same columns in every group, problems first.

| Column | Shows |
|---|---|
| *Status* | One dot and one word. |
| *Name* | The name, with tags: *Monitor only* for a service LCM observes without managing, *This machine* or *Remote* for a machine, *Retired* or *Unmanaged* for a resource that is not managed. A red *Security N* link opens the security tab; a line under the name gives the reason of a problem. |
| *Key figures* | A service's version and 24-hour uptime; CPU, memory and disk of a machine; clients, download rate and temperature of a router. |
| *Latest activity* | A service's latest timeline entry, or when a machine or router was *Observed* (*Reported* for a remote machine). |

### Search and filters

The search box (shortcut `/`) matches names and labels. Chips filter by *All*, *With problems* or a type (*Services*, *Machines*, *Routers*; only types that exist), each with its count. *Filter* adds:

- *Label (key=value)*: only resources with that label.
- *Retired resources only*.
- *Archived records of unmanaged resources*: read-only records, opened by immutable ID.

Retired resources are not listed by default. A closed line at the bottom says how many there are and opens them; *Back to active resources* returns, and *Archived records* opens the archive.

The filters and the view are in the address, so a filtered list can be linked.

### Adding a resource

*+ Add resource* is a wizard. It does the same as [`lcm add`](cli.md#lcm-add) and shows the same plan ([resources.md](resources.md#adding-a-resource)).

1. *Type*: *Service*, *Machine* or *Router*.
2. *Setup*: starts with the choice that belongs to the type. A service asks *How LCM manages it* (*Deploy from source*, *Already running* or *Monitor only*), a machine asks *Which machine* (*This machine* or *Another Linux machine*) and a router asks *Router model* (today only *Xiaomi router*). Below it come the fields of that choice. A machine or a router also lists its optional items (security protection and power actions, or reboot) as cards. *Another Linux machine* asks only for the name, the units and the journal, and offers only the security component: a remote machine is observed, so it has no power item.
3. *Review*: *Next* sends the draft to the server, which answers with the document it will create, its validation and what the document needs from the host. Problems are listed and *Create* stays disabled until there are none. Each management item shows its state in words (*Needs no grant*, *Granted*, *Waiting for a grant*, *Set up by hand*) and the one root command that opens the waiting ones, with a *Copy* button. A router shows the connections-file steps instead of a password field.

The fields of *Setup* sit in short sections: a deployed service has *Name and source*, *Build*, *Run* and *Site and backup*, and its optional fields are behind one closed *Advanced*. *Create* stores the resource and opens it; nothing is granted on the host by creating it. The command is text only: LCM never runs it.

For *Another Linux machine*, *Create* adds a fourth step, *Join*, and keeps the dialog open. It shows the one line to run as root on the new machine (which must be on the tailnet), with *Copy*, when its code expires and that it works once. Below, the connection reads *Waiting for the first report* and becomes *Online* when the machine's agent reports. Closing the dialog loses nothing, because the machine's *Config* tab shows the same state ([remote machines](machines.md#remote-machines)).

*Import a YAML document* (in the page header menu) is the advanced way for a document you already have: choose the type and adapter, edit the YAML skeleton, *Validate* it and *Create* it. It shows no host grants. See [registration](machines.md#registration-and-configuration).

### Row menu

A row's menu offers *Open*. For managed services that LCM controls it also offers *Deploy…*, *Restart…*, *Stop…* and *Back up…*, which open the resource's confirmation dialog through the `?action=` link (see [Resource detail](#resource-detail)).

### Batch mode

Batch mode runs one action over several managed services.

1. Press *Select several*. Checkboxes appear on managed services only.
2. Tick rows, or type `key=value` under *Select by label* and press *Select*.
3. Choose an action: start, stop, restart, deploy, roll back or back up.
4. *Preview…* shows the ordered plan with each step and its impact.
5. Press the confirm button, named *Confirm <verb>* or *(affects N resources)* when there is impact.

Steps run in the planned order and the run stops at the first failed step. Progress is shown per step. Group actions are described in [resources](resources.md#group-actions).

### Graph

The *View* switch changes *List* to *Graph*. The graph shows the relations between resources (see [relations and impact](resources.md#relations-and-impact)); arrows point from the declaring resource to its target. By default only resources that have relations appear; clear *Only resources with relations* to see them all. The same relations are available as a list under *Relations as a list*.

## Resource detail

Open a resource from the list, the palette or any link. Its address is `/resources/<name>/<tab>`; addresses of former console pages redirect to the page that now holds their content. The page starts with the header, then banners that need your eye, then the tabs.

### Header and actions

The title line shows the name, a tag (*Service*, *Machine · local*, *Machine · remote*, *Router*), the status and one sentence: for a service its state, how many checks pass, the deployed version, when and by whom; for a machine or router the state, the latest observation and uptime; for a remote machine the last report and the agent version. Pending security incidents are added in red.

The header holds the common actions as buttons: *Deploy* and *Restart* for a service, *Observe now* for a machine or router, and *Enter maintenance* or *Exit maintenance* for the local machine. The *More* menu holds the rest in groups, destructive ones in red and last:

- *Operations*: for a service *Stop*, *Back up*, *Restore…*, *Roll back…*, *Run job…*, *Reapply route*, *Start* and *Observe now*.
- *Power*: *Reboot…* and *Shut down gracefully…* for a machine, *Reboot…* for a router.
- *Management state*: *Retire…*, *Resume*, *Unmanage…*.

The external dashboard is a link, not an action, so the menu does not list it ([Overview tab](#overview-tab)). An action the resource can never perform is not listed. One that is only unavailable now (the state, maintenance or a missing grant) stays in the menu, disabled, with a short reason. An archived (unmanaged) resource has no actions.

`/resources/<name>/<tab>?action=<action>` opens that action's dialog once and then removes the parameter from the address. An unknown or unavailable action is ignored, and *Observe now* is never started this way. The list's row menu and the palette use this link.

### Banners

Banners under the header say what needs a decision, most important first, each with its way out.

| Banner | Shown when | Buttons |
|---|---|---|
| *Unmanaged*, *Retired* | The resource is archived or retired. | None. |
| *Outcome unconfirmed* | A power or maintenance operation was requested but its outcome is not confirmed. | *Check*, *End manually…* |
| *In progress* | LCM is running an operation or deployment. | *View progress* |
| *An open request* | This browser kept a request that has no open operation. | *View progress*, *Query / retry with the original key*, *End this attempt* |
| *Identity changed* | The local machine's device identity differs from the registered one; observation is paused. | *Accept current identity…* |
| *Maintenance* | The machine is in maintenance; automation of its services is paused. | *End maintenance…* |
| Problem | A check fails or the resource is failing. A check that began failing after the latest deployment says so. | *View checks* (off the overview), *Roll back to previous…* |
| *Waiting for grant* | A management item waits for a host grant. | *Copy command*, *Open config* |
| *Update needed* | On the local machine, on every tab except *Config*, the helper files on the host differ from this LCM version. | *Copy* the update command, and a link *Update steps*. |

The *Update needed* notice lists the differing files, names the update command, `make build && sudo bin/lcm host apply`, and warns not to run `sudo lcm host apply`. The *Config* tab shows the same notice in its *Host components* card ([Config tab](#config-tab)). Components that are not installed, and root-only files the `lcm` account cannot read, stay silent; see [component status](operations.md#component-status).

### Tabs

A service or machine has four tabs: *Overview*, *Security*, *Records* and *Config*. A router has no security data and has three: *Overview*, *Records* and *Config*. The *Security* tab carries the count of pending incidents.

### Overview tab

What shows depends on the type. A wide column holds the figures and charts, a narrow one what the resource runs on, depends on and is automated by. The *Dependencies* card and the external dashboard are on every type.

| Panel | Shown for | Contents |
|---|---|---|
| Key figures | Service | *24 h availability*, *Average response*, *Current version* and *Latest backup* (*Not configured* with a link *Set up backups →* when no backup is set). |
| *Checks* | Service | One row per check: *Status*, *Check*, *Result*, *Response*, *Availability*, *Last run*, with a 24-hour availability strip. |
| *Response time* | Service | The latency chart of a chosen check with a range switch (24 hours, 7 days, 30 days). |
| *Instances* | Service with `config.instances` | One row per instance; the row menu starts, stops or restarts that instance. A stopped instance shows *Disabled (stopped by an operator)*. |
| *Route* | Service with a route | The result of the last apply, the changes it made on the host and dropped settings; when it was not applied, send it again with *Reapply route*. Below, the proxy, static file, redirect and header settings in plain words. |
| *Traffic* | Service with a route, on a host with the security component | Requests, server error rate, response time and over-limit requests of this service with the requests chart, for a range you pick (*1 hour*, *24 hours*, *7 days*), and a link *Traffic and limits →* to [*Security > Traffic and limits*](#traffic-and-limits) filtered to the service. |
| *Runtime* | Service | *Runs as*, *Host* and *Source* (the git branch), and *External dashboard* when the resource has one. |
| *Dependencies* | Service, machine, router | *Depends on*, and *Runs on* and *Control path* when declared, each target with a health dot; *Depended on by* and *Control path dependents* as the server computes them; below, a compact graph of the neighbourhood and a link *Full relation graph →* to *Resources* in the graph view, centred on the resource (`/resources?view=graph&focus=<name>`). The relations are edited in the definition on the *Config* tab. |
| *External dashboard* | Machine, router | A small card with the link; a service shows it as a row of *Runtime*. |
| *Automation* | Service | The deployed policies that deploy, back up or watch the resource, with *Apply template*; *Last run failed* marks a failing one. *Runs for this resource* opens *Runs* limited to the policies that concern it. |
| Usage and trend | Machine | CPU, memory and disk against their limits; the *CPU and memory* chart with a range switch; a closed *More observation details* (swap, inodes, boot ID, units, interfaces, pressure). |
| *Services on this machine* | Local machine | The services it hosts and how many have problems; *Show in resources →*. |
| *Host traffic* | Machine whose Nginx the security component observes: the local machine when the component is installed for it, a remote machine that joined with the security grant | Traffic of all services behind the host's Nginx, as the service card shows it, with a link *Traffic and limits →* filtered to the host. |
| *Security* | Machine | The pending incidents and a link *Security tab →*. |
| *Current status*, *WAN* | Router | What the router reported; charts for CPU and memory, WAN rate, connected devices and temperature. |
| *Observation sources* | Machine, router | A line such as "12 / 18 available". Sources that are unknown or unavailable are listed with a translated reason; the available ones fold into one closed line. |
| *System* | Machine | The operating system, hardware and boot time. |

Each range choice is one history request for that range, not a filter over loaded samples, and gaps are not filled in (see [events, gaps and history](machines.md#events-gaps-and-history)). A closed *Technical details* section lists the ID, connection, labels (only when there are any), config version and creation time.

The external dashboard is the link the annotation `lcm.dev/dashboard-url` names, on any resource type. It opens in a new tab and shows only the host name; the full address is its tooltip. An annotation that is not a plain `http` or `https` address shows nothing.

### Security tab

The security content of a machine or service: its incidents, and beside them the data collection and protection of a machine or the route settings of a service. It is described under [Security tab of a resource](#security-tab-of-a-resource); traffic is on the [overview](#overview-tab).

### Records tab

The tab holds one timeline of the resource: deployments, backups, health changes, operations, config changes and alerts. For machines and routers, stored observation events and durable operations are merged in by the time they occurred.

- Chips *All*, *Deployments* (services), *Backups* (services), *Health*, *Operations*, *Config changes* and *Alerts* filter by kind.
- The range switch (*Today*, *7 days*, *30 days*, *Custom*) sets the period; both are in the address.
- Entries are grouped by day. *Load earlier records* extends the list.
- A row opens its record in the drawer (`?record=`).
- A service whose runtime has output starts the tab with the *Service output* block ([services.md](services.md#service-output)). Nothing is read until *Read the last 200 lines* is pressed. A selector chooses 100, 200 or 500 lines, and for a managed service with instances one instance or all of them. The lines show in a dark, wrapping viewer scrolled to the newest line, with *Refresh*, *Copy*, *Download* and the time of the read. The block always says that the text is unfiltered and may hold secrets. While the host does not allow the read it shows the reason and the root command instead.
- When a check of a service fails, the overview's checks card links to the block.

The deployment drawer shows the version, the trigger, the duration, a link to the run and the last lines of the output, with *Download full output* and *Roll back to this version…*. The backup drawer shows size, set and what was skipped, with *Restore from this backup…* (disabled for a set that retention removed). An operation drawer shows its steps and result. Every drawer has *View in audit log*.

With the *Deployments* chip a service also shows the success rate and a duration chart of the latest deployments. Machine records show only the limited events the API keeps, not the full journal.

### Config tab

The tab holds the definition and the permissions of the resource.

1. Edit the YAML in *Definition*. *Validate* checks it on the server. The card header also has *Export YAML*, which shows the stored document in a dialog with *Copy*.
2. *Save as new version…* opens *Confirm changes: differences from version N*, a diff against the stored version.
3. Confirm to save. If someone saved a newer version meanwhile, a conflict dialog offers *Discard my changes and load the latest* or *Overwrite on top of the latest version*.

Leaving the page with unsaved changes asks first. Archived resources are read-only. The relations of the resource are part of the definition: edit them there; the [overview](#overview-tab) shows them and the resources they affect.

The local machine also shows *Host components* first in the side column: the helper files root installs on the host against the versions built into this LCM, as *Up to date*, *Outdated*, *Files missing*, *Not installed* or *Cannot tell*, each component with its files, and for the deploy helper the count and names of the units it may read the journal of. When one differs, an *Update needed* notice at the top of the card gives the update command, with *Copy command* and *Update steps*. On the other tabs of the local machine the same notice is a banner ([Banners](#banners)). Only the host can update the files ([component status](operations.md#component-status)).

The side column holds:

- *Host grants*: one card per management item with its state, then the root command that opens the waiting ones (with *Copy*) and, closed, *How to take a grant back*. It refreshes while an item waits, so a command run in a terminal shows up without a reload.
- *Connection: <name>* on a router: the connection from the host's connections file (`LCM_CONNECTIONS_FILE`) that the router uses, with its type, the write actions it allows and the resources it allows. Only the host can change it; documents can name a connection but not widen it ([connections](resources.md#connections)).
- *Version history*: the latest versions, older ones folded under *N earlier versions*, with *Compare* and *Restore as new version…*.

A remote machine has *Agent connection* in place of the grants: the connection in words (*Waiting for the first report*, *Online*, *Online, but no recent report*, *Revoked*), the last report, version and platform, *Generate join command…* and *Revoke…*. The join command is a dialog with the line to run as root and the option *Install the security component on the machine*; while the machine is online, a new command cannot be generated. *Revoke…* asks for a required reason and says that LCM rejects everything the machine sends afterwards; stored data stays. The side column then shows *After revoking* in place of the grants.

### Dialogs

**Service action dialog.** Opening it runs a dry-run preview and lists the steps to run. Deploy has a version field ("Version (commit; leave empty for the latest on the config branch)"), run job has a job select and restore has a backup choice. The button *Confirm <verb>* (or *Confirm <verb> (affects N resources)*), for example *Confirm deploy*, is enabled only once the preview matches the current inputs. For a MongoDB service restore offers *Also restore MongoDB users and roles*, which needs the service name typed. Progress is shown in the dialog.

**Power dialog** (machine or router reboot, machine shutdown). It names the target, shows the disclosure, the maintenance it will enter or keep with a preview of the workloads, any impact, and asks for a required reason and the resource name typed. The confirm button is red.

The browser keeps the attempt in local storage while it is open, so a closed tab does not lose it: *Query operation* asks the server for its state and *End this attempt* forgets it. An operation whose outcome is unknown offers *Close manually (unverified)*, with a reason and an acknowledgement checkbox; see [operation states](machines.md#operation-states).

**Maintenance dialog.** One reason is required. Entering maintenance also lists the workloads the entry records, or the active maintenance it keeps.

**Identity dialog.** A reason and the typed machine name; see [changed device identity](machines.md#changed-device-identity).

**Phase dialog** (*Retire…*, *Resume*, *Unmanage…*). An optional reason of up to 1000 characters, the impact if there is any, and the confirm button. *Unmanage…* returns to the list afterwards. Phases are described in [identity and phases](resources.md#identity-and-phases).

## Automation

*Automation* has three tabs, *Policies*, *Runs* and *Modules*. The line under the title says how many policies there are, how many failed in their last run and how many runs happened this week. The header has *Create from template* and *+ Add policy*; on *Modules* it has *+ Add module*. Policies themselves are described in [policies](policies.md).

### Policies

A table of policies, problems first. A search box and chips (*All*, *Problems*, *Paused*, *Not enabled*, *Notifies*, each with its count) filter it; both are in the address.

| Column | Shows |
|---|---|
| *Status* | The state, or *Paused* or *Not enabled* in grey. |
| *Policy* | The name, and a line with the reason: *Last run failed*, *Paused, not receiving events*, *Draft, not deployed*, or the deployed version and where it notifies. |
| *Trigger* | The trigger in words, such as "New commit on main" or "Every day at 03:00". |
| *Target resources* | The resources the policy acts on, linked, or *decided by the event*. |
| *Last run* | The result and time of the latest run; it opens the run. |
| *Last 7 days* | Seven bars, green for a day of successes, red for a day with a failure. |

A row menu offers *Open policy*, *View runs*, *Run manually…* (only for a deployed policy), and *Pause* or *Resume*. *+ Add policy* asks for a policy name (lowercase letters, digits and hyphens, starting with a letter, up to 63 characters) and opens the editor on a new policy.

### Policy page

A policy opens as a page at `/automation/policies/<name>`. The title line shows the status and the version, when it last ran and where it notifies. The editor has a canvas of nodes and a side pane with *Properties* and *YAML*.

- *+ Add node* opens the node picker, with search. Nodes and their properties come from the server.
- Node positions are stored in the policy's `metadata.annotations`.
- The Delete key removes the selected nodes or edges. Ctrl+Z, or *Undo delete*, takes the last deletion back while nothing else has changed.
- A notify step's *Properties* start with a *Destination* choice: *LCM notification channels*, *Webhook (a secret holds the URL)* or *None, send nothing*. It sets `target`, `url`, `urlSecret` and `optional`; a destination that an expression decides at run time is edited in the fields below.
- *Validate* checks the policy on the server.
- *Save and deploy…* saves a new version and deploys it. Over a deployed policy a dialog first shows *Confirm deployment: differences from the running version N*.

The *More* menu holds:

- *Run manually…*: choose the mode (*Simulated (dry-run)* or *Live*), the trigger node and an event as JSON. It runs the deployed version, so the item is disabled for a policy that is not deployed.
- *Version history*: earlier versions; *Load this version* loads one into the editor.
- *State data*: see below.
- *Pause* or *Resume*, and *Undeploy…* in red.

### Policy state

*State data* in the policy's *More* menu opens a drawer (`?panel=state`). State is what a policy remembers with its state nodes, such as the id of the last message it sent, so the next run can read it. The drawer lists each key with its value and when it was *Updated*. *Delete…* removes one value after a confirmation; the next run behaves as if it never stored it. Use it when a policy misbehaves.

### Runs

*Runs* lists runs, newest first. Chips *All*, *Failed*, *Running* and *Waiting* filter by result, with counts; the filter popover adds the policy and a time range (*Today*, *7 days*, *30 days*). `?resource=<name>` limits the list to the policies that act on or listen to a resource, with *Show all* to clear it. Each run is one row: *Result*, *Policy*, *Started*, *Took* and the trigger. Consecutive successful runs of a policy fold into one row that expands to the individual runs. *Load more* extends the list.

A run opens in a drawer (`?run=`). It leads with a sentence on the outcome, such as "Failed at step 3: …", then the steps as a list or a graph, the details of the selected step as labeled facts, and a closed time-per-step chart. The original messages, inputs and outputs are folded.

- *Open policy* goes to the policy.
- *Run again…* runs the version deployed now with the trigger event of this run.
- *Cancel run…* stops a running run; finished steps are not undone.
- *Continue…* resumes a step that waits for outside input, with an optional JSON payload as its output.

### Locks

Under the runs, a line says how many locks are held, or *No locks held*. Opening it lists each lock with its holder, when it was acquired and when it expires. *Force release…* frees one after a confirmation; if the holder is still running, two parties may then act at once. The release is audited.

### Modules

A module is a reusable part of a policy; policies include it with a module node. *Modules* lists each module with its latest version, parameter count and who updated it. *+ Add module* asks for a name and opens the module page.

A module opens as a page at `/automation/modules/<name>`: a YAML editor with *Validate* and *Save as new version…*, which shows a diff first, and a *Version history* with *View*, *Compare with the edit* and *Load this version*. Deployed policies keep the module version they were compiled with until they are deployed again.

### Templates

*Create from template* opens a dialog in three steps; the same dialog opens from *Apply template* on a service's *Automation* card.

1. Pick a template: Auto deploy, Scheduled backup, Post-deploy verification, Certificate expiry notification or Restart when unhealthy.
2. Enter a policy name and fill in the parameters. Choosing a service fills the repository and branch from its `source.url` and `source.branch` until you edit them. Deploy windows are edited as rows. The notification destination is an explicit choice, *LCM notification channels* by default, *Webhook* (with the secret that holds its URL), *konata notification relay* (Auto deploy only) or *None*; only the fields of the chosen destination are shown.
3. *Preview and create* shows the policy that will be deployed. *Create and enable* creates and deploys the policy.

Templates are described in [templates](policies.md#templates).

## Security

*Security* has three tabs, *Incidents*, *Traffic and limits* and *Hosts*, and collects what is common to all hosts. A machine selector in the header (*All hosts* or one host) appears when more than one machine exists and filters every tab. The behavior behind the tabs is described in [security](security.md). Notification settings are not here; they are in [*Settings > Notifications*](#notifications).

The line under the title says how monitoring stands (*Monitoring is healthy*, *Security monitoring is disabled* or a problem such as failing deliveries), how many incidents wait ("N to handle") and the notification mode, which links to *Settings > Notifications*. The *Incidents* tab carries the count of waiting incidents.

### Incidents

*To handle* lists unacknowledged immediate incidents, each with *Handle…*. Below, *Incidents in the last 7 days* lists records, one row per condition on one host, not per incident: a backlog that cleared 40 times in a week is one row with counts. Columns are *Status*, *Incident*, *Occurrences* and *Last seen*. Every row of both lists, and every security row of the home page, carries a tag naming the source that reported it, such as *auditd* or *AIDE*.

Chips *All*, *Important* and *Routine* filter by tier. A filter adds service, source, severity, detection state and a from/to range. A line says how many routine records are tucked under *Routine*. A tag tells how a condition is handled: *Notifies at once*, *Notifies after* a set time, *Recorded only* or *LCM's own change, recorded only* ([notification tiers](security.md#notification-tiers)). A row with several incidents expands to them.

One rule colors an incident everywhere: red (*Critical*) or amber (*Warning*) means it waits for handling; a grey dot means it still fires but needs nothing from you (acknowledged, paused or recorded only); green means it is over and nothing is left to do. An incident that leaves *To handle* therefore never shows green while it still fires.

An incident opens in a drawer (`?incident=`) with two parts.

- *What happened*: the state, severity and how it notifies, a sentence on what this kind of incident means and what to do, then the details: machine, service, source, first and last seen, occurrences. The raw IDs, the fingerprint and the collector's English summary are the only folded part.
- *Handling*: whether the incident is acknowledged or paused, then the actions as options, each with a line explaining it and each needing a *Reason* of 1 to 500 characters: *Acknowledge and remove from the list*, *Add a note only*, *Pause notifications* (60 minutes by default, at most 24 hours) and *Resume notifications* (only while a pause runs). *Handling history* follows, with a link *View in the audit log*.

After *Save handling* succeeds, a confirmation below the button names what was done and when.

### Traffic and limits

Pick a time range (1 hour, 24 hours or 7 days) and filter by category and service. The tab counts only the requests Nginx on the host passes to services.

A row of tiles shows requests, the *Server error rate (5xx)*, the *Average response time* (the wait for the first answer, so a long-lived connection counts for its handshake) and, when above zero or the limits apply, *Too many requests (429)* and *Over-limit requests (not blocked)*.

Charts show *Requests and errors*, *Response time* and *Data volume*. The *Response outcomes* card splits requests by outcome, and *Traffic per service* lists each service with its counts; a row opens the service. A closed table by period follows. Queries are described in [traffic observations](security.md#traffic-observations).

### Hosts

*Hosts* shows each machine's protection on one row: *Status*, *Host*, *Audit log*, *File integrity*, *Traffic limits*, *Data collection*, *To handle* and *Last report*. A row opens the machine's *Security* tab. Routers are not listed: they have no security component. A remote machine manages its protections itself, so its protection columns read *Not reported*.

Below, *Host change log* lists the protection changes made across hosts, with a link *Audit log →*.

### Security tab of a resource

A machine's or service's own security content is on the *Security* tab of its page and uses the same components as the area, filtered to that one resource. The tab has two columns: the incidents in the wide one, and in the narrow one the state of what protects.

A machine shows *Incidents to handle* and *Incidents in the last 7 days* in the wide column. The narrow column holds:

- A banner on *Data collection*: the collector sends audit records, file checks and Nginx traffic every minute; a problem means data may be missing, not that a protection failed. A closed list shows each source.
- One card per protection: *Audit log (auditd)*, *File integrity (AIDE)* and *Traffic limits (Nginx)*. Each says how it stands, then lists its settings with the current value and a button: *Watched items* (*Change…*), *Schedule* (*Change…*), *Last check* (*Check now*), *Baseline* (*Request update…*, which still needs a local sudo approval) and *Limits* (*Adjust…*). A setting the host refuses says why in place of its button.
- The *Host change log* and a closed *Technical details: raw component values*.

A button opens the setting in a dialog with the reason field. *Preview change* replaces it with the review dialog: tick the confirmation checkbox and press *Apply change*. A failed preview keeps the dialog and its input. When the security component is not installed, the tab says how to install it; see [host changes](security.md#host-changes). A remote machine's protections are read only here.

A service shows *Related security incidents* in the wide column and a *Route settings* card (*Apply state*, *Traffic limits*, *Security headers*, with a link to the *Config* tab) in the narrow one. Its traffic is not on this tab; it is on the [overview](#overview-tab). A service without a route shows why it has no traffic and how to set a route.

## History

*History* has two tabs, *Activity* and *Audit log*. A range switch (*Today*, *7 days*, *30 days* or *Custom*) in the header is shared by the tabs and carried in the address. The line under the title counts the entries of each in the range.

### Activity

The feed of deployments, backups, health and config changes of all resources, and the alerts that external systems send; the *Records* tab of a resource shows the same feed for that one resource. Events are folded into stories, one per deployment series, backup round or health episode, grouped by day.

Chips *All*, *Deploys*, *Backups*, *Health*, *Config changes* and *External alerts* filter by kind, and a resource select narrows the list to one resource. A story opens in a drawer (`?entry=`) with its events, a link to the resource's records and the original text.

*External alerts* are alerts from Alertmanager and generic webhooks. Firing alerts ignore the time range. When none have arrived, the empty state links to the [inbound endpoints](api.md#inbound-endpoints) in *Settings > API and integrations*.

### Audit log

The audit log answers who did what: people, policies, API tokens and LCM itself. It lists every state-changing action, one row per entry: *Time*, *Actor* with its kind (*User*, *Policy*, *API token*, *System*), *Operation* in words, *Target* and *Result*. Handling an incident in the console is recorded here.

Chips by actor kind, a search box and a filter for actor, action (a prefix is allowed, such as `service`) and target narrow the list. An entry opens in a drawer with *Open target* and the raw action code.

The tab opens on what people and API tokens did. What LCM and its policies did on their own (automatic deployments, backups, notifications) is hidden behind a line that says how many entries there are; one click shows them. Within them, the security component's scheduled collection and housekeeping stays behind a second such line. A filter on actor, action or target, the *Policy* or *System* chip and a link to one entry show automatic entries without that click. The count under the page title is of the entries by people and API tokens.

Consecutive identical entries of a system actor fold into one row with a count and the time range, whatever their targets; the count opens the entries behind the row. A target that has a page links to it: a resource, a policy, a run or an incident (the incident opens in its drawer). Entries are never edited and never contain passwords or tokens.

## Settings

*Settings* has three tabs, each with its own address: *Account and preferences* (`/settings/account`), *API and integrations* (`/settings/api`) and *Notifications* (`/settings/notifications`). `/settings` opens the first. Resource-specific settings are on the resource's own page: host components, host grants and connections are on its [*Config* tab](#config-tab).

### Account and preferences

Four parts: the account and its settings, the sessions of the account, and LCM's own backups.

- **Account.** Who is signed in (*Signed-in account*) and the *Display language* (changed with *Change…* in a dialog). *Password* has *Change password…*, which asks for the current password and the new one twice (at least 8 characters). A wrong current password is refused and counted like a failed login: after 10 in 10 minutes from one address or for the account, further attempts are refused for the rest of the window. When it succeeds, this browser stays signed in and every other session is signed out. *If the password is lost* shows `lcm admin set-password` with *Copy command*; it runs on the host and is the way back when no session is left.
- **Signed-in sessions.** One row per session: when it signed in and when it expires, with *This browser* marking the one you use. LCM keeps nothing else about a session, so there is no address or browser name. *Sign out* ends one other session and *Sign out other sessions* ends all of them, each after a confirmation. Both are audited, and API tokens cannot do either.
- **LCM's own backups.** Shown while `LCM_SELF_BACKUP_KEEP` is above 0. *Taken by policy* links the deployed policies that contain the backup step, with *Paused* beside a paused one; when none exists or all are paused, a notice says that no backup is taken. *Latest backup* gives its time and size. *Backup directory* gives the directory in use (`LCM_SELF_BACKUP_DIR`, else `<data dir>/backups`) and, when it is the default, how to move the backups to another disk. The table lists the recent backups (older ones fold) with *Time*, *Backup* (the result and any error, such as a missing directory) and *Size*.
- **How to restore.** The restore command for the newest backup with the data directory and, when it is not the default one, the backup directory, and *Copy command*; restoring runs on the host ([operations.md](operations.md#restore)).

### API and integrations

How programs and outside systems reach LCM, in up to five parts.

- *API tokens*: a table of tokens with *Status*, *Name*, *Scope* (*admin (full API)* or *ingest (alerts, heartbeats, webhooks)*), *Created* and *Last used* (*Never used* when it has none). Tokens can only be created and revoked from a console session; an API token can never do either ([authentication](api.md#authentication)).
  - *+ Create token* asks for a name and a scope.
  - The token value is shown once, in a dialog with *Copy*. It cannot be shown again.
  - *Revoke…* in a row asks to confirm and takes effect immediately. Revoked tokens fold into one line.
- *Secrets*: the values that policies, connections and notify steps refer to by name, one row per secret with *Name*, *Used by* (links to the policies, modules and resources that name it), *Modified* and *Status*. The console writes values but never shows one ([managing secrets](operations.md#managing-secrets)).
  - *+ New secret* asks for a name, the value in a password field and your account password. Nothing typed survives the dialog.
  - *Replace…* asks for a new value and the password; the old value is not shown. A name that documents mention but nothing provides shows *Not created* with *Create…*.
  - *Delete…* asks for the password. While something still names the secret, the dialog lists it and asks for a reason and the secret's name typed.
  - A secret that a server setting names (such as the security channels) shows *Managed by the host* and the setting, and has no buttons: the console must not be able to redirect security alerts. A secret that only the server environment provides shows *From the server environment*.
  - The policy editor's node form and the template dialog suggest the existing names where a prop or parameter names a secret, accept any text, and link to *New secret* in a new tab.
- *Inbound integration endpoints*: the addresses outside systems call, grouped as *Alert receivers*, *Heartbeats*, *GitHub* and *Policy webhooks*, each with a copy button, what to point at it and which token it needs. A hint says that alert receivers, heartbeats and unsigned webhooks need a token with the *ingest* scope, and *Create ingest token* in the card header opens the token dialog, whose scope starts as *ingest*. The addresses are built from the console's own origin; replace the host name with one the remote system can reach. See [inbound endpoints](api.md#inbound-endpoints).
- *Connections no resource uses*: each connection from the host's connections file (`LCM_CONNECTIONS_FILE`) that no resource names, as a card with its type, the write actions it allows and the resources it allows. A connection a resource uses is shown on that resource's [*Config* tab](#config-tab). Only the host can change connections; documents can name a connection but not widen it. See [connections](resources.md#connections). The part is absent when every connection is in use.
- *Host components*: shown here only while no machine resource stands for the host, so the update notice never goes missing; otherwise it is on the local machine's [*Config* tab](#config-tab).

### Notifications

Where LCM sends notifications. The settings are global, so they are here and not in *Security*. *Security incident notifications* and *Change history* are two cards side by side; editing happens in a dialog that asks for a reason.

- *Channels*: the configured channels by name, with a link to [notification channels](security.md#notification-channels); without one, incidents are still recorded and shown. Destinations and keys are set in LCM's environment file and secrets on the host; the console cannot change them.
- *Security notifications*: *Off*, or *On:* followed by its scope. *Change…* opens one dialog with the on/off switch and, while it is on, the scope: *Important incidents only (recommended)* with how long a routine condition must last (60 to 86400 seconds), or *All incidents* with the cooldown and the minimum level. Below the scope, the quiet time after which a further audited change counts as a new burst (300 to 86400 seconds).
- *Delivery queue*: what waits, failed, was dropped or given up.
- *Test notification*: *Send test…* opens a dialog with a reason; the result is shown in words, such as *Delivered and marked resolved*, and *Check result* asks again.

Channels are set in the LCM server configuration (`/etc/lcm/lcm.env`), not in the console; *Setup steps* opens the guide. When that configuration disables the module or has no channel, the lines say so in place of their buttons. Turning notifications off or narrowing them tells the current channels first. See [notification settings](security.md#notification-settings) and [notification test](security.md#notification-test).

*Heartbeat* is a read-only card with whether the [outbound heartbeat](operations.md#heartbeat) is sending, its interval, its last success and its latest error, or how to set it up. A *Policy messages to the server channels* row appears only while messages wait, expired or were dropped ([system notifications](operations.md#system-notifications)). LCM has no notifications of its own to switch: security incidents go through the channels above, and everything else, including the failure of LCM's own backup, is reported by policies.

*Policy notifications* is a read-only list of the other kind of notification: everything else is reported by the notify steps of policies, and the destination is what the policy document says. A step reads *LCM notification channels* when it sends through the channels of the server configuration, names its kind and secret for a webhook, and reads *No destination set* in grey when it sends nowhere. A policy without a notify step sends nothing and is not listed. The table has *Policy*, *When it notifies* and *Destination*; a row opens the policy, and *See all in Automation →* opens the policy list filtered by the *Notifies* chip.

## Common tasks

### Deploy a service

1. Open the service and press *Deploy*, or choose *Deploy…* in its row menu.
2. Leave the version empty for the latest commit on the config branch, or enter a commit.
3. Read the steps to run and the impact.
4. Press *Confirm deploy* and follow the progress; the deployment appears on the *Records* tab.

### Restart a service

Press *Restart* on the service (or *Restart…* in its row menu, or `restart <name>` in the palette). Read the steps and impact, then press *Confirm restart*. For one instance, use the instance's row menu on *Overview*.

### Back up and restore

1. Choose *Back up* in *More* (or *Back up…* in the row menu). The palette's *Back up* runs immediately.
2. Open the *Records* tab, filter with *Backups* and open the backup.
3. To restore, press *Restore from this backup…*, check the preview and confirm.

See [backup and restore](services.md#backup-and-restore).

### Reboot a machine or enter maintenance

1. Open the machine. For a reboot or shutdown, choose *Reboot…* or *Shut down gracefully…* in *More*.
2. Read the target, the workloads in maintenance and any impact.
3. Enter a reason and type the machine name.
4. Press the confirm button and follow the banner *In progress*.

To enter or leave maintenance without a power request, press *Enter maintenance* or *Exit maintenance* in the header; only a reason is needed.

### Accept a changed device identity

When the local machine's identity is `changed`, the banner *Identity changed* appears. Press *Accept current identity…*, enter a reason, type the machine name and confirm.

### Retire or unmanage a resource

Choose *Retire…* or *Unmanage…* in *More*, optionally enter a reason and confirm. *Resume* brings a retired resource back.

### Acknowledge an incident

1. On *Home* or *Security > Incidents*, find the item under *Needs attention* or *To handle*.
2. Press *Handle…* to open the incident.
3. Choose *Acknowledge and remove from the list*, enter a reason (1 to 500 characters) and press *Save handling*.

The incident leaves the list; detection and records are unaffected. To mute a repeating condition for a while, choose *Pause notifications* instead.

### Change notification settings

1. Open *Settings > Notifications*.
2. On the *Security notifications* line, press *Change…*.
3. Switch notifications on or off, or choose the scope and set the values shown under the chosen option.
4. Enter the required reason and press *Save settings*.

To check delivery, press *Send test…* on the *Test notification* line, enter a reason and send; *Check result* shows the result of a test already sent. To see where each policy notifies, read *Policy notifications* on the same tab.

### Inspect and clear policy state

1. Open the policy and choose *State data* in *More*.
2. Read the stored keys and values.
3. Press *Delete…* beside a value and confirm. The next run behaves as if it never stored it.

### Edit a module

1. Open *Automation > Modules* and choose the module.
2. Edit the YAML and press *Validate*.
3. Press *Save as new version…* and confirm the diff.
4. Deploy the policies that use the module again; deployed policies keep the version they were compiled with.

### Find an inbound endpoint

1. Open *Settings > API and integrations*.
2. Find the integration under *Inbound integration endpoints* and press the copy button on its address.
3. Replace the host name if the remote system reaches LCM under another name, and use the token scope named beside it.

### Create an API token

1. Open *Settings > API and integrations* and press *+ Create token* under *API tokens*.
2. Enter a name and choose the scope: `admin` for scripts that use the whole API, `ingest` for a system that only sends alerts, heartbeats or webhooks.
3. Press the create button and copy the value with *Copy* before closing the dialog.

### Create a secret

1. Open *Settings > API and integrations* and press *+ New secret* under *Secrets*. A *Create secret* link in a policy form opens the same dialog.
2. Enter the name the policy will use, paste the value, enter your account password and press *Save secret*.
3. In the policy, pick the name in the secret field. To change the value later, press *Replace…* in the row.

### Switch the language

1. Open *Settings > Account and preferences*.
2. Press *Change…* beside *Display language* and choose English or Traditional Chinese.

The page reloads in the chosen language. The choice is kept in this browser only; English is the default.
