English | [繁體中文](zh-TW/api.md)

# API

This page covers the conventions every endpoint shares: error format, pagination, versioned documents, authentication, live events and the endpoints that feed LCM from outside. The endpoint list and every schema are in the OpenAPI document; the CLI built on this API is in [cli.md](cli.md).

## Reference

The API is described by the hand-written OpenAPI 3.1 document [`internal/api/openapi.yaml`](../internal/api/openapi.yaml). A running server serves it at `GET /api/v1/openapi.yaml`, without authentication.

- A test fails when the document and the registered routes disagree, in either direction.
- Integration tests check every response against its schema.
- The console's TypeScript types are generated from the document. After changing it, run `npm run gen:api` in `web/` and commit the regenerated `web/src/api/schema.d.ts`.

All paths below are relative to the base path `/api/v1`.

## Conventions

- JSON field names are camelCase; times are RFC 3339 in UTC.
- Every response carries an `X-Request-Id` header. A caller may send its own (letters, digits, `-`, `_`, `.`, up to 64 characters); otherwise one is generated. It appears in the access log.
- A route that the resource's type does not offer (observing a service, deploying a machine) answers 409 `unsupported`.
- A method a path does not support answers 405 with an `Allow` header; an unknown path answers 404.

| Body | Limit |
|---|---|
| JSON request body | 1 MiB |
| One Resource, Policy or Module document | 4 MiB |
| `POST /apply` | 16 MiB |
| Alert, heartbeat and other ingest bodies | 1 MiB |
| Generic webhook bodies (`/hooks/{name}`) | 128 KiB |

A body over its limit answers 413.

### Errors

Every error uses one envelope:

```json
{"error": {"code": "version_conflict", "message": "...", "details": {}}}
```

| Status | Meaning |
|---|---|
| 400 | Malformed request, unknown field or bad parameter. |
| 401 | Not authenticated. |
| 403 | Not allowed, including a token scope that does not permit the endpoint and a cross-origin browser request. |
| 404 | Unknown resource or path. |
| 409 | Conflict: version mismatch (`version_conflict`), lock held (`lock_held`), invalid state (`invalid_state`), unacknowledged impact (`impact_unacknowledged`), unsupported route (`unsupported`). |
| 413 | Body too large. |
| 422 | Validation failed. `details.issues` lists `{path, message}` entries. |
| 429 | Rate limited, with `Retry-After`. |
| 500 | Internal error. |
| 503 | Shutting down, starting up or a dependency unavailable. |

The `code` is stable; the `message` is for people.

### Pagination

Lists take `limit` (default 50, maximum 500) and an opaque `cursor`, and answer `{items, nextCursor}`. `nextCursor` is `null` on the last page. Short enumerations (`/resource-types`, `/node-types`) answer `{items}` only. `GET /audit` pages with `before` and `nextBefore` instead ([Audit and alerts](#audit-and-alerts)).

### Documents and versions

Resource, Policy and Module documents (`lcm/v2`) are sent as YAML (`application/yaml`) or JSON and returned as JSON. Their format is described in [resources.md](resources.md#document) and [policies.md](policies.md). Policies and modules answer `{document, version, updatedAt, updatedBy}` plus their own fields; resources answer a resource detail. The `ETag` response header carries the version.

- `PUT` needs `If-Match: <version>`, quoted or not. A stale version answers 409 `version_conflict` with `details.currentVersion`.
- Policies and modules are created by `PUT` without `If-Match` (or with `*`). Resources are created by `POST /resources`.
- Policies and modules keep earlier versions: `GET /policies/{p}/versions` and `GET /modules/{m}/versions` list them, `/versions/{v}` reads one.
- `GET /resource-types` describes the types, their adapters and actions; the console builds its forms from it.
- `POST /validate` checks a document without storing it. `POST /apply` and `GET /export` are the policy-as-code endpoints behind `lcm apply` and `lcm export` ([policies.md](policies.md#policy-as-code)).

## Authentication

Browsers authenticate with the session cookie `lcm_session`, set by `POST /auth/login`. Scripts send `Authorization: Bearer <token>`. `GET /auth/me` returns the caller.

- A session or an `admin` token may use the whole API except token management and the account endpoints below.
- An `ingest` token may call only the alert, heartbeat, webhook and security-event endpoints ([Inbound endpoints](#inbound-endpoints)) and `GET /auth/me`. Any other endpoint answers 403 with the token's scope in `details`.
- Creating, listing and revoking tokens (`/tokens`) needs a session, so a leaked token cannot mint more tokens. So do the account endpoints ([Account](#account)) and secrets ([Secrets](#secrets)), for the same reason.
- Browser writes from another origin are refused with 403 `cross_origin`. Clients that send a bearer token and no `Origin` header are not affected.
- Failed logins are rate limited per client address: 429 with `Retry-After`. Behind a reverse proxy, set `LCM_TRUSTED_PROXIES` so the client address is read from `X-Forwarded-For` ([install.md](install.md#remote-access)).
- `GET /health` and `GET /openapi.yaml` are public.
- Remote machine agents use their own credentials on their own routes ([Remote machine agents](#remote-machine-agents)).

Who may do what, and how tokens and secrets are protected, is in [architecture.md](architecture.md#security-model).

## Resources and operations

Resources of every type live under `/resources`. `{resource}` in a path is the resource name, or `@<id>` for any incarnation by its immutable ID; archived resources are read only.

| Path | Contents |
|---|---|
| `/resources`, `/resources/{resource}` | List, create, read and replace documents (a list row carries `firingAlerts`, the external alerts firing for the resource); `/versions` lists and reads earlier versions and `/restore` restores one. |
| `/resource-archives` | Archived incarnations. |
| `/resources/{resource}/phase` | Retire, resume or unmanage ([resources.md](resources.md#identity-and-phases)). |
| `/resources/{resource}/impact` | Dependents and control dependents of an action ([resources.md](resources.md#relations-and-impact)). |
| `/resources/{resource}/checks/{check}/series`, `/summary`, `/timeline`, `/deployments`, `/backups` | Result series of a health check, usage summary, timeline, deployments and backup sets of a service. The current checks are part of the resource itself. |
| `/resources/{resource}/output` | `GET` the last `lines` (1-500, default 200) of a local service's own output, optionally of one `instance`: `{source, lines, truncated}`. Admin tokens only, never cached, audited as `service.output`; refused for services without output and when the host does not grant the read ([services.md](services.md#service-output)). |
| `/timeline` | The timeline across resources. Both timelines take `kinds` and `excludeKinds` (repeated or comma separated), `from` and `to`. |
| `/connections` | Host connections, read only; they never return an address or user name ([resources.md](resources.md#connections)). |
| `/overview` | One response with what the console home shows: counts per type and health, resources needing attention (most urgent first), a day of hourly availability and the newest timeline entry per resource, active runs, deployments since `since` (default 24 hours) and firing alerts. |
| `/attention` | One list of what needs an operator across components ([console.md](console.md#home)). Its kinds are `security`, `run` (a deployed policy whose latest run failed, which includes a failed backup of LCM itself), `alert` and `backupStale` (backups are on but none succeeded for more than 48 hours, which a paused or deleted backup policy causes). |
| `/self-backups` | LCM's own backups, newest first, including failed ones: `enabled` (false when `LCM_SELF_BACKUP_KEEP` is 0), `dir` (the directory that holds them: `LCM_SELF_BACKUP_DIR`, else `<data dir>/backups`), `dataDir`, `policies` (the deployed policies that contain the `lcm.backup` node, each with `paused`; empty means nothing takes backups) and `items`, backup records; a failed one says why in `error`. Restoring is the command `lcm admin restore` ([operations.md](operations.md#restore)), not an API operation. |
| `/host/components` | Host component files compared with the running binary, and for `deploy` the units of `components.journal` (`journal`); read only ([operations.md](operations.md#component-status)). |
| `/onboarding/plan` | `POST` a draft to get the document, its validation, the state of each management item and the root command that grants the rest; stores nothing ([resources.md](resources.md#adding-a-resource)). |
| `/resources/{resource}/grants` | Management items of a resource and what the host grants; read only ([resources.md](resources.md#host-grants)). |

### Operations

Machine and router work is stored as durable operation records under `/resources/{resource}/operations`; `POST` submits one, and `/operations/{id}` and `/operations/{id}/resolve` read and close one. Observation (`/observe`), `/history`, `/events`, `/capabilities`, `/maintenance` (with `/preview` and `/exit`) and `/identity/rebind` belong to the same group.

Acceptance does not prove completion: the response shows what is known, and the record keeps the evidence. Power requests carry an idempotency key. The rules are in [machines.md](machines.md#maintenance-and-power-requests) and [routers.md](routers.md#reboot).

## Account

These endpoints need a session; a token of any scope gets 403, and a token's attempt to change the password or end a session is audited as denied. The password and the sessions belong to the one administrator account.

| Endpoint | Contents |
|---|---|
| `POST /auth/password` | Body `{currentPassword, newPassword}` (the new one at least 8 bytes, the rule of `lcm admin set-password`). Answers 204 and a new `lcm_session` cookie for the calling session, with the same expiry; every other session of the account ends. A wrong current password is 422 `validation_failed` with `details.field` `currentPassword`, audited as denied and counted per client address and per account: 10 in 10 minutes, then 429 with `Retry-After`. The passwords are never audited. |
| `GET /auth/sessions` | The account's unexpired sessions, newest first: `id`, `createdAt`, `expiresAt` and `current`. Nothing else is stored about a session. |
| `DELETE /auth/sessions/{id}` | Ends another session (204). The calling session is 409 `conflict`; log out instead. |
| `POST /auth/revoke-other-sessions` | Ends every other session and answers `{revoked}`. |

## Actions

Service actions run in the background. `POST /resources/{resource}/actions/{action}` answers 202 with an `actionId`; `GET /actions/{id}` reports its progress and outcome, which also appears on the timeline and in the event stream.

- `?dryRun=true` returns the plan and impact instead of starting anything.
- A disruptive action on a resource that others depend on needs `"acknowledgeImpact": true` in the body; otherwise 409 `impact_unacknowledged` with the impact in `details`.
- Group actions use `POST /resource-groups/actions` (plan with `dryRun`, start otherwise) and `GET /resource-groups/actions/{id}` ([resources.md](resources.md#group-actions)).
- Policy runs start with `POST /policies/{p}/runs` and are read under `/runs`.

## Events

`GET /events` streams server-sent events: signals, run and node progress, timeline entries, action progress, resource changes and machine and router observations. Each event is one JSON envelope `{id, type, time, resource, resourceId, policy, run, data}`.

| Type | Carries |
|---|---|
| `signal` | Signals on the in-process bus: checks, health, lifecycle, alerts. |
| `run`, `node` | Policy run and node progress. |
| `timeline` | Timeline entries. |
| `action` | Action progress. |
| `resource` | A document or phase change. |
| `observation` | Stored machine and router events. |
| `catalog` | A policy was deployed or undeployed. |

Filter with the query parameters `resource`, `resourceId`, `policy`, `run` and `types` (comma-separated or repeated); an unknown type answers 400.

- The stream is best effort. A client that falls 256 events behind receives an `overflow` event and is disconnected. After any disconnect or overflow, reload current state and history from the API.
- A comment line `: heartbeat` is sent every 15 seconds. Each heartbeat re-checks the credential: the stream ends when the token was revoked, the user logged out or the session expired, and a session stream also ends at the session's expiry.
- The console uses the REST API and this one stream.

## Audit and alerts

`GET /audit` lists audit entries newest first, 100 per page by default (`limit`, at most 1000). The answer carries `nextBefore`; send it as `before` to get the next page. It is `null` on the last page. Filters:

| Parameter | Matches |
|---|---|
| `from`, `to` | Time range (`from` must be before `to`). |
| `actor` | The actor name. |
| `actorKind` | Only actors of these kinds (`user`, `ai`, `token`, `system`), repeated or comma separated. A policy run acts as `system`. |
| `action` | The exact action, or a dotted prefix such as `service`. |
| `target` | The exact target, such as a resource name. |
| `routine` | `false` leaves out the security component's routine entries (`security.ingest`, `security.observe`, `security.traffic`, `security.prune`); default `true`. |
| `excludeAction` | Leaves out entries of these exact actions, repeated or comma separated; `action:outcome` (such as `auth.login:ok`) leaves out only that outcome. |

`GET /alerts` lists external alerts with `state=firing` (the default), `resolved` or `all`.

## Secrets

Secrets are write-only: no endpoint returns a value. All three routes need a console session; an API token of any scope is refused with 403.

| Path | Contents |
|---|---|
| `GET /secrets` | Names with `state` (`set`, `missing`, `unusable`), `source` (`file`, `environment`, `none`), `modified`, `usedBy` (policies, modules, connections and resources that name the secret) and `protected` with the settings in `protectedBy`. A name that documents mention but nothing provides is listed as `missing`. |
| `PUT /secrets/{name}` | Body `{value, password}`: creates (201) or replaces (200) the secret. `password` is the signed-in account's password. |
| `DELETE /secrets/{name}` | Body `{password, force, reason}`. While something still names the secret the answer is 409 `secret_in_use` with `usedBy` in `details`, unless `force` is true. |

A wrong password answers 403 `reauthentication_failed`; failures count per account like failed logins, and too many answer 429. A protected secret answers 403 `secret_protected`, and one that only the server environment provides 409 `secret_environment`. Rules, limits and audit entries are in [operations.md](operations.md#managing-secrets).
## System notifications

`GET /system-notifications` returns the channel kinds, `configured`, the queue of the messages policies send with the notify node's `system` target (`lastSentAt`, `pending`, `expired`, `dropped`, `lastError`) and the state of the outbound `heartbeat`. It never carries a destination or credential and needs an `admin` token. LCM has no notifications of its own to switch, so the route is read-only; how the queue works is in [operations.md](operations.md#system-notifications).

## Inbound endpoints

These endpoints feed LCM from outside. `ingest` tokens may call them; bodies are capped as in [Conventions](#conventions).

| Endpoint | Purpose |
|---|---|
| `POST /hooks/alerts/{source}` | Alerts. `{source}` is `alertmanager` or `generic`. Answers 202 with the number of signals; a malformed payload answers 400. The alert labels that name the affected resource are set by `LCM_ALERT_RESOURCE_LABELS` ([operations.md](operations.md#configuration)). |
| `POST` or `GET /heartbeats/{resource}/{check}` | Heartbeat of a heartbeat check ([services.md](services.md#health-checks)). Answers 409 when the check is of another kind. |
| `POST /hooks/{name}` | Generic webhook for the `trigger.webhook` nodes listening on `{name}`. A token may start any listener; without a token only listeners that verify an HMAC signature (`hmacSecret`) start. Answers 202 with the run IDs. |
| `POST /hooks/github` | GitHub push events for `trigger.git`. With `LCM_GITHUB_WEBHOOK_SECRET` set, a valid `X-Hub-Signature-256` replaces the token; without it the endpoint needs a token. |
| `POST /hooks/security`, `POST /hooks/security/traffic` | Collector submissions of the security component ([security.md](security.md#collector-contract)). |

Webhooks answer 503 with `Retry-After: 10` until startup recovery has finished, so they never start runs or watchers ahead of it.

## Remote machine agents

[Remote machines](machines.md#remote-machines) are enrolled by an administrator and then report through their agent.

| Endpoint | Purpose |
|---|---|
| `POST /resources/{resource}/enrollments` | Create a one-time join code for a managed machine with `adapter: agent`. Optional body `{"serverUrl": "https://...", "security": true}`. Answers 201 with `code` (returned only here), `enrollment` (`expiresAt`, one hour later), `serverUrl`, `binary` (`platform`, `sha256`, `size`) and `command`, the root command for the machine. 409 while the machine has an active credential. Audited. |
| `GET /resources/{resource}/agent` | `state` (`notEnrolled`, `pending`, `active`, `revoked`), the newest `credential` (`createdAt`, `lastSeenAt`, `revokedAt`, `revokeReason`, and `agent`: `version`, `commit`, `platform`, `grants`, `dropped`), the open `enrollment`, LCM's own build as `server` (`version`, `commit`) and `versionMatches`: whether the agent runs that build (the commits when both are known, else the versions), `null` without a credential. |
| `POST /resources/{resource}/agent/revoke` | Body `{"reason": "..."}`, at most 200 characters. Revokes the credential and cancels an open code; answers `credentialId` and `cancelled`. Audited. |

The agent routes below accept only a machine credential (`Authorization: Bearer lcm_agent_...`). Sessions and API tokens are refused there, and a machine credential is refused everywhere else.

| Endpoint | Purpose |
|---|---|
| `POST /agent/join` | No credential. Body `{"code": "...", "agent": {...}}`. Trades the code for the machine's credential: 201 with `credential`, `machineId`, `machine`, `documentVersion` and `config`. An unknown, used or expired code answers 401; failures are rate limited per client address like logins. |
| `POST /agent/report` | One observation report of the credential's machine. Answers the current `documentVersion` and `config`. 409 `version_conflict` means the document changed: `details` carries the new configuration. 409 `conflict` refuses a report that is not newer than the stored one, or closer to it than half the machine's interval (at least 5 seconds); the agent drops it. 429 `rate_limited` (with `Retry-After`) refuses reports that arrive faster than that rate beyond a burst of 120, and a boot ID that changes twice within a minute; the agent keeps the report and retries. 422 refuses coverage of unselected items and a snapshot over 16 KiB ([Remote health and identity](machines.md#remote-health-and-identity)). |
| `POST /agent/security/events`, `POST /agent/security/traffic` | The [collector contract](security.md#collector-contract), for the credential's machine only ([Collectors on remote machines](security.md#collectors-on-remote-machines)). A credential may send a burst of 120 items, then two per second; beyond that answers 429 `rate_limited` with `Retry-After`. |
| `GET /agent/binary/{platform}` | No credential. The running server's executable for its own platform (`linux-amd64`); other platforms answer 404. Served only to clients in `LCM_AGENT_NETWORKS` (403 otherwise, [operations.md](operations.md#components)); on the [agent channel](operations.md#agent-channel) that filter applies only when set explicitly; the join command checks the SHA-256. |
