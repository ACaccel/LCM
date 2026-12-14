English | [繁體中文](zh-TW/console.md)

# Console

The console is LCM's web interface. This page describes what each page shows and how to do the common tasks in it. What the actions do, and the rules behind them, are described on the pages for each resource type: [services](services.md), [machines](machines.md), [routers](routers.md), [policies](policies.md) and [security](security.md). Labels below are the English ones, in italics.

## Overview

The console is a single-page application served by the `lcm` binary. It talks to the REST API and listens to one server-sent-event stream ([events](api.md#events)); changes made elsewhere, for example by the CLI or a config source, appear without reloading.

Sign in with the administrator account on *Sign in to LCM*. There is one account; its password can only be changed from the host with `lcm admin set-password`.

### Sections

The navigation lists six sections.

| Section | Use it to |
|---|---|
| *Home* | See what needs attention and how things stand. |
| *Resources* | List, filter and operate services, machines and routers; open a resource. |
| *Automation* | Write and run policies, create policies from templates, follow runs. |
| *Security* | Review security incidents, traffic, host protection and notifications. |
| *History* | Read the resource activity, the operation log and external monitoring alerts. |
| *Settings* | Manage API tokens, config sources, ownership, locks, connections, language. |

The bottom of the navigation shows the *Search* hint (*Ctrl K*), a live indicator (*Live*, *Connecting…* or *Reconnecting…*), the signed-in name and *Sign out*.

### Controls and scrolling

Buttons, tabs, chips, menu items, summary toggles and clickable cards and rows are not text: pressing one selects nothing and shows no text caret, and a mouse click draws no focus ring (keyboard focus still does). Inputs, text areas and real content such as logs, code and incident details stay selectable. Scrollbars are thin and low-contrast in both themes, inside dialogs and panels too.

### Keyboard search

Press Ctrl K (Cmd K on macOS) anywhere to open *Search and quick actions*. Results are grouped as *Resources*, *Actions*, *Policies* and *Pages*; the pages include each *Settings* tab.

Type an action word followed by a resource name, for example `restart web`, to get a quick action. The actions are deploy, restart, start, stop, backup and rollback.

*Back up* runs immediately and reports the result in a toast. Every other action opens the resource's confirmation dialog, which shows the steps and impact before anything runs (the same dialog as the `?action=` deep link in [Resource detail](#resource-detail)).

### Language and theme

The console is in English (default) or Traditional Chinese. The choice is stored per browser; see [Switch the language](#switch-the-language). The theme follows the operating system's light or dark preference; there is no switch.

## Home

*Home* opens with one line on how things stand: how many resources are healthy or unhealthy, how many deployments happened today and how many runs are in progress. The line says *All clear* or that N things need your attention. The page shows when it was last updated.

### Needs attention

*Needs attention* collects items from every component. Each item has a kind and a *View* link to the place that explains it. When more than one machine exists, a security item also names its machine.

| Kind | Meaning | *View* opens |
|---|---|---|
| *Security* | An unacknowledged immediate security incident. | The incident. |
| *Automation* | A policy whose latest run failed. | The run. |
| *External alert* | A firing alert from Alertmanager, Uptime Kuma, Gatus or a generic webhook. | The alert, or the resource it names. |
| *Config conflict* | A resource that differs from its config source. | *Settings > Ownership*. |
| *Config sync* | A config source that fails to sync. | *Settings > Config sources*. |

Every item starts with a dot and its word: red *Critical* or amber *Warning*. Security items have *Acknowledge*. It opens *Acknowledge security incident* and needs a *Reason* of up to 500 characters; the item leaves the list, while detection and records are unaffected. Run and alert items have *Dismiss*, which hides the item in this browser only; it returns if the same thing happens again.

The list shows at most 200 items; use *Show N more* to expand it.

### Resources and today

*Resources* shows unhealthy resources first as cards with their health in words and the reasons, and the rest as compact chips; a chip carries a health word unless the resource is healthy. *All resources* opens the list. With no resources it shows *No resources yet.* and a link *Create the first resource*.

*Today* folds the day's events into one line per deployment series, backup round or health episode, with a link *Full history*.

## Resources

*Resources* lists resources of every type, one row each. A status line above the list says how many resources there are and how many have problems.

| Column | Shows |
|---|---|
| Name | The name, a *Monitor only* tag for services LCM observes without managing (the `external` adapter), a type tag for machines and routers, a *Remote* tag for a machine that reports through an agent, and the phase when it is not active. |
| Status | One dot and one word. When state and health disagree, both are shown (for example running but degraded). |
| Version | The deployed version as a short commit. |
| Latest activity | A service's last deployment, or a machine's CPU and memory. |

Until you pick a sort column, resources with problems come first (health `down` or `degraded`, or state `failed` or `offline`, managed resources only), then the rest by name. Name, status and version can be sorted.

### Search and filters

The search box takes `/` as its shortcut and searches by name. Chips above the list filter by type (*All*, *Services*, *Machines*, *Routers*) or *With problems*, and each shows its count.

The *Filter* popover adds:

- *Label (key=value)*: only resources with that label.
- *Retired resources only*.
- *Show archived records of unmanaged resources*: read-only records, opened by immutable ID (`@id`).
- *Batch actions*: switches batch mode on.

### Adding a resource

The *Create* menu has two entries: *Add a resource* and *Import a YAML document*.

*Add a resource* is a wizard of three steps. It does the same as [`lcm add`](cli.md#lcm-add) and shows the same plan ([resources.md](resources.md#adding-a-resource)).

1. *Type*: *Service*, *Machine* or *Router*.
2. *Setup*: starts with the choice that belongs to the type. A service asks *How LCM manages it* (*Deploy from source*, *Already running* or *Monitor only*), a machine asks *Which machine* (*This machine* or *Another Linux machine*) and a router asks *Router model* (today only *Xiaomi router*). Below it come the fields of that choice. A machine or a router also lists its optional items (security protection and power actions, or reboot) as cards. *Another Linux machine* asks only for the name, the units and the journal, and offers only the security component: a remote machine is observed, so it has no power item.
3. *Review*: *Next* sends the draft to the server, which answers with the document it will create, its validation and what the document needs from the host. Problems are listed and *Create* stays disabled until there are none. Each management item shows its state in words (*Needs no grant*, *Granted*, *Waiting for a grant*, *Set up by hand*) and the one root command that opens the waiting ones, with a *Copy* button. A router shows the connections-file steps instead of a password field. The documents are listed closed.

The fields of *Setup* sit in short sections on a grid, each as wide as its content needs: a deployed service has *Name and source*, *Build*, *Run* and *Site and backup*, and its optional fields (branch, output directory, runtime) are behind one closed *Advanced*. Defaults are filled in, examples are placeholders, and only a field whose label cannot say enough has a short hint. The form stacks to one column on a phone.

*Create* stores the resource and opens it; nothing is granted on the host by creating it. The command is text only: LCM never runs it.

For *Another Linux machine*, *Create* adds a fourth step, *Join*, and keeps the dialog open. It shows the one line to run as root on the new machine (which must be on the tailnet), with *Copy*, when its code expires and that it works once. Below, the connection reads *Waiting for the first report* and becomes *Connected* when the machine's agent reports. *Open the machine* goes to the machine's *Manage* tab; closing the dialog loses nothing, because that tab shows the same state ([remote machines](machines.md#remote-machines)).

*Import a YAML document* is the advanced way for a document you already have: choose the type and adapter, edit the YAML skeleton, *Validate* it and *Create* it. It shows no host grants. A machine can be created the same way; see [registration](machines.md#registration-and-configuration).

### Row menu

A row's menu offers *Open details*. For managed services it also offers *Deploy…*, *Restart…*, *Stop…* and *Back up…*, which open the resource's confirmation dialog through the `?action=` link (see [Resource detail](#resource-detail)).

### Batch mode

Batch mode runs one action over several managed services.

1. Open *Filter* and switch on *Batch actions*. Checkboxes appear on managed services only.
2. Select rows, or select a group by label with `key=value`.
3. Choose an action: start, stop, restart, deploy, rollback or backup.
4. *Preview* shows the ordered plan with each step and its impact.
5. Press the confirm button, named *Confirm <verb> (N services)* or *(affects N resources)* when there is impact.

Steps run in the planned order and the run stops at the first failed step. Progress is shown per step. Group actions are described in [resources](resources.md#group-actions).

### Topology

The *List* and *Topology* toggle switches to a graph of relations between resources (see [relations and impact](resources.md#relations-and-impact)). By default it shows only resources that have relations; clear *Show only resources with relations* to see them all. The same relations are available as a text list of edges.

## Resource detail

Open a resource from the list, the palette or any link. Its address is `/resources/<name>/<tab>`.

The head shows the name and one status sentence: the state, how many checks pass and, for a service, the deployed version, when it was deployed and by whom. Health reasons follow, and banners explain archived or retired resources.

### Actions

The head shows the common actions as buttons: *Deploy* and *Restart* for a service, *Observe now* for a local machine or a router. The *More* menu holds the rest, in this order:

- Service: *Stop…*, *Back up*, *Restore…*, *Roll back…*, *Run job…*, *Reapply route*, *Start*.
- Local machine and router: *Observe now* (also in the menu).
- A link to an external dashboard, when the resource has the `lcm.dev/dashboard-url` annotation.
- Power requests, in red: *Reboot…* and *Shut down gracefully…* for a machine, *Reboot…* for a router.
- Phase changes: *Retire…*, *Resume*, *Unmanage…*, destructive ones last.

An action the resource can never perform (for example *Stop* and *Start* of an external service) is not listed. An action that is only unavailable now (the state, maintenance or a missing grant) stays in the menu, disabled, with a short reason under its label (for example *Already running*). A label never wraps; the reason wraps within the menu's width.

### Deep link

`/resources/<name>/<tab>?action=<action>` opens that action's dialog once and then removes the parameter from the address. An unknown or unavailable action is ignored. *Observe now* is never started this way. The list's row menu and the palette use this link.

### Tabs

Every type has five tabs: *Overview*, *Manage*, *Automation*, *History* and *Config*. Earlier addresses keep working: `deployments`, `backups`, `maintenance`, `operations` and `delivery` open *Manage*, `policies` opens *Automation* and `relations` opens *Config*.

### Overview tab

What shows depends on the type.

| Panel | Shown for | Contents |
|---|---|---|
| Open operation | Machine, router, service | A card for an operation that is still open, with its state. |
| Summary | Service | How it runs (*Runs as*), the *Address* its checks probe, the *Current version*, the *Latest deployment*, 24-hour uptime and when the state last changed; only facts that are known are listed. |
| *Health* | Service, and other types with checks | For a service with several checks their combined 24-hour availability strip, then one card per check, always open: the result in words, the message, the last result, latency, failure count and uptime per window, with the latency chart and its own range switch. |
| *Instances* | Service with `config.instances` | One row per instance; the row menu starts, stops or restarts that instance. A stopped instance shows *Disabled (stopped by an operator)*. |
| *Route* | Service with a route | The result of the last apply, the changes it made on the host and dropped settings; when it was not applied, send it again with *Reapply route*. Below, the proxy, static file, redirect and header settings in plain words, each group with one line on what it does; the full CSP text stays closed. |
| *Resource usage* | Machine | One line per CPU, memory and disk with a bar, the value and a threshold mark; a value that is not known says so. Below the bars: last observation, uptime, load and CPU count, operating system and init. |
| *Observations* | Machine | One card: the CPU and memory chart with a 24 hours, 7 days or 30 days switch, and a closed *More observation details* section (kernel, pressure, inodes and the like) inside it. |
| *Current status*, *WAN*, *Data sources* | Router | Three cards listing only what the router reported, the last one with the unavailable sources first; charts for CPU and memory, WAN rate, clients and temperature. |
| *Observation sources* | Machine, router | A line such as "12/18 observation sources available". Sources that are unknown or unavailable are listed with a translated reason and *(Optional)* where they are optional; the available ones fold into one closed line, *N sources available*. |

There is no per-sample list; the chart tooltip shows the values. Each range choice is one history request for that range, not a filter over loaded samples, and gaps are not filled in (see [events, gaps and history](machines.md#events-gaps-and-history)).

Below these panels the tab shows firing alerts for the resource, a *Related* line (*Auto-deploy*, *Backup*, *Policy*, *Watched by*, *Depends on*) and a closed *Technical details* section with the ID, connection, labels (only when there are any), config version, creation time, who manages it, when the state last changed and, for a service with a route, the hash of the route file. The deployed version is in the status sentence of the head and in the summary.

On the local machine, a banner reads "The helper files on the host differ from this LCM version" when the installed helper files are `outdated` or `missing`. It names the update command, `make build && sudo bin/lcm host apply`, and warns not to run `sudo lcm host apply`. Components that are not installed, and root-only files the `lcm` account cannot read, stay silent; see [component status](operations.md#component-status). The data comes from `GET /api/v1/host/components`, cached for 30 seconds.

### Manage tab

The tab refreshes every 15 seconds. It starts with *Management items* for a managed resource: what LCM may do with it and whether the host grants it, as in the wizard's review, as one card per item with its state, then the root command that opens the waiting ones (with *Copy*) and, closed, how to take a grant back. It refreshes every few seconds while an item waits, so a command run in a terminal shows up without a reload. A service that LCM only watches shows its items (monitoring, public route) and nothing else. The panels of the type follow.

**Service: deployments and backups.**

- *Deployment history* shows the success rate, a duration chart of the last 30 deployments and a table with a log summary per deployment; the actor is under the start time. *Roll back to this version* is offered only on a succeeded deployment of a different version when a source exists, and the column is left out when no row can offer it.
- *Backups* lists backups, pre-restore copies and restores, 50 at a time with *Load older records*. Records of sets that retention removed from the host cannot be restored; they are folded into one closed line, *N removed backup records*. *Restore to this backup* opens the restore dialog; for a MongoDB service it offers *Also restore MongoDB users and roles*, which needs the service name typed.

**Machine: maintenance and power.**

- *Direct administrator operations* has one line each for maintenance, reboot and graceful shutdown. A line has either its button (*Enter maintenance* or *Exit maintenance*, *Reboot…*, *Shut down gracefully…*) or the one reason it is refused. A note says once that there is no power-on channel.
- A device-identity line appears only when the identity is `changed`; it has *Accept current identity*.
- *Operation history* lists every maintenance and power operation as one compact row; a row opens to its steps and result.

**Remote machine: agent.** A machine that reports through an agent has no maintenance, power or identity controls, since they are unsupported rather than disabled; its overview shows the same observation panels as the local machine, and nothing that only the local machine has. Its *Manage* tab has an *Agent* panel instead:

- The connection in words: *Waiting for the first report*, *Connected*, *Connected, but no recent report* (the last report is older than the machine's stale limit) or *Revoked* with the time and reason. Before the first report the overview says so.
- When the agent has reported: the time of the last report, its version, its platform, what the machine granted and the number of lost reports (only when above zero). A banner warns in words when the agent does not run LCM's build.
- *Join command* has *Create a new join command*, which asks whether to install the security component and shows the command like the wizard does; while the machine is connected the line says to revoke first instead.
- *Credential* has *Revoke*, which asks for a required reason and says that LCM rejects everything the machine sends afterwards. Stored data stays.

**Router: operations.** The reboot line and *Operation history*, built the same way.

### Automation tab

The tab lists the deployed policies that act on the resource or listen to it, one row each with its state and relation, and a service also offers *Apply template*. A policy row opens the policy.

### History tab

The tab holds only the resource's timeline. It has checkbox filters by kind, a from/to date-time filter, grouping by day and *Load more*.

For machines and routers, stored observation events are one more kind, *Observation*, merged into the list by the time they occurred. Timeline and events are separate lists with their own cursors; the console holds back older entries of one list until the other has loaded past them, so loading more never reorders what is shown. Selecting only *Observation* reads only events (`kind=observation` in the address).

### Config tab

The tab holds the resource's YAML document.

1. Edit the YAML. *Validate* checks it on the server.
2. *Save new version* opens *Confirm changes: differences from version N*, a diff against the stored version.
3. Confirm to save. If someone saved a newer version meanwhile, a conflict dialog offers *Discard my changes and load the latest* or *Overwrite on top of the latest version*.

Leaving the page with unsaved changes asks first. Archived resources are read-only.

Below the document, *Relations and impact* shows the declared relations and the resources affected by this one, as short lists. A resource that declares no relations and that no managed resource depends on shows one short panel there.

A *Config source* panel shows whether a config source owns the resource and offers *Use git*, *Keep current content*, *Release* and *Export YAML*; see [ownership](policies.md#policy-as-code). *Version history* lists earlier versions with *Compare* and *Restore as new version*.

### Dialogs

**Service action dialog.** Opening it runs a dry-run preview and lists *Steps to run*. Deploy has a version field ("Version (commit; leave empty for the latest on the config branch)"), run-job has a job select and restore has a backup choice. The button *Confirm and run* (or *Confirm <verb> (affects N resources)*) is enabled only once the preview matches the current inputs. Progress is shown in the dialog with a *History* link.

**Power dialog** (machine or router reboot, machine shutdown). It names the target, shows the disclosure banner, the maintenance it will enter or keep with a preview of the workloads, any impact, and asks for a required reason and the resource name typed. *Confirm* is red. A router reboot asks for the same reason and typed name.

The browser keeps the attempt in local storage while it is open ("Stored attempt"), so a closed tab does not lose it: *Query operation* asks the server for its state and *End this attempt* forgets it. An operation whose outcome is unknown offers *Close manually (unverified)*, with a reason and an acknowledgement checkbox; see [operation states](machines.md#operation-states).

**Maintenance dialog.** One reason is required. Entering maintenance also lists the workloads the entry records, or the active maintenance it keeps.

**Identity dialog.** A reason and the typed machine name; see [changed device identity](machines.md#changed-device-identity).

**Phase dialog** (*Retire…*, *Resume*, *Unmanage…*). An optional reason of up to 1000 characters, the impact if there is any, and the confirm button. *Unmanage…* returns to the list afterwards. Phases are described in [identity and phases](resources.md#identity-and-phases).

### Deploy a service

1. Open the service and press *Deploy*, or choose *Deploy…* in its row menu.
2. Leave the version empty for the latest commit on the config branch, or enter a commit.
3. Read *Steps to run* and the impact.
4. Press *Confirm and run* and follow the progress; *History* opens the deployment.

### Restart a service

Press *Restart* on the service (or *Restart…* in its row menu, or `restart <name>` in the palette). Read the steps and impact, then press *Confirm and run*. For one instance, use the instance's row menu on *Overview*.

### Back up and restore

*Back up* in *More* (or *Back up…* in the row menu) starts a backup; the palette's *Back up* runs immediately. Backups appear under *Manage > Backups*. To restore, press *Restore to this backup* on a row, check the preview and confirm. See [backup and restore](services.md#backup-and-restore).

### Reboot a machine or enter maintenance

1. Open the machine. For a reboot or shutdown, choose *Reboot…* or *Shut down gracefully…* in *More*, or use the buttons on *Manage*.
2. Read the target, the workloads in maintenance and any impact.
3. Enter a reason and type the machine name.
4. Press *Confirm* and follow the operation card on *Overview*.

To enter or leave maintenance without a power request, use *Enter maintenance* or *Exit maintenance* on *Manage*; only a reason is needed.

### Accept a changed device identity

When the machine's identity is `changed`, the *Manage* tab shows the identity panel. Press *Accept current identity*, enter a reason, type the machine name and confirm.

### Retire or unmanage a resource

Choose *Retire…* or *Unmanage…* in *More*, optionally enter a reason and confirm. *Resume* brings a retired resource back.

## Automation

*Automation* has two tabs, *Policies* and *Runs*, and the actions *Create from template* and *+ Create*. A status line says either *All automations are fine* or how many failed in their last run, how many are enabled and how many runs happened this week. Policies themselves are described in [policies](policies.md).

### Policies

Policies are cards in as many columns as fit, sorted with failing policies first, then deployed, then not enabled. Each card shows its status (new, draft, paused or deployed), the triggers as text, the last run and a strip of this week's runs; a failing policy has *View failure*.

*+ Create* asks for a policy name (lowercase letters, digits and hyphens, starting with a letter, up to 63 characters) and opens the editor on a new policy.

### Editor

The editor has a canvas of nodes and a side pane with the tabs *Properties* and *YAML*.

- *+ Add node* opens the node picker, with search. Nodes and their properties come from the server.
- Node positions are stored in the policy's `metadata.annotations`.
- The Delete key removes the selected nodes or edges. Ctrl+Z, or *Undo delete*, takes the last deletion back while nothing else has changed.
- *Validate* checks the policy on the server.
- *Save and deploy* saves a new version. Saving over a deployed policy deploys it, so a dialog first shows *Confirm deployment: differences from the running version N*.

The *More* menu holds:

- *Run manually*: choose the mode (*Simulated (dry-run)* is the default, or *Live*), the trigger node and an event as JSON.
- *Version history*: earlier versions; *Load this version* loads one into the editor.
- *Pause* or *Resume*, and *Undeploy*.

### Create a policy

1. Choose *+ Create* and enter a name.
2. Add nodes with *+ Add node* and fill in their properties, or edit the YAML tab directly.
3. Press *Validate*.
4. Press *Save and deploy* and confirm the differences.

### Create a policy from a template

1. Choose *Create from template*. The *Create a policy from a template* dialog lists the templates: Auto deploy, Scheduled backup, Post-deploy verification, Certificate expiry notification and Restart when unhealthy.
2. Pick one and enter a policy name.
3. Fill in the parameters. Choosing a service fills the repository and branch from its `source.url` and `source.branch` until you edit them. Deploy windows are edited as rows. Only the notification fields of the chosen channel are shown; a hidden field keeps its default.
4. *Preview YAML* shows what will be created.
5. Press *Create and enable*, then *Open policy* to review it.

The same dialog opens from *Apply template* on a service's *Automation* tab. Templates are described in [templates](policies.md#templates).

### Runs

*Runs* lists runs. Chips *All*, *Failed* and *Running* filter quickly, and a filter popover adds the policy, a time range (*Any time*, *Today*, *Last 7 days*, *Last 30 days*) and status checkboxes. Each run is one row: status, policy, trigger (*manual* when none was recorded), start time, duration and, for a failed run, the error. Consecutive successful runs of a policy are folded into one row that expands to the individual runs.

A run opens in a detail view with a *Steps* or *Graph* view, the details of each node as labeled facts and a Gantt chart of timing. A run that waits for a node offers *Resume*, with a JSON payload, and a running run has *Cancel run*.

## Security

*Security* has a *Refresh* button and four tabs. The behavior behind them is described in [security](security.md).

A status line on top says how monitoring stands: *Monitoring OK*, *Security monitoring is off*, or a problem such as stale data or failed deliveries. Red marks something bad and amber a warning; it also names the notification mode and the last check. A *Details* disclosure appears only when the notification queue has something in it, and lists just the counters that are not zero: waiting to send, failed to send, dropped because the queue was full, and given up as too old.

### Incidents

*Needs attention* lists unacknowledged immediate incidents, each with *Acknowledge* and *View*. Below, *Recent records* shows the last seven days by default. Chips *All*, *Important* and *Routine* filter by tier, and a filter adds service, source, severity, detection state and a from/to range. When more than one machine exists, a machine selector (*All machines* or one machine) sits beside the chips and each row names its machine; with one machine there is no selector.

Rows are per condition on one machine, not per incident: a backlog that cleared 40 times in a week is one row with counts. A tag says how it is handled: *Important, notifies at once*, *Routine, notifies only if it lasts*, *Routine, recorded only* or *Routine, LCM's own change, recorded only*. A row expands to its incidents ([notification tiers](security.md#notification-tiers)).

One rule colours an incident everywhere it shows its state: in *Needs attention*, in *Recent records* and in the dialog. Red (*Critical*) and amber (*Warning*) mean it is waiting for handling, with the reason after the word, such as *Firing* or *Ended, not acknowledged yet*. A grey dot means it still fires but needs nothing from you: acknowledged, paused, recorded only, or a routine condition that has not yet lasted over its time. Green with a check mark means it is over and nothing is left to do. An incident that disappears from *Needs attention* therefore never shows green while it is still firing.

An incident opens a wide dialog in two columns; on a narrow screen they stack. The left column says what happened: the state and severity, how it notifies, one sentence on what this kind of incident means and what to do about it, the incident's own details, first and last seen, occurrences, machine, service and source. A delivery state shows only when it is a problem. The raw IDs, the fingerprint and the collector's English summary are the only part that is folded.

The right column is the handling: whether the incident is acknowledged (by whom and when) or paused, then the actions that change something as options, each with a line explaining it and each needing a reason of 1 to 500 characters. Earlier handling follows below with who, when and the note, and a link to the *Operation log* filtered to this incident, where every handling action stays recorded.

- *Acknowledge and remove from attention*: only while the incident is unacknowledged
- *Add a note only*
- *Pause notifications*: 60 minutes by default, at most 24 hours
- *Resume notifications*: only while a pause is running

After *Save incident handling* succeeds, a confirmation below the button names what was done and when; it clears when the form is edited again.

### Traffic

Pick a time range (last hour, 24 hours or 7 days) and filter by category and service, and by machine when more than one machine exists (a selector beside the range, *All machines* by default). The tab counts only the requests Nginx on the host passes to services.

A row of tiles keeps what supports a decision: requests, the *Server error rate* (the share of 5xx answers, with their count) and the average response time, which counts only the wait for the first answer, so a long-lived connection counts for its handshake; the tile says so once. *Too many requests (429)* appears once it is above zero or the limits are enforced, and *Over-limit requests (not blocked)* (requests above a rate limit that observe mode still serves) once it is above zero or the limits are only observed.

The longest response time and the data volumes stay in the charts.

The three charts show requests by outcome (an outcome that did not happen in the range is left out), average and longest response time, and data received and sent. A closed table follows with one row per period, newest first: requests, requests per second, the average time, and a column for 429, 5xx or over-limit requests only when it has numbers. A period shows *Coverage*, the share of it that had data, only when that is below 100%. Queries are described in [traffic observations](security.md#traffic-observations).

### Host protection

The tab describes the host LCM runs on, and says so with its name when more than one machine exists. It shows one card per protection: *Audit records (auditd)*, *File integrity (AIDE)* and *Website rate limits (Nginx)*. Each says what it does and how it stands, then lists its settings one per line with the current value and a button: *Watched items* (*Change*, only when the host approved optional items), *Daily check* (*Change*), *Last check* (*Check now*), *Baseline* (*Request update*, which still needs a local sudo approval) and *Limits* (*Adjust*). A setting the host refuses says why in place of its button.

Above the cards, a *Data collection* strip describes the collector, the program that reads the audit, AIDE and Nginx records and sends them to LCM. It is not a fourth protection: its problems mean data may be missing, not that a protection failed. The strip states how many sources are fine and lists every source with a problem openly, each with what to do: a one-time gap clears once it has not recurred for 10 minutes, and a source that cannot be read or lags points at the collector service on the host. A closed list shows the state of each source.

One line shows the latest host operation and expands to the history. *Technical details* shows the raw values as one card per component (audit records, file integrity, rate limits, collector queue and identity) in a grid.

A button opens the setting in a dialog with the reason field. *Preview changes* replaces it with the review dialog: tick the confirmation checkbox and press *Apply the previewed change*. A failed preview keeps the dialog and its input. When no helper is configured, the tab shows setup guidance instead; see [host changes](security.md#host-changes).

### Notifications

The tab has two cards side by side: *Settings*, with one line per setting, its current value and one button, and *Change history*. Editing happens in a dialog that asks for a reason.

- *Channels*: the configured channels by name with a link to [notification channels](security.md#notification-channels); without one, incidents are still recorded and shown. Destinations and keys are set in LCM's environment file and secrets on the host, and the console cannot change them.
- *Security notifications*: off, or on with its scope in the same line, such as *On, important only; routine conditions after 15 minutes*. One *Change* opens one dialog with the on/off switch and, while it is on, the choice of scope: *Important only (recommended)* with how long a routine condition must last (60 to 86400 seconds, default 900), or *Everything* with the cooldown and the minimum level.
- *Test notification*: *Send test* opens a dialog with a reason and a confirmation. The result is shown in words, such as *Delivered and marked recovered*, and *View result* reopens it until a finished test is closed.

When the host configuration disables the module or has no channel, the lines say so in place of their buttons. *Change history* shows the latest three changes, with a button for the others (up to 100).

### Acknowledge an incident

1. On *Home* or *Security > Incidents*, find the item under *Needs attention*.
2. Press *Acknowledge*.
3. Enter a reason (1 to 500 characters) and confirm.

The incident leaves *Needs attention*; detection and records are unaffected. To mute a repeating condition for a while, open the incident and use *Pause notifications* instead.

### Change notification settings

1. Open *Security > Notifications*.
2. On the *Security notifications* line, press *Change*.
3. Switch notifications on or off, or choose the scope and set the values shown under the chosen option.
4. Enter the required reason and press *Save notification settings*.

To check delivery, press *Send test* on the *Test notification* line, enter a reason, tick the confirmation and send; *Query the existing test* shows the result of a test already sent. See [notification settings](security.md#notification-settings) and [notification test](security.md#notification-test).

## History

*History* has three tabs: *Resource activity* (`/history/timeline`), *Operation log* and *External monitoring alerts*. Each carries one line under its name saying what it holds. A range switch (*Today*, *7 days*, *30 days* or *Custom*) is shared by the tabs.

### Resource activity

The feed of deployments, backups, health and config changes of all resources; the *History* tab of a resource page shows the same feed for that one resource. Events are folded into stories, one per deployment series, backup round or health episode, grouped by day, one row each. Chips *All*, *Deploys*, *Backups*, *Health* and *Config changes* filter by kind, and a resource select narrows the list to one resource.

### Operation log

The operation log answers who did what: people, API tokens, the CLI and LCM itself. It lists every state-changing action, one row per entry: time, actor with its kind (*User* or *System*), the action in words and, when any row has one, the target, linked when it is a resource, policy or run; the column is left out when no row has a target. Handling an incident in the console is recorded here; open the incident and follow the link to see those entries. Selecting a row expands the details and shows the raw action code. A filter popover takes actor, action (a prefix is allowed, such as `service`), and resource or target.

Automatic system tasks (the security component's scheduled collection and housekeeping: `security.ingest`, `security.observe`, `security.traffic`, `security.prune`) are hidden unless the *Include automatic system tasks* chip is on. When shown, consecutive identical system entries fold into one row with a count and the time range, such as *15 times*. Entries are never edited and never contain passwords or tokens.

### External monitoring alerts

Alerts that other monitoring tools send to LCM: Alertmanager, Uptime Kuma, Gatus and generic webhooks. They are shown in the same one-row form with the source, a clipped message and its severity or *Resolved*; a row expands to the full message and labels. Firing alerts ignore the time range. When none have arrived, the empty state links to how to send them. Chips *Firing*, *Resolved* and *All* filter by status (*Firing* by default), a search box matches text and labels can be filtered. See the [inbound endpoints](api.md#inbound-endpoints).

## Settings

*Settings* has the tabs *API tokens*, *Config sources*, *Ownership*, *Locks*, *Connections* and *Account and language*.

### API tokens

A table with one row per token: name, scope (*Full access* or *Ingest only*), creation and last use (*Never used* when it has none). Tokens can only be created and revoked from a console session; an API token can never do either ([authentication](api.md#authentication)).

- *Create token* asks for a name and a scope: `admin` (the full API) or `ingest` (alerts, heartbeats and webhooks only).
- The token value is shown once, in a dialog with *Copy*. It cannot be shown again.
- *Revoke* is the button in the token's row and takes effect immediately. Revoked tokens are grouped away from active ones.

### Config sources

Shows the git repositories LCM reads documents from as cards with the sync interval, the last commit and the last sync result. Card actions are *Sync now*, *Edit* and *Delete*. Deleting a source leaves the resources it managed in place as console-managed. See [policy-as-code](policies.md#policy-as-code).

### Ownership

A table of the documents a config source manages, with their type, state and source; a status line counts the ones that drifted or conflict. Each such document has *Use git* (take the source's content), *Keep current content* or *Release* (stop the source owning it).

### Locks

A table of named locks with the holder, when each was acquired and when it expires. *Force release* frees one and is audited.

### Connections

Read only. Each connection is a card with its type, the resources in use and the write actions it allows. Connections come from the host's connections file (`LCM_CONNECTIONS_FILE`) and only the host can change them; documents can name a connection but not widen it. See [connections](resources.md#connections).

### Account and language

Shows who is signed in, the *Display language* (changed in a dialog) and the *Password* command (`lcm admin set-password`, run on the host).

### Create an API token

1. Open *Settings > API tokens* and press *Create token*.
2. Enter a name and choose the scope: `admin` for scripts that use the whole API, `ingest` for a system that only sends alerts, heartbeats or webhooks.
3. Press the create button and copy the value with *Copy* before closing the dialog.

### Add a config source

1. Open *Settings > Config sources* and press *Add source*.
2. Enter a name, the repository (a URL or a local path) and the branch.
3. Set the path inside the repository (default `.`) and the sync interval (default `1m`).
4. Keep *Enabled* on and save. Press *Sync now* to read it immediately.

### Switch the language

1. Open *Settings > Account and language*.
2. Choose English or Traditional Chinese in *Display language*.

The page reloads in the chosen language. The choice is kept in this browser only; English is the default.

## Confirmations and impact

Actions that change running things ask before they act. What a dialog asks for depends on the risk.

| Case | The dialog asks for |
|---|---|
| Service actions, batch actions, rollback, restore | A preview of the steps and impact; the confirm button runs them. |
| Policy deployment, resource document save | A diff against the stored or running version. |
| Machine and router power requests | A reason and the typed resource name. |
| Maintenance entry or exit | A reason. |
| Accepting a changed device identity | A reason and the typed machine name. |
| Restoring MongoDB users and roles | The typed service name. |
| Security handling and settings, host changes | A reason; host changes also need the preview and a confirmation checkbox. |
| *Retire…*, *Resume*, *Unmanage…* | An optional reason. |

### Impact

When an action would affect other resources that depend on it, the dialog lists them. There is no separate checkbox: pressing the confirm button is the acknowledgement, and the button names the number of affected resources, for example *Confirm restart (affects 3 resources)*. For power requests the typed name plus *Confirm* acknowledges it. If the server cannot determine the impact, confirmation is unavailable. Impact rules are in [relations and impact](resources.md#relations-and-impact).

### Closing and conflicts

A dialog closes with Esc or a click on the backdrop, unless it has unsaved input or a request is running. Saving a document over a newer version shows the conflict dialog (see *Config tab*); leaving a page with unsaved changes asks first.
