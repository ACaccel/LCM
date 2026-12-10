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
| *History* | Read the activity timeline, the audit log and external alerts. |
| *Settings* | Manage API tokens, config sources, ownership, locks, connections, language. |

The bottom of the navigation shows the *Search* hint (*Ctrl K*), a live indicator (*Live*, *Connecting…* or *Reconnecting…*), the signed-in name and *Sign out*.

### Keyboard search

Press Ctrl K (Cmd K on macOS) anywhere to open *Search and quick actions*. Results are grouped as *Resources*, *Actions*, *Policies* and *Pages*; the pages include each *Settings* tab.

Type an action word followed by a resource name, for example `restart web`, to get a quick action. The actions are deploy, restart, start, stop, backup and rollback.

*Back up* runs immediately and reports the result in a toast. Every other action opens the resource's confirmation dialog, which shows the steps and impact before anything runs (the same dialog as the `?action=` deep link in [Resource detail](#resource-detail)).

### Language and theme

The console is in English (default) or Traditional Chinese. The choice is stored per browser; see [Switch the language](#switch-the-language). The theme follows the operating system's light or dark preference; there is no switch.

## Home

*Home* opens with one line on how things stand: how many resources are healthy or unhealthy, how many deployments happened today and how many runs are in progress. The line says *All clear* or that N things need your attention. The page shows when it was last updated.

### Needs attention

*Needs attention* collects items from every component. Each item has a kind and a *View* link to the place that explains it.

| Kind | Meaning | *View* opens |
|---|---|---|
| *Security* | An unacknowledged immediate security incident. | The incident. |
| *Automation* | A policy whose latest run failed. | The run. |
| *External alert* | A firing alert from Alertmanager, Uptime Kuma, Gatus or a generic webhook. | The alert, or the resource it names. |
| *Config conflict* | A resource that differs from its config source. | *Settings > Ownership*. |
| *Config sync* | A config source that fails to sync. | *Settings > Config sources*. |

Security items have *Acknowledge*. It opens *Acknowledge security incident* and needs a *Reason* of up to 500 characters; the item leaves the list, while detection and records are unaffected. Run and alert items have *Dismiss*, which hides the item in this browser only; it returns if the same thing happens again.

The list shows at most 200 items; use *Show N more* to expand it.

### Resources and today

*Resources* shows unhealthy resources first as cards and the rest as compact chips; *All resources* opens the list. With no resources it shows *No resources yet.* and a link *Create the first resource*.

*Today* folds the day's events into one line per deployment series, backup round or health episode, with a link *Full history*.

## Resources

*Resources* lists resources of every type, one row each. A status line above the list says how many resources there are and how many have problems.

| Column | Shows |
|---|---|
| Name | The name, a *Monitor only* tag for services LCM observes without managing (the `external` adapter), a type tag for machines and routers, and the phase when it is not active. |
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

### Create a resource

Use the *Create* menu and pick a type. The dialog asks for the type and adapter, then *Next* shows a YAML skeleton to edit. *Validate* checks it against the server, and *Create* creates the resource. A machine can be created the same way; see [registration](machines.md#registration-and-configuration).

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

The head shows the common actions as buttons: *Deploy* and *Restart* for a service, *Observe now* for a machine or router. The *More* menu holds the rest, in this order:

- Service: *Stop…*, *Back up*, *Restore…*, *Roll back…*, *Run job…*, *Reapply route*, *Start*.
- Machine and router: *Observe now* (also in the menu).
- A link to an external dashboard, when the resource has the `lcm.dev/dashboard-url` annotation.
- Power requests, in red: *Reboot…* and *Shut down gracefully…* for a machine, *Reboot…* for a router.
- Phase changes: *Retire…*, *Resume*, *Unmanage…*, destructive ones last.

An action that is not available stays in the menu, disabled, with the reason (for example *Already running*).

### Deep link

`/resources/<name>/<tab>?action=<action>` opens that action's dialog once and then removes the parameter from the address. An unknown or unavailable action is ignored. *Observe now* is never started this way. The list's row menu and the palette use this link.

### Tabs

Every type has four tabs: *Overview*, a delivery tab named for the type, *History* and *Config*. Delivery is *Deployments & backups* for a service, *Maintenance* for a machine and *Operations* for a router.

### Overview tab

What shows depends on the type.

| Panel | Shown for | Contents |
|---|---|---|
| Open operation | Machine, router, service | A card for an operation that is still open, with its state. |
| *Health* | Service | A 24-hour availability strip and one line such as "N checks all passing"; it opens the checks with their latency, and starts open if a check fails. |
| *Instances* | Service with `config.instances` | One row per instance; the row menu starts, stops or restarts that instance. A stopped instance shows *Disabled (stopped by an operator)*. |
| *Route* | Service with a route | The result of the last apply, the changes it made on the host and dropped settings; when it was not applied, send it again with *Reapply route*. Below, the proxy, static file, redirect and header settings in plain words, each group with one line on what it does; the full CSP text stays closed. |
| *Resource usage* | Machine | CPU, memory and disk bars with threshold marks. |
| *CPU and memory usage trend* | Machine, router | A chart with a 24 hours, 7 days or 30 days switch. |
| *Key status* | Router | Model, firmware, CPU, memory, uptime, temperature, clients and WAN; charts for CPU and memory, WAN rate, clients and temperature. |
| Coverage | Machine, router | A line such as "24/30 observation sources available" that opens a table with the unavailable sources first. |

There is no per-sample list; the chart tooltip shows the values. Each range choice is one history request for that range, not a filter over loaded samples, and gaps are not filled in (see [events, gaps and history](machines.md#events-gaps-and-history)).

Below these panels the tab shows firing alerts for the resource, a *Related* line (*Auto-deploy*, *Backup*, *Policy*, *Watched by*, *Depends on*) and a closed *Technical details* section with the ID, connection, labels (only when there are any), config version, creation time, who manages it, when the state last changed and, for a service with a route, the hash of the route file. Each field has one line on what it means. The deployed version is in the status sentence of the head.

On a machine, a banner reads "The helper files on the host differ from this LCM version" when the installed helper files are `outdated` or `missing`. It names the update command, `make build && sudo bin/lcm host apply`, and warns not to run `sudo lcm host apply`. Components that are not installed, and root-only files the `lcm` account cannot read, stay silent; see [component status](operations.md#component-status). The data comes from `GET /api/v1/host/components`, cached for 30 seconds.

### Delivery tab

The delivery tab refreshes every 15 seconds.

**Service: *Deployments & backups*.**

- *Deployment history* shows the success rate, a duration chart of the last 30 deployments and a table with a log summary per deployment. *Roll back to this version* is enabled only for a succeeded deployment of a different version when a source exists.
- *Backups* lists backups, pre-restore copies and restores, 50 at a time with *Load older records*. Records of sets that retention removed from the host cannot be restored; they are folded into one closed line, *N removed backup records*. *Restore to this backup* opens the restore dialog; for a MongoDB service it offers *Also restore MongoDB users and roles*, which needs the service name typed.

**Machine: *Maintenance*.**

- The maintenance panel has *Enter maintenance* or *Exit maintenance*.
- A device-identity panel appears only when the identity is `changed`; it has *Accept current identity*.
- *Direct administrator operations* has the reboot and graceful shutdown buttons. There is no power-on channel.
- *Operation history* lists every maintenance and power operation.

**Router: *Operations*.** The reboot button and *Operation history*.

### History tab

The tab starts with two closed sections, *Applied policies* (the deployed policies that act on the resource or listen to it, with *Apply template*) and *Relations and impact*. A resource that declares no relations and that no managed resource depends on shows one short panel there instead of the three tables. Below is the resource's timeline, with checkbox filters by kind, a from/to date-time filter, grouping by day and *Load more*.

For machines and routers, stored observation events are one more kind, *Observation*, merged into the list by the time they occurred. Timeline and events are separate lists with their own cursors; the console holds back older entries of one list until the other has loaded past them, so loading more never reorders what is shown. Selecting only *Observation* reads only events (`kind=observation` in the address).

### Config tab

The tab holds the resource's YAML document.

1. Edit the YAML. *Validate* checks it on the server.
2. *Save new version* opens *Confirm changes: differences from version N*, a diff against the stored version.
3. Confirm to save. If someone saved a newer version meanwhile, a conflict dialog offers *Discard my changes and load the latest* or *Overwrite on top of the latest version*.

Leaving the page with unsaved changes asks first. Archived resources are read-only.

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

*Back up* in *More* (or *Back up…* in the row menu) starts a backup; the palette's *Back up* runs immediately. Backups appear under *Deployments & backups > Backups*. To restore, press *Restore to this backup* on a row, check the preview and confirm. See [backup and restore](services.md#backup-and-restore).

### Reboot a machine or enter maintenance

1. Open the machine. For a reboot or shutdown, choose *Reboot…* or *Shut down gracefully…* in *More*, or use the buttons under *Maintenance*.
2. Read the target, the workloads in maintenance and any impact.
3. Enter a reason and type the machine name.
4. Press *Confirm* and follow the operation card on *Overview*.

To enter or leave maintenance without a power request, use *Enter maintenance* or *Exit maintenance* under *Maintenance*; only a reason is needed.

### Accept a changed device identity

When the machine's identity is `changed`, the *Maintenance* tab shows the identity panel. Press *Accept current identity*, enter a reason, type the machine name and confirm.

### Retire or unmanage a resource

Choose *Retire…* or *Unmanage…* in *More*, optionally enter a reason and confirm. *Resume* brings a retired resource back.

## Automation

*Automation* has two tabs, *Policies* and *Runs*, and the actions *Create from template* and *+ Create*. A status line says either *All automations are fine* or how many failed in their last run, how many are enabled and how many runs happened this week. Policies themselves are described in [policies](policies.md).

### Policies

Rows are sorted with failing policies first, then deployed, then not enabled. Each row shows its status (new, draft, paused or deployed), a strip of this week's runs, the triggers as text and the last run; a failing policy has *View failure*.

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

The same dialog opens from *Apply template* on a service's *History* tab. Templates are described in [templates](policies.md#templates).

### Runs

*Runs* lists runs. Chips *All*, *Failed* and *Running* filter quickly, and a filter popover adds the policy, a time range (*Any time*, *Today*, *Last 7 days*, *Last 30 days*) and status checkboxes. Consecutive successful runs are folded into one line.

A run opens in a detail view with a *Steps* or *Graph* view, the details of each node and a Gantt chart of timing. A run that waits for a node offers *Resume*, with a JSON payload, and a running run has *Cancel run*.

## Security

*Security* has a *Refresh* button and four tabs. The behavior behind them is described in [security](security.md).

A status line on top says how monitoring stands: *Monitoring OK*, *Security monitoring is off*, or a problem such as stale data or failed deliveries. Red marks something bad and amber a warning; it also names the notification mode and the last check. A *Details* disclosure shows the notification queue in one line: waiting to send, failed to send, dropped because the queue was full, and given up as too old.

### Incidents

*Needs attention* lists unacknowledged immediate incidents, each with *Acknowledge* and *View*. Below, *Recent records* shows the last seven days by default. Chips *All*, *Important* and *Routine* filter by tier, and a filter adds machine, service, source, severity, detection state and a from/to range.

Rows are per condition, not per incident: a backlog that cleared 40 times in a week is one row with counts, tagged *Important*, *Routine* or *Expected*. A row expands to its incidents ([notification tiers](security.md#notification-tiers)).

An incident opens a dialog with its details, delivery history and handling history. Under *Action* it offers the handling actions that change something, each with a line explaining it and each needing a reason of 1 to 500 characters:

- *Acknowledge and remove from attention*: only while the incident is unacknowledged
- *Add a note only*
- *Pause notifications*: 60 minutes by default, at most 24 hours
- *Resume notifications*: only while a pause is running

After *Save incident handling* succeeds, a confirmation below the button names what was done and when; it clears when the form is edited again.

### Traffic

Pick a time range (last hour, 24 hours or 7 days) and filter by machine, category and service. The tab counts only the requests Nginx on the host passes to services. One line of counters shows requests, *Too many requests (429)*, *Server errors (5xx)*, *Over limit, let through* (requests above a rate limit that observe mode still serves), the average and longest response time (how long the service took to start answering) and the data received and sent, with times and sizes in units.

Three charts follow (requests by outcome, average and longest response time, and data received and sent), then a closed table with one row per period, newest first, ending with requests per second and *Coverage*, the share of the period that had data. Queries are described in [traffic observations](security.md#traffic-observations).

### Host protection

The tab opens with three cards, each saying what it watches and how it stands: *Audit records (auditd)*, *File integrity (AIDE)* and *Website rate limits (Nginx)*. A line for collection health expands to the sources that have a problem and says what to do; a one-time gap leaves it once it has not recurred for 10 minutes.

Below, each setting is one row with its current value. *Nginx rate limits*, *What is watched (audit and AIDE)* and *Daily check time* open a short form with *Adjust*, *Run AIDE comparison manually* with *Run*, and *Request a baseline update* with *Request* (only a request; a local sudo approval is still needed). Each form ends with the reason and the preview button on one line. A row the host refuses says why instead of offering a button, for example when the host administrator has approved no switchable items.

*Technical details* groups the raw values under audit records, file integrity, rate limits, collector and identity. The compared paths and the state of every collection source each stay closed behind one line.

To change a setting, open its row, edit it and press *Preview changes*. Tick the confirmation checkbox and press *Apply the previewed change*. A host operation history lists earlier changes. When no helper is configured, the tab shows setup guidance instead; see [host changes](security.md#host-changes).

### Notifications

The tab first says whether the optional notification channel is configured. Notifications go through a separately deployed relay such as Konata, which forwards them to a private Discord channel; without one, incidents are still recorded and shown. The relay's address and key are set in LCM's environment file on the host, and the console cannot change them ([notification relay](security.md#notification-relay)).

The settings are *Enable security notifications* and *What to notify*. *Important only (recommended)* shows *How long before notifying (seconds)* (60 to 86400, default 900); *Everything* shows the cooldown and the minimum level instead. A *Test notification* disclosure sends a test, and the history of settings changes shows the latest 100.

### Acknowledge an incident

1. On *Home* or *Security > Incidents*, find the item under *Needs attention*.
2. Press *Acknowledge*.
3. Enter a reason (1 to 500 characters) and confirm.

The incident leaves *Needs attention*; detection and records are unaffected. To mute a repeating condition for a while, open the incident and use *Pause notifications* instead.

### Change notification settings

1. Open *Security > Notifications*.
2. Switch *Enable security notifications* on or off, choose *What to notify*, and set the values shown under the chosen option.
3. Enter the required reason.
4. Press *Save notification settings*.

To check delivery, open *Test notification*, enter a reason, tick the confirmation and send the test; *Query the existing test* shows the result of a test already sent. See [notification settings](security.md#notification-settings) and [notification test](security.md#notification-test).

## History

*History* has three tabs: *Activity* (`/history/timeline`), *Audit* and *External alerts*. A range switch (*Today*, *7 days*, *30 days* or *Custom*) is shared by the tabs.

### Activity

Events are folded into stories, one per deployment series, backup round or health episode, grouped by day. Chips *All*, *Deploys*, *Backups*, *Health* and *Config changes* filter by kind, and a resource select narrows the list to one resource.

### Audit

The audit log lists every state-changing action with its actor. A filter popover takes actor, action (a prefix is allowed, such as `service`), and resource or target. Routine collection entries (`security.ingest`, `security.observe`, `security.traffic`) are hidden unless *Show routine collection* is on. Entries are never edited and never contain passwords or tokens.

### External alerts

Alerts received from Alertmanager, Uptime Kuma, Gatus and generic webhooks. Chips *Firing*, *Resolved* and *All* filter by status (*Firing* by default), a search box matches text and labels can be filtered. See the [inbound endpoints](api.md#inbound-endpoints).

## Settings

*Settings* has the tabs *API tokens*, *Config sources*, *Ownership*, *Locks*, *Connections* and *Account and language*.

### API tokens

Lists tokens with their scope and state. Tokens can only be created and revoked from a console session; an API token can never do either ([authentication](api.md#authentication)).

- *Create token* asks for a name and a scope: `admin` (the full API) or `ingest` (alerts, heartbeats and webhooks only).
- The token value is shown once, in a dialog with *Copy*. It cannot be shown again.
- *Revoke* is in the row menu and takes effect immediately. Revoked tokens are grouped away from active ones.

### Config sources

Lists the git repositories LCM reads documents from, with their last sync result. Row actions are *Sync now*, *Edit* and *Delete*. Deleting a source leaves the resources it managed in place as console-managed. See [policy-as-code](policies.md#policy-as-code).

### Ownership

Lists documents that drifted from, or conflict with, their config source. Each has *Use git* (take the source's content), *Keep current content* or *Release* (stop the source owning it).

### Locks

Lists named locks with the holder, when it was acquired and when it expires. *Force release* frees one and is audited.

### Connections

Read only. Connections come from the host's connections file (`LCM_CONNECTIONS_FILE`) and only the host can change them; documents can name a connection but not widen it. See [connections](resources.md#connections).

### Account and language

Shows who is signed in, the *Display language* select and the *Change password* command (`lcm admin set-password`, run on the host).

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
