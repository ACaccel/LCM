English | [繁體中文](zh-TW/machines.md)

# Machines

A machine is a Linux host observed by LCM: the host LCM runs on, which LCM can also control, or another Linux machine that reports through LCM's agent ([Remote machines](#remote-machines)). This page covers what is specific to machines: their configuration, observations, history, maintenance and restricted power requests. Identity, phases, archives, checks, relations and impact acknowledgement are shared by every resource type and described in [Resources](resources.md); the screens are in [Console](console.md#resource-detail).

## Overview

A machine is a Resource with `type: machine` and `adapter: local` (the host LCM runs on) or `adapter: agent` (a remote machine). It adds OS observations, bounded history, maintenance and restricted power requests to the shared resource model (see [Resources](resources.md#document)).

- Only one active local machine is allowed. A retired machine still occupies that slot until it is unmanaged. Any number of remote machines can exist besides it.
- Basic monitoring needs no extra packages: it reads Linux `/proc`, `/sys` and filesystem calls, plus bounded `systemctl` queries for the units you select.
- Journal collection uses the host's `journalctl`.
- Full power control needs Linux with systemd and a separately installed helper. Registering a machine does not install or enable the helper (see [Maintenance and power requests](#maintenance-and-power-requests)).

## Registration and configuration

Create the machine with *+ Add resource* on *Resources* in the console ([Console](console.md#resources)) or by applying a document. The example below is the document with every field at its default except `units` and `journal`:

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: workstation
spec:
  type: machine
  adapter: local
  config:
    interval: 30s
    staleAfter: 90s
    filesystems: [/]
    units: [lcm.service]
    journal: true
    thresholds:
      cpuPercent: 90
      memoryPercent: 90
      diskPercent: 90
      consecutive: 3
      hysteresis: 5
```

Validate, apply and read it back with the document commands ([CLI](cli.md#document-commands)):

```sh
lcm validate -f workstation.yaml
lcm apply -f workstation.yaml --dry-run
lcm apply -f workstation.yaml
lcm get resources --type machine
lcm get resources workstation -o json
lcm export resource/workstation
```

- Machine documents are versioned like every resource document and can be applied and exported like any other ([Policies](policies.md#policy-as-code)).
- `checks` and `relations` are allowed on a machine as on any resource.

### Configuration fields

| Field | Default | Rule |
|---|---|---|
| `interval` | `30s` | Polling interval, `5s` to `1h`. |
| `staleAfter` | three times the interval (`90s` at the default) | Freshness limit. At least two intervals and at most `24h`. |
| `filesystems` | `[/]` | Mount points to measure. An explicit empty list disables filesystem collection. |
| `interfaces` | empty | Network interface names to report. |
| `units` | empty | systemd unit names to report and include in health. |
| `journal` | `false` | Journal event collection. Needs a nonempty `units` list. |
| `thresholds` | see below | Alert thresholds. |

- Write durations with explicit units (`30s`, `5m`).
- Lists select literal sources, not discovery or globs: use clean absolute paths on local filesystems, literal interface names and exact systemd unit names.
- Each list holds at most 32 entries and duplicates are refused. Interface names are at most 15 characters.
- Journal collection requires an explicit nonempty unit allowlist.
- A document grants no journal or power privileges.
- Probe limits and coverage details are defined in the observation contract ([Architecture](architecture.md#package-contracts)).

### Thresholds

| Field | Default | Rule |
|---|---|---|
| `cpuPercent`, `memoryPercent`, `diskPercent` | `90` each | CPU, memory and filesystem/inode use. Greater than 0 and at most 100. |
| `consecutive` | `3` | Fresh samples that must agree before a state changes. 1 to 120. |
| `hysteresis` | `5` | An active threshold clears when the value falls to the threshold minus this amount. Positive and below every threshold. |

- Missing or stale intervals do not count as consecutive unhealthy samples.
- Selected units take part in health: `active` is healthy; other observed states can fire after the configured consecutive count.
- Select units that are expected to stay active, not completed oneshot units.

## Observations and health

`observe` collects a read-only OS snapshot and persists it. It does not operate power. Background polling continues during maintenance.

```sh
lcm resource observe workstation
lcm resource history workstation --limit 100
lcm resource events workstation --limit 100
lcm resource capabilities workstation
```

A snapshot contains OS and init system, boot ID, uptime, CPU and load, memory and swap, capacity and inodes of the selected filesystems, interface state, available PSI and the selected unit states. No process environment or command-line inventory is collected.

### State and health

- State is `online` while the latest observation is fresh and successful, otherwise `unknown`. It is never `offline`: LCM on the same host cannot observe that host being off.
- `status.fresh` says whether the latest observation is within `staleAfter`. A missing, future-dated or stale observation reads as health `unknown`. A changed document also reads `unknown` until it is observed with the new configuration.
- Native health is `healthy`, `degraded` or `unknown`, with reasons. Threshold transitions use persisted consecutive-sample baselines and hysteresis. It is combined with the resource's checks as described in [Resources](resources.md#state-and-health).
- A combined health change is a `health.changed` signal that policies can react to. A degraded or unknown machine is not evidence of power-off, and no policy node can reboot it.

### Coverage

Each data source has its own state and reason. `available` means readable and parsed, not healthy. A missing optional source (PSI, journal access) reduces that source's coverage without declaring the machine unhealthy. A failed required observation produces health `unknown`.

### CPU samples

CPU utilization needs two valid counter samples from the same boot. The first sample, a counter reset, a boot change or a stale interval leaves `cpuPercent` unknown; zero is never substituted.

Required CPU health can stay unknown until the next valid sample. Load averages keep their raw values, with the CPU count for context.

### Device identity

LCM binds a hash derived from the local machine-id when it first observes the machine. The raw machine-id is never exposed. Cloned machine-ids cannot be told apart by this mechanism. The boot ID identifies a boot and is separate from device identity.

A missing or changed identity blocks verified control until an administrator accepts the new identity ([Changed device identity](#changed-device-identity)).

## Changed device identity

Identity reads `changed` when the machine-id hash of a sample differs from the bound one. Typical causes: the database was restored on new hardware ([Moving a host](migration.md)) or the OS was reinstalled.

- Health reads `unknown` and power control stays blocked. Observation and history continue.
- Nothing accepts a new identity by itself, because an unexpected change may mean the wrong host is answering.

To accept the identity the machine reports now, an administrator rebinds it:

```sh
lcm resource rebind-identity workstation --reason 'Host moved' --confirm workstation
```

The console does the same with *Accept current identity…* on the *Identity changed* banner (see [Console](console.md#resource-detail)); the API call is `POST /api/v1/resources/{resource}/identity/rebind` with `If-Match` and the body `{reason, confirm}`.

### Rebind rules

- A rebind is a direct administrator request. Policies are refused.
- It is refused unless the machine is managed, its identity reads `changed` in a fresh observation and `confirm` is the exact machine name.
- It takes a new sample and, in the transaction that stores it, makes that sample's device hash the expected one. An incomplete sample (probe failure, missing identity or boot ID) or one that matches the old identity again is refused and not stored.
- It keeps the resource ID, documents, version, history, events and maintenance. The ID is also the helper's `controllerID` and the security component's `machineId`, so neither changes.
- Health is evaluated by the rebind's sample, so a health change reaches policies as the usual `health.changed` signal. There is no lifecycle signal for machines.

### Audit and events

- The audit entry `machine.identity.rebind` records the reason, the previous and the accepted identity hashes (SHA-256 of the machine-id, never the machine-id) and the IDs of operations it closed.
- A control event `machine.identity.rebind` reaches the resource timeline and the observation stream.

### Open operations

No operation that could still act survives a rebind. A pending or submitting request is closed first, after a helper receipt query, as at recovery.

Every other unresolved operation is resolved without verification (audited as `machine.operation.resolve` with `identityRebind`) when it can no longer act: its request is bound to another boot than the current one (which the helper rejects), or on the same boot its validity has ended and the helper shows nothing was requested from the OS. A missing receipt does not count.

Otherwise the rebind is refused. The operation stays for manual resolution once the identity reads verified again. LCM never resubmits an operation.

### Power helper and maintenance

- A rebind neither reads nor changes the power helper's receipt ledger and `machine-power.json`, and grants no power permission.
- A helper on new hardware starts with an empty ledger and must be provisioned for the machine's ID like a new installation ([Machine power helper](host-components.md#machine-power-helper)). Until then power requests fail their preflight. Receipts of the old host stay with the old host and cannot confirm a request on the new one.
- An active maintenance stays and is exited as usual. The exit needs a healthy observation newer than the resolutions; observe again if the rebind's own sample is not.

## Events, gaps and history

Polling persists boot, health, threshold and collector transitions. It only sees differences between samples and cannot capture every short-lived change.

### Journal events

Journal events cover the selected units in accessible system journals of the default namespace. They are generic structured unit records, not a full OS audit and not an inferred OOM or crash diagnosis.

- Only allowlisted structured metadata is stored: source, an opaque cursor and deduplication identity, boot ID, source and ingestion times, unit, severity, classification and historical status.
- `MESSAGE`, command lines, environment, stack traces, hostnames and process or user identifiers are never stored. The original logs stay in journald.
- Exact attribution and field rules are in the parser and checkpoint contract ([Architecture](architecture.md#package-contracts)).
- Snapshots, transition baselines, normalized events, deduplication and the scan cursor commit atomically before publication. A failed database write cannot advance the durable cursor or publish a committed event.
- Scanned rows that are filtered out can still advance the checkpoint without keeping unrelated metadata. Cursors are opaque and must not be sorted as timestamps.

### Gaps and backfill

- Backfill has time, row, command-time and output limits.
- Rotation or vacuum, an unavailable cursor, permission changes, malformed output or an exceeded lookback can produce recorded gaps and reduced coverage. Unknown loss counts stay unknown.
- An invalid cursor is recorded before a bounded scan restarts. A batch limit means pending work, not necessarily event loss.
- Recovery records are tagged historical and must not be replayed as live alerts.
- LCM provides neither reliable machine alert delivery nor a power policy node.

### Event stream

Stored events reach the server-sent event stream as the `observation` type, filterable by `resourceId` ([API](api.md#events)).

The stream is best effort: after a reconnect or overflow, query the durable observation, event and operation endpoints again. Historical events may refresh the console but are not live notifications.

### Reading history

`GET /api/v1/resources/{resource}/history` returns raw snapshots. Add `?resolution=minute` for minute points. Each item is `{id, resourceId, type, observedAt, data}`: `type` is the resource type and `data` the measurements of that type (a machine or router snapshot).

Lists use `limit` and an opaque `cursor`. The CLI accepts 1 to 199 entries per page and JSON or `-o yaml` output; `lcm resource history` reads raw samples and takes `--from`, `--to` and `--step` ([CLI](cli.md#resource-commands)).

- `from` (inclusive) and `to` (exclusive), both RFC 3339, bound the observation time (for minute points, the minute). `from` must be before `to`.
- `step` is a duration of at least `1s`, for example `5m`. It keeps only the newest snapshot of each interval, aligned to the Unix epoch, so a 30-day range fits in a few pages at the cost of the samples in between.
- A cursor belongs to the query that returned it.

History order follows snapshot IDs, which grow with observation time:

| Query | Order | `cursor` continues |
|---|---|---|
| none of `from`, `to`, `step` | oldest first | after the last ID |
| any of `from`, `to`, `step` | newest first | before the last ID |

Newest first means a client that stops early has the recent end of the range, which is what a trend chart needs. It reverses the pages to draw.

### Reading events

`GET /api/v1/resources/{resource}/events` returns events oldest first by ingestion (IDs). With `order=desc` it returns them newest first by the time the event occurred, ties by ID, so events recovered after a gap sit where they happened. Its cursor is opaque and continues before the last event; `from` and `to` then bound the occurrence time.

## Retention

Retention is set by the shared retention settings ([Configuration](operations.md#configuration)).

- Minute points are grouped by minute and boot. They keep the last measurements and average valid CPU samples; they are not averages of every metric.
- Retention deletes in bounded batches and keeps the latest snapshot baseline. Receipts and completion evidence in durable operations are kept independently of event retention.
- Each resource keeps at most 200,000 raw snapshots (plus its current raw baseline), 200,000 minute points and 200,000 events, oldest removed first. Event ingestion enforces the event ceiling at once; the hourly retention job enforces the rest.
- The ceilings are per resource, so a journal burst shortens only this machine's event window, never a router's. The tables and ceilings are shared with routers ([Routers](routers.md#observation)).
- Finished operations (not unresolved ones) are pruned with their receipts and completion evidence by `LCM_OPERATION_RETENTION`. Unresolved operations are kept until resolved.
- The ceilings are row budgets, not a disk quota. SQLite can keep freed pages for reuse, and the latest raw baseline can outlive the normal window.

## Maintenance and power requests

Power control is disabled by default (`LCM_MACHINE_POWER=false`, `lcm serve --machine-power=false`). Enabling the flag does not install the helper or establish readiness; the helper is a separately authorized installation ([Machine power helper](host-components.md#machine-power-helper)). Low-level paths, protocol and OS checks belong to the helper contract ([Architecture](architecture.md#package-contracts)).

- Only direct authenticated administrator requests from the console, CLI or API can enter or exit maintenance, submit power requests or resolve outcomes.
- No machine power node exists for policies or triggers, and internal policy actors are rejected.
- Administrator tokens stay programmatic credentials. LCM does not prove human presence or provide a general approval service.
- There is no command that cancels an accepted OS request.

### Power requests

A `reboot` or `graceful-shutdown` is one request (`POST /api/v1/resources/{resource}/operations`) with a reason and `confirm` (the machine's exact name), plus `If-Match` and an idempotency key. The reason is recorded in the operation (`requestReason`), the audit entries and an automatically entered maintenance.

```sh
lcm resource reboot workstation --reason 'Kernel update' --confirm workstation
lcm resource operations workstation
lcm resource operation workstation <operation-id>
```

Confirmation prompts, `--yes`, `--acknowledge-impact` and the idempotency key flags are in [CLI](cli.md#resource-commands). Shutdown is requested with `lcm resource shutdown`.

Before anything changes, the server checks in order:

1. A managed Linux/systemd host with fresh, verified, healthy observations and the required OS evidence.
2. A trusted helper configuration, verified controller autostart and successful systemd/logind checks (the helper preflight).
3. No unresolved operation and the current document version.

Then, in one transaction under the write gate, the server enters maintenance unless it is already active, recording the reason, the power action and the workload inventory, and stores the operation with its audit entries. An active maintenance is reused unchanged. A refused power request leaves no maintenance behind.

- The helper rejects every login session and inhibitor and repeats its checks at submission. No force override exists.
- Capability output explains disabled prerequisites and names the cause of a failed helper preflight: power control is off (`LCM_MACHINE_POWER`), the helper is not configured, the helper on the host is missing or not trusted, controller autostart is not verified, or an LCM self-update is being verified. It does not reserve or guarantee a later submission.

### Maintenance

Maintenance persists a common local write gate across restarts. While it is active it blocks service actions, deploy and rollback, backup and jobs, resource document and phase writes, router reboots, document apply, policy and module changes, new or resumed policy runs and self-deploy. Observation and read access continue.

- Entering maintenance refuses conflicting in-flight writes with 409 instead of interrupting them.
- Startup restores and reconciles machine operations and gates before automation and manual writes become available.
- To pause local writes without a power request, enter maintenance on its own: `POST /api/v1/resources/{resource}/maintenance` with a reason.
- `GET .../maintenance/preview` lists the known local services (name, version, state). An entry that sends the preview's `previewHash` is refused if they changed since; the entry stores that inventory.

The workload view is partial: registered services do not inventory every process, container or dependency. Supervisor autostart is explicitly unknown until the operator checks it.

- Maintenance does not stop or orchestrate workloads. Prepare them yourself before a power request.
- OS, systemd or Docker autostart can start workloads outside LCM's actions. Maintenance does not change those settings or guarantee workloads stay stopped.
- The confirmed request acknowledges controller downtime, unknown workloads and manual recovery.

Maintenance, also when a power request entered it, stays until an explicit exit. Exiting needs a reason, no unresolved operation and verified healthy observations newer than the maintenance entry and any later manual resolution. After entering or resolving, collect or wait for a new snapshot before exiting; a still-fresh earlier result is not enough.

```sh
lcm resource resolve workstation <operation-id> --reason 'Checked by hand' --confirm workstation
lcm resource maintenance workstation exit --reason 'Update done' --confirm workstation
```

### Operation states

The controller stores its intent before the helper prepares or submits. The helper's independent durable receipt is queried after a restart or an uncertain handoff. Recovery never resubmits blindly.

Operation states are `pending`, `submitting`, `observing`, `succeeded`, `failed` and `indeterminate`. Acceptance and a successful CLI exit are not proof of completion.

- **Interrupted request.** The controller stores `submitting` before it asks the helper to submit. Reconciliation (at startup and every minute), a retry with the same key and a resolve close an operation left `pending` or `submitting` after querying the helper.
- **Failed or indeterminate.** An interrupted operation is `failed` only while still `pending` and the helper has no receipt or one showing nothing was requested from the OS (prepared or failed). Otherwise, including when the helper cannot be queried, it is `indeterminate`, unless a verified reboot already proves success.
- **Receipt queries.** An operation whose stored receipt is an acceptance is decided from observations alone. Other unresolved reboots query the helper only while fresh observations before the deadline show a new boot. An operation whose outcome is unchanged is not rewritten.

#### Reboot and shutdown outcomes

- Reboot success needs a matching accepted helper receipt, the same verified device, a new boot ID and fresh required healthy observations after the request. Restarting only the LCM process does not qualify.
- LCM on the same host cannot prove a power-off. A disconnect, a timeout or a later boot ID change cannot establish that a shutdown completed, so the operation stays unverified. Power-on is unsupported and needs manual intervention.

#### Authorization window

The helper binding's `validUntil` is at most five minutes after the request was created and no later than the moment the authorizing health observation becomes stale. Preparation and submission recheck prerequisites, and the controller revalidates persisted observations before its submission fence.

The authorization window is separate from the ten-minute reboot observation `deadline`. Expiry never revokes an OS request that was already accepted. Missing uptime or other required evidence cannot establish reboot success.

#### Resolving an unknown outcome

An administrator can resolve an `indeterminate` operation with fresh verified observations, recording the actor and a reason.

- On the original boot, resolution also needs the helper binding to have expired and a query proving only a prepared or failed receipt. An accepted, missing or uncertain receipt cannot be resolved by waiting.
- Resolution keeps the unverified state and does not exit maintenance. Even a verified reboot success leaves maintenance active until it is exited explicitly.

## Retirement and archives

```sh
lcm resource retire workstation --reason 'Decommissioned' --confirm workstation
lcm resource resume workstation --reason 'Back in service' --confirm workstation
lcm resource unmanage workstation --reason 'Archived' --confirm workstation
```

These commands use the same write-confirmation flags as the other machine writes ([CLI](cli.md#resource-commands)), print one line on success (read the document with `lcm get`) and follow the shared phase rules ([Resources](resources.md#identity-and-phases)).

- Retiring stops observation and control while keeping registration and history. Resuming returns the machine to managed.
- Unmanaging requires a retired machine, archives it and frees its active slot.
- Retire and unmanage never change OS power or destroy hardware.
- Unresolved operations block phase changes.
- Retiring and unmanaging is not the way to accept a changed device identity: re-registering gives the machine a new ID.

### Reading archives

`GET /api/v1/resource-archives?type=machine` lists archived machines; the console opens their read-only details by immutable ID ([Console](console.md#resources)).

`@<immutable-id>` selects an archive in every resource read, version, history, event and operation endpoint:

```sh
lcm get resources @<immutable-id> -o json
lcm resource events @<immutable-id>
```

- Archive reads stay subject to retention.
- Reusing a name creates a separate incarnation with a new ID. A plain name selects the active machine and never combines its history with older ones.

## Remote machines

A remote machine is another Linux machine with systemd that reports to LCM through an agent: `lcm agent`, a subcommand of the same binary, installed by one root command on that machine ([Join another machine](install.md#join-another-machine)). Remote machines are observation only: LCM runs nothing on them and the agent accepts no commands.

### Remote machine document

A remote machine is a machine document with `adapter: agent`. Every configuration field works as on the local machine ([Configuration fields](#configuration-fields)). The agent receives the configuration with every answer of LCM and uses a changed document from its next observation on.

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: nas
spec:
  type: machine
  adapter: agent
  config:
    units: [smbd.service]
    journal: true
```

### Enrollment

1. Create the document, then a join code: `lcm resource enroll nas` (add `--security` to install the security component as well). The command prints the root command for the machine. `lcm add machine nas --remote [--with security]` does both in one flow ([CLI](cli.md#lcm-add)).
2. The code works once, for one hour. A new code cancels the previous open one. While the machine has an active credential no code is issued: revoke it first.
3. Run the command as root on the machine. It downloads the agent binary from LCM, checks its SHA-256 before running it, trades the code for the machine's own credential and starts the `lcm-agent` service. The code reaches the agent through a pipe, never as a process argument ([Join another machine](install.md#join-another-machine)).
4. `lcm resource agent nas` shows the state (`notEnrolled`, `pending`, `active` or `revoked`), the credential's last report, and the agent's version, platform and granted items. `versionMatches` tells whether the agent runs LCM's own build; a mismatch is a warning, not a health reason, and joining again installs the current build.

The console shows the same state, the join command and *Revoke…* on the machine's *Config* tab ([Console](console.md#config-tab)).

The address in the command is LCM's address as the machine reaches it: `--server-url`, `LCM_AGENT_URL`, or the address the request came to ([Configuration](operations.md#components)). A loopback address is never taken from the request, because on the machine it would name the machine itself: an administrator who reaches LCM through an SSH tunnel passes the address explicitly.

With the [agent channel](operations.md#agent-channel) (`LCM_AGENT_LISTEN`) the address is always `LCM_AGENT_URL`, `--server-url` may only repeat it, and the command also carries the pin of LCM's own CA, so remote machines need neither Tailscale nor a public certificate. The agent then trusts exactly that CA and no other.

### The agent

- The agent observes with the same bounded probes as the local machine and pushes one report per interval to LCM over HTTPS (verified against the CA stored at join when LCM uses the agent channel): the snapshot, the device identity hash and the journal events of the selected units.
- It runs as a dynamic unprivileged user that may read the journal. Its credential is readable by root only; systemd hands it to the service.
- While LCM is unreachable it keeps observing into a buffer of 120 reports and retries with backoff from 5 seconds to 5 minutes. When the buffer is full the oldest report is dropped and counted. Journal events are read again from the last accepted position, so a dropped report loses no journal event that is still in the journal.
- A refused credential (revoked, or the machine unmanaged) makes it retry every 5 minutes.
- `sudo /usr/local/lib/lcm-agent/lcm agent status` on the machine prints the delivery state: last report, last error, buffered and dropped reports, and whether the security relay listens ([Collectors on remote machines](security.md#collectors-on-remote-machines)).

### Remote health and identity

- Health follows the same rules as on the local machine. An agent that stops reporting makes the observations stale, so health becomes `unknown`, never `offline`.
- A credential only ever reports for its own machine. Reports, history, events and retention share the local machine's storage and rules, except for the limits below.
- LCM treats a report as input of an untrusted machine. It accepts coverage only for the fixed sources and the selected filesystems, interfaces and units, at most 16 KiB of encoded snapshot and 1,000 journal events per report.
- A report whose observation is closer to the stored one than the reporting gap (half the interval, at least 5 seconds) is refused with 409 and dropped by the agent. Reports may arrive in a burst of 120 (the agent's buffer, delivered after an outage), then one per reporting gap; beyond that LCM answers 429 and the agent keeps the report and backs off. A boot ID change is accepted at most once a minute (429 otherwise), because every new boot adds a minute point and events. These counters are in memory, so a restart of LCM gives each machine a fresh burst.
- A remote machine keeps at most 50,000 raw snapshots, 150,000 minute points and 50,000 events, fewer than the 200,000 of the local machine.
- The first report after a join binds the device identity ([Device identity](#device-identity)). Every join clears the binding, so after a revoke a new join accepts reinstalled or replaced hardware; it takes the place of `rebind-identity`.
- `observe`, maintenance, power requests and `rebind-identity` are unavailable on remote machines (reason `remoteObservationOnly`).

### Revoking an agent

`lcm resource revoke-agent nas --reason R --confirm nas` revokes the credential and cancels an open code; LCM refuses the agent's next request. Unmanaging the machine revokes it as well. To join the machine again, revoke, create a new code and run the new command. Removing the agent from the machine is described in [Removing a joined machine](install.md#removing-a-joined-machine).

## Optional tools

Installing an external tool (lm-sensors, smartmontools, Netdata, node_exporter) adds no LCM connector or collector. LCM's Prometheus check queries the Prometheus API, not an exporter's `/metrics`.

- Registering a machine performs no dependency check, journal-permission check, helper installation or real power operation.
- LCM cannot monitor or notify while its own host is off. Independent external monitoring and reliable alert delivery need separate infrastructure.
- Control of remote machines (maintenance, power), remote service execution, independent power-on and power-off evidence, hardware collectors and full monitoring integrations are roadmap items ([Roadmap](roadmap.md)).
