English | [繁體中文](zh-TW/services.md)

# Services

A service is a Resource with `type: service`: it says how LCM controls the process, where its source is, how to back it up and how to check it. Services always run on the LCM host. LCM installs nothing inside the service; it acts from outside through system commands (`systemctl`, `docker`, `git`, the operator's shell commands), always through a bounded-lifetime executor with a minimal environment. Identity, phases, relations, impact acknowledgement and group actions are shared by every type and described in [resources.md](resources.md). Console usage is in [console.md](console.md#resource-detail).

The server enforces the structural rules (`POST /api/v1/validate`, `lcm validate`); this page explains the fields and actions.

## Document

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: web
  labels: { tier: frontend }       # matched by trigger.signal label filters and group actions
  annotations:
    lcm.dev/dashboard-url: https://grafana.example/d/web   # link in the console
spec:
  type: service
  adapter: systemd
  config:
    unit: web.service
    source:                        # optional: enables deploy and rollback
      url: https://github.com/acme/web.git   # where new versions come from
      branch: main
      build: make build
      install: ./install.sh
    backup: { command: ./backup.sh }   # optional: enables the backup action (managed services use typed sources)
    jobs:                          # optional: named commands for run-job
      reindex: { command: ./reindex.sh, timeout: 10m }
    route:                         # optional: how the host's nginx site presents the service
      proxy: [{ path: api/, upstream: /api/ }]
  checks:
    - { name: http, type: http, props: { url: http://127.0.0.1:8080/health } }
  relations:
    - { type: dependsOn, target: db }
```

The shared fields (`metadata`, `spec.checks`, `spec.relations`) are in [resources.md](resources.md#document). The annotation `lcm.dev/dashboard-url` links an external dashboard: a plain `http` or `https` address, on any resource type. The console shows it as *External dashboard* on the resource's overview ([Console](console.md#overview-tab)). `relations` feed the impact preview and the order of group actions ([resources.md](resources.md#relations-and-impact)).

`spec.adapter` is one of `systemd`, `docker`, `compose`, `command`, `external` or `managed`. The fields of `spec.config`:

| Field | Type | Meaning |
|---|---|---|
| Runtime fields | | Directly in `config`; only the fields of the chosen adapter are accepted ([Runtimes](#runtimes), [Managed services](#managed-services)). |
| `source` | map | Where new versions come from and how to build them; enables `deploy` and `rollback` ([Source](#source)). |
| `backup` | map | The backup command, or typed sources for a managed service ([Backup and restore](#backup-and-restore)). |
| `jobs` | map | Named commands for `run-job`. |
| `route` | map | How the host's nginx site presents the service; valid for every adapter ([Route](#route)). |

Jobs:

- At most 50 jobs. A name is lowercase letters, digits, `-` and `_`, starts with a letter and has at most 63 characters.
- Each job has `command` (required, at most 16 KiB, run with `sh -c`) and `timeout` (default `30m`).

## Runtimes

The adapter decides which process actions exist. An action the runtime cannot perform is refused by the server and its dry run, and its console button is disabled; LCM never records a state change it did not make.

| Adapter | Fields | Status | Start, stop, restart |
|---|---|---|---|
| `systemd` | `unit` (required, such as `web.service`), `scope` (`system` default, or `user`) | `systemctl is-active` | `systemctl start`, `stop`, `restart` |
| `docker` | `container` (required) | `docker inspect` | `docker start`, `stop`, `restart` |
| `compose` | `project`, `file` (clean absolute path), both required | `docker compose ps` | `docker compose up -d`, `stop`, `restart` |
| `command` | `status`, `start`, `stop`, `restart`, each optional shell command (at most 16 KiB) | Exit code of `status`: 0 is active, anything else inactive; unknown without `status` or when the shell cannot run it (126, 127) | The matching command (`sh -c`). `restart` falls back to stop, then start. A missing command makes that action unsupported. |
| `external` | none | Always unknown | None: LCM only monitors the service. |
| `managed` | `artifact`, `start`, `startArgs`, `runtime`, `migrate`, `keepReleases`, `publish`, `limits`, `instances` ([Managed services](#managed-services)) | The deploy helper's `status` of `<name>.service` | The deploy helper's `start`, `stop`, `restart` |

- A `systemd` service in `system` scope runs `systemctl` behind `LCM_SYSTEMCTL_PRIVILEGE` (`sudo -n`), limited by the sudoers rule ([architecture.md](architecture.md#security-model)).
- LCM's own service uses a `command` runtime with only `status`, because it must not stop or restart itself ([install.md](install.md#self-deploy)).
- The `managed` status is `active`, `inactive` (also before the first activation), `failed`, or unknown. It is unknown without the deploy helper and for a static-only service. With instances, the status combines the enabled instances: all active is active, one failed is failed, all inactive or none enabled is inactive, anything else is unknown.

## Managed services

A managed service needs no deployment code in its repository. The restricted deploy helper builds it as the build account `lcmb-<name>`, installs the artifact as a root-owned release under `/opt/<name>/releases` and runs it as its own account from a unit of a built-in template ([host-components.md](host-components.md#deploy-helper)).

The host's administrator grants the service first (`sudo bin/lcm host allow <name> --port N`; see [host-components.md](host-components.md#deploy-helper)). The service's port, runtimes, build inputs and directories come only from `/etc/lcm/host.json`, never from the document. The helper checks every request again and refuses what the host does not grant; its message is shown as the error of the action.

```yaml
metadata: { name: web }           # at most 27 characters, not starting with "lcm": the account, unit and directories
spec:
  type: service
  adapter: managed
  config:
    source: { url: https://github.com/acme/web.git, branch: main, build: npm ci && npm run build, timeout: 20m }
    artifact: dist/                # the directory of the build tree installed as a release; "." is the whole tree
    runtime: node24                # optional: a runtime of host.json granted to the service
    start: server/main.mjs         # release-relative file, run with the runtime's node or python3, or executed itself
    startArgs: [--quiet]           # optional, at most 32
    migrate: [node, scripts/migrate.mjs]   # optional: run as the service account before the switch
    keepReleases: 3                # 2-20, default 3
    publish:                       # optional: static content, see Static content
      dir: client/dist             # a directory of the release; "." is the whole release
      retain: [assets/]            # optional, at most 16 directories below dir, each ending with "/"
      retainDays: 14               # 1-90, default 14; only with retain
    limits:                        # optional: tighten the unit
      memoryHigh: 768M             # K, M or G (powers of 1024), 1M-16G
      memoryMax: 1G                # memoryHigh <= memoryMax
      stopTimeout: 60s             # whole seconds, 1s-10m
```

| Field | Default | Rule |
|---|---|---|
| `source` | required | Needs `build`, which the helper runs, not LCM. `install` is refused because the helper installs. `timeout` is the build's limit, at most 2h. |
| `artifact` | required | Directory of the build tree installed as a release; `.` is the whole tree. |
| `start` | none | Release-relative file, run with the runtime's `node` or `python3`, or executed itself. Required unless `publish` is set. |
| `startArgs` | none | At most 32 arguments. |
| `runtime` | none | A runtime name (lowercase letters and digits, starting with a letter, at most 16). The helper checks at deploy time that `host.json` grants it to the service. |
| `migrate` | none | Command run as the service account in the new release before the switch. It starts with a release-relative executable or a program of the runtime. It must be idempotent: it runs again when the same commit is deployed again and when a deploy follows a rollback. |
| `keepReleases` | `3` | 2-20. |
| `publish` | none | Static content of the release ([Static content](#static-content)). |
| `limits` | none | `memoryHigh` and `memoryMax` (K, M or G, powers of 1024, 1M-16G, `memoryHigh` at most `memoryMax`) and `stopTimeout` (whole seconds, 1s-10m). They become `MemoryHigh=`, `MemoryMax=` and `TimeoutStopSec=` of the unit and only tighten it: without them the unit has no memory limit and systemd's default stop timeout. |
| `instances` | none | Several processes of one release ([Instances](#instances)). |

- `artifact` and `start` are clean relative paths of letters, digits and `._-/`, without `..`. `startArgs` and `migrate` arguments use letters, digits and `._/=:,@+-`.
- The resource name has at most 27 characters and does not start with `lcm`, because it names the account, unit and directories.
- Without `start` (and without instances) the service needs `publish`; `startArgs`, `migrate` and `limits` are then refused. This is a static-only service ([Static content](#static-content)).
- The other runtime fields (`unit`, `stop`, `restart`, `status`, and so on) are refused for managed, and the managed fields are refused for every other adapter.

### Without the helper

When the deploy component is not installed (`/usr/local/libexec/lcm-deploy` is missing or not root-owned) or LCM's data directory is not `/var/lib/lcm`, these actions of managed services are unavailable with the reason `helperUnavailable`: `start`, `stop`, `restart`, `deploy`, `rollback`, `backup` and `restore`. They are refused before anything is recorded; jobs are unaffected. The message names the cause (wrapper missing, wrapper not a root-owned file only root can write, or another data directory), and the console shows it. The wrapper is checked at every use, so enabling the component needs no restart of LCM.

## Instances

`instances` runs several processes of one release, each as its own unit `<name>@<instance>.service`, such as the bots of one repository.

```yaml
config:
  start: dist/bot/main.js             # default of every instance
  limits: { memoryHigh: 384M, memoryMax: 512M }
  instances:
    alpha:       { start: dist/bot/alpha/index.js }
    log-archive: { start: dist/bot/log-archive/index.js, startArgs: [], limits: { memoryMax: 1G } }
checks:
  - { name: alpha-relay, instance: alpha, type: tcp, props: { address: 127.0.0.1:4100 } }
```

- There are 1-16 instances. A name is lowercase letters and digits in groups joined by single `-`, starts with a letter, has at most 24 characters and is not `backup`.
- `start` is the instance's own, else the service's; one of them is required.
- `startArgs` present on the instance, even `[]`, replaces the service's as a whole.
- `limits` are merged field by field over the service's; `memoryHigh` at most `memoryMax` must hold for the merged result.
- `artifact`, `runtime`, `migrate` (once per activation, with the shared env file and no `PORT` or `HOST`), `publish`, `keepReleases`, `backup` and `route` are service-level only.
- With instances, `route` may be a static or published route only: a grant with instances has no service port to proxy to.
- A static-only service cannot have instances.
- The grant must list every instance (`host allow --instance NAME[:PORT]`). Ports, groups and units to start after come from `host.json` only ([host-components.md](host-components.md#deploy-helper)).

### Stopping one instance

Each instance's desired state is its unit's enablement on the host.

- `lcm resource action <name> stop --instance alpha` (API `{"instance": "alpha"}`) stops and disables the instance. It stays stopped across deployments, service-wide `start` and `restart`, and reboots, until `start` or `restart` names it again.
- The last enabled instance cannot be stopped this way (`lastInstance`); stop the service instead.
- An administrator's `systemctl enable` or `disable` of an instance unit changes the same state. LCM reads it every minute.
- The service keeps one lifecycle state. Instance actions are allowed while it is `running` or `failed`, take the service's lock, and are audited and on the timeline with the instance (`restart alpha succeeded`).
- After an instance action the state follows the enabled instances: active makes `running` (restarting the failed instance recovers a `failed` service), failed makes `failed`.
- One activation writes every instance unit, switches the release once and restarts all enabled instances in one call, so all run the same release ([Managed deployments](#managed-deployments)).

### Checks of instances

- `instance` on a check binds it to an instance. A check of an instance an operator stopped is paused: it does not run, does not count towards health, reads `unknown` with `paused` set and is left out of the policy variable `resource`, so `auto-deploy` still passes.
- Instance checks are critical by default: one bot down makes the service `down`. `critical: false` makes it `degraded` instead.
- `GET /api/v1/resources/{name}` lists `service.instances` with each instance's port, state, enablement, health from its own checks and available actions. The console shows them on the overview ([console.md](console.md#resource-detail)).

## Static content

With `publish`, every activation copies `publish.dir` of the release to the publish directory `/opt/<name>/www`. The service's route serves it when the host grants it (`sudo bin/lcm host allow <name> --route PREFIX --publish`). A document cannot choose another publish place, and the helper refuses `publish` while `route.static` in `host.json` is not that directory.

- **Order.** New and changed files are written first, each through a temporary file and a rename, every one but the `.html` files. The `.html` files follow one by one, so a page loaded during the switch never names an asset that is not there yet. Unchanged files are left alone.
- **Retention.** Every published file gets the time of the activation as its modification time. Files of the publish directory that the release does not contain are removed, except below a `retain` directory. Files below a `retain` directory stay until they are `retainDays` old (`retainDays` after the last release that contained them), so pages loaded before a deployment still find their assets.
- **What is published.** Only directories and regular files owned by root. A symbolic link in `publish.dir` or on the way to it fails the activation. Entries whose name starts with `.` are skipped. The install bounds apply (200,000 entries, 4 GiB).
- **Failures.** A failure while writing fails the activation before anything is switched or restarted; files already written stay, unreferenced, and `.html` files not yet replaced are the old ones. A failure to remove an old file is only noted in the deployment log.
- **Rollback.** Rollback activates the earlier release, so it publishes that release's content again. Newer files of retained directories stay for their `retainDays`.
- **Log.** The deployment log records what each activation published (`published <dir> to /opt/<name>/www: N written, N replaced, ...`).

A managed service without `start` is static-only: it runs no process, its grant has no port and the helper writes no unit. An activation publishes and switches the `current` link. `start`, `stop` and `restart` are `unsupported`, the status is unknown like an external service's, and deploy, rollback and backup work as for any managed service.

## Source

`source` says where new versions come from and how to build and install them.

| Field | Default | Meaning |
|---|---|---|
| `url` | required | A remote (`https://`, `ssh://`, `git@host:path`) or the absolute path of a local development repository. It must not carry credentials (only the ssh user `git`) and must not point into LCM's build directory. |
| `branch` | required | The branch a deploy without `--version` takes the head of. |
| `build`, `install` | none | Optional `sh -c` commands run in the build checkout, at most 16 KiB each. |
| `timeout` | `15m` | Limit of each step. |

A build or install command that exits with status 75 asks for the operator and promises it changed nothing. The deployment is recorded as failed with the code `deploy.needsUpgrade` and the last line of the output. A service that still runs stays `running`. Policies can test the code, and `auto-deploy` then does not roll back ([policies.md](policies.md#templates)). LCM's own self-deploy uses status 75 for a storage schema change ([install.md](install.md#self-deploy)).

### Build checkout

LCM owns one checkout per service at `<data dir>/work/<name>` (`/var/lib/lcm/work/<name>` on a host installed with `deploy/`). A document cannot name it.

- The first deploy clones `url` there. An existing empty directory counts as missing; a non-empty directory without `.git` is refused.
- Every later deploy first sets the checkout's `origin` to `url`, so editing `url` switches the source at the next deploy, and then fetches.
- A deploy or rollback refuses to start while tracked files in the checkout have uncommitted changes. Untracked files, such as build output, do not count.
- `backup` and jobs of a service with a source run in the build checkout. Before the first deploy has cloned it they are refused.
- A `url` inside `<data dir>/work/` is refused when the document is saved or validated: those checkouts only move to commits LCM deploys. `trigger.git` refuses them for the same reason ([policies.md](policies.md#templates)).

### Local repositories

With a path as `url`, LCM clones and fetches it like a remote. Commits on its branch are deployed without being pushed, and its working tree is never touched.

- LCM runs Git as its own account `lcm`, with a fixed environment a document cannot widen (no `safe.directory`). A local repository must be owned by `lcm`: Git refuses a repository owned by another account, root included, with `detected dubious ownership`.
- Use a dedicated repository for LCM, for example `sudo -u lcm git init --bare /srv/lcm-repos/<name>.git` (or `sudo chown -R lcm: <repo>`), and commit or push to it as `lcm` (`sudo -u lcm git ...`).
- `lcm` must be able to reach the repository: every parent directory searchable by `lcm` and the files readable. A repository below a home directory with mode `0750` is not reachable (`fatal: repository ... does not exist`); put it in a shared location such as `/srv`. See also [operations.md](operations.md#troubleshooting).
- A failed clone or fetch reports Git's last output line in the deployment error (`deployment failed at clone: exit status 128: fatal: ...`). The full output is in the deployment log.

## Backup and restore

`backup` has two forms. Every adapter except `managed` uses the command form, `backup: { command, timeout }`; `sources` are refused for them. A managed service takes only typed `sources`, so its repository needs no backup code.

The command form runs `command` with `sh -c`, in the build checkout when the service has a source; `timeout` defaults to `30m`.

```yaml
config:
  backup:
    sources:
      - { type: files,    path: media/ }        # a file or directory below /var/lib/<name>
      - { type: sqlite,   path: app.sqlite }    # a consistent copy, also while the service runs
      - { type: postgres, database: app }       # pg_dump -Fc as the service account (peer authentication, PG* variables)
      - { type: mongodb,  database: app, users: true }   # mongodump; users also saves the admin users and roles
      - { type: command,  argv: [bin/dump, --all] }      # a program of the current release; its standard output is the dump
    mode: online                                # or stopped: the unit is stopped for the backup and started again
    timeout: 30m                                # of the producing process, at most 2h
    keep: { daily: 7, weekly: 4 }               # the default
```

| Field | Default | Meaning |
|---|---|---|
| `sources` | required | At most 16 sources; the typed form. |
| `mode` | `online` | `stopped` stops the unit for the backup and starts it again. |
| `timeout` | `30m` | Limit of the producing process, at most `2h`. |
| `keep.daily`, `keep.weekly` | `7`, `4` | Retention (0-366 days, 0-260 weeks); see below. |

Source paths are clean relative paths (no `..`, not absolute, not `.`) below `/var/lib/<name>` and may not overlap.

### How a backup runs

The deploy helper starts an unprivileged worker as the service's own account in a sandbox like its unit's. Root only moves the finished files into `<backup.dir>/<name>/<id>/`, which only root can enter, writes a `manifest.json` with the size and SHA-256 of every file, and keeps the set read-only to the service. LCM stores the checksum of the manifest. The helper side is in [host-components.md](host-components.md#deploy-helper).

| Source | What it saves |
|---|---|
| `files` | One tar of regular files and directories. Links, devices, sockets and pipes are skipped and counted (`skipped`); group and other write bits and special mode bits are dropped; ownership is not stored. |
| `sqlite` | A `VACUUM INTO` copy checked with `quick_check`; needs no `sqlite3` binary. The `-wal`, `-shm` and `-journal` files are not part of the copy. |
| `postgres` | `pg_dump -Fc`. `pg_dump` must be installed and owned by root (`/usr/bin` or `/usr/local/bin`), or the backup is refused with that message. |
| `mongodb` | A `mongodump --gzip` archive of `database`, or with `all: true` of every database but `local` (`admin` included), plus the users and roles of `admin` with `users: true`. |
| `command` | The program's standard output. It is kept but never restored by LCM (there is no restore command). |

MongoDB details:

- `MONGODB_URI` in the service's env file, or in the root-only `/etc/<name>/backup.env`, reaches the tools in a private `--config` file, never in their arguments.
- `users: true` dumps the whole instance's `admin` database (users, roles and `admin.system.version`), so use it only when the `mongod` serves only this service.
- A source with `all` must be the only `mongodb` source. `all` and `users` need a `MONGODB_URI` without a database path. Use `all` only with a `mongod` dedicated to the service ([host-components.md](host-components.md#deploy-helper)).
- Online mode is not a point-in-time snapshot across databases. `mode: stopped` stops every instance.

### Retention

After every successful backup LCM asks the helper to apply `keep`: the newest set of each of the last `daily` days and `weekly` weeks (UTC) stays, the newest set always stays, and the rest is removed. Unreadable sets are never removed. Backup records (`GET /api/v1/resources/{name}/backups`, console tab *Records*) stay for `LCM_TIMELINE_RETENTION` after their set is removed ([console.md](console.md#resource-detail)).

### Restore

`restore` puts a set back: `lcm resource action <name> restore [--backup-id <id>]`, the newest set when `--backup-id` is omitted. The console offers it on each set in the backups section.

1. The helper verifies every artifact against the manifest, and LCM sends the checksum it recorded.
2. The helper stops the unit if it is active.
3. It copies what the restore will replace to a `pre-restore-...` set.
4. It replaces the sources and starts the unit again.

Details:

- Files and SQLite databases are extracted next to their target and swapped in. Databases are restored with `pg_restore --clean` or `mongorestore --drop`, so the database must exist.
- An `all` set restores every database it holds except `admin`, `config` and `local` (`--nsExclude`): collections in the set are replaced, and databases and collections created since stay.
- A failed replacement is undone from the pre-restore copy. When that fails too, the unit is left stopped on purpose (`leftStopped`); repair it from the pre-restore set before starting it ([host-components.md](host-components.md#deploy-helper)).
- Otherwise LCM waits 15 seconds (for a service that was running) and checks that the unit is active. If it is not, LCM restores the pre-restore set (`ErrRestoreUndone`).
- To undo a good restore later, restore the pre-restore set named in the result.
- The service's lifecycle state is not changed by a restore; a service that was stopped stays stopped.
- An outcome LCM cannot determine (lost reply, helper still running, interrupted) is recorded as `interrupted` with the operation ID to query. It is never assumed to have succeeded.
- A restore is `disruptive` (it needs `acknowledgeImpact` like a stop), never runs in a group and has no policy node: it replaces data and is a decision for a person.

#### MongoDB users and roles

A restore leaves the instance's MongoDB users and roles alone unless it asks for them with `restoreUsers`.

- CLI: `--restore-users --confirm <name>`, which prints the plan and asks unless `--yes`. API: `{"restoreUsers": true, "confirm": "<name>"}`. In the console it is an option of the restore dialog, offered only for a set that holds users, with the service name typed to confirm.
- It restores the users and roles of a set saved with `users: true`, which replaces every account of that `mongod`. The URI user needs the `restore` role.
- The set was written by the service's own account, so restore users only from a set made while the service could be trusted; the plan says so.
- The pre-restore copy then holds the current accounts, and LCM's own undo after a failed restore restores them as well.

## Route

The optional `route` section of `config`, valid for every adapter, describes how the host's nginx site presents the service ([host-components.md](host-components.md#ingress)). It carries no privileges: the domain, prefix, port and static directory of a route come only from `services.<name>` in `/etc/lcm/host.json`, and the root helper validates the section again. All route paths are relative to the route's prefix. The section is decoded strictly: unknown fields are errors, reported under `spec.config.route`.

Without a `route` section the route proxies everything below the prefix to the service's port, or serves its static directory.

```yaml
config:
  route:
    proxy:                          # extra locations to the approved port
      - { path: api/, upstream: /api/, bodyLimit: 3m, cookiePath: true, category: api }
      - { path: socket.io/, upstream: /socket.io/, websocket: true, timeout: 75s, category: socket }
      - { path: health, exact: true, upstream: /health, category: health }
    static:                         # needs route.static in host.json
      spa: true
      notFound: 404.html
      immutable: [assets/, _astro/]
      downloads: [{ path: download/app.apk, type: application/vnd.android.package-archive }]
    redirects: [{ from: en/, to: /, code: 301 }]
    headers:
      csp: "default-src 'self'; img-src 'self' data:"
      cspReportOnly: false
```

With prefix `/web/` on `example.org`, `path: api/` serves `https://example.org/web/api/` and sends it to `http://127.0.0.1:<port>/api/`.

### Route options

| Field | Default | Meaning |
|---|---|---|
| `proxy[].path` | required | Location below the prefix; ends with `/` unless `exact`. At most 32 entries; components of letters, digits and `._-`, none starting with `.`. |
| `proxy[].exact` | `false` | Match the path alone instead of everything below it. |
| `proxy[].upstream` | required | Absolute path on the service; ends with `/` like `path` unless `exact`. |
| `proxy[].bodyLimit` | nginx default | Largest request body (`512k`, `3m`), at most `64m`. |
| `proxy[].cookiePath` | `false` | Rewrite the cookie path `/` of the responses to the prefix. |
| `proxy[].websocket` | `false` | Pass connection upgrades through, no buffering. |
| `proxy[].timeout` | nginx default | Read and send timeout (`75s`, `5m`), at most `1h`. |
| `proxy[].category` | `api` | `api`, `auth`, `upload`, `socket`, `health` or `static`. Names the location for the security component's hooks ([security.md](security.md#overview)). |
| `static.spa` | `false` | Unknown paths answer `index.html` instead of 404. |
| `static.notFound` | none | Page served with a 404, relative to the static directory. |
| `static.immutable` | none | Directories (`assets/`) cached for a year; they never fall back to `index.html`. At most 16. |
| `static.downloads` | none | Files served as attachments with a fixed `type` from a short allowlist (`application/vnd.android.package-archive`, `application/zip`, `application/pdf`, `application/gzip`, `application/json`, `application/octet-stream`, `application/x-tar`, `text/csv`, `text/plain`). At most 16. |
| `redirects[]` | none | `from` (below the prefix) to `to` (written from the prefix's root; `/` is the prefix) with `code`: `301` by default, also `302`, `307`, `308`. At most 32. |
| `headers.csp` | none | Content-Security-Policy in a strict subset of the CSP grammar: printable ASCII directives with quoted keywords or plain sources; no `"`, `\`, `$`, braces or line breaks; at most 4096 characters and 64 directives. |
| `headers.cspReportOnly` | `false` | Send it as `Content-Security-Policy-Report-Only`. |

`proxy` locations take precedence over the static directory. `static` needs a static directory in the grant, a `proxy` entry needs a port in the grant, and locations may not collide with another route.

### Applying a route

LCM sends the section to the deploy helper (`ingress.apply`) in the background when a document is saved, restored or synced from Git and its `route` differs from the last recorded outcome. Removing the section sends "no options" so the host drops them. LCM also sends once at every start for routes whose last outcome was not `applied`. The helper renders the whole site, tests it with nginx and reloads it, or puts the previous site back ([host-components.md](host-components.md#ingress)).

- Each send records its operation ID on the timeline before the call, so a lost reply is settled from the helper's ledger. An outcome that cannot be confirmed stays `unknown` and is never taken as success.
- When the helper answers `busy` (another change of the nginx site holds its lock; the helper already waited 30 seconds), LCM asks again after 5, 15 and 30 seconds with a new operation ID each time. A busy answer changed nothing. The outcome is `failed` only when the fourth attempt is busy too.
- Every route send writes an audit entry (`service.apply-route`).
- The host decides: a refusal (no route granted in `host.json`, the site never installed, a colliding location) or a failed apply never rejects the document write.

The outcome is `service.route` of the resource detail and the *Route* panel of the service overview, with the helper's message and whether it concerns the current section ([console.md](console.md#resource-detail)).

| State | Meaning |
|---|---|
| `applied` | The helper applied the site. `changes` empty means it was already up to date. |
| `refused` | The host does not grant what the route needs, or refused the change. |
| `failed` | nginx rejected the site or a probe failed; the previous site was put back. |
| `unknown` | The reply was lost and the ledger could not confirm the outcome. |
| `skipped` | Nothing was sent: the deploy helper is not installed or `components.ingress` is off. |
| `pending` | A request is in flight, or LCM stopped before recording its outcome. |

`dropped` lists stored options of other services that no longer fit `host.json` (for example a grant lost its port). The site leaves them out and those routes have defaults until their options are sent again. The host components view shows the same list.

After fixing the cause on the host (for example `sudo bin/lcm host allow web --route /web/`), run the `apply-route` action: `lcm resource action web apply-route`, or the console button *Reapply route*. It sends the section again, is offered only for a service with a `route` section and a callable helper, and fails when the route is not applied. Restarting LCM also retries.

## Lifecycle states and actions

The lifecycle state is what LCM did to the service; health is what the checks observe. The console shows both side by side.

| State | Meaning |
|---|---|
| `registered` | Known, never acted on. |
| `deploying`, `updating`, `rolling_back` | An action is running: first deploy, deploy over a running service, rollback. |
| `running`, `stopped` | The result of the last action, kept true by reconciliation. |
| `failed` | An action failed and the process is not running, or a deployment failed. Stays until an action or the operator changes it. |

| Action | Allowed from | Needs | What it does |
|---|---|---|---|
| `start` | registered, stopped, failed | runtime start | Starts the process. |
| `stop` | registered, running, failed | runtime stop | Stops it. |
| `restart` | running, stopped, failed | runtime restart | Restarts, or starts when inactive. |
| `deploy` | registered, running, stopped, failed | `source` | Builds and installs a version ([Deploy steps](#deploy-steps)). |
| `rollback` | running, stopped, failed | `source` and an earlier successful deployment | As deploy, to the previous successful commit, without fetching (a missing checkout is cloned). Managed services first try to switch back to the installed release ([Managed deployments](#managed-deployments)). |
| `backup` | registered, running, stopped, failed | `backup` | Runs the command (in the build checkout when the service has a source); managed services run the typed backup and its retention. |
| `restore` | registered, running, stopped, failed | typed `backup` with a restorable source | Restores a set (`--backup-id`, the newest when omitted). |
| `run-job` | registered, running, stopped, failed | `jobs` | Runs the named job. |
| `apply-route` | registered, running, stopped, failed | `route` and a callable deploy helper | Sends the route to the helper again; the state does not change. |

Run an action with `lcm resource action <service> <action> [--version <commit>] [--job <job>] [--backup-id <id>] [--instance <name>] [--restore-users --confirm <name>] [--dry-run] [--wait]`, or `POST /api/v1/resources/{resource}/actions/{action}`, which answers 202 with an id for `GET /api/v1/actions/{id}`.

- Every action takes the lock `resource:<name>`, so actions on one service never overlap, and writes an audit entry and a timeline entry.
- The action renews its lock every third of `LCM_LOCK_TTL` while it runs, so the TTL only bounds a lock left by a crashed process, not the length of an action.
- Once the runtime has done the work, the new state is recorded even if the request is cancelled.
- A `start`, `stop` or `restart` of a managed service that the helper refuses before changing anything (`refused`, `not_found`, `busy`; for example before the first deployment, when no unit exists: "deploy the service first") leaves the state alone.
- `?dryRun=true` (the console runs it when an action dialog opens) returns the steps and the impact without locking or changing anything.
- `stop`, `restart`, `deploy`, `rollback`, `restore` and `run-job` on a service that others depend on or are controlled through need `acknowledgeImpact` ([resources.md](resources.md#relations-and-impact)).
- Build, install, backup and job commands run with `sh -c`. Step timeouts default to 15 minutes (`source.timeout`) and 30 minutes (`timeout` of backup and jobs).

The resource detail lists each action's availability with a reason:

| Reason | Meaning |
|---|---|
| `notConfigured` | The service has no `source`, `backup`, `jobs` or `route` for it; the console hides the button. |
| `unsupported` | The runtime cannot perform it. |
| `helperUnavailable` | A managed service without the deploy helper ([Without the helper](#without-the-helper)). |
| `invalidState` | Not allowed from the current state. |
| `notManaged` | The service is retired. |
| `busy` | Another action holds the lock; the console disables the button with the reason. |

A rollback marked available may still find no target; the dry run is definitive.

### Deploy steps

1. Clone `url` into the build checkout when it is missing. Otherwise refuse if tracked files changed, set `origin` to `url` and run `git fetch --prune`.
2. Resolve the version: `--version`, or the head of the branch.
3. `git checkout --detach`.
4. Run `build`, then `install`.
5. Restart. This is skipped when the runtime cannot restart, so `install` must apply the new version.

Managed services run the helper steps after the checkout ([Managed deployments](#managed-deployments)).

### Phases

Retirement is a management phase, not a lifecycle state ([resources.md](resources.md#identity-and-phases)).

- `retire` is refused during a transient state.
- A `running` or `failed` service is stopped first when its runtime can stop it; a failed stop aborts the retirement. When the runtime cannot stop it, the service is retired with its state unchanged (for example `running`), because LCM never records a change it did not make.
- Retiring needs `acknowledgeImpact` when other resources depend on the service.
- A retired service keeps its last state, accepts no actions and its checks stop. `resume` returns it to managed and recomputes the state from the runtime.
- `unmanage` requires a retired service in `registered`, `stopped` or `failed` with no action running. A service left retired in `running` must be resumed, stopped (by an action, or outside LCM so reconciliation records `failed`), retired and then unmanaged.

### Reconciliation

At startup and every minute LCM compares each state with what the runtime reports and corrects what can no longer be true. It also records the state of each instance, which pauses the checks of stopped ones.

- `running` with an inactive or failed runtime becomes `failed`.
- `registered` or `stopped` becomes `running` when the runtime is active and `failed` when it reports failed.
- A transient state with no action running (the process died mid-action) becomes `running` or `failed`.
- `failed` is left alone, an unknown runtime status (external services) changes nothing, and retired services are skipped.
- Corrections appear on the timeline as `reconcile`.
- For a managed service, reconciliation is a `status` call to the deploy helper through `sudo`, so the host's auth log shows one entry per managed service per minute.

## Deployments

Every `deploy` and `rollback` writes a deployment record with a log (`GET /api/v1/resources/{resource}/deployments`). Deployments are keyed by the resource name, so they continue across incarnations ([resources.md](resources.md#identity-and-phases)).

### Managed deployments

After LCM has fetched and detached its own checkout as `lcm` (unchanged), the deploy helper does the rest. LCM runs neither `build` nor a restart itself.

1. `build`: the helper copies the checkout, checks that its `HEAD` is the commit and runs `source.build` as the build account `lcmb-<name>` in its sandbox, with the `runtime` in `PATH` (dry-run step `step.helperBuild`).
2. `install`: the `artifact` of that build becomes a new release (`step.helperInstall`).
3. `activate`: `migrate` runs as the service account in the new release, the [static content](#static-content) is published, then `current` switches, the unit is written and the service restarted. Releases beyond `keepReleases` are removed (`step.helperActivate`, or `step.helperPublish` for a static-only service). The deployment log ends with `installed release <id>`.

With [instances](#instances) the activation sends each instance's resolved `start` and `limits`.

- The helper writes every instance unit and switches `current` once. A unit that does not verify or load puts back all units and the links.
- Then it stops and disables the units of instances no longer in the document, and the single `<name>.service` of a service converted to instances, before anything starts. It enables new instances, restarts every enabled instance in one call and removes orphaned unit files.
- An instance an operator stopped gets its new unit but stays stopped.
- The deployment log has one line per instance (`instance alpha restarted`, `instance log-archive kept stopped (stopped with --instance)`, `removed unit bots.service`).
- A restart that fails leaves the release current: the service is `failed`, and a policy such as `auto-deploy` rolls back all instances together.

#### Durable intent and lost replies

- Every helper call has a fresh operation ID, written to the running deployment's log (`deploy helper <op> operation <id>`) before the request is sent. The helper's own output follows, indented with `  | `.
- After a timeout or a lost reply LCM queries the helper's ledger by that ID. A recorded success continues the deployment and a recorded failure fails it. An operation that is still running, was interrupted or cannot be looked up fails the deployment with `outcome unknown, query <id>`. It is never assumed to have succeeded. An ID the ledger does not know was not carried out.

#### Failures

- A refused (`refused`, `busy`, `not_found`) or failed operation fails the deployment with the helper's message.
- The service is left `failed` when the helper may have changed it: an unknown outcome, or an `activate` that switched the release before a later step failed. The log says so. There is no automatic switch back; a rollback or a policy does that.
- When the helper certainly changed nothing (the checkout, `build` or `install` failed, or `activate` was refused or failed before switching, for example in `migrate`), the state follows the runtime's status: `running` while the service runs, `failed` otherwise.
- A dry run or action request whose precheck gets a helper error answers 409 `precondition_failed` for `refused`, `not_found` and `disabled` (the host configuration does not enable the component, for example `components.ingress` for a route), 409 `conflict` for `busy`, and 502 `bad_gateway` for a failed or unknown operation, with the helper's message.
- A managed `deploy` dry run asks the helper a read-only question (`releases`), so a service the administrator has not granted is refused in the dry run as in the real action.

#### Rollback

Rollback without rebuilding activates the release recorded by the target deployment (or else the newest installed release built from the target commit) when the helper still keeps it and its manifest has the current `artifact` and `runtime` (`step.helperActivatePrevious`). Otherwise it rebuilds the commit.

- The old release starts with the current `start`, `startArgs`, `runtime`, `publish` and `limits` of the document, not those it was deployed with, and its static content is published again.
- A rollback never runs `migrate`. Data the newer release migrated stays as it is, so migrations must stay compatible with the previous release or be restored from a backup.

#### Restarts of LCM

A deployment running when LCM stopped is closed as `interrupted`. Its error names what the ledger reports for the last helper operation, for example `deploy helper build operation <id> succeeded`, `was not carried out: the helper has no record of it` or `outcome unknown, query <id>`.

When the ledger proves the last operation was a successful `activate` of the deployment, the deployment is finished as `succeeded`. Its log notes that the outcome was confirmed from the ledger and ends with `installed release <id>`, which rollback and the next deploy read. Reconciliation then takes the state from the helper's status.

## Health checks

Checks apply to every resource type with the same rules. LCM polls every check itself on its own interval; only heartbeats and alerts are pushed from outside.

| Field | Default | Meaning |
|---|---|---|
| `name` | required | Unique on the resource; lowercase letters, digits and `-`. |
| `type` | required | One of the types below. |
| `interval` | `30s` | Time between runs; at least `1s`. |
| `timeout` | `5s` | Limit of one run; must be shorter than the interval. |
| `threshold` | `1` | Consecutive results needed to change status, up or down (1-100). 2 or 3 suppresses one-off blips. |
| `critical` | `true` | A failing critical check makes the resource `down`; a non-critical one makes it `degraded`. |
| `instance` | none | Managed services with instances: the instance the check belongs to; paused while an operator keeps it stopped. |
| `props` | | The props of the check type. |

| Type | Props | Passes when |
|---|---|---|
| `http` | `url`, `method` (default `GET`), `expectStatus` (a list of codes, default 200-399), `bodyContains`, `headers`, `insecureSkipVerify` | The status is accepted and the body contains the text. Redirects are not followed. |
| `tcp` | `address` | A connection opens. |
| `tls` | `host`, `port` (443), `serverName` (default `host`), `minValidity` (Go duration, default `504h` = 21 days, at least `1h`) | The served certificate chains to the system roots, matches `serverName` and stays valid for at least `minValidity`. The message states the days left and the `notAfter` date, or the verification error. |
| `systemd` | `unit`, `scope` | The unit is active. |
| `docker` | `container` | The container runs, and is healthy when it defines a healthcheck. |
| `command` | `command` (argv, no shell), `expectExit` (default 0) | The exit code matches. |
| `heartbeat` | `grace` | `POST /api/v1/heartbeats/{resource}/{check}` arrived within interval plus grace. |
| `prometheus` | `url`, `query`, `op` (`>`, `>=`, `<`, `<=`, `==`, `!=`), `threshold` | The instant query satisfies the comparison. |

- Check health is `down` if a critical check is down, else `degraded` if a non-critical check is down, else `unknown` until every critical check has a first result, else `healthy`. Paused checks do not count.
- For machines and routers, check health is combined with native health ([resources.md](resources.md#state-and-health)).
- After a restart, a status older than twice the interval reads as unknown until a fresh result arrives.
- Each run stores a short message (`status 200`, `unit is inactive`, `exit code 0` or the error). Status changes, not individual runs, become `check.changed` and `health.changed` signals and timeline entries.
- Raw results are kept 7 days and one-minute rollups 90 days (`LCM_MONITOR_RAW_RETENTION`, `LCM_MONITOR_ROLLUP_RETENTION`). The console's latency charts and uptime figures read them ([operations.md](operations.md#configuration)).

### Alerts from other monitors

`POST /api/v1/hooks/alerts/{source}` accepts Alertmanager and a generic JSON format (the payloads are parsed in `internal/monitor/alert`). Use an `ingest` token for these senders.

- The alert's resource comes from the first alert label listed in `LCM_ALERT_RESOURCE_LABELS` (default `lcm_resource`, `resource`, `lcm_service`, `service`). Any resource type can receive alerts.
- Firing alerts show on the resource and become `alert` signals that policies can react to.

## Service output

The console can show the last lines a local service printed itself, for finding out why a check fails. It is read on demand, never followed, and holds nothing but the text.

| Runtime | Source | Read with |
|---|---|---|
| `systemd`, `user` scope | `journal` | `journalctl --user -u <unit> -n N -o short-iso --no-pager` as the `lcm` account |
| `systemd`, `system` scope | `journal` | The deploy helper, for a unit listed in `components.journal` |
| `docker` | `docker` | `docker logs --tail N --timestamps <container>` |
| `compose` | `compose` | `docker compose -p <project> -f <file> logs --no-color --tail N --timestamps` |
| `managed` with a process | `journal` | The deploy helper, for the service's units (every instance together unless one is named) |
| `command`, `external`, static content | none | Refused: LCM has no output of its own to read |

- `GET /api/v1/resources/{resource}/output?lines=N[&instance=NAME]` ([api.md](api.md#resources-and-operations)) needs an admin token. `lines` is 1 to 500 (default 200). The answer is `source`, `lines` and `truncated`; a line has the source's own timestamp where the source writes one.
- The answer is bounded: a line is cut at 2000 bytes, all lines together at 96 KiB (the oldest lines go first) and a read runs for at most 30 seconds. Control characters and escape sequences are removed. `truncated` says that anything was cut or left out. There is no follow mode and no time-range search.
- The text is the service's own and is shown unfiltered; it may hold secrets. LCM does not store it and does not write it to its logs, errors or audit entries. The audit log records `service.output` with who read which resource, how many lines were asked for and returned, and the source.
- The names given to the commands come only from the validated runtime configuration; a document cannot add arguments.
- Docker and the user-scope journal need no grant beyond what the resource already has: the `lcm` account in the `docker` group, or the user's own units ([resources.md](resources.md#management-items), item `output`).
- A system-scope unit LCM does not deploy needs a root grant, because a plain journal read is not allowed for `lcm`. `sudo bin/lcm host journal <unit>` lists the unit in `components.journal` ([host-components.md](host-components.md#journal-grants)). Without it the read answers 409 with that command, and the resource's *Config* tab shows the item *Read service output* as waiting with the same command.
- A managed service needs nothing more than its `run` grant.

The console shows the block on the *Records* tab of a service and links to it from the failing checks of the overview ([console.md](console.md#records-tab)). When a check fails, read the output first, then see [operations.md](operations.md#troubleshooting).

## Timeline

Each resource name has a timeline, written by the component that made the change. For services it holds:

- `config.changed`: document versions and phase changes.
- `lifecycle.changed`, `deployment`, `action`, `backup`, `job`.
- `check.changed`, `health.changed`, `alert`.

The timeline is keyed by name, so it continues across incarnations ([resources.md](resources.md#identity-and-phases)). It is a log for people and is kept for `LCM_TIMELINE_RETENTION`; the audit log is the record of who did what. Where the console shows it: [console.md](console.md#history).
