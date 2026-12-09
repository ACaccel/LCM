English | [繁體中文](docs/zh-TW/README.md)

# LCM

LCM manages self-hosted software services, the Linux workstation running the controller and network routers as one kind of object, the `lcm/v2` [Resource](docs/resources.md). It checks resources and performs deployments, rollbacks, restarts, backups and jobs from the console, CLI or policies. The local machine adds OS observations, bounded event history, maintenance and durable manual power requests; routers add observation and controlled reboots. Relations between resources drive impact previews, acknowledgement of disruptive actions and ordered group actions. LCM ships as one Go binary with SQLite; Kubernetes is outside its scope.

**Status.** Services and the local machine are complete and accepted (operator-confirmed on 2026-11-03). The unified Resource model and Xiaomi routers were delivered on 2026-11-05 with automated checks; router acceptance on real hardware is pending the operator's confirmation. The host platform (`lcm host`: host setup and upgrade, the restricted deploy helper with `managed` services and static publishing, typed backups, the nginx ingress and the optional security component) is delivered and has run the operator's services since 2026-11-11; moving the services that keep their own helper is in the [roadmap](docs/roadmap.md). Power is disabled by default and requires a separately installed restricted helper. SSH machines, cloud VMs and other resource types remain in the [roadmap](docs/roadmap.md).

## Documentation

| Document | Contents |
|---|---|
| [docs/roadmap.md](docs/roadmap.md) | Planned capabilities, priorities, dependencies, and completion criteria |
| [docs/resources.md](docs/resources.md) | The shared Resource model: document, types, phases, state and health, actions, relations, impact, group actions, connections, routers |
| [docs/services.md](docs/services.md) | Service resources: runtime adapters and the actions they allow, deployments, health checks, lifecycle states, reconciliation, timeline |
| [docs/machines.md](docs/machines.md) | The local machine resource: native monitoring, event coverage, maintenance, power evidence and archives |
| [docs/security.md](docs/security.md) | Security console, incidents, traffic, notifications and restricted host controls |
| [docs/policies.md](docs/policies.md) | Policies, built-in templates, policy-as-code (git config sources, ownership, drift) |
| [docs/architecture.md](docs/architecture.md) | Components, data flow, engine semantics, security model (authentication, tokens, privileges, secrets) |
| [docs/operations.md](docs/operations.md) | Installing on a host with `deploy/` (including self-deploy), router connections, backup, upgrade (including notes for older releases), remote access |
| [docs/migration.md](docs/migration.md) | Installing a fresh machine with the host platform components and moving a host with its managed services to another machine |
| [`internal/api/openapi.yaml`](internal/api/openapi.yaml) | The API v1 reference, also served at `GET /api/v1/openapi.yaml` |

## Quick start

Requires Go 1.26 or newer (no cgo); Node.js 24 to build the console.

```sh
make build                       # bin/lcm, with the console embedded when Node is installed
bin/lcm admin set-password       # create the admin account (min 8 characters)
bin/lcm serve                    # http://127.0.0.1:7800, data in ./data
```

Log in to the console, add a service under *Resources > Create* (see [services](docs/services.md)), then attach a policy from a template on its *History* tab. For the CLI and scripts, create a token under *Settings > API tokens* (or `bin/lcm token create --name cli > token && chmod 600 token`).

The console is in English (the default) or Traditional Chinese, chosen per browser under *Settings > Account and language*, with light and dark themes. Its sections are home (one line on how things stand; what needs attention across components: unacknowledged security incidents, policies whose latest run failed, firing external alerts, config conflicts and failing config sources, with acknowledge and a per-browser dismiss; resources at a glance, unhealthy ones first; today's events folded into one line per deployment series, backup round or health episode), resources of every type (problems first, one status column, quick filters, a topology view and bulk actions on services in batch mode), a detail page per type with four tabs (overview with usage and trends, delivery with maintenance and operation evidence, history with a timeline that includes machine and router events, relations and impact, and the document; see [resource list and detail page](docs/resources.md#resource-list-and-detail-page)), automation (policies and live runs), security (incidents, traffic, host control, notifications), history (the timeline, the audit log and alerts) and settings. Addresses of pages that moved between sections (`/policies`, `/runs`, `/timeline`, `/audit`, `/alerts`, `/topology`) redirect to their new place. It uses the REST API and one server-sent-event stream.

## CLI

| Command | Purpose |
|---|---|
| `lcm serve` | Run the HTTP server |
| `lcm admin set-password [--username admin]` | Create the admin user or change its password; reads from the terminal without echo, or from stdin when piped |
| `lcm token create --name <name> [--scope admin\|ingest]` | Create an API token and print it once; the default scope is `admin` |
| `lcm token list` / `lcm token revoke <id>` | List or revoke API tokens |
| `lcm version` | Print version information |
| `lcm storage-schema [--data-dir dir]` | Report the binary's supported storage schema without starting a controller; with `--data-dir`, the schema the database in that directory has reached (read-only). Used for upgrade compatibility checks |
| `lcm host init --operator <user> [--deploy] [--backup-dir DIR] [--backup-tool NAME=PATH]... [--runtime NAME=DIR]... [--ingress-domain D --ingress-email E [--ingress-webroot DIR]] [flags]` | As root: write the [host configuration](docs/operations.md#host-configuration) `/etc/lcm/host.json`; never replaces an existing file |
| `lcm host apply [--check] [--config path] [--replace-binary] [--remove]` | As root, from a reviewed build: install LCM's host components or converge them with the files embedded in this binary; `--check` changes nothing and exits 3 while changes are pending; `--remove` removes a [security component](docs/security.md#host-component) the configuration turns off ([install](docs/operations.md#install)) |
| `lcm host upgrade [--check] [--config path] [--allow-older]` | As root, from a reviewed build: upgrade across a storage schema change with a backup set, a migration check with automation off and automatic rollback; `--check` changes nothing and exits 3 when an upgrade would run ([upgrade](docs/operations.md#upgrade)) |
| `lcm host allow <service> --port N [--runtime R]... [--input NAME=PATH]... [--route PREFIX [--static DIR \| --publish] [--external]] [--instance NAME[:PORT]]... [--instance-group NAME=GROUP]... [--group G]... [--after UNIT]... [--wants UNIT]... [--check] [--config path]` | As root, from a reviewed build: add or update a service in the [deploy allowlist](docs/operations.md#service-grants) of `host.json` and create its account and directories; `--route` publishes it through the [ingress](docs/operations.md#routes), `--publish` serves the managed service's [published static content](docs/services.md#static-content) (`--port` optional: without it the service only publishes), `--external` grants only the route (no account; `--port` optional with `--static`); `--instance` grants [instances](docs/services.md#instances) instead of `--port`, `--group`/`--instance-group` supplementary groups, `--after`/`--wants` system units. The entry is replaced as a whole, so repeat every flag |
| `lcm host status` | Compare installed host files with this build, as any user (the rendered ingress site needs root) |
| `lcm host cert issue [--config path]` | As root: obtain the ingress domain's first certificate with certbot's webroot authenticator, then serve HTTPS ([certificates](docs/operations.md#certificates)) |
| `lcm host ingress revert [--check] [--config path]` | As root: remove LCM's nginx site and enable the adopted hand-made site again; `--check` changes nothing and exits 3 while changes are pending ([cutover and revert](docs/operations.md#cutover-and-revert)) |
| `lcm host security cleanup\|revert --check\|--apply [--transaction id]` | As root, from a reviewed build: remove the known leftovers of the installers the security component replaced, or undo the security installer's last recorded transaction, including the sudoers rule and settings around an installation it removes ([security component](docs/security.md#host-component)) |
| `lcm convert -f <file\|dir> [-f ...]` | Print `lcm/v1` documents converted to `lcm/v2`, offline; [rules](docs/policies.md#policy-as-code) |
| `lcm apply -f <file\|dir> [-f ...] [--dry-run] [--force]` | Apply Resource, Policy and Module documents; prints a result and a diff per document |
| `lcm export [kind[/name]]` | Print documents as YAML (`resource`, `policy`, `module`, or everything) |
| `lcm validate -f <file\|dir>` | Check documents on the server without applying them |
| `lcm get resources\|policies\|runs\|locks\|sources\|connections [name] [--type t] [-o table\|json\|yaml] [--limit n]` | List or show objects; `--type service\|machine\|router` filters resources; `@<id>` selects an archived resource |
| `lcm get backups <resource> [-o table\|json\|yaml] [--limit n]` | List the backup sets of a service: set ID (the `--backup-id` of `restore`), kind, start, outcome, `restorable`, size |
| `lcm resource action <service> <action> [--version v] [--job j] [--backup-id id] [--instance name] [--restore-users --confirm <service>] [--dry-run] [--wait] [--acknowledge-impact]` | Run a service lifecycle action (`restore` takes the set to restore, the newest when omitted); `--instance` starts, stops or restarts one [instance](docs/services.md#instances); `--restore-users` also restores MongoDB users and roles (prints the plan and asks unless `--yes`); `--dry-run` prints the plan and impact; on a terminal a `y` answer accepts a guarded impact, scripts pass `--acknowledge-impact` |
| `lcm resource <command> <name> [flags]` | `observe`, `history`, `events`, `capabilities`, `maintenance`, `reboot`, `shutdown`, `operations`, `operation`, `resolve`, `retire`, `resume`, `unmanage`, `rebind-identity`, `impact` |
| `lcm resource history <name> [--from t] [--to t] [--step d] [--limit n] [--cursor c]` | Read stored observations. `--from` (inclusive) and `--to` (exclusive) are RFC 3339 times; `--step` keeps the newest snapshot per interval (a duration of at least `1s`, such as `5m`). Any of the three returns newest first and `nextCursor` continues backwards; without them the order is oldest first |
| `lcm resource reboot\|shutdown\|resolve\|retire\|resume\|unmanage\|maintenance\|rebind-identity <name> ... --reason r --confirm <name> [--yes] [--acknowledge-impact]` | Writes: the CLI reads the current version (`--version` overrides) and generates the idempotency key of a power request (`--idempotency-key` to retry one); commands with a preview ask before sending (a `y` also accepts the impact shown), `--yes` when stdin is not a terminal (it never accepts an impact; add `--acknowledge-impact`); [confirmation and recovery rules](docs/machines.md#maintenance-and-power-requests); `rebind-identity` accepts the [changed device identity](docs/machines.md#changed-device-identity) of a restored machine |
| `lcm resource group-action --label k=v [...] <action> [--dry-run] [--wait] [--acknowledge-impact]` | Run one service action on matching services in dependency order; [rules](docs/resources.md#group-actions) |
| `lcm run <policy> [--trigger id] [--event json] [--dry-run] [--wait]` | Start a policy run |
| `lcm policy pause\|resume <name>` | Stop or allow the triggers of a policy to start runs; active runs continue |
| `lcm source add --name <n> --repo <url> [--branch b] [--path p] [--interval d] [--enabled=false]` | Register a [config source](docs/policies.md#policy-as-code); unset flags take the server defaults |
| `lcm source delete <name>` / `lcm source sync <name> [--wait]` / `lcm source release <resource\|policy\|module> <name>` | Remove a source (the documents it owned are released); sync now (`--wait` follows it, exit 1 when it failed); end the Git ownership of one document |

Admin and token commands open the database directly, so local filesystem access is administrator access. They are recorded in the audit log as actor `system` / `cli`. They never migrate an existing database: when its schema differs from the binary's (`lcm storage-schema`), they refuse and change nothing; upgrade and start the server first, which migrates at startup, or use the binary of the running server. On a fresh install, where the data directory has no database yet, `lcm admin set-password` creates and migrates it.

The other commands talk to a running server over the API:

- The server is `LCM_SERVER` (default `http://127.0.0.1:7800`) or `--server`.
- The token is never a flag value. It comes from `LCM_TOKEN`, or from the file named by `--token-file` or `LCM_TOKEN_FILE` (first non-empty line); when none is set, `~/.config/lcm/token` is read if it exists, which is where `lcm host apply` writes the operator's token. A token file that other users can read is refused (`chmod 600`). Create one in the console or with `lcm token create --name cli > token`.
- `-f` takes files or directories (searched recursively for `*.yaml` and `*.yml`, skipping `*.test.yaml`) and `-` for standard input; files may hold several documents separated by `---`.
- Exit status: `0` success, `1` server or runtime error (including a failed run or action with `--wait`), `2` usage, `3` the command ran but documents were invalid or not applied.
- Tables are plain aligned columns without colour.

## Configuration

Environment variables configure the server; each can be overridden by the `serve` flag shown. Invalid values stop startup with an error. Secrets are never configured here: the admin password is set through the CLI only.

| Variable | Flag | Default | Description |
|---|---|---|---|
| `LCM_LISTEN` | `--listen` | `127.0.0.1:7800` | Listen address; a warning is logged when it is not loopback |
| `LCM_DATA_DIR` | `--data-dir` | `./data` | Data directory (mode 0700); the database is `lcm.db` inside it |
| `LCM_LOG_FORMAT` | `--log-format` | `text` | `text` or `json` |
| `LCM_LOG_LEVEL` | `--log-level` | `info` | `debug`, `info`, `warn` or `error` |
| `LCM_COOKIE_SECURE` | `--cookie-secure` | `false` | Set the `Secure` attribute on the session cookie; enable behind HTTPS |
| `LCM_SESSION_TTL` | `--session-ttl` | `168h` | Login session lifetime |
| `LCM_TRUSTED_PROXIES` | `--trusted-proxies` | empty | Comma-separated CIDR prefixes (or single addresses) of reverse proxies. Only when the peer is one of them, failed logins are counted against the rightmost `X-Forwarded-For` address that is not a trusted proxy; empty uses the peer address. Invalid entries stop startup |
| `LCM_ENGINE_WORKERS` | `--engine-workers` | `0` | Policy engine worker pool size; `0` selects `max(GOMAXPROCS*2, 4)` |
| `LCM_SECRETS_DIR` | `--secrets-dir` | `<data dir>/secrets` | Directory of secret files (one regular file per secret, mode 0600; a looser mode or a symlink is refused); created with mode 0700. Environment variables `LCM_SECRET_<NAME>` are the fallback |
| `LCM_CALENDAR_DIR` | `--calendar-dir` | `<data dir>/calendars` | Directory that `trigger.cron` calendar files are confined to |
| `LCM_SYSTEMCTL` / `LCM_DOCKER` / `LCM_GIT` | `--systemctl` / `--docker` / `--git` | `systemctl` / `docker` / `git` | Program paths; a missing program only logs a warning at startup |
| `LCM_JOURNALCTL` | `--journalctl` | `journalctl` | Program used for bounded local Machine journal reads; unavailable access is shown as source coverage |
| `LCM_MACHINE_POWER` | `--machine-power` | `false` | Permit new Machine power submissions only after the separately installed helper and recovery prerequisites pass; receipt queries remain available when disabled |
| `LCM_SECURITY_ENABLED`, `LCM_SECURITY_MACHINE_ID`, `LCM_SECURITY_KONATA_URL`, `LCM_SECURITY_TOKEN_SECRET` | environment only | `false`, empty, empty, empty | Optional [security module](docs/security.md#configuration): `LCM_SECURITY_ENABLED=true` with the immutable ID of the registered machine turns on incident intake; the Konata relay URL and the name (not value) of the secret holding its bearer key together turn on delivery, and leaving both out means observation without messages |
| `LCM_SYSTEMCTL_PRIVILEGE` | `--systemctl-privilege` | `sudo -n` | Prefix for system-scope `systemctl` start, stop and restart; `none` (or an empty flag value) runs it directly |
| `LCM_RUNTIME_STATUS_TIMEOUT` | `--runtime-status-timeout` | `15s` | Timeout of runtime status queries |
| `LCM_RUNTIME_ACTION_TIMEOUT` | `--runtime-action-timeout` | `5m` | Timeout of runtime start, stop and restart |
| `LCM_LOCK_TTL` | `--lock-ttl` | `1h` | Expiry of a resource lock whose holder crashed; running actions renew their lock, so it may be shorter than an action (max `168h`) |
| `LCM_MONITOR_CONCURRENCY` | `--monitor-concurrency` | `8` | Health probes running at the same time |
| `LCM_MONITOR_RAW_RETENTION` | `--monitor-raw-retention` | `168h` | How long raw check results and machine/router snapshots are kept |
| `LCM_MONITOR_ROLLUP_RETENTION` | `--monitor-rollup-retention` | `2160h` | How long check rollups and machine/router minute points are kept; must not be shorter than raw retention |
| `LCM_ALERT_RESOURCE_LABELS` | `--alert-resource-labels` | `lcm_resource,resource,lcm_service,service` | Comma-separated alert labels that name the affected resource; the first present wins; the former `LCM_ALERT_SERVICE_LABELS` stops startup with an error naming this variable |
| `LCM_CONNECTIONS_FILE` | `--connections-file` | empty | Host [connections file](docs/resources.md#connections) for network-reached resources such as routers; read once at startup; it must be owned by root in root-owned directories, and an invalid file or unresolvable password secret stops startup; empty means no connections |
| `LCM_TIMELINE_RETENTION` | `--timeline-retention` | `2160h` | How long timeline entries and machine/router events are kept; unresolved evidence has retention exceptions |
| `LCM_RUN_RETENTION_KEEP` | `--run-retention-keep` | `200` | Finished runs kept per policy regardless of age |
| `LCM_RUN_RETENTION_AGE` | `--run-retention-age` | `720h` | Finished runs younger than this are kept; older ones beyond the newest N are deleted |
| `LCM_DEPLOYMENT_RETENTION_KEEP` | `--deployment-retention-keep` | `100` | Deployment records kept per service; the idempotency records of finished actions follow the run retention age |
| `LCM_SELF_BACKUP_KEEP` | `--self-backup-keep` | `7` | Days of backups of LCM's own database and secrets kept in `<data dir>/backups`, one per day; `0` turns them off ([backup](docs/operations.md#backup)) |
| `LCM_VERSION_RETENTION_KEEP` | `--version-retention-keep` | `50` | Versions kept per Resource, Policy and Module document; older versions are deleted unless still in use (the current or deployed version, a version a stored run uses, the version config sync last applied) |
| `LCM_OPERATION_RETENTION` | `--operation-retention` | `2160h` | How long finished machine/router operations, security host operations and notification test episodes are kept after their last update; unresolved, running and indeterminate ones are kept until they finish |
| `LCM_FAILED_LOGIN_RETENTION_KEEP` | `--failed-login-retention-keep` | `10000` | Failed-login audit entries kept, oldest removed first; every other audit entry is kept forever |
| `LCM_MEMORY_LIMIT` | `--memory-limit` | `40MiB` | Soft memory limit of the Go runtime (a size such as `40MiB` or `64M`; `0` or `off` disables it). A `GOMEMLIMIT` in the environment is respected unless this is set explicitly |
| `LCM_PPROF_LISTEN` | `--pprof-listen` | empty | Serve `net/http/pprof` on this loopback address for diagnosis; off when empty |
| `LCM_AUTOMATION` | `--automation` | `on` | `off` starts the controller without resuming interrupted policy runs and without policy triggers or config sync (so no self-deploy either); the API, observation and retention still run. `lcm host upgrade` sets it for its validation start and refuses a `lcm.env` that sets it |
| `LCM_PRUNE_INTERVAL` | `--prune-interval` | `1h` | How often the retention jobs run |
| `LCM_GITHUB_WEBHOOK_SECRET` | `--github-webhook-secret` | empty | Name (not value) of the secret that verifies GitHub push webhooks on `POST /api/v1/hooks/github`; when empty that endpoint needs an API token |

## API

The API is described by the hand-written OpenAPI 3.1 document [`internal/api/openapi.yaml`](internal/api/openapi.yaml); a test fails when it and the registered routes disagree, and the integration tests check every response against it.

- JSON uses camelCase; errors are `{"error":{"code","message","details"}}`, and a 422 lists `details.issues` as `{path, message}`.
- Resource, Policy and Module documents (`lcm/v2`) accept YAML or JSON; updates need `If-Match: <version>` and a stale one answers 409. `GET /api/v1/resource-types` describes types, adapters and actions.
- Lists take `limit` and an opaque `cursor` and answer `{items, nextCursor}`.
- Resources live under `/api/v1/resources` (`@<id>` reads any incarnation), archives under `/resource-archives`, host connections under `/connections` (read only). `GET /api/v1/overview` summarizes everything the console's overview shows in one response: counts per type and health, the resources needing attention (most urgent first), a day of hourly availability per resource, active runs, deployments since `since` (default 24 hours) and firing alerts.
- `GET /api/v1/audit` pages newest first (`before`) and filters by `from`, `to`, `actor`, `action` (exact, or a dotted prefix such as `service`) and `target`; `GET /api/v1/alerts` lists `state=firing` (default), `resolved` or `all`.
- Service actions run in the background (`POST /api/v1/resources/{resource}/actions/{action}`, 202 and an id for `GET /api/v1/actions/{id}`); `?dryRun=true` returns the plan and impact instead. Disruptive actions on resources others depend on need `acknowledgeImpact` (409 `impact_unacknowledged` otherwise); group actions use `/resource-groups/actions`.
- Machine and router operations are durable `/api/v1/resources/{resource}/operations` records; acceptance does not prove completion. See the [machine](docs/machines.md#maintenance-and-power-requests) and [router](docs/resources.md#reboot) completion rules.
- `GET /api/v1/events` streams signals, run and node progress, timeline entries, action progress, resource changes and machine/router observations as server-sent events, filtered by `resource`, `resourceId`, `policy`, `run` and `types`. SSE is best effort; clients recover current state and history from the API after disconnect or overflow. A stream checks its token or session again at every heartbeat (15 s) and ends when it was revoked, logged out or expired; a session stream also ends at the session expiry.
- Alerts (`/hooks/alerts/{source}`), heartbeats (`/heartbeats/{resource}/{check}`) and webhooks (`/hooks/{name}`, `/hooks/github`) feed LCM from outside. Webhooks answer 503 with `Retry-After` until startup recovery has finished, so they never start runs or watchers ahead of it.

Browsers authenticate with a session cookie, scripts with `Authorization: Bearer <token>`; token scopes and what each may call are in the [security model](docs/architecture.md#security-model).

## Development

```sh
make check       # format check, vet, golangci-lint, go test -race, and the web checks when Node is available
make web         # npm ci (when needed) and build the console into internal/webui/dist
make web-check   # typecheck, lint, Vitest, generated API types up to date
```

The console is a Vite project in `web/`; its output goes to `internal/webui/dist`, which the binary embeds. Without Node, `make build` and `go build` still work and the console answers with a page that says how to build it (the committed `internal/webui/dist/.gitkeep` keeps the embed valid). To work on it, run `bin/lcm serve` and then `cd web && npm ci && npm run dev` (http://127.0.0.1:5173, proxying `/api`; set `LCM_DEV_API` when the server listens elsewhere). After changing `internal/api/openapi.yaml`, run `npm run gen:api` in `web/` and commit `web/src/api/schema.d.ts`.
