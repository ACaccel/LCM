English | [繁體中文](zh-TW/resources.md)

# Resources

Everything LCM manages is a `Resource`: a software service, the local machine or a network router. Identity, labels, versioned documents, management phase, checks, health, relations, Git ownership, audit and history work the same for every type; this page describes that shared model. Type-specific fields and behavior are in [services.md](services.md), [machines.md](machines.md) and [routers.md](routers.md). Console usage is in [console.md](console.md#resources) and [console.md](console.md#resource-detail).

## Document

A resource is an `lcm/v2` document of kind `Resource`. The server validates it strictly: unknown fields are refused, and every issue is reported with its path (`lcm validate`, `POST /api/v1/validate`).

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: web                      # lowercase letters, digits and '-'
  labels: { tier: frontend }     # matched by trigger.signal and group selectors
spec:
  type: service                  # service | machine | router
  adapter: systemd               # allowed values depend on type (table below)
  config: { unit: web.service }  # strict, typed by type and adapter; unknown fields are refused
  checks:                        # any type: http, tcp, tls, systemd, docker, command, heartbeat, prometheus
    - { name: http, type: http, props: { url: http://127.0.0.1:8080/health } }
  relations:
    - { type: dependsOn, target: db }
    - { type: runsOn, target: workstation }
```

| Field | Type | Default | Meaning |
|---|---|---|---|
| `apiVersion` | string | required | Always `lcm/v2`. `lcm/v1` documents are refused with a pointer to `lcm convert` ([policies.md](policies.md#converting-lcmv1-documents)). |
| `kind` | string | required | `Resource`. Policies and Modules are also `lcm/v2` ([policies.md](policies.md#overview)). |
| `metadata.name` | string | required | 1-63 lowercase letters, digits or `-`, starting with a letter and not ending with `-`. Unique among resources that are not unmanaged. |
| `metadata.labels` | map | none | Key: letters, digits, `.`, `_`, `/`, `-`, at most 63 characters. Value: at most 255 characters. Matched by `trigger.signal` and group selectors. |
| `metadata.annotations` | map | none | Data for tools around LCM; the engine ignores it. Keys at most 253 characters, all keys and values together at most 64 KiB. The console reads `lcm.dev/dashboard-url` (see [services.md](services.md#document)). |
| `spec.type` | string | required | `service`, `machine` or `router`. Never changes: unmanage the resource and create a new one instead. |
| `spec.adapter` | string | required | Allowed values depend on the type (below). Never changes. |
| `spec.connection` | string | none | Name of a host-configured connection. Required for types that need one, refused for the others ([Connections](#connections)). |
| `spec.config` | map | required | Typed by type and adapter; strict. Fields are in the type pages. |
| `spec.checks` | list | none | Health checks; any type may have them ([services.md](services.md#health-checks)). |
| `spec.relations` | list | none | Relations to other resources, at most 100 ([Relations and impact](#relations-and-impact)). |

| Type | Adapters | `connection` | `config` |
|---|---|---|---|
| `service` | `systemd`, `docker`, `compose`, `command`, `external`, `managed` | not allowed | Runtime fields of the adapter, `source`, `backup`, `jobs`, `route`, and for `managed` the build and release fields ([services.md](services.md#document)). |
| `machine` | `local` | not allowed | `interval`, `staleAfter`, `filesystems`, `interfaces`, `units`, `journal`, `thresholds` ([machines.md](machines.md#registration-and-configuration)). |
| `router` | `xiaomi` | required | `interval`, `staleAfter`, `thresholds` ([routers.md](routers.md#document)). |

`GET /api/v1/resource-types` lists the types, their adapters, `needsConnection` and each type's actions. The console builds its forms from it, and validation always comes from the server.

## Adding a resource

The console wizard ([console.md](console.md#adding-a-resource)) and `lcm add` ([cli.md](cli.md#lcm-add)) share one plan. A short draft becomes the Resource document, and LCM lists which management items the document needs from the host and the one command that grants what is missing. The flow grants nothing itself: planning only reads, and the command is text for an administrator to run as root.

| Kind | Document | Asked for |
|---|---|---|
| `managed` | [Managed service](services.md#managed-services) built and run by the deploy helper | Name, repository, build command, start file (or a directory to publish), port; optionally branch, artifact directory, runtime, health URL, public route, backup paths. |
| `existing` | Service already running under `systemd` or `docker` | Name, unit (and scope) or container; optionally health URL, port and public route. |
| `external` | Service LCM only watches | Name and an HTTP URL or a `host:port` to check; optionally port and public route. |
| `machine` | The local [machine](machines.md), or with `remote` another Linux machine ([remote machine](machines.md#remote-machines)) | Name; optionally units to watch, journal collection. |
| `router` | A [router](routers.md) | Name and connection (default: the name). |

`POST /api/v1/onboarding/plan` (CLI: `lcm add --dry-run`) takes the draft and answers with the document text, the checks a save would run, the state of each item and the commands. Creating the resource is the ordinary `POST /api/v1/resources`, audited as any creation. Documents carry what was asked for in two annotations, `lcm.dev/management-items` (optional items chosen) and `lcm.dev/host-grant` (the requested port, runtimes and route), so the plan can be recomputed later. They are requests, never privileges.

### Management items

| Item | Kinds | What it lets LCM do | What it needs on the host |
|---|---|---|---|
| `monitor` | all | Run checks and observe | Nothing; a router needs its connection to list the resource. |
| `run` | managed | Start, stop and restart | `services.<name>` with a port in `host.json` and `components.deploy`. |
| `deploy` | managed | Build and release from the source | The same entry, naming the document's runtime; `components.deploy`. |
| `backup` | managed with `backup` | Back up and restore data | The same entry; `components.deploy` and `backup.dir`. |
| `route` | services | Publish at a path of the host's nginx site | `route` in the entry (for a service LCM does not run: `external` and its port) and `components.ingress`. |
| `control` | existing | Start, stop and restart | systemd system scope: a sudoers rule. Docker: the `lcm` account in the `docker` group. Neither can be read by LCM. |
| `security`, `power` | machine | Security monitoring; reboot and shutdown | `components.security`; `components.machinePower` and `LCM_MACHINE_POWER`. A remote machine offers `security` only, granted by its join command. |
| `maintenance` | machine | Maintenance mode | Nothing. |
| `reboot` | router | Reboot through the router | The connection lists `reboot` in `allowActions`. |

An item is in one of these states:

| State | Meaning |
|---|---|
| `notRequired` | Works without anything from the host. |
| `granted` | The host grants it. |
| `waiting` | Wanted, and the host does not grant it yet. The plan shows how. |
| `off` | Not wanted and not granted. |
| `unused` | Granted by the host but not used by the resource. Review it: the grant can be narrowed. |
| `manual` | A host setting LCM cannot read (a sudoers rule, the docker group). The plan describes it and generates no command. |
| `unknown` | The host configuration could not be read. |

### Host grants

LCM runs as its own unprivileged account and reads `/etc/lcm/host.json` with the checks the root helpers apply (owned by root, not writable by others, no symlinks); the path is `LCM_HOST_CONFIG` ([operations.md](operations.md#files-secrets-and-programs)). An item is `granted` when the entry in `services.<name>` holds what it needs and the component it depends on is enabled. The helper stays the authority and checks every request again. If the file cannot be read, the items are `unknown` and the plan still shows the command.

- The command is `sudo bin/lcm host allow <name> ...` from a reviewed build ([host-components.md](host-components.md#service-grants)). `host allow` replaces the whole entry, so the command repeats everything the existing entry holds and adds what is missing; its `changes` list says what is new. It is shell-quoted and parses back to exactly the grant it describes.
- A port taken by another service, an unknown runtime or any other rule of `host.json` is reported as an issue of the plan, before the command is run.
- Narrowing a grant is the same command without the item's flags; the grants of a resource show it for `route` and `deploy`. Taking back `run` or `backup` means removing `services.<name>` from `host.json` and running `sudo bin/lcm host apply`.
- Components (`deploy`, `ingress`, `backup.dir`, `security`, `machinePower`) are enabled in `host.json` and installed with `host apply`, not with `host allow`. A wanted item whose component is off stays `waiting` and names the component.
- A remote machine's items (`monitor`, `security`) come from its agent, not from `host.json`: they are `waiting` until the agent has joined with the item and reported, and the plan has no command. The join command comes from the enrollment created after the machine ([machines.md](machines.md#enrollment)).
- A router needs its connection first ([Connections](#connections)). The plan shows the YAML to add or change in the connections file, the command that stores the password secret (the operator types the password into it, so it never reaches LCM's API or logs) and the restart that makes LCM read the file. Saving the router is refused until the connection allows it.

`GET /api/v1/resources/{resource}/grants` returns the same items for a stored resource, derived from its document and annotations. The console shows them on the resource ([console.md](console.md#resource-detail)) and refreshes while an item is `waiting`.

## Versions

Documents are versioned. `PUT` needs `If-Match` with the current version, and a mismatch answers 409. Restoring an old version creates a new version.

- Old versions are pruned per incarnation by `LCM_VERSION_RETENTION_KEEP` ([operations.md](operations.md#configuration)). The current version and the one config sync last applied are never pruned.
- A pruned version can no longer be read or restored.
- Apply, validate, export and Git ownership follow [policy-as-code](policies.md#policy-as-code).

## Identity and phases

A resource has an immutable ID and a name. A name identifies the active resource; an ID identifies one incarnation of it, including archived ones.

| Phase | Meaning | Next |
|---|---|---|
| `managed` | Observed and controlled. | `retired` |
| `retired` | Observation, checks and control stop; records stay. | `managed` (resume) or `unmanaged` |
| `unmanaged` | Archived and read-only. The name is free again. | none |

- Change the phase with `POST /api/v1/resources/{resource}/phase` (`{phase, version, reason}`) or `lcm resource retire|resume|unmanage <name>`.
- Unmanaging needs a retired resource that no config source owns. Types add conditions: an open operation blocks it, and so does a running service ([services.md](services.md#phases)).
- Archives are listed by `GET /api/v1/resource-archives?type=`.

### Incarnations

- Any incarnation, archives included, is addressable as `@<id>` wherever a resource name is read, for example `lcm get resources @<id>`. Name-keyed history (timeline, deployments) of `@<id>` is that of its name.
- Writes (save, restore, phase, actions, observe, maintenance, operations) need the active incarnation. An archive answers 409 `precondition_failed`.
- Creating a name again starts a new incarnation: a new ID, version 1 and a separate ID-keyed history.
- Timeline, deployments, check results and alerts are keyed by name and follow the name across incarnations. Machine and router snapshots, minute points, events and operations are keyed by the immutable ID.

## State and health

Each resource reports four dimensions: `phase`, `state`, `health` and `operation`.

| Dimension | Values |
|---|---|
| `phase` | `managed`, `retired`, `unmanaged` |
| `state` of a service | `registered`, `deploying`, `running`, `updating`, `rolling_back`, `stopped`, `failed` ([services.md](services.md#lifecycle-states-and-actions)) |
| `state` of a machine or router | `online`, `offline`, `unknown`, from the freshness of observation. Only routers report `offline`, and only with fresh unreachable evidence. |
| `health` | `healthy`, `degraded`, `down`, `unknown`, with `reasons` |
| `operation` | The durable operation whose outcome is still open, if any ([Operations](#operations)). |

Health combines the resource's checks with the type's native health (machine thresholds, router thresholds and reachability) in the monitor and takes the worst: `down` > `degraded` > `unknown` > `healthy`.

- A resource with neither checks nor native input is `unknown`.
- Retiring or unmanaging a resource drops its checks, native input and health at once, without a signal.
- Every combined change is a `health.changed` signal, so policies can react to machines and routers as well as services.
- Check rules and alert ingestion apply to every type and are in [services.md](services.md#health-checks).

## Actions

Every resource lists its `actions`. Each entry has these fields:

| Field | Meaning |
|---|---|
| `name` | The action, such as `deploy`, `restart`, `observe`, `reboot`, `retire`. |
| `available`, `reason` | Whether it can run now; when it cannot, the reason says why. |
| `risk` | `read`, `reversible`, `disruptive` or `destructive`. |
| `policy` | Whether policies may run it. Only service lifecycle actions have `policy: true`. |
| `kind` | How the action is sent (below). |

| Kind | Route | Examples |
|---|---|---|
| `action` | `POST /resources/{r}/actions/{action}` for services; machines and routers have their own routes for observe and maintenance | `deploy`, `restart`, `observe` |
| `operation` | `POST /resources/{r}/operations` | `reboot`, `graceful-shutdown` |
| `phase` | `POST /resources/{r}/phase` | `retire`, `resume`, `unmanage` |

- A route the resource's type does not support answers 409 `unsupported`.
- Unavailable actions say why. While a config source owns the resource, `unmanage` is unavailable for every type with the reason `release Git ownership first` (code `action.releaseOwnershipFirst`).
- Service actions run in the background and return idempotent results ([services.md](services.md#lifecycle-states-and-actions)).

## Operations

Machine and router power requests are durable operations: the intent is stored before anything is sent, then submitted once and observed until it is `succeeded`, `failed` or `indeterminate`.

- A request carries a `reason`, `confirm` (the resource's exact name), a client-chosen idempotency key and `If-Match`. The console and CLI fill in the key and the current version.
- The same key, action and version return the stored operation instead of sending again.
- An interrupted operation is closed as `failed` only when it was certainly never sent. One that may have reached the device or helper becomes `indeterminate`, never `failed`. Neither is sent again.
- An unknown outcome stays open until an administrator resolves it.
- Only direct administrator requests may submit or resolve operations. Policies are refused.

Type specifics are in [machines.md](machines.md#maintenance-and-power-requests) and [routers.md](routers.md#reboot).

## Relations and impact

A resource declares how it relates to others in `spec.relations`. Each entry is `{type, target}` with the target's resource name.

| Relation | Meaning | Cycles |
|---|---|---|
| `dependsOn` | Availability depends on the target. | refused (422) |
| `runsOn` | The target hosts this resource. | refused (422) |
| `controlPath` | LCM or its operator reaches this resource through the target. | allowed |

```yaml
# in the workstation Machine resource
relations:
  - { type: controlPath, target: home-router }
```

- A relation target may not exist yet. It is stored and listed in the resource detail's `unresolvedRelations` (also in create, save and restore responses) and in the impact's `unresolved`.
- Self-references and duplicate `(type, target)` pairs are invalid; at most 100 relations.
- Only managed resources count. Retired ones are neither observed nor controlled, and their relations are ignored.
- Every item of the resource list (`GET /api/v1/resources` and the archive list) carries the document's `relations`, so the console draws the topology from one request ([console.md](console.md#resources)).

### Impact

`GET /api/v1/resources/{resource}/impact[?action=]` (CLI: `lcm resource impact <name>`) answers what an action would reach:

| Field | Content |
|---|---|
| `dependents` | Managed resources that depend on it through `dependsOn` or `runsOn`, transitively, nearest first, each with `relation`, `via` and `depth`. |
| `controlDependents` | Managed resources whose `controlPath` targets it or one of its dependents. |
| `unresolved` | Its own relation targets that do not exist. |
| `acknowledgementRequired` | Only with `action`. |

In the example above, rebooting `home-router` lists `workstation` as a control dependent and needs acknowledgement.

### Acknowledgement

- Guarded actions are the disruptive and destructive actions and operations, plus retiring a service: service `stop`, `restart`, `deploy`, `rollback`, `restore`, `run-job` and `retire`; machine `reboot` and `graceful-shutdown`; router `reboot`. Entering machine maintenance stops nothing and needs no acknowledgement.
- A guarded action on a resource with a non-empty impact is refused with 409 `impact_unacknowledged` (the details carry the impact) unless the request sets `acknowledgeImpact: true`.
- A dry run returns the impact instead of refusing.
- Policies and API clients always set `acknowledgeImpact` explicitly. In policies, `lifecycle.*` nodes take it as a prop; without it such a node fails permanently, also in dry runs ([policies.md](policies.md#resources-in-policies)).
- The CLI prints the impact and, on a terminal, a `y` answer acknowledges it. `--acknowledge-impact` acknowledges without asking. `--yes` skips the question and therefore never acknowledges: scripts and `--yes` runs still need `--acknowledge-impact`.
- The acknowledged dependents are recorded in the audit entry as `acknowledgedImpact`.

## Group actions

A group action runs one service lifecycle action on every managed service that matches a selector: `POST /api/v1/resource-groups/actions`, or `lcm resource group-action --label k=v [--label ...] <action>`.

- The selector needs at least one label. Only type `service` is supported; machine and router operations are refused.
- The API selector may also carry `names` (the console's bulk actions send the checked services). Names narrow what the labels match, or select by name alone when there are no labels. A name that is not a managed service matching the selector refuses the request instead of being dropped. The CLI selects by label only.
- Order: dependencies first; `stop` runs dependents first.
- Nothing runs unless every step plans successfully and any needed acknowledgement is given. `dryRun` returns the ordered plan with each step's impact.
- The console (bulk actions in the resource list) and the CLI on a terminal run the dry run first, show the plan and send the acknowledgement when the person confirms ([console.md](console.md#resources)).
- Steps run one after another. The first failure stops the group and the remaining steps are `notRun`.
- Each step checks its impact again before it runs, so a step that now needs an acknowledgement the request did not give (a relation added meanwhile) fails the group.
- The run answers 202. Poll `GET /api/v1/resource-groups/actions/{id}`, or use `--wait` in the CLI.
- Group records are kept in memory: the last 100, until restart.
- Each step is also a normal action under `/actions/{id}` with its own audit entry, plus one `service.group-action` entry for the group.

## Events and signals

Signals carry `resource` and `resourceType`, so policies can filter on both ([policies.md](policies.md#resources-in-policies)). The kinds are:

| Kind | Source |
|---|---|
| `check.changed` | A check changed status. |
| `health.changed` | The combined health of a resource changed. |
| `lifecycle.changed` | A service's lifecycle state changed. |
| `alert` | An alert from another monitor ([services.md](services.md#alerts-from-other-monitors)). |
| `resource.config.conflict`, `resource.config.invalid` | Config sync found a conflict or an invalid document ([policies.md](policies.md#policy-as-code)). |

## Connections

Resources reached over the network name a connection in `spec.connection`. Connections are host configuration, never documents.

- Connections live in the YAML file named by `LCM_CONNECTIONS_FILE` (`--connections-file`; empty means none). The file is not synced from Git and cannot be changed through the API.
- The file is read and validated once at startup. Any error stops the server; restart LCM after changing it.
- A document can name a connection but never widen it. Saving a resource is refused (422 at `spec.connection`) when the connection is not configured, has another type than the adapter, or does not list the resource in `allowResources`.
- Writes not in `allowActions` are refused.
- `GET /api/v1/connections` (`lcm get connections`) returns name, type, `allowActions`, `allowResources` and the resources naming it. URLs, usernames and passwords are never returned.

```yaml
connections:
  - name: home-router
    type: xiaomi                      # the only type
    url: http://192.168.31.1          # http or https host; no credentials, path, query or fragment
    passwordSecret: home-router-password
    username: admin                   # optional, default admin
    deviceId: "02:4c:43:4d:00:02"     # optional MAC-like login ID, see routers.md
    insecureSkipVerify: false         # optional, for https with a self-signed certificate
    allowActions: [reboot]            # writes allowed through this connection; default none
    allowResources: [home-router]     # resources allowed to use it; empty or missing allows none
```

| Rule | Detail |
|---|---|
| `name` | 1-63 lowercase letters, digits or `-`; unique. |
| `allowResources`, `allowActions` | Allowlists: an empty or missing list allows no resource or no write. `allowResources` entries are resource names without duplicates. |
| `passwordSecret` | Names a secret in `LCM_SECRETS_DIR` (or `LCM_SECRET_<NAME>`). It must resolve to a non-empty value at startup, from a regular file (not a symlink) of mode 0600. The value is never logged, audited or returned. |
| File | A regular file owned by root, not a symlink, not writable by group or others (for example `root:lcm 0640`). Every directory above it is owned by root, not a symlink and not writable by group or others (for example `/etc/lcm`). At most 1 MiB, one YAML document, unknown fields refused. |

Setting up a router connection step by step is in [routers.md](routers.md#connection-setup).
