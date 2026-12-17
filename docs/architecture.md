English | [繁體中文](zh-TW/architecture.md)

# Architecture

LCM is one Go process (`lcm serve`) with one SQLite database. The HTTP API, the web console, the policy engine, the resource registry, the service catalog, the health monitor, the machine and router managers, the security module and the trigger watchers all run inside it.

This page is for maintainers: how the components fit together, the rules of the store and the engine, the security model, and the decisions that are costly to reverse. Resource behavior is in [resources.md](resources.md), [services.md](services.md), [machines.md](machines.md) and [routers.md](routers.md); running LCM is in [operations.md](operations.md).

## Components and data flow

```mermaid
flowchart LR
    UI[Web console / CLI / scripts] -->|REST, SSE| API[internal/api]
    Ext[Alertmanager, GitHub, heartbeats] -->|webhooks| API
    Col[security collector] -->|ingest| API
    Agt[agent on a remote machine] -->|reports, relayed collector input| API
    API --> Res[resource store]
    API --> Cat[catalog + Manager]
    API --> Eng[engine]
    API --> CS[docapply]
    API --> Mach[machine manager]
    API --> Rtr[router manager]
    API --> Sec[security]
    CS --> Res
    CS --> Eng
    Res -->|type hooks| Cat & Mach & Rtr
    Res -.->|change subscriptions| Hub & Mach & Rtr & Mon
    Mach & Rtr -->|native health| Mon
    Mon[monitor] -->|check, health, alert signals| Bus((signal bus))
    Cat -->|lifecycle signals| Bus
    Bus --> Trg[trigger manager]
    Git2[(git remotes)] -->|poll| Trg
    Trg -->|start runs| Eng
    Eng -->|lifecycle.* nodes| Cat
    Eng -->|notify, http, ci.status| Out[Discord, ntfy, webhooks, GitHub]
    Cat -->|execx| Host[systemd, docker, shell commands]
    Cat -->|fixed requests| DH[deploy helper, root]
    Sec -->|typed requests| SH[security host helper, root]
    Sec -->|durable outbox| Chan[Konata relay, webhook]
    Mon -->|probes| Svc[checks]
    Mach -->|native snapshots, bounded journal reads| OS[local Linux]
    Mach -->|explicit admin power handoff| Helper[restricted root helper + receipts]
    Conn[connections file] --> Rtr
    Rtr -->|allowlisted HTTP API| Router[Xiaomi router]
    Res & Mach & Rtr -->|resource changes, observations| Hub
    Bus --> Hub[event hub] -->|SSE| UI
    Res & Cat & Eng & Mon & CS & Mach & Rtr & Sec --> DB[(SQLite)]
```

A typical loop: a health check fails, `monitor` publishes a `health.changed` signal, `trigger.signal` starts a run of a deployed policy, its `lifecycle.restart` node asks the `Manager` for the action, the manager takes the resource lock, moves the lifecycle state, runs the runtime command through `execx` and writes the timeline and audit entries. Every step is visible in the event stream.

### Components

Package names below are directories of `internal/`. All code lives there except `cmd/`, `examples/examples.go` and `deploy/deploy.go`; there is no public Go API.

**Process and storage**

| Component | Responsibility |
|---|---|
| `app` | Builds all components in dependency order, registers the resource types, loads connections, recovers machine and router operations and gates, runs observation, triggers, monitor sync, retention and reconciliation, and shuts down in reverse. The only place that connects components. |
| `config` | Environment and flag configuration, validation, slog setup. |
| `store` | SQLite with one writer connection and a reader pool. Numbered migrations in `migrations/` are applied at startup, and a newer schema is rejected. `storetest` opens a temp-dir database for tests. |
| `selfbackup` | Backups of LCM's own database and secret files, written by the server itself without privileges, into the data directory or a directory the operator names, when the `lcm.backup` node runs; also their offline restore ([operations.md](operations.md#backup-and-restore)). |
| `retention` | Cross-component retention as bounded SQL batches: document versions and their references, finished operations, routine agent audit entries, failed-login audit entries. |
| `clock` | Injectable clock (`Real`, `Fake`) and clock-driven context timeouts; code with expiry or time windows takes it so tests never sleep. |
| `buildinfo` | Version metadata. |

**Identity, secrets and audit**

| Component | Responsibility |
|---|---|
| `auth` | Password hashing, sessions, API tokens, and the `Actor` with its context helpers. |
| `audit` | Audit log writer and reader. |
| `secret` | Secret resolution from files and environment; values never logged. |
| `message` | `Message` (code, parameters, English text) for server text that clients translate. |
| `enroll` | Remote machines: one-time join codes, per-machine agent credentials (stored hashed, revocable), the join command and the rules for LCM's address in it. |

**Resources and types**

| Component | Responsibility |
|---|---|
| `model` | `lcm/v2` Resource, Policy and Module documents: strict decoding, normalization, structural validation, the resource type registry. |
| `resource` | Resource registry for every type: immutable IDs, versioned documents, phases, archives, relations, impact and guard, and the type facade (`Type`, `TypeHooks`) the type packages implement. Also observation retention with per-resource ceilings. |
| `resource/operation` | Durable operation mechanics shared by machines and routers: creation under an idempotency key, compare-and-swap saves that write the change event and audit entry in the same transaction and skip unchanged rows, closing abandoned operations and resolve checks. Each type keeps its own submission and evidence. |
| `catalog` | The service type: lifecycle state machine, deployments, timeline, group actions. The `Manager` performs actions under a durable lock and reconciles states with the runtimes ([services.md](services.md#lifecycle-states-and-actions)). |
| `runtime` | Adapters that control processes (systemd, docker, compose, command, external, managed over the deploy helper) and `CapabilitiesOf`, the actions a configuration supports. |
| `machine` | The machine type: identity, snapshots and minute points, health transitions, journal checkpoints, maintenance and durable power operations, and the reports of remote machines. `observe` has bounded read-only probes; `local` the observer of the machine it runs on, shared by the server and the agent; `power` the restricted privileged protocol and independent receipt store. |
| `router` | The router type: per-router observation loops, native health and durable reboot operations. `xiaomi` is the allowlisted client of the router's web API; `xiaomitest` its simulator ([routers.md](routers.md)). |
| `onboard` | Plans how a resource is added: turns a short draft into the Resource document, names the management items it asks for, compares them with what the host grants and renders the one root command that closes the difference. It reads and renders only ([resources.md](resources.md#adding-a-resource)). |
| `connection` | Loads and validates the host connections file; documents name connections but cannot widen them. |
| `maintenance` | The local write gate held across resource, service and document writes, persisted across machine maintenance and shared by all components. |
| `lock` | Durable named locks with expiry. |

**Automation**

| Component | Responsibility |
|---|---|
| `engine` | Compiles policies into plans and runs them; checkpoints every node so runs survive restarts. `enginetest` is the test harness. |
| `expr` | Expression and `{{ }}` template compiler over expr-lang, with static reference extraction. |
| `node` | Node SDK: `Spec[P]` (including `ResourceProp`, the prop naming the resource a node acts on), the registry, props schema reflection and validation, `RunContext`. |
| `nodes/core`, `flow`, `guard`, `lcm`, `lifecycle`, `network`, `notify`, `stateful` | Node types: built-in flow, data and module nodes; waiting and polling; time windows; `lcm.backup` over the self backup; `lifecycle.*` over the catalog manager; HTTP and CI requests; notifications; state and lock nodes. `nodes/internal` holds their shared HTTP and polling helpers. |
| `trigger` | `trigger.*` nodes and the manager running signal, git, cron and webhook watchers. |
| `state` | Per-policy key-value state and the `state` expression variable. |
| `modules` | Versioned module store, also the engine's module resolver. |
| `templates` | Built-in policy templates: descriptors and the renderer over `examples/templates/*.yaml`. |
| `docapply` | Applies Resource, Policy and Module documents from files and exports them (`lcm apply`, `lcm export`). |

**Observation and events**

| Component | Responsibility |
|---|---|
| `monitor` | Health checks, history, rollups, health aggregation combining checks with native machine and router health, and alert ingestion. `alert` parses Alertmanager and generic payloads. |
| `signal` | In-process signal bus (check, health, lifecycle, alert, `resource.config.*`); signals carry `resource` and `resourceType`; lossy by design. |
| `events` | Event hub behind SSE: bounded, filtered subscriptions fed by the bus, engine and catalog hooks, resource changes and machine and router observations. |
| `execx` | Command execution with bounded lifetime and a minimal environment, with a `Fake` for tests; also the only way git runs. |

**Host, privileges and security**

| Component | Responsibility |
|---|---|
| `hostsetup` | `lcm host`: host configuration (`/etc/lcm/host.json`), validation before any change, converging steps over an `FS` and `Runner` with in-memory fakes in tests, optional components, and installed-versus-embedded status. |
| `deployhelper` | The restricted root deploy helper (`lcm deploy-helper`: build, install, activate, unit control, ledger), its sudo client and a fake. The protocol is in `protocol.go`. |
| `ingress` | Route presentation options and the deterministic renderer of LCM's nginx site; standard library only, shared by the model, host setup and the deploy helper. |
| `upgrademarker` | Format of `<data dir>/host-upgrade.json`, the dependency-free file `lcm host upgrade` leaves and the server consumes at start to record the upgrade as a deployment. |
| `security` | Bounded security incidents and traffic, operator handling, notification settings, the durable notification outbox and its channels (`security/channels`). |
| `securityhost` | Typed preview, apply and query client and durable intent for the security component's restricted helper. |
| `agent` | The agent of a remote machine (`lcm agent run`): observes with `machine/local`, buffers and pushes reports with backoff, and relays the security collector, from a Unix socket systemd creates for root and the collector only, with the machine's credential. `hostsetup` installs it (`lcm host join`). |

**Interfaces and delivery**

| Component | Responsibility |
|---|---|
| `api` | HTTP handlers (one file per resource), middleware chain, error envelope and `openapi.yaml`. Handlers parse, call a component and map errors ([api.md](api.md)). |
| `client` | HTTP client of the API behind the `lcm` client commands; sends the token to the configured server only. |
| `webui` | Embeds `dist/` (the built console) and serves it with SPA fallback, caching and CSP. |
| `docscheck` | Tests for the Markdown documentation: links and anchors, translations, language and paragraph length. |

Outside `internal/`: `cmd/lcm` (entry point and subcommands, [cli.md](cli.md)), `web/` (the React console), `deploy/` (host installation files embedded for `lcm host apply`) and `examples/` (example and template documents).

### Retention ownership

Each component prunes the tables it owns (engine runs, catalog timeline and deployments, monitor results, security incidents, the resource store's snapshots, points and events) from the job in `internal/app` that runs every `LCM_PRUNE_INTERVAL`. `internal/retention` owns the rules whose references cross components, as plain SQL.

Every prune deletes in bounded batches, one write transaction per batch, so the single writer connection is never held for long. Anything still in use or unresolved is never deleted. The limits are in [operations.md](operations.md#configuration).

### Console build

The console is a Vite project in `web/`. Its output goes to `internal/webui/dist`, which the binary embeds; `make web` builds it and `make build` does so when Node is installed. Without Node, `make build` and `go build` still work and the console answers with a page that says how to build it: the committed `internal/webui/dist/.gitkeep` keeps the embed valid.

To work on the console, start `bin/lcm serve`, then run `cd web && npm ci && npm run dev` (`http://127.0.0.1:5173`, proxying `/api`; set `LCM_DEV_API` when the server listens elsewhere). `make check` includes the console checks (`make web-check`) when Node is installed. After changing `internal/api/openapi.yaml`, run `npm run gen:api` in `web/` and commit `web/src/api/schema.d.ts`.

## Resource store

Every resource type shares one registry and one write path. Type-specific work runs in the type's hooks inside the store's write transaction, so there is never a second copy of a resource that could overwrite the first. `internal/app` connects the store's other collaborators after construction.

### Change subscriptions

- **Change subscriptions** (`Store.Subscribe`). After a commit, each subscriber receives the change on its own goroutine, in commit order, never coalesced or dropped. A subscriber that falls behind a bounded queue makes writers wait. Subscribers may read the store but not write to it, and `Close` drains the queues.
- **Subscribers.** The event hub (followed by the machine type's staged control events), the router loops and the monitor sync subscribe.
- **Changes that must be visible before the call returns,** such as forgetting monitor state on a phase change, are done by the type's `ChangePhase`, not by a subscriber.

### Observation and single controller

- The monitor combines checks with the native health that machines and routers report.
- Observations, health baselines, journal events and cursors commit together, before best-effort SSE publication as `observation` events keyed by immutable ID.
- A data-directory file lock permits only one `serve` process.
- Startup recovers machine and router operations and maintenance gates before it enables writes and automation.
- The shared gate and the durable maintenance row protect local writes. This is a single-controller design, not a distributed lease or an HA protocol.
- The machine contract in [machines.md](machines.md) owns identity, freshness, retention and completion semantics.

## Engine semantics

The rules (compile checks, dead-path elimination, join modes, retries, suspend and resume, recovery, concurrency modes) are written in [`internal/engine/doc.go`](../internal/engine/doc.go), which is the authority. In short:

- A policy is a graph of nodes started by one trigger node. Props are expressions over `trigger`, `nodes`, `params`, `run`, `state` and `resource`.
- Nodes pick an output port. The edges of other ports are dead, and dead paths resolve without running. A node waits for all live inbound edges (`joinMode: all`) or the first (`any`).
- Waiting (`wait.until`, `flow.wait`, CI polling) parks the node on a timer without holding a worker. Parked runs survive restarts.
- Write nodes record a running row before they act and carry an idempotency key, so a node interrupted by a crash does not act twice. Interrupted runs resume or abort according to `onInterrupt`.
- Concurrency per policy is `queue`, `drop`, `replace` or `parallel`.

The `resource` variable maps each managed and retired resource name to `{ name, type, adapter, phase, state, health, checks.<name>.{status, message, critical, sinceMs, lastResultMs} }`, so a policy can wait for health without probing the resource itself ([policies.md](policies.md#resources-in-policies)).

- Paused checks (of a service instance an operator stopped) are left out.
- Templates compare `lastResultMs` with the end of the deployment, so a stale "healthy" is never mistaken for recovery.

## Security model

LCM restarts services and runs commands, so it is a high-privilege system. The design keeps that power narrow and visible.

### Process and listener

- LCM listens on `127.0.0.1` by default and warns otherwise. It speaks plain HTTP; remote access goes through a TLS proxy ([install.md](install.md#remote-access)).
- Cross-origin browser requests are refused. Console responses carry a restrictive `Content-Security-Policy`: same-origin scripts, with inline styles allowed for CodeMirror and React Flow.
- Do not set `NoNewPrivileges=yes` on LCM's own unit; it would disable `sudo`.

### Execution permissions

LCM runs as an unprivileged user. Anything it executes (service `build`, `install`, `backup` and `jobs` commands, command runtimes, command health checks) runs as that user through `execx`, with a short environment allowlist: `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `TZ`, `TMPDIR`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`, `DOCKER_HOST` and `DOCKER_CONFIG`. LCM's own variables never reach children.

Whoever can write a service Resource document (an admin session or token) can make LCM run commands as that user. Treat write access to those documents like shell access to the LCM user.

That includes every sudo rule the user holds: `self-install`, the systemctl rule and, where installed, the machine power and security host helpers. A document command can call a helper directly, without the maintenance confirmation and audit entry the API path records.

### Managed services

The build, install, run, backup and restore of a `managed` service never run as the `lcm` user. LCM sends fixed requests to the restricted [deploy helper](host-components.md#deploy-helper), which acts as root only on what the service's `host.json` grant allows: ports, runtimes, inputs, groups, units and `backup.tools`. A document only chooses among what is granted.

Builds and data operations run as the service's own accounts in sandboxes. LCM's own database is backed up by the server without privileges ([backup and restore](operations.md#backup-and-restore)).

### Ingress

The nginx site is written only by root: `lcm host apply` or the deploy helper's `ingress.apply` renders it as a whole from `host.json` (domain, prefixes, ports, static directories) and the services' route options, which select fixed templates and never carry nginx syntax.

The site is tested with `nginx -t`, reloaded, probed and put back on any failure. The first application disables one named hand-made site, and only an administrator's `host apply` does that ([host-components.md](host-components.md#ingress)).

### systemd units and sudo

System-scope systemd units are controlled with a configured prefix, `sudo -n` by default (`LCM_SYSTEMCTL_PRIVILEGE`). A sudoers rule limits it to start, stop and restart of the units LCM may touch; status queries need no privilege. User-scope units (`scope: user`) use `systemctl --user` and need nothing. Example `/etc/sudoers.d/lcm`:

```
Cmnd_Alias LCM_UNITS = \
    /usr/bin/systemctl start myapp.service, /usr/bin/systemctl stop myapp.service, /usr/bin/systemctl restart myapp.service, \
    /usr/bin/systemctl start worker.service, /usr/bin/systemctl stop worker.service, /usr/bin/systemctl restart worker.service
lcm ALL=(root) NOPASSWD: LCM_UNITS
```

- The standard installation grants `self-install` with one fixed argument for [self-deploy](install.md#self-deploy). It installs the binary built in LCM's own checkout and restarts and verifies LCM from a separate systemd unit, for equal storage schemas only ([upgrade](operations.md#upgrade)).
- Machine power defaults to disabled and needs a [separately authorized helper](host-components.md#machine-power-helper): a fixed no-argument wrapper running a pinned helper, with its own permanent receipt ledger.
- Only direct administrator requests confirmed with a reason and the machine name can use machine power. No policy node exists for it, and receipts prove handoff, not completion ([machines.md](machines.md#maintenance-and-power-requests)).
- Because sudo rules live on the host, a document cannot widen them. Allowlists, the privilege prefix and the reachable units are host configuration and are never read from a document.

### Connections

Network-reached resources (routers) use connections from the host's `LCM_CONNECTIONS_FILE`, which only the host administrator can change ([resources.md](resources.md#connections)).

- The file and every directory above it must be owned by root and not writable by group or others. It is not a document and not writable through the API.
- A document can only name a connection. The connection decides which resources may use it (`allowResources`) and which writes are allowed (`allowActions`). Both are allowlists, so an empty list allows nothing.
- Connection passwords are secret names resolved at startup, never logged, audited or returned. `GET /connections` returns no address or user name.
- The router client calls a fixed endpoint allowlist that excludes password-returning endpoints ([routers.md](routers.md#endpoints-and-limitations)).
- Router reboots, like machine power, are direct administrator requests only.

### Remote machine agents

[Remote machines](machines.md#remote-machines) push to LCM; LCM never connects to them and the agent accepts no commands.

- The join command carries the SHA-256 of the agent binary, so the download is checked before it runs. LCM serves the binary only to `LCM_AGENT_NETWORKS` (the tailnet) and never through the public ingress site.
- With the [agent channel](operations.md#agent-channel), a second TLS listener serves only the agent routes with a certificate from LCM's own CA, which the join command pins by public-key hash. There the client address is the direct peer, forwarded headers are never trusted, and `LCM_AGENT_NETWORKS` filters only when set explicitly. The CA key lives in the data directory (0600) and is part of the self backups; the machine's credential, not a client certificate, authenticates each report.
- A join code is random (256 bits), stored hashed, valid for one hour and usable once. Trading it yields a credential that is also stored only as a hash. Wrong codes are rate limited per client address.
- Machine credentials work only on the `/agent/*` routes and API tokens and sessions never do, so a machine cannot read or change anything else. The machine of every report and security event comes from the credential, never from the body.
- On the machine the credential is root-only; systemd hands it to the agent, which runs as a dynamic user without capabilities. What the machine grants (`monitor`, `security`) is written by the root join command into a root-owned file; LCM and documents cannot widen it.
- Revoking (or unmanaging the machine) makes LCM refuse the credential at once. A new join clears the machine's identity binding.

### Authentication and token scopes

- The admin account is created from the CLI only (`lcm admin set-password`); passwords are hashed with argon2id. The logged-in user changes the password in the console: it needs the current password, ends every other session and continues this one under a new cookie. Tokens can neither change it nor end sessions, and wrong current passwords are rate limited like failed logins.
- Browsers use a session cookie; scripts use bearer tokens ([api.md](api.md#authentication)).
- A token has a scope. `admin` reaches the whole API except token management. `ingest` reaches only the alert, heartbeat and webhook endpoints, and `GET /auth/me`.
- Creating and revoking tokens needs a session, so a leaked token can never mint more tokens.
- Webhook listeners with an `hmacSecret`, and the GitHub endpoint (with `LCM_GITHUB_WEBHOOK_SECRET`), accept a valid HMAC signature instead of a token.
- Failed logins are rate limited per client address. `X-Forwarded-For` counts only from proxies listed in `LCM_TRUSTED_PROXIES` ([install.md](install.md#remote-access)).

### Secrets and audit

- Secrets are files, one per secret, in `LCM_SECRETS_DIR`: regular files of mode 0600; a looser mode, a symlink or another file type is refused. Environment variables `LCM_SECRET_<NAME>` are the fallback.
- The console and API create, replace and delete secrets but never return a value; secrets that server settings name stay host-only ([operations.md](operations.md#managing-secrets)).
- Documents and policies refer to a secret by name (`urlSecret`, `tokenSecret`, ...). The value is read when a node runs and is kept out of logs, audit details, run traces and API responses.
- Every state-changing action writes an audit entry with the actor: user, token, system or policy run. CLI commands that open the database directly are recorded as `system` and `cli` ([cli.md](cli.md#local-commands)).

## Package contracts

Some interfaces are specified next to their code. These files are the authority for their subsystem:

| Contract | Covers |
|---|---|
| [`internal/engine/doc.go`](../internal/engine/doc.go) | Policy compilation and run semantics. |
| [`internal/deployhelper/protocol.go`](../internal/deployhelper/protocol.go) | The deploy helper protocol: operations, fields, replies, error codes, ledger. |
| [`internal/machine/power/README.md`](../internal/machine/power/README.md) | The restricted power helper: coordinator API, protocol, receipts. |
| [`internal/machine/observe/README.md`](../internal/machine/observe/README.md) | The machine observation contract: probe limits, coverage, journal polling and checkpoints. |
| [`deploy/security/README.md`](../deploy/security/README.md) | The security component's helper: privileged paths, limits, protected receipts and recovery procedures. |

## Key decisions

Choices that are costly to reverse, or that a maintainer would likely undo without knowing the reason.

**No Git-managed configuration.**
- Decision: the console and API are the only way to change definitions at run time. `lcm apply` and `lcm export` move documents to and from files, but LCM never clones, watches or syncs a repository for them and keeps no record of where a document came from.
- Reason: a second writer forced ownership, drift and conflict states into every document view, the console and the action rules, for a feature a single-operator instance did not use.
- Rejected: Git sync as an opt-in, which keeps that surface for no user. Git stays the backup of exported definitions, restored with `lcm apply`.

**The integrity baseline advances only for changes that root-side records explain.**
- Decision: the daily AIDE check accepts a new baseline by itself only when every difference is what LCM's root programs recorded writing or what the package database holds; any other difference needs the operator's local review ([host-components.md](host-components.md#aide-baseline)). The server and the console cannot touch the baseline.
- Reason: every deployment and package update raised the same warning, so the one change nobody could explain read as routine.
- Rejected: accepting the baseline at the end of each deployment, which would also accept whatever else changed since the last review, on the word of the unprivileged account that started the deployment.

**The audit layer and the integrity check share evidence, never verdicts.**
- Decision: auditd incidents and AIDE differences are each explained from the same root-only write records, by path and time for an audited change and by content for an integrity difference ([security.md](security.md#origin-of-audited-changes)). A clean AIDE check never closes an audited change.
- Reason: AIDE compares states once a day, so a file added and removed in between is visible to auditd alone; letting the check close audit incidents would silence the only layer that sees it.
- Rejected: ending audited changes when the next integrity check passes.

**LCM's own state is restored offline only.**
- Decision: `lcm admin restore` replaces the database and secrets on the host with the server stopped; there is no API or console operation for it ([operations.md](operations.md#restore)).
- Reason: a running server cannot replace the database it holds open, and a restore that any session could start would let a stolen session rewind the audit log and the credentials.
- Rejected: restoring through the API with a restart. The console shows the state of the backups and the command to run instead.

**Remote machines pin LCM's own CA.**
- Decision: with `LCM_AGENT_LISTEN`, the agent channel presents certificates from a CA that LCM creates in its data directory, and the join command carries the SHA-256 of that CA's public key (`--ca-cert-hash`, as `kubeadm join` does). Each machine then authenticates with its own bearer credential over that channel ([operations.md](operations.md#agent-channel)).
- Reason: remote machines can join without Tailscale or a certificate from a public authority, and the first connection is still verified, so the code and credential never go to an impostor.
- Rejected: requiring Tailscale or a public certificate for every machine, and client certificates for now, which would add issuing and revoking certificates beside the credential that already revokes at once.

**Policies report their own outcomes.**
- Decision: an event a policy can cover (a deployment, a backup, a check) is notified only by that policy's own notify steps, and a failure path ends in `flow.fail` so the run is recorded as failed. The overview lists every deployed policy whose latest run failed ([policies.md](policies.md)). LCM's own backup is such a policy.
- Reason: one rule for every policy. The operator sees in the policy what is sent and where, and a failure that was handled (notified, rolled back) is still visible as a failure.
- Rejected: implicit system notifications when a policy sends none, and dedicated reminders for single features such as the backup, which duplicate or contradict what policies say.

**Notification destinations come from the host.**
- Decision: delivery sends every due notification to all configured channels (Konata, webhook) at least once. Destinations and credentials come from host environment variables and secrets, never from the console or documents ([security.md](security.md#notification-channels)).
- Reason: documents and the console carry no privileges, and a destination holds credentials that would let anyone who can sign in redirect security alerts.
- Rejected: console-editable destinations. The console can still turn notifications off or narrow them, and announces that to the channels first ([security.md](security.md#notification-settings)).

**Console secrets are write-only, and host settings keep theirs.**
- Decision: the console and API (session only, the account password asked for each change) create, replace and delete secret files but never return a value. A secret that any server setting names, such as the security channels, is refused for writes; the list is computed from the running configuration ([operations.md](operations.md#managing-secrets)).
- Reason: a readable secret store would make the console a credential vault, and a writable channel secret would let anyone who signs in redirect security alerts, the reason destinations are host-owned too.
- Rejected: showing values for editing, and letting the console manage every secret.

**Remote machines push through an agent.**
- Decision: a remote Linux machine runs `lcm agent` (the same binary), installed by one root command, and pushes observations and relayed security events to LCM over HTTPS with its own revocable credential ([machines.md](machines.md#remote-machines)).
- Reason: LCM, a high-privilege system, then cannot run anything on other machines, and each machine's administrator decides what it grants.
- Rejected: LCM connecting over SSH with a pinned host key and a restricted helper, which keeps a key with shell access to every machine in LCM.

**Server text is a code, not a translation.**
- Decision: the server never sends localized text. It sends a `message.Message` (a stable code, parameters and English text for the CLI, logs and unknown codes), the console translates it from two dictionaries, and a published code never changes meaning.
- Reason: UI wording stays in the console, and a missing translation is caught at build time.
- Rejected: server-side translation by `Accept-Language`, which would put UI wording in Go.
