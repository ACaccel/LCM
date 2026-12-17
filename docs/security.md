English | [繁體中文](zh-TW/security.md)

# Security

This page covers how LCM turns security observations into incidents and notifications: the configuration, incident behavior, notification tiers, the collector contract and the operator controls. The screens are described in [Console](console.md#security); installing the host side (collector, audit watches, integrity checks, helper) is in [Host components](host-components.md#security-component).

## Overview

Security integration is disabled by default. When enabled, the observation pipeline does three things:

- It reconciles the persisted observations of the local machine.
- It accepts sanitized collector input, from the local machine and from [remote machines](#collectors-on-remote-machines) through their agent.
- It persists incidents, with optional bounded delivery to [notification channels](#notification-channels).

Observation and delivery make no lifecycle or host changes. Host changes exist only as explicitly confirmed operator controls, which use a separate restricted helper ([Operator controls](#operator-controls)).

The optional `security` component of `lcm host apply` installs the host side: kernel audit watches, a curated AIDE integrity check, the sanitized collector that feeds the [collector contract](#collector-contract), Nginx traffic observation and that restricted helper. Its source is `deploy/security/` (Python 3 standard library), embedded in `lcm`.

## Configuration

Set the variables in the existing LCM environment file and restart LCM ([Configuration](operations.md#configuration) lists every variable):

```sh
LCM_SECURITY_ENABLED=true
LCM_SECURITY_MACHINE_ID=<immutable id of the registered machine>
LCM_SECURITY_KONATA_URL=http://127.0.0.1:4100/notifications/security-alerts
LCM_SECURITY_TOKEN_SECRET=konata-key
# Optional second channel: names of LCM secrets
LCM_SECURITY_WEBHOOK_URL_SECRET=security-webhook-url
LCM_SECURITY_WEBHOOK_TOKEN_SECRET=security-webhook-token
```

| Variable | Meaning |
|---|---|
| `LCM_SECURITY_ENABLED` | `true` turns on incident intake. Requires `LCM_SECURITY_MACHINE_ID`. |
| `LCM_SECURITY_MACHINE_ID` | The `id` (not the mutable display name) of the registered local machine. The collector endpoints under `/hooks/security` accept events of this machine only. |
| `LCM_SECURITY_KONATA_URL` | Optional. The Konata relay's route ([Konata](#konata)). |
| `LCM_SECURITY_TOKEN_SECRET` | Optional. The name of the LCM secret that holds the relay's bearer value. The value stays in the existing secrets directory. |
| `LCM_SECURITY_WEBHOOK_URL_SECRET` | Optional. The name of the LCM secret that holds the webhook URL ([Webhook](#webhook)). |
| `LCM_SECURITY_WEBHOOK_TOKEN_SECRET` | Optional. The name of the LCM secret that holds the webhook's bearer value. Needs the URL secret. |

1. Register the local machine first ([Machines](machines.md#registration-and-configuration)) and note its `id`.
2. Optionally set up a [notification channel](#notification-channels).
3. Restart LCM. Startup fails when the settings are inconsistent.

- `LCM_SECURITY_ENABLED=false` stops intake, polling and delivery, cancels pending deliveries and keeps existing incident history.

### Notification channels

Sending security notifications is optional. Without a channel, LCM still records every incident and shows it in the console; incidents then show delivery `disabled`. LCM does not depend on any particular destination.

The same channels carry the messages of policies that use the notify node's `system` target ([system notifications](operations.md#system-notifications)), also when the security module is off.

A channel is one kind of destination. Two kinds exist: [Konata](#konata) and [Webhook](#webhook). Configure either or both. Destinations and credentials live in the host's environment file and secrets, never in the console or in documents, so nobody who can sign in to the console can redirect notifications ([Architecture](architecture.md#key-decisions)).

**Delivery.**

- A due notification goes to every configured channel at once. It counts as delivered only when every channel accepted it.
- When any channel fails, the notification stays queued and the next attempt sends to all channels again, following the schedule in [Delivery and limits](#delivery-and-limits). Delivery is therefore at least once per channel: a channel that already accepted a revision may receive it again.
- Receivers deduplicate on the incident id and revision: the webhook's `Idempotency-Key` header and `eventId`, or the Konata message key.
- The queue status names the failing kinds (`Delivery failed on webhook; retry scheduled`). URLs, keys and remote responses are never recorded.
- A [notification test](#notification-test) goes through the same channels.

#### Konata

Konata is a Discord bot in the public repository <https://github.com/ACaccel/pleiades-fleet>. Its `src/plugins/notification-relay` plugin receives the request below and posts each message to a configured Discord channel; routes are the `notificationRoutes` entries in that bot's `config.json`. LCM does not need Konata, and any local service that implements the contract can take its place.

**Request contract.** For each incident, LCM sends:

- `PUT <LCM_SECURITY_KONATA_URL>/<incident id>` with `Authorization: Bearer <secret value>` and a JSON body: `source` (`LCM`), `title`, `description`, `tone`, `fields` (a list of `{label, value}`), `occurredAt` (RFC 3339) and, for a follow-up, `replyTo`. The relay's contract names no caller: it takes a card's texts and colour, so LCM words everything it shows.
- The texts are written for people. `description` (at most 3000 characters) names the machine (its id when no resource has that id) and the service, then says what was observed: for an audited change, what is watched, the number of records, whether a login session or a background process made the change and as which user, and whether the system package manager made it. The field `Action` (at most 500 characters) says what to do, with the `ausearch` command or the package manager log where one applies. A recovery's description starts with `Recovered:` and an ended incident's with `Ended:`.
- The [notification level](#notification-levels) is the field `Level` (`Act now`, `Check when you can`, `For your information` or `Resolved`) and the card's colour in `tone`: `danger` for `urgent`, `warning` for `attention`, `info` for `info` and `success` for `resolved`.
- A [system notification](operations.md#system-notifications) uses the same request with the title `LCM: <title>`, its summary as `description` and only the `Level` field; its stable id is the message key.
- The incident id is the message key. A later PUT with the same key must update the same message rather than post a new one, which makes retries and state changes safe.
- An updated message notifies nobody, so a notification whose level is higher than the last delivered one goes to a new key, `<incident id>.e1`, then `.e2`, with `replyTo` set to the key before it. The relay posts it as a new message, in Konata a reply to the earlier one; later updates and the recovery edit that newest message.
- Any 2xx response counts as delivered. Redirects are refused, and an attempt times out after ten seconds.

**Requirements.**

- The URL must be a literal loopback address (`127.0.0.1` or `::1`) over HTTP, with one `/notifications/<route>` path and no credentials, query or fragment. The relay therefore runs on the same host as LCM.
- Set both variables or neither. LCM refuses to start with only one of them.

**Set up.**

1. In the relay, define a route for the private channel the messages should reach (in Konata, an entry of `notificationRoutes`) and note its API key.
2. Save the key as an LCM secret in the shell ([Managing secrets](operations.md#managing-secrets)). The console cannot write it: secrets that these settings name are host-managed.
3. Set `LCM_SECURITY_KONATA_URL` to the route URL and `LCM_SECURITY_TOKEN_SECRET` to the secret's name, then restart LCM.
4. Send a [notification test](#notification-test) from the console.

**Remove.** Delete both variables and restart LCM, then delete the secret. The other channel, if any, keeps working. Removing the last channel enters the no-delivery mode: it atomically cancels the pending queue and marks those deliveries disabled, and incident history stays. Enabling a channel again later does not replay that backlog.

#### Webhook

The webhook channel posts one JSON event per incident revision to a URL of your choice: a chat bridge, an automation tool or your own service.

**Request contract.** For each incident revision, LCM sends:

- `POST <URL>` with `Content-Type: application/json`, `Idempotency-Key: <incident id>:<revision>` and, when a token secret is set, `Authorization: Bearer <secret value>`.
- A JSON body, stable across versions (new fields are only ever added):

```json
{
  "source": "lcm",
  "type": "security.incident",
  "eventId": "<incident id>:<revision>",
  "incident": {
    "id": "<incident id>",
    "revision": 2,
    "machineId": "<machine id>",
    "service": "",
    "source": "auditd",
    "fingerprint": "change:accounts",
    "state": "firing",
    "severity": "warning",
    "tier": "immediate",
    "level": "urgent",
    "title": "Sensitive files changed: accounts",
    "summary": "<sanitized collector summary>",
    "description": "<what was observed and what to check>",
    "openedAt": "2026-11-01T01:00:00Z",
    "observedAt": "2026-11-01T01:05:00Z",
    "endedAt": null,
    "occurrences": 3
  }
}
```

- `state` is `firing`, `resolved` or `ended`; `endedAt` is a time only for `ended`. Times are RFC 3339 in UTC, and `service` is empty for machine-level incidents.
- `level` is the [notification level](#notification-levels). `description` is the plain-language text of the Konata message as one string, what was observed and then what to do, without the machine and service. It is derived from the summary alone and is absent from a system notification.
- A [notification test](#notification-test) adds `"test": true` at the top level, and its summary starts with `[TEST]`. The field is absent otherwise.
- Any 2xx response counts as delivered. Redirects are refused, so the token never travels to another address, and an attempt times out after ten seconds.
- A retry repeats the same revision with the same `Idempotency-Key` and `eventId`. A receiver that must act once per revision drops repeats; a newer revision of the same incident has the same `incident.id` and a higher `revision`.

**Requirements.**

- `LCM_SECURITY_WEBHOOK_URL_SECRET` names an LCM secret whose value is the URL, because such URLs usually embed a token. The value must be an absolute `https` URL; plain `http` is accepted only for a loopback address (`127.0.0.1`, `::1` or `localhost`).
- `LCM_SECURITY_WEBHOOK_TOKEN_SECRET` is optional and names the secret whose value is sent as the bearer token. It needs the URL secret.
- LCM reads and validates the secrets at startup and refuses to start when one is missing or the URL is not acceptable. It reads the URL again before every send, so replacing the secret's value rotates the destination without a restart.
- Incident summaries leave the host over this channel. They are sanitized collector text, not raw logs.
- The same channel carries the [system notifications](operations.md#system-notifications) with `"type": "system.notice"`; `incident.source` is `lcm` and `incident.fingerprint` is `system:policy`.

**Set up.**

1. Create the receiving endpoint and note its URL and, if it checks one, its bearer token.
2. Save the URL, and the token if any, as LCM secrets in the shell ([Managing secrets](operations.md#managing-secrets)). The console cannot write them.
3. Set `LCM_SECURITY_WEBHOOK_URL_SECRET` (and `LCM_SECURITY_WEBHOOK_TOKEN_SECRET`) to the secrets' names, then restart LCM.
4. Send a [notification test](#notification-test) from the console.

**Remove.** Delete the variables and restart LCM, then delete the secrets. The rest follows [Konata](#konata): the other channel keeps working, and removing the last one cancels the queue without replay.

## Incidents

A one-minute reconciler reads the current persisted machine snapshots. Notification delivery runs in a separate worker, so channel timeouts cannot delay observation.

- Machine resource alerts reuse the machine document's consecutive samples and recovery hysteresis.
- CPU or memory pressure never causes automatic blocking.
- Two consecutive minute polls with missing, unknown or stale machine observations produce a separate monitoring-gap incident.
- A service's health is not an incident. Its health changes and missing checks are reported by the health monitor, on the resource page and in the activity feed, so they never open or notify a security incident.
- Raw monitor failure messages are not forwarded.
- Progress checkpoints and incident conditions survive restarts. The reconciler works from current state, not from replaying history or the lossy event bus.
- A machine and its services keep separate identities. Incident timestamps and immutable machine ids let you compare an incident with their monitoring history.

### Conditions and episodes

A condition is `(machineId, service, source, fingerprint)`. The first live firing opens an incident with an immutable id. Repeated events update that episode; a recovery updates the same notification message. A later firing after recovery opens a new episode and a new message.

Pending updates keep the latest revision even when ingestion races a delivery attempt.

### Incident states

| State | Meaning |
|---|---|
| `firing` | The condition is active. |
| `resolved` | The detector reported recovery. |
| `ended` | A one-shot condition stayed quiet for a day (see [Notification tiers](#notification-tiers)). Shown apart from `resolved`. |
| `retired` | The service registration was removed. Says nothing about recovery. |

### Removed services

When a service resource is unmanaged, reconciliation retires its existing episodes for the configured machine, cancels pending delivery and frees the active condition capacity. The history of a retired episode says `retired`, which does not assert that the service recovered.

External ingestion still cannot reference an unknown service. An HTTP request already in flight at retirement may complete, but its late result cannot restore a cancelled queue or overwrite the retirement state.

## Notification tiers

Every incident is recorded and listed. Its tier, fixed when it opens, decides whether it notifies under the default `important` preset.

| Tier | Notifies | Conditions |
|---|---|---|
| `immediate` | When it opens. | Audited changes that neither LCM's deploy helper nor a write record accounts for, and the deploy helper's own changes outside deploy, systemd, nginx and code files. Unexplained AIDE changes, and AIDE errors. Audit records lost, audit disabled or rules missing. Collector queue loss. |
| `sustained` | Only if still firing after the grace period (default 15 minutes). | Collector backlogs, overdue or missing reports, unreadable inputs. Machine resource pressure and observation gaps. Nginx server errors. Collector conditions this server does not know yet. |
| `record` | Never. | The deploy helper's own changes to deploy, systemd, nginx and code files (`change:<category>:lcm`). Changes that write records of LCM's root programs cover (`change:<category>:recorded`). Probes. Short collection gaps (truncation, rotation, capacity, parse, oversize, partial, traffic metrics). Nginx dry-run observations. A clean AIDE check, and one whose differences were all [explained](host-components.md#aide-baseline) (`accepted`, or `explained` when the baseline is kept manual). |

- Under `important`, an ongoing incident notifies again only for the recovery of an announced episode, a rise in severity or a rise in [notification level](#notification-levels). A sustained condition that recovers within its grace period sends nothing.
- The `all` preset notifies for every incident at or above the minimum severity. Updates are coalesced to once per cooldown (default 15 minutes); recovery and rising severity bypass the cooldown.
- An audited change incident covers one burst of changes. A further change to the same files opens a new incident, which notifies by its own tier, once the files were quiet for 30 minutes or the open incident was acknowledged. The quiet time is the setting `changeBurstSeconds` (300 to 86400 seconds), changed in the console's notification settings. A silenced incident is not split.
- Audited changes and the collector's one-shot gaps never report a recovery. Their incidents end after a day without a new report: the state becomes `ended`, and a later report opens a new incident. The collector's own status lists a gap as a problem only until it has not recurred for 10 minutes.
- An unacknowledged `immediate` incident stays on the home page's attention list after it ends, until someone acknowledges it ([Console](console.md#home)).
- The console groups incidents per condition (`GET /api/v1/security/incident-groups`, optionally for one `machineId` or one `service`), so a backlog that cleared 40 times in a week on one machine is one row with counts.
- Incident titles and details are message codes that the console translates. The collector's English summary stays available.

## Notification levels

Every notification carries a level that says what it asks of the reader. The tier decides whether an incident notifies; the level says how urgent a sent notification is. It follows from what the detector reported, cannot be configured, and is `urgent` whenever the report's severity is `critical`.

| Level | Meaning | Conditions |
|---|---|---|
| `urgent` | Act now. | A change to accounts, ssh, sudo rules, scheduled jobs, login rules or the library loader in which the package manager took no part and that no write record covers. Audit disabled or its rules missing, audit records lost. An AIDE check that failed. |
| `attention` | Look when convenient. | A change the package manager made only part of, or made in a login session. Deploy, systemd, nginx, code, package source, login script and firewall changes not attributed to LCM. Unexplained AIDE changes or a missing baseline. Audit backlog, collector queue loss, sustained collector conditions. Machine pressure and observation gaps, Nginx server errors. |
| `info` | No action needed. | A change the package manager made alone without a login session. LCM's own changes, probes, short collection gaps, Nginx limit observations, a clean AIDE check or one whose differences were all explained, a notification test. |
| `resolved` | The condition is over. | Every recovery and every ended incident. |

A condition this server has no text for, and a [system notification](operations.md#system-notifications), take the level of their severity: `critical` is `urgent`, `warning` is `attention` and `info` is `info`.

## Origin of audited changes

The collector reads the executable path the kernel records for each audited change. A change counts as LCM's own (`origin=lcm`) only when all three hold:

1. The executable is exactly `/usr/local/libexec/lcm-deploy-helper`, the pinned deploy helper that `lcm host apply` installs.
2. The process runs as root (uid and euid 0).
3. Its login UID is unset, as for programs started by LCM's systemd unit.

A change counts as the package manager's (`origin=package`) when the executable is exactly `/usr/bin/dpkg` and the process runs as root, whoever started it. Package manager changes stay in the summary of other changes: the summary says `origin=package` when the package manager made every change of that minute, and otherwise `origin=other` with `packageManager=<count>` for its share. The scripts a package runs are not the package manager.

Everything else is `origin=other`, including changes whose executable path is missing, not in the kernel's encoding, or of a replaced binary (`... (deleted)`).

A change the executable does not attribute counts as recorded (`origin=recorded`) when [write records](host-components.md#aide-baseline) of LCM's root programs cover it. All of these must hold for every change of that minute in the category:

1. The change succeeded and root made it.
2. Each path it names is a recorded path, a directory above one, or a temporary name the recording programs write through beside one.
3. A record of that path is at most two minutes away in time.

A change to an open file names no path and is covered only together with named changes of the same minute.

The deploy helper's changes get the fingerprint `change:<category>:lcm`, recorded changes `change:<category>:recorded`, and other changes keep `change:<category>`. Every summary states the origin.

- `origin=package` never lowers the tier, because root can run the package manager too. It only lets a notification say that a package installation or update made the change.
- `origin=lcm` lowers the tier only for the `deploy`, `systemd`, `nginx` and `code` categories: the deploy helper has no business in the others.
- `origin=recorded` lowers the tier in every category. Records are writable by root alone and exist only for paths the host commands, the self-deploy installer and the security component's installer and helper install.
- The audit layer compares path and time only. Whether the content is the recorded one is the question of the daily AIDE check, which is a separate layer and never closes an audited change.
- A file created and removed again leaves no record, so it notifies even though the next AIDE check finds no difference.
- The executable alone cannot say who drove a generic tool. Changes by shells, `cp` or `mv`, systemd and `python3` stay `other` unless a write record covers them. LCM's root programs record the links systemd makes or removes when they enable or disable their own units.
- Operator commands run with `sudo` keep the operator's login UID. They stay `other` unless the command is one of LCM's host commands and left write records.

Every incident names the monitoring layer that reported it. A notification card has `Detected by` and, for a change, `Explained by`: the deploy helper's process, write records, the package manager or nothing. The console tags each row of its incident lists with the source, and the incident view shows both facts.
- The path is resolved in the process's own mount namespace. Root in another namespace (for example a container) that can write watched host paths could present the same path, so attribution only helps against attackers without root.
- AIDE still checks the helper binary and all watched paths, and the full records remain in the local audit log.

## Collector contract

`POST /api/v1/hooks/security` accepts sessions and admin or `ingest` tokens. An `ingest` token cannot read incidents or any other administrator resource ([API](api.md#inbound-endpoints)). The body limit is 16 KiB and unknown properties are rejected.

```json
{
  "eventId": "nginx-2026-12-01T10:00Z-auth",
  "machineId": "<immutable machine id>",
  "service": "web",
  "source": "nginx",
  "fingerprint": "auth-abuse",
  "status": "firing",
  "severity": "warning",
  "summary": "Repeated failed logins on the auth route",
  "observedAt": "2026-12-01T10:00:00Z",
  "historical": false
}
```

| Field | Rule |
|---|---|
| `eventId`, `fingerprint` | 1 to 100 characters from `[A-Za-z0-9._:-]`, starting with a letter or digit. |
| `machineId` | A managed immutable machine id. The server validates it. |
| `service` | Optional. A registered service name; an unknown service is refused. |
| `source` | `nginx`, `auditd`, `aide` or `collector`. `machine` and `service` are reserved for native observations and refused in submitted events. |
| `status` | `firing` or `resolved`. |
| `severity` | `info`, `warning` or `critical`. |
| `summary` | 1 to 500 printable characters. |
| `observedAt` | Allows five minutes of future skew and thirty days of history. |
| `historical` | `true` marks a backfilled event. |

Do not submit raw logs, query strings, bodies, cookies, tokens or command output.

- Event ids are unique per machine: two machines may use the same id. An identical retry returns the original receipt; a changed body for an existing id returns 409. Idempotency is bounded by event retention and capacity.
- Events older than ten minutes, explicitly historical events and events older than the condition's latest observation are stored without modifying live incidents.
- An accepted event returns 202 with `accepted`, `duplicate`, `incidentId` (empty for history, or for a recovery without an active incident) and `historical`.

## Traffic observations

`POST /api/v1/hooks/security/traffic` accepts the same credentials and the same 16 KiB limit, with a separate measurement model. Normal traffic measurements never open or recover incidents.

```json
{
  "machineId": "<immutable machine id>",
  "service": "web",
  "windowStart": "2026-12-01T10:00:00Z",
  "windowEnd": "2026-12-01T10:01:00Z",
  "category": "auth",
  "requests": 12,
  "status429": 0,
  "status5xx": 0,
  "requestTimeSumMs": 120,
  "requestTimeMaxMs": 20,
  "responseBytes": 2400,
  "requestBytes": 900,
  "dryRunHits": 0
}
```

- Categories are `auth`, `api`, `upload`, `socket`, `static` and `other`.
- A window has a positive duration of at most one hour and respects the same bounds (five minutes of future skew, thirty days of history).
- Counters are non-negative integers up to 10^12. Timings are finite milliseconds. `status429` plus `status5xx`, and `dryRunHits`, cannot exceed `requests`. The maximum time cannot exceed the sum, and an empty window has zero timings.
- Collectors finalize a window before sending it. Identical machine, service and category windows retry idempotently; changed contents return 409.
- Traffic history has its own bounds of 100,000 rows and thirty days, enough for more than seven days of six categories at minute resolution.
- Store averages as sum over count, never as an average of earlier averages.
- `requestTimeSumMs` and `requestTimeMaxMs` measure how long the service took to answer: Nginx `$upstream_header_time`, summed over retried upstreams, or `$request_time` for requests Nginx answered itself. A WebSocket or event stream counts its handshake, not the lifetime of the connection.
- `requestBytes` is Nginx `request_length`, including protocol and header overhead. `responseBytes` is `bytes_sent`, not only response bodies.

### Traffic queries

`GET /api/v1/security/traffic/series` groups observations into buckets of 60, 300, 900 or 3600 seconds; its filters are machine, service (`__unassigned__` selects no service), category and time. `GET /api/v1/security/traffic/services` sums them per service over a range of at most seven days.

- A series needs complete contained observations, covers at most seven days and at most 1000 UTC buckets.
- Counters belong to the bucket where their observation starts. Latency averages use sum over request count; maxima use the source maxima.
- Observed requests per second use the union of the actual observation intervals, exposed as `observedSeconds`. Observations that cross a bucket boundary are not split proportionally.
- Missing buckets are absent; measured zero windows stay distinct from them.
- HTTP bytes are not NIC bandwidth. No percentiles or source-IP rankings are inferred.

## Collectors on remote machines

A [remote machine](machines.md#remote-machines) joined with `--security` runs the same security component. Its collector sends to the agent's relay with the relay token, and the agent forwards each item to `POST /api/v1/agent/security/events` or `/api/v1/agent/security/traffic` with the machine's credential ([API](api.md#remote-machine-agents)).

- The relay is the Unix socket `/run/lcm-agent/relay.sock`. systemd creates it from boot (`lcm-agent.socket`) in a root-owned directory, owned by root and the collector's group with mode 0660, and hands it to the agent. No other account can connect to it or create it first.
- Before it sends the token, the collector checks that root owns the socket and that root created the listening socket (the kernel's peer credentials). A socket of any other account gets nothing, and the item stays in the queue.
- When the relay cannot start (no socket from systemd, no token), the agent keeps observing and reporting. `lcm agent status` on the machine shows `"relay": "unavailable"` with the reason, and the collector keeps its items until the relay is back.

- The machine always comes from the credential. A body that names another machine is refused with 403 and audited.
- A credential may send a burst of 120 items, then two per second. Beyond that the route answers 429 with `Retry-After`; the relay passes it on as 503, so the collector keeps the item in its durable queue and retries with its own backoff.
- Intake is audited sparingly: a retried item that was already stored is not audited, and the other entries of one machine are written at most once per ten minutes for each action and outcome, with the number of entries they stand for in `suppressed`. The stored envelopes and traffic rows are the record of the individual items.
- The relay passes LCM's permanent refusals (400, 409, 413, 422) back, so the collector drops those items. Every other failure becomes 503 and the collector keeps the item in its durable queue.
- Intake needs `LCM_SECURITY_ENABLED=true` on LCM. While it is off the agent routes answer 503 and the collectors keep their queues.
- Traffic observations need an nginx site on that machine that includes the component's hooks.
- Incidents from native machine observations are created for the local machine only.
- The component's helper is installed without a sudo rule, so [operator controls](#operator-controls) do not reach remote machines.

## Delivery and limits

Delivery is a durable outbox in SQLite.

- At most 1,000 incidents are pending. A due batch sends at most 20 messages per minute.
- A failed attempt retries after 1, 2, 4, 8, 16, 32 and then 64 minutes. Pending delivery expires after seven days.
- Every send uses the persisted incident id (and the revision) as its key across retries and restarts. A send that succeeded before a crash is repeated on retry, and the key lets the receiver drop or merge it ([Notification channels](#notification-channels)).
- A notification is sent to all channels again when any one failed; the retry schedule is the same for every channel.
- Queue overflow and expiry are counted and recorded on incidents. They are never treated as successful notifications.
- Collectors need their own bounded retry queue for LCM outages and should expose rejected intake.

### Storage bounds

- The event store keeps at most 10,000 envelopes and thirty days of history. Incidents and condition keys are capped at 2,000.
- Finished incidents without pending delivery make room first. When capacity is fully active, new conditions are refused with 503 instead of silently deleting an ongoing episode.
- A remote machine holds at most a fifth of each store (conditions and incidents, event envelopes, traffic rows, queued notifications), and all remote machines together at most three quarters of it; the last quarter is reserved for the local machine, which is bounded by the whole store. A remote machine at its share gets 503 for new conditions, and its newer events and traffic rows replace its own oldest ones, never another machine's.
- Resolved history expires after thirty days.
- Finished notification test episodes (even while security is disabled) and finished host operations are pruned by `LCM_OPERATION_RETENTION` ([Configuration](operations.md#configuration)).

### Inspection endpoints

All require an administrator ([API](api.md#reference) and `internal/api/openapi.yaml` define the schemas).

| Endpoint | Returns |
|---|---|
| `GET /api/v1/security/status` | Delivery configuration, pending and failed counts, cumulative overflow and expiry, the latest processing error and the last poll time. |
| `GET /api/v1/security/incidents?limit=50&cursor=...` | Stable newest-first pages with source identity, severity, firing or recovered state and delivery failure details. |
| `GET /api/v1/security/traffic/series`, `GET /api/v1/security/traffic/services` | Typed category counters and latency per bucket or per service. |

Operational state changes are audited without secret values or raw summaries.

## Operator controls

Every security read or management route requires an administrator session or token. Ingest tokens can only submit. Browser mutations use the existing same-origin protection.

### Incident handling

Handling is stored apart from detection: acknowledgement, notes and silence keep the actor, reason, version and a bounded history (100 entries per incident). Detection and filtering never change because of handling.

- `PUT /api/v1/security/incidents/{id}/handling` takes the displayed strong `If-Match` version (`"0"` initially). A stale version returns 409.
- Actions are `acknowledge`, `note`, `silence` and `unsilence`, each with a reason of 1 to 500 printable characters.
- A silence lasts at most 24 hours. It keeps intake and history and defers the latest pending notification until it expires.
- Acknowledgement never asserts recovery.

### Notification settings

`PUT /api/v1/security/settings` stores the preferences with the same `If-Match` rule and a reason. The last 100 effective versions are kept with their reasons.

| Setting | Values |
|---|---|
| Enablement | On or off. |
| Preset | `important` (default) or `all`. |
| Grace period | 60 to 86400 seconds, for sustained conditions. Default 900. |
| Cooldown | 60 to 86400 seconds. Applies to `all`. |
| Minimum severity | `info`, `warning` or `critical`. Applies to `all`. |

- An update that omits the preset or grace period keeps the stored values.
- Immutable root enablement and channel configuration take precedence over persisted preferences.
- Disabling delivery cancels the queue; enabling it does not replay the cancelled history.
- A change that makes LCM notify less is announced to the channels once, directly and outside the queue: turning notifications off, moving from `all` to `important`, or within one preset a higher minimum severity, a longer cooldown or a longer grace period, or a longer quiet time between bursts of audited changes. The message is an event with source `lcm` and fingerprint `notification-settings` that names the operator and the reason; it is not stored as an incident. Whoever receives the alerts therefore learns that they were silenced. The audit entry `security.settings.notice` records whether every channel accepted it; a failed send is not retried and does not undo the change.
- Recovery updates stay eligible for incidents that were already delivered, even below the minimum firing severity.
- Collector-supplied fingerprints cannot bypass severity filtering.
- Destinations and credentials can be neither edited nor read through the console.

### Notification test

`POST /api/v1/security/test-notification` creates one labelled, server-trusted test episode per stable request id. It queues the recovery only after the firing delivery succeeds, so accept a test only once both revisions have reached every configured channel (on Konata, on the same message). `GET /api/v1/security/tests/{id}` queries an earlier request.

- Tests are limited to one per five minutes and cannot crowd a full queue.
- Terminal failures release the active capacity.

### Host changes

Host changes go through `internal/securityhost` to a fixed, no-argument, root-owned JSON helper. Each needs a digest-bound preview, a reason, explicit confirmation and a stable operation id.

| Action | Effect |
|---|---|
| `aide.check` | Starts an AIDE comparison. |
| `aide.schedule` | Changes the daily check time. |
| `nginx.configure` | Changes the observe-mode thresholds of the approved route categories. |
| `audit.profile`, `aide.profile` | Selects locally approved optional profiles. |
| `baseline.request` | Records a request for a baseline update. It does not accept anything. |

1. `POST /api/v1/security/host/preview` returns the changes and a preview hash that expires.
2. `POST /api/v1/security/host/apply` confirms them. If the active version changed or the preview expired, preview again.
3. After a lost response, query the original operation with `GET /api/v1/security/host/operations/{id}`. An indeterminate result is never replayed blindly.

- Without `LCM_SECURITY_MACHINE_ID`, `GET /api/v1/security/host` answers 200 with `configured: false` and every capability disabled.
- A missing or incompatible helper stays read-only with unknown measurements.
- Required audit coverage cannot be disabled. Optional profiles need local root approval, and the helper has no operation that enables them.
- Baseline requests and AIDE profile choices need local sudo review. The web application cannot replace or accept an integrity baseline; only the host's own check does, for differences it can [explain](host-components.md#aide-baseline).
- Complete raw reports stay local. The console receives bounded status, configured targets and counts.
- The `actor` in the helper's protected journal is declared by its caller and not verified. Anything that can run the helper's sudo entry point as the `lcm` account, including commands in resource documents, can name any actor. Treat it as a reference only.
- LCM's audit log (`security.host.preview`, `security.host.apply.start`, `security.host.apply`) is the authoritative record of who requested a host change.
- The helper contract (`deploy/security/README.md`) owns the privileged paths, limits, protected receipts and recovery procedures ([Architecture](architecture.md#package-contracts)).

## Limitations

- A channel destination on the same workstation, such as a Konata relay and its database, shares LCM's failure domain. Nothing can be sent while the host or network is down.
- Discord summaries are not complete off-host forensic logs, and editing a message does not guarantee a new phone push.
- Live readiness needs a successful poll timestamp, not only a healthy machine API response.
