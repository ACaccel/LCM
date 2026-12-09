English | [繁體中文](zh-TW/cli.md)

# CLI

`lcm` is both the server and its command-line client. This page lists every command and flag; run `lcm <command> -h` for the flags of one command, or `lcm help` for the overview.

Server settings are environment variables, listed in [operations.md](operations.md#configuration). Document formats are described in [resources.md](resources.md#document) and [policies.md](policies.md). The HTTP API behind the client commands is in [api.md](api.md).

## Connection and authentication

The client commands `apply`, `export`, `validate`, `get`, `resource`, `policy`, `source` and `run` talk to a running server over the API. Every other command works on local files or on the data directory ([Local commands](#local-commands)).

Flags may stand before or after positional arguments, as in `lcm run web-deploy --wait`.

| Setting | Flag | Environment | Default |
|---|---|---|---|
| Server URL | `--server` | `LCM_SERVER` | `http://127.0.0.1:7800` |
| Token file | `--token-file` | `LCM_TOKEN_FILE` | `~/.config/lcm/token` when it exists |
| Token value | none | `LCM_TOKEN` | none |

The token is never a flag value, so it stays out of the process list and shell history. LCM looks for it in this order, and the first source that is set wins:

1. The file named by `--token-file`.
2. `LCM_TOKEN`.
3. The file named by `LCM_TOKEN_FILE`.
4. `~/.config/lcm/token`, when `HOME` is an absolute path and the file exists. `lcm host apply` writes the operator's token here ([install.md](install.md#first-login)).

A token file holds the token on its first non-empty line. It must be a regular file and must not be accessible to other users: a file with any permission bit for "other" is refused with a hint to run `chmod 600`.

Create a token in the console (*Settings > API tokens*) or locally:

```sh
bin/lcm token create --name cli > token && chmod 600 token
```

Server errors are printed as one line. A validation failure (422) lists each issue below it as `path: message`.

## Server and admin commands

| Command | Purpose |
|---|---|
| `lcm serve [flags]` | Run the HTTP server. Every setting of [operations.md](operations.md#configuration) has a flag of the same meaning; `lcm serve -h` lists them. A flag overrides its environment variable. |
| `lcm admin set-password [--username admin] [--data-dir dir]` | Create the admin user or change its password. On a terminal it prompts twice without echo (minimum 8 characters); when stdin is piped it reads one line. |
| `lcm token create --name <name> [--scope admin\|ingest] [--data-dir dir]` | Create an API token and print it once on standard output. The default scope is `admin`; `ingest` tokens may only call the alert, heartbeat, webhook and security-event endpoints ([api.md](api.md#authentication)). |
| `lcm token list [--data-dir dir]` | List tokens: ID, name, scope, created, last used, status (`active` or `revoked`). |
| `lcm token revoke <id> [--data-dir dir]` | Revoke a token. |
| `lcm version` | Print version information (also `lcm --version`). |
| `lcm storage-schema [--data-dir dir]` | Print the storage schema version this binary supports. With `--data-dir`, print the version the database in that directory has reached; this form only reads and never creates or migrates a database. [`lcm host upgrade`](#host-upgrade) uses it to compare builds. |

`lcm serve` stops on SIGINT or SIGTERM. It waits up to 10 seconds for running policy nodes; interrupted runs resume at the next start.

## Host commands

`lcm host` installs and maintains the host components ([install.md](install.md), [host-components.md](host-components.md)). All of them except `host status` must run as root, from a reviewed build of this repository. The commands that change the machine (`apply`, `upgrade`, `cert`, `ingress`) also handle `SIGHUP` and ignore a closed terminal, so a dropped SSH session does not stop a change halfway.

Commands with `--check` change nothing, report what would change, and exit with status 3 while something is pending ([Exit status and output](#exit-status-and-output)). Except `host status` and `host security`, every command takes `--config path` for the host configuration file (default `/etc/lcm/host.json`).

### host init

Writes the host configuration ([install.md](install.md#host-configuration)). It never replaces an existing file.

```sh
sudo bin/lcm host init --operator alice --deploy --backup-dir /var/backups/lcm
```

| Flag | Default | Meaning |
|---|---|---|
| `--operator <user>` | the user who ran `sudo` | Administrator account that owns the toolchains and gets the first API token. Required when `SUDO_USER` is not set. |
| `--repository <url>` | the LCM repository | Repository LCM deploys itself from (https, no credentials). |
| `--go-root <dir>`, `--node-root <dir>` | `~OPERATOR/.local/go`, `~OPERATOR/.local/node` | Go and Node.js toolchains to copy. |
| `--ts-port <port>` | `9443` | HTTPS port of `tailscale serve`. |
| `--machine-power` | off | Install the machine power helper ([host-components.md](host-components.md#machine-power-helper)). |
| `--security-machine-id <id>` | none | Install the security component for the Machine with this immutable ID ([host-components.md](host-components.md#security-component)). |
| `--deploy` | off | Install the deploy helper and the build account that `managed` services need ([host-components.md](host-components.md#deploy-helper)). |
| `--backup-dir <dir>` | none | Directory where service backups are kept. Needs `--deploy`. |
| `--backup-tool NAME=PATH` | none | Database tool the backup worker may run, such as `pg_dump=/usr/bin/pg_dump`. Repeatable; needs `--backup-dir`. |
| `--runtime NAME=DIR` | none | Runtime managed services may use, such as `node24=/home/alice/.local/node`. Repeatable. |
| `--ingress-domain <domain>`, `--ingress-email <email>` | none | Enable the ingress component ([host-components.md](host-components.md#ingress)). The two go together. |
| `--ingress-webroot <dir>` | `/var/www/lcm-acme` | ACME webroot. Needs `--ingress-domain`. |
| `--config <path>` | `/etc/lcm/host.json` | File to write. |

### host apply

```sh
sudo bin/lcm host apply [--check] [--config path] [--replace-binary] [--remove]
```

Installs LCM's host components, or converges them with the files embedded in this binary ([install.md](install.md#rerun-and-check)). On a fresh database it asks for the console's admin password when stdin is a terminal; otherwise it prints the `admin set-password` command to run later.

| Flag | Meaning |
|---|---|
| `--check` | Report what would change; exit 3 while changes or manual actions are pending. |
| `--replace-binary` | Install this executable as `/usr/local/bin/lcm` even if one is installed. |
| `--remove` | Remove the security component when `components.security` is `null` in the configuration. Its baseline, reports and journal are kept. |

### host upgrade

```sh
sudo bin/lcm host upgrade [--check] [--config path] [--allow-older]
```

Upgrades across a storage schema change with a backup set, a migration check with automation off, and automatic rollback ([operations.md](operations.md#upgrade)). `--check` changes nothing and exits 3 when an upgrade would run. `--allow-older` installs this build even if its commit is older than the installed binary's.

### host allow

```sh
sudo bin/lcm host allow <service> --port N [--runtime R]... [--input NAME=PATH]... \
    [--route PREFIX [--static DIR | --publish] [--external]] \
    [--instance NAME[:PORT]]... [--instance-group NAME=GROUP]... \
    [--group G]... [--after UNIT]... [--wants UNIT]... [--check] [--config path]
```

Adds or updates a service in the deploy allowlist of `host.json` and creates its account and directories ([host-components.md](host-components.md#deploy-helper)). The entry is replaced as a whole, so repeat every flag you still want.

| Flag | Meaning |
|---|---|
| `--port N` | Port the service listens on, on `127.0.0.1` (1024-65535). Optional with `--external --static`, and with `--publish` for a service that only publishes static content. Excludes `--instance`. |
| `--runtime R` | Runtime of the host configuration the service may use. Repeatable. |
| `--input NAME=PATH` | Read-only build input. Repeatable. |
| `--route PREFIX` | Publish the service through the ingress at this path prefix (`/` or ending with `/`). |
| `--static DIR` | Root-owned directory the route serves. Needs `--route`. |
| `--publish` | The route serves the service's publish directory `/opt/<service>/www`, where the deploy helper publishes static content ([services.md](services.md#static-content)). Needs `--route`; not with `--external`; the only `--static` a managed service may have. |
| `--external` | LCM does not own the service's process or accounts; only the route is granted. Needs `--route`. |
| `--instance NAME[:PORT]` | Instance the service runs as `<service>@NAME.service` ([services.md](services.md#instances)). Repeatable; replaces `--port`; not with `--external`. |
| `--instance-group NAME=GROUP` | Supplementary group of one instance's unit. The instance must be given with `--instance`. |
| `--group G` | Supplementary group of every unit of the service (a dedicated system group). Repeatable. |
| `--after UNIT`, `--wants UNIT` | System units the service's units start after, or pull in, such as `db.service`. Repeatable. |
| `--check` | Report what would change; exit 3 while changes are pending. |

One of `--port`, `--instance`, `--publish`, or `--external` with `--static` is required.

### host status

`lcm host status` compares the installed host files with this build ([operations.md](operations.md#component-status)). It runs as any user and only reads; rendering the ingress site needs root.

### host cert and host ingress

| Command | Purpose |
|---|---|
| `lcm host cert issue` | As root: obtain the ingress domain's first certificate with certbot's webroot authenticator, then serve HTTPS ([host-components.md](host-components.md#ingress)). |
| `lcm host ingress revert [--check]` | As root: remove LCM's nginx site and enable the adopted hand-made site again. `--check` changes nothing and exits 3 while changes are pending. |

### host security

`lcm host security cleanup|revert (--check|--apply) [--transaction id]` runs as root. `cleanup` removes the known leftovers of installers the security component replaced. `revert` undoes the security installer's last recorded transaction (`--transaction` names another one), including the sudoers rule and settings around an installation it removes ([host-components.md](host-components.md#security-component)). Give exactly one of `--check` and `--apply`.

## Document commands

`-f` takes a file or a directory and may be repeated; `-` reads standard input. A directory is searched recursively for `*.yaml` and `*.yml` files in name order, skipping `*.test.yaml` and `*.test.yml`. A file may hold several documents separated by `---`.

| Command | Purpose |
|---|---|
| `lcm apply -f <file\|dir> [-f ...] [--dry-run] [--force]` | Apply Resource, Policy and Module documents. Prints the result and a diff per document, then a summary. `--dry-run` validates and shows the changes without applying them. `--force` also applies resources a config source owns; they stay owned and show as drifted ([policies.md](policies.md#policy-as-code)). |
| `lcm validate -f <file\|dir> [-f ...]` | Check documents on the server without applying them. |
| `lcm export [kind[/name]]` | Print documents as YAML. `kind` is `resource`, `policy` or `module`; without an argument, everything. |
| `lcm convert -f <file\|dir> [-f ...]` | Print `lcm/v1` documents converted to `lcm/v2`. Runs offline, needs no server or token. Warnings go to standard error. See [policies.md](policies.md#converting-lcmv1-documents). |

`apply` reports one action per document: `create`, `update`, `unchanged`, `skipped` or `failed`. `apply` exits 3 when any document was skipped or failed, `validate` when any document is invalid, and `convert` when any document could not be converted.

### Reading state

`lcm get <kind> [name]` lists or shows objects.

| Kind | Columns | Notes |
|---|---|---|
| `resources` | name, type, adapter, phase, state, health, version | `--type service\|machine\|router` filters. `@<id>` selects any incarnation, including an archived one. |
| `policies` | name, version, deployed, paused, triggers, last run, managed by | |
| `runs` | id, policy, version, status, mode, created, error | |
| `locks` | name, owner, acquired, expires | Listing only. |
| `sources` | name, repo, branch, path, interval, enabled, last sync, commit, error | Config sources. |
| `connections` | name, type, allowed actions, allowed resources, used by | Read only; see [resources.md](resources.md#connections). |
| `backups <resource>` | backup ID, kind, started, outcome, restorable, size | Backup sets of a service. The ID is the `--backup-id` of `restore`. |

| Flag | Default | Meaning |
|---|---|---|
| `-o table\|json\|yaml` | `table` | Output format. `json` and `yaml` keep the API's field names. |
| `--limit n` | 100 (50 for `runs`) | Maximum number of items. When more exist, the command says so on standard error. |
| `--type t` | none | Resource type filter; applies to `resources` only. |

## Resource commands

`lcm resource <command> <name> [flags]` acts on one resource. Output is JSON by default; `-o yaml` switches it.

| Command | Applies to | Purpose |
|---|---|---|
| `action <name> <action>` | service | Run a lifecycle action: `deploy`, `rollback`, `start`, `stop`, `restart`, `backup`, `restore`, `run-job`, `apply-route`. See [services.md](services.md#lifecycle-states-and-actions). |
| `group-action <action> --label k=v ...` | services | Run one action on every matching service in dependency order ([resources.md](resources.md#group-actions)). |
| `observe <name>` | machine, router | Collect a read-only observation. |
| `history <name>` | machine, router | Read stored observations. |
| `events <name>` | machine, router | Read stored events. |
| `capabilities <name>` | machine, router | Show durable operations and their prerequisites. |
| `maintenance <name> [preview\|enter\|exit]` | machine | Without a word, read the current maintenance; `preview` shows what entering would affect; `enter` and `exit` are writes. |
| `reboot <name>` | machine, router | Submit a reboot request. Acceptance is not completion ([routers.md](routers.md#reboot)). |
| `shutdown <name>` | machine | Submit a graceful-shutdown request. Acceptance is not completion. |
| `operations <name>`, `operation <name> <id>` | machine, router | List durable operations, or read one. |
| `resolve <name> <id>` | machine, router | Close an operation whose outcome is unverified. It does not exit maintenance. |
| `retire`, `resume`, `unmanage <name>` | all | Change the management phase ([resources.md](resources.md#identity-and-phases)). Retiring a running service stops it first when its runtime can. |
| `rebind-identity <name>` | machine | Accept the device identity the machine reports now as the expected one, after its database was restored on other hardware. Only while the identity reads as changed ([machines.md](machines.md#changed-device-identity)). |
| `impact <name>` | all | Show the resources that depend on this one or are controlled through it. |

### Flags

| Flag | Default | Meaning |
|---|---|---|
| `--version v` | current | For writes: the document version to apply to (`If-Match`), read from the server when omitted. For `action deploy`: the commit to deploy. |
| `--reason r` | none | Reason for a phase, maintenance, power or resolve write. Required, at most 1000 bytes, without NUL or CR. |
| `--confirm <name>` | none | Exact name of the target resource. Required for writes. |
| `--yes` | off | Proceed without asking after the command printed what it affects. Never accepts an impact. |
| `--acknowledge-impact` | off | Accept the impact on dependents and control dependents of a disruptive action. |
| `--idempotency-key k` | generated | Key of a power request. |
| `-o json\|yaml` | `json` | Output format. |
| `--limit n`, `--cursor c` | 100, none | Page size (1-199) and the opaque cursor of the previous page, for `history`, `events` and `operations`. |
| `--from t`, `--to t`, `--step d` | none | `history` only; see [History ranges](#history-ranges). |
| `--job j` | none | Job to run (`action run-job`; also `group-action`). |
| `--backup-id id` | newest | Backup set to restore (`action restore`). |
| `--instance name` | none | Start, stop or restart one instance ([services.md](services.md#instances)). |
| `--restore-users` | off | `action restore` also restores the MongoDB users and roles, replacing every account of the mongod instance. Needs `--confirm <name>`; prints the plan and asks, unless `--yes`. |
| `--dry-run` | off | Print the plan and impact of an action without performing it. |
| `--wait` | off | Wait for an action to finish; exit 1 when it failed. |
| `--label k=v`, `--type service` | none | Selector of `group-action`. `--label` is required and repeatable; services are the only type it runs. |

### Confirmation and impact

Writes are `maintenance enter`, `maintenance exit`, `reboot`, `shutdown`, `resolve`, `retire`, `resume`, `unmanage` and `rebind-identity`. They need `--reason` and `--confirm <name>`, and the CLI reads the current document version unless `--version` is given. The confirmation and recovery rules are in [machines.md](machines.md#maintenance-and-power-requests).

`reboot`, `shutdown`, `maintenance enter`, `retire`, `unmanage` and `rebind-identity` print what they affect (impact, known workloads, the active maintenance, or the identity change) on standard error and ask `Proceed? [y/N]`. When stdin is not a terminal they refuse unless `--yes` is given.

A disruptive action (stop, restart, deploy, rollback, restore, run-job, retiring a service, reboot, shutdown) on a resource that others depend on, or are controlled through, prints that impact first. Then:

- On a terminal, answering `y` accepts the impact too.
- In a script, or with `--yes`, the command is refused unless `--acknowledge-impact` is given. Review the impact first with `impact` or `--dry-run`.

### Power requests

A power request prints its idempotency key and the document version before it is sent. The CLI generates the key (`cli-` and 32 hex digits); a key you give must be 1-128 characters, start with a letter or digit, and otherwise contain only letters, digits, `_`, `.`, `:` or `-`.

If the response is ambiguous, inspect `operations` and retry only with the same `--idempotency-key` and `--version`: a new key could request a second operation. No command cancels a power request once the OS or router accepted it. The command exits 1 when the operation ended `failed` or `cancelled`.

### History ranges

`lcm resource history <name> [--from t] [--to t] [--step d] [--limit n] [--cursor c]` reads stored observations.

- `--from` (inclusive) and `--to` (exclusive) are RFC 3339 times, such as `2026-11-05T00:00:00Z`; `--from` must be before `--to`.
- `--step` keeps the newest snapshot of each interval; it is a duration of at least `1s`, such as `5m`.
- With any of the three, results are newest first and `nextCursor` continues backwards. Without them, results are oldest first.

## Policy and run commands

| Command | Purpose |
|---|---|
| `lcm run <policy> [--trigger id] [--event json] [--dry-run] [--wait]` | Start a policy run. `--trigger` names the trigger node (default: the policy's only `trigger.manual` node); `--event` is a JSON event handed to it; `--dry-run` runs without effects, so nodes that act only report what they would do; `--wait` follows the run, prints each node's status and exits 1 unless it succeeded. |
| `lcm policy pause <name>` | Stop the policy's triggers from starting runs. Active runs continue. |
| `lcm policy resume <name>` | Let the triggers start runs again. |

## Config source commands

`lcm source <command>` manages config sources, the Git repositories LCM syncs ([policies.md](policies.md#policy-as-code)).

| Command | Purpose |
|---|---|
| `source add --name <n> --repo <url> [--branch b] [--path p] [--interval d] [--enabled=false]` | Register a source. `--interval` is a duration from `10s` to `24h`. Flags left out take the server defaults. |
| `source delete <name>` | Remove a source and its clone. Documents it owned keep their content and are released. |
| `source sync <name> [--wait]` | Request a sync now. `--wait` follows it and exits 1 when it failed. |
| `source release <resource\|policy\|module> <name>` | End the Git ownership of one document. It keeps its content and later syncs no longer touch it. |

## Local commands

These commands do not use the API:

| Command | Works on |
|---|---|
| `admin set-password`, `token create\|list\|revoke` | The database in the data directory. |
| `storage-schema` | The binary, or with `--data-dir` the database (read only). |
| `convert` | Input files only. |
| `host ...` | Host files and `host.json` ([Host commands](#host-commands)). |

`admin` and `token` open the database directly, so local filesystem access to the data directory is administrator access. They read the same `LCM_*` configuration as `serve` and fail on an invalid value. Run them as the account that owns the data directory, with `--data-dir` when it is not the default `./data`:

```sh
sudo -u lcm /usr/local/bin/lcm admin set-password --data-dir /var/lib/lcm
```

- They are recorded in the audit log with the actor `system` and the source `cli`.
- They never migrate an existing database. When its schema differs from the binary's (compare `lcm storage-schema`), they refuse and change nothing. Start the server first, which migrates at startup, or use the binary of the running server.
- On a fresh install, with no tables in the data directory, `admin set-password` creates and migrates the database.

Three more entry points exist for the host components and are not for interactive use: `lcm machine-helper` and `lcm deploy-helper` read one request on standard input from their root-owned wrappers ([host-components.md](host-components.md)), and `lcm backup-worker <input> <output>` is the unprivileged process the deploy helper starts for backups. They accept no other arguments.

## Exit status and output

| Status | Meaning |
|---|---|
| `0` | Success. |
| `1` | Server or runtime error, including a failed run, action or sync with `--wait`, and `host apply` finding differences that need manual action. |
| `2` | Usage error. The message is followed by the usage text. |
| `3` | The command ran but documents were invalid or not applied (`apply`, `validate`, `convert`), or a `--check` command found changes pending (`host apply`, `host upgrade`, `host allow`, `host ingress revert`, `host security`). |

Tables are plain aligned columns without colour, and times are shown in local time. Errors go to standard error as `lcm: <message>`.
