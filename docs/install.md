English | [繁體中文](zh-TW/install.md)

# Install

How to install LCM on a host, bring it up to date with `lcm host apply`, join other machines to it, and remove it again. For running an installed host see [operations.md](operations.md); for the optional root components see [host-components.md](host-components.md); to move an existing host to another machine see [migration.md](migration.md). To try LCM on your own machine without a host installation see the [quick start](../README.md#quick-start).

Examples use `alice` as the operator account, `example.org` as the domain and `<svc>` as a managed service.

## Overview

Tailscale is optional. The standard installation publishes the console on the tailnet with `tailscale serve`. An installation made with `--no-tailscale` installs no proxy: the console stays on `127.0.0.1:7800` and reaching it (an SSH tunnel, your own reverse proxy, the [ingress component](host-components.md#ingress)) is up to you; see [Remote access](#remote-access). Tailscale only decides who can reach the console: remote machines can report to LCM without it through the [agent channel](operations.md#agent-channel).

`lcm host apply` installs LCM on a systemd host, publishes the console with `tailscale serve` unless the host configuration has no `tailscale` entry, and lets LCM deploy itself from `main` afterwards. It installs the host files embedded in the binary (the reviewed files in [`deploy/`](../deploy/)) as described by the root-owned [host configuration](#host-configuration), and can be rerun at any time.

LCM runs as the unprivileged system account `lcm`. The standard installation grants that account exactly one root command, [`self-install`](#self-deploy).

### Optional components

Four components are off by default and switched on in the host configuration. Each is described in [host-components.md](host-components.md) or [security.md](security.md).

| Component | Host configuration | Described in |
|---|---|---|
| Machine power helper | `components.machinePower` | [host-components.md](host-components.md#machine-power-helper) |
| Security component | `components.security` | [host-components.md](host-components.md#security-component), behavior in [security.md](security.md) |
| Deploy helper (managed services, service backups) | `components.deploy`, `runtimes`, `backup`, `services` | [host-components.md](host-components.md#deploy-helper) |
| nginx ingress | `components.ingress` | [host-components.md](host-components.md#ingress) |

### Prerequisites

- Linux with systemd, `sudo`, `git`, `curl`, `make`, and `jq` (needed by `seed.sh` and `--ts-host`). The optional components assume a Debian or Ubuntu family host: the ingress site follows Debian's nginx layout (`sites-available` and `sites-enabled`) and the security component installs its packages with `apt-get`.
- An operator account that is not root.
- Go 1.26+ and Node.js 24 toolchains, by default in the operator's `~/.local/{go,node}`. They build LCM and are copied to `/opt/lcm/toolchain` for self-deploy.
- Tailscale, signed in with HTTPS certificates enabled, unless you install with `--no-tailscale`: the console is published with `tailscale serve`, and `host apply` refuses to run without the `tailscale` command when the host configuration has a `tailscale` entry. Without Tailscale there is no proxy and no tailnet name.
- A public repository to deploy from (the `repository` key, see [Self-deploy](#self-deploy)): neither the clone nor the CI check uses credentials.

Needed only for optional components:

| Component | Needs |
|---|---|
| Ingress | `nginx`, `certbot`, DNS of the domain pointing at this host, ports 80 and 443 reachable |
| Security component | `python3` and `apt` access (it installs `auditd` and `aide`) |
| Deploy helper, typed backups | `pg_dump`/`pg_restore` and `mongodump`/`mongorestore`/`bsondump` for `postgres` and `mongodb` sources (`sqlite` and `files` need nothing); runtime directories (for example a Node.js tree) for the `runtimes` of managed services |

## Minimal install

The shortest path to a running console with self-deploy and none of the optional components. It needs the [prerequisites](#prerequisites) except those listed for optional components.

1. Build as the operator. Clone LCM from a reviewed source and run `make build`.
2. Install, as root:

   ```sh
   sudo deploy/bootstrap.sh
   ```

   On the first run it writes the [host configuration](#host-configuration) with the defaults (`lcm host init`, operator taken from `$SUDO_USER`), then installs everything (`lcm host apply`). Add `--no-tailscale` to install without Tailscale. `--check` first shows what would change. `host apply` validates everything before it changes anything; on a validation error nothing is changed. What `apply` does is listed under [What host apply does](#what-host-apply-does).
3. Set the console's admin password when `apply` asks, and note where the first API token went ([First login](#first-login)).
4. Seed the self-deploy service and policy, as the operator:

   ```sh
   deploy/seed.sh
   ```

   It reads `repository` from the host configuration, applies the self-deploy service and policy, and records a first deployment; see [Install a new host](#install-a-new-host) step 5 for details.
5. Open `https://<host>:9443`, where `<host>` is the node's tailnet name, and log in as `admin`. Without Tailscale the console is `http://127.0.0.1:7800` on the host itself, for example through `ssh -L 7800:127.0.0.1:7800 <host>`.
6. Verify: `sudo bin/lcm host status` reads `up to date` for every component, and `curl http://127.0.0.1:7800/api/v1/health` returns `{"status":"ok",...}`.

The console then lists LCM itself and nothing else. Continue with [Install a new host](#install-a-new-host) to add the machine, managed services and optional components.

## Install a new host

The full path from a fresh machine to a running console with the self-deploy service, optional components and managed services. Steps 1 to 5 are the [Minimal install](#minimal-install) with `host init` run separately so that you can pass flags; steps 6 to 11 register the machine, deploy services and install optional components, so skip the ones you do not use. Run steps as the account noted at each step; root runs only a build of a reviewed checkout (see [Rerun and check](#rerun-and-check)).

1. Build as the operator. Clone LCM from a reviewed source and run `make build`.
2. Write the host configuration, as root:

   ```sh
   sudo bin/lcm host init --operator alice
   ```

   Add `--deploy`, `--backup-dir /var/backups/lcm-services`, `--backup-tool NAME=PATH`, `--runtime NAME=DIR` and `--ingress-domain`/`--ingress-email` as the host needs ([Keys](#keys)); each is only for the optional component it names. Edit the other ingress settings afterwards with `sudoedit /etc/lcm/host.json`. Leave `components.security` `null` until step 10. Review the file.

3. Check what would change, then install:

   ```sh
   sudo bin/lcm host apply --check
   sudo bin/lcm host apply
   ```

   `sudo deploy/bootstrap.sh` does steps 2 and 3 in one run, with its default or listed flags only (`--help`). `host apply` validates everything before it changes anything; on a validation error nothing is changed, so fix `host.json` and rerun. What `apply` does is listed under [What host apply does](#what-host-apply-does).

4. Set the console's admin password when `apply` asks, and note where the first API token went ([First login](#first-login)).
5. Seed the self-deploy service and policy, as the operator:

   ```sh
   deploy/seed.sh
   ```

   It reads `repository` from the host configuration (`LCM_HOST_CONFIG`, default `/etc/lcm/host.json`) and stops before changing anything when it is missing or invalid. It applies the optional [monitoring-only services](#monitoring-only-services) of a local inventory, applies the self-deploy service [`deploy/lcm-self.service.yaml`](../deploy/lcm-self.service.yaml), records a first deployment of the current `main` of that repository if there is none (a rollback needs one), and applies the policy [`deploy/lcm-auto-deploy.yaml`](../deploy/lcm-auto-deploy.yaml).

   Both documents are applied as rendered copies with the repository substituted; the tracked files stay unchanged. The policy sends no notifications unless you configure them ([Self-deploy notifications](#self-deploy-notifications)). `seed.sh` can be rerun; unchanged documents stay unchanged. The backup of LCM's own database needs no seed step: the server deploys the policy `lcm-backup` itself at its first start ([operations.md](operations.md#self-backups)).

Steps 6 to 11 add the machine, services and optional components.

6. Register the host as a machine with `lcm apply -f workstation.yaml` (see [machines.md](machines.md#registration-and-configuration)) and note its immutable ID: `lcm get resources workstation -o json`, field `id`.
7. For each managed service (needs the deploy helper), as root, grant it and put its secrets in place:
   1. `sudo bin/lcm host allow <svc> --port 3200 --runtime node24 --route /<svc>/ --check`, then the same command without `--check` (grants and routes; see [host-components.md](host-components.md#deploy-helper)).
   2. Put the service's secrets in `/etc/<svc>/env` (root:`<svc>` 0640, created empty by `allow`) and, for instances, `/etc/<svc>/<instance>.env`. Secrets never go into documents or backup sets.
   3. Create the empty databases of `postgres` and `mongodb` sources, with their users.

8. Apply the Resource and Policy documents. Run `lcm apply -f <dir>` from a checkout.
9. Deploy each service: `lcm resource action <svc> deploy --wait`. Add `--version <commit>` to deploy a known commit instead of the branch head. The first deploy writes the unit, builds and starts it.
10. Optional components:
    - Ingress: check the rendered site with `sudo bin/lcm host apply --check`. When the domain resolves to this host, obtain the first certificate with `sudo bin/lcm host cert issue`. To replace a hand-made nginx site follow the cutover in [host-components.md](host-components.md#ingress).
    - Security component: set `components.security.machineId` to the ID from step 6, then run `sudo bin/lcm host apply --check` and `sudo bin/lcm host apply`. Afterwards review the host and accept the AIDE baseline locally; `apply` never does (see [host-components.md](host-components.md#security-component)). If other projects on this host keep root deploy tooling outside LCM, list its paths in `components.security.watch.deploy`.
11. Verify:
    - `sudo bin/lcm host status`: components read `up to date` (as a plain user the root-only files read `unknown`).
    - `lcm get resources`: services are `healthy`.
    - `curl http://127.0.0.1:7800/api/v1/health` returns `{"status":"ok",...}`.
    - Each route answers over HTTPS.

### What host apply does

`host apply` runs these steps in order and prints one line per result ([Rerun and check](#rerun-and-check)):

1. Creates the `lcm` account and the directories, and writes `lcm.env` if it is missing.
2. Copies the toolchains. Links that leave a toolchain and entries not owned by root or the operator are refused; the copy is checked as `lcm` before it replaces the previous one.
3. Installs the binary, only when none is installed (`--replace-binary` forces it), then `self-install`.
4. Installs the sudoers rule, validated with `visudo -c` and removed again when that fails.
5. Installs the unit, verified with `systemd-analyze verify`; the previous unit is restored when that fails.
6. Clones `work/lcm` over HTTPS as `lcm`, enables and starts the service (restarting it when the unit changed) and waits up to 60 s for health.
7. Installs the enabled optional components: machine power, the deploy helper, ingress, then security.
8. When `~/.config/lcm/token` of the operator is missing, creates an admin API token and has the operator's own process write it there (mode 0600).
9. Adds the `tailscale serve` handler last, unless the host configuration has no `tailscale` entry. It refuses a port that something else uses.

### Installed files

| Path | Owner, mode | Contents |
|---|---|---|
| `/var/lib/lcm/` | `lcm` 0750 | Data directory (`lcm.db`, `secrets/`, `backups/` with LCM's own daily backups, which can live on another disk: [Backup location](operations.md#backup-location)), `work/` (build checkouts; `work/lcm` is LCM's own, used for self-deploy), `cache/` (Go and npm caches of its builds) |
| `/etc/lcm/host.json` | root 0644 | [Host configuration](#host-configuration) of `lcm host apply` |
| `/etc/lcm/lcm.env` | root:`lcm` 0640 | Server settings ([`deploy/lcm.env`](../deploy/lcm.env), see [operations.md](operations.md#configuration)); written only when missing |
| `/opt/lcm/toolchain/{go,node}` | root | Copies of the Go and Node.js toolchains that self-deploy builds with |
| `/usr/local/bin/lcm`, `lcm.prev`, `lcm.failed` | root 0755 | Installed binary, the one it replaced, and the last one a verification rejected |
| `/usr/local/libexec/lcm/self-install` | root 0755 | [`deploy/self-install`](../deploy/self-install) |
| `/etc/sudoers.d/lcm` | root 0440 | [`deploy/sudoers`](../deploy/sudoers): lets `lcm` run exactly `self-install /var/lib/lcm/work/lcm/bin/lcm` |
| `/etc/systemd/system/lcm.service` | root 0644 | [`deploy/lcm.service`](../deploy/lcm.service) |
| `https://<host>:9443` | `tailscale serve` | Tailnet-only HTTPS proxy to `http://127.0.0.1:7800`; absent without Tailscale |

### Monitoring-only services

`seed.sh` can also register services that LCM only watches. It reads `${LCM_SEED_INVENTORY:-$HOME/.config/lcm/seed-inventory}`; without that file it registers none.

1. Copy [`deploy/seed-inventory.example`](../deploy/seed-inventory.example) to that path.
2. Edit it: one entry per line, `service NAME UNIT_REGEX [HTTP_URL]` for systemd units or `container NAME CONTAINER [HTTP_URL]` for a docker container. `#` starts a comment.
3. Run `deploy/seed.sh`. It validates every entry before it changes anything: names match `^[a-z0-9-]{1,63}$` and are not `lcm`, there are no duplicates, and URLs are `http(s)://` without credentials.

Each entry becomes one service resource with adapter `external` and no policies. LCM only monitors it, so start, stop and restart are disabled (see [services.md](services.md#runtimes)).

- Long-running units matching the regex get critical `systemd` checks; oneshot units are represented by their timer as non-critical checks.
- An `http` check is added only when the URL answers at seed time.
- The docker check is added only when `lcm` is in the `docker` group. Bootstrap does not add it, because that group is root-equivalent.

## Host configuration

`/etc/lcm/host.json` says what `lcm host apply` installs. It holds no secrets and no host name; the tailnet name comes from `tailscale status`. `tailscale` may be `null` or absent: `host apply` then neither needs the `tailscale` command nor installs the proxy, and `host status` reports nothing about it.

- It must be a regular file owned by root and not writable by group or others, in root-owned directories that are not symbolic links and not writable by group or others.
- Decoding is strict: unknown, duplicate or differently cased keys and trailing data are refused.
- `lcm host init` writes a first file. It never replaces an existing one and validates the result as `host apply` does before it writes anything.
- Entries of `services` are added with `lcm host allow` (see [Deploy helper](host-components.md#deploy-helper)).
- `deploy/bootstrap.sh` passes only its own listed flags (`--help`) to `host init`; run `host init` directly for the other flags below.

A minimal file:

```json
{
  "operator": "alice",
  "repository": "https://github.com/ACaccel/LCM.git",
  "toolchains": {"go": "/home/alice/.local/go", "node": "/home/alice/.local/node"},
  "tailscale": {"port": 9443},
  "components": {"machinePower": false, "security": null}
}
```

A host with the deploy helper, typed backups, one runtime and an ingress site:

```sh
sudo bin/lcm host init --operator alice --deploy \
  --backup-dir /var/backups/lcm-services --backup-tool pg_dump=/usr/bin/pg_dump \
  --runtime node24=/home/alice/.local/node \
  --ingress-domain example.org --ingress-email ops@example.org
```

### Keys

| Key | `host init` flag (default) | Meaning |
|---|---|---|
| `operator` | `--operator` (`$SUDO_USER`) | Non-root administrator account: owns the toolchains to copy and gets the first API token |
| `repository` | `--repository` (`https://github.com/ACaccel/LCM.git`) | https URL without credentials that self-deploy clones into `work/lcm` and deploys from, branch `main` (see [Self-deploy](#self-deploy)) |
| `toolchains.go`, `toolchains.node` | `--go-root`, `--node-root` (`~OPERATOR/.local/{go,node}`) | Absolute toolchain directories. They and their ancestors must not be symbolic links, must be owned by root or the operator and writable by no one else. Copied to `/opt/lcm/toolchain` |
| `tailscale` | `--no-tailscale` (an object) | `null` or absent installs no tailnet proxy and needs no Tailscale; the flag cannot be combined with `--ts-port` |
| `tailscale.port` | `--ts-port` (`9443`) | HTTPS port of `tailscale serve`; with this entry LCM's own ports are 7800 and this one, which services may not use |
| `components.machinePower` | `--machine-power` (`false`) | Install the [machine power helper](host-components.md#machine-power-helper) |
| `components.security` | `--security-machine-id` (`null`) | `{"machineId": "<immutable Machine ID>", "watch": {"deploy": ["/opt/extra"]}}` installs the [security component](host-components.md#security-component). `watch` is optional and adds at most 32 absolute paths per category: `accounts`, `ssh`, `sudoers`, `cron`, `systemd`, `deploy`, `nginx` |
| `components.deploy` | `--deploy` (`false`) | Install the [deploy helper](host-components.md#deploy-helper) and the build account |
| `components.journal` | none; `lcm host journal` | System units whose journal the console may read for [service output](services.md#service-output); needs `components.deploy` ([Journal grants](host-components.md#journal-grants)) |
| `components.ingress` | `--ingress-domain` and `--ingress-email` together, optional `--ingress-webroot` (`null`) | The [ingress](host-components.md#ingress) site. The flags set `domain`, `tls.email` and `acmeWebroot`; listen addresses, HSTS, domain-level files, the site to adopt and the certbot key type are set by editing the file |
| `runtimes` | `--runtime NAME=DIR` (repeatable; none) | Named runtimes that managed services may use, such as `{"node24": "/home/alice/.local/node"}`. Names match `^[a-z][a-z0-9]{0,15}$`; directories are checked like `toolchains` and copied to `/opt/lcm/runtimes/<name>` |
| `backup.dir` | `--backup-dir` (none; needs `--deploy`) | Where typed backups of managed services are kept; see [Backup directory](#backup-directory) |
| `backup.tools` | `--backup-tool NAME=PATH` (repeatable; none; needs `--backup-dir`) | Paths of the database tools the backup worker runs; see [Backup tools](#backup-tools) |
| `services` | `lcm host allow` | The deploy allowlist, such as `{"web": {"port": 3200, "runtimes": ["node24"], "inputs": {"assets": "/srv/inputs/web/assets"}, "route": {"prefix": "/web/"}}}`. Grants and routes are described in [host-components.md](host-components.md#deploy-helper) and [host-components.md](host-components.md#ingress) |

The keys `extraPaths` and the instance keys `account`, `credentials`, `runtimeDir` and `module` are reserved and refused.

### Backup directory

`backup.dir` must be a directory of its own:

- Absolute, and not a system directory (`/`, `/var`, `/var/lib`, `/opt`, `/home`, ...).
- Not inside `/etc`, `/usr`, `/tmp` and the like.
- Not `/var/backups/lcm`, where `host upgrade` keeps its sets; use for example `/var/backups/lcm-services`.
- Not `/var/lib/lcm*`, `/var/cache/lcm-build` or `/opt/lcm`.
- Not overlapping a service's `/opt/<name>`, `/var/lib/<name>` or `/etc/<name>`, a runtime or an input.

`host apply` creates it as root 0700. An existing directory must already be root-owned 0700, because `apply` never changes the mode of one that exists. Without `backup.dir` the backup and restore operations of managed services are refused.

### Backup tools

`backup.tools` keys are `pg_dump`, `pg_restore`, `mongodump`, `mongorestore` and `bsondump` (a MongoDB users restore needs `bsondump`), for example `{"mongodump": "/opt/mongo/bin/mongodump", "mongorestore": "...", "bsondump": "..."}`.

- Each path is a clean absolute file named like its key, outside LCM's, the backups' and the services' trees.
- The setting is host-wide. A named tool is used instead of searching `/usr/bin` and `/usr/local/bin`, with no fallback when it cannot be trusted.

## First login

The console listens on `https://<host>:9443`, where `<host>` is the node's tailnet name (`tailscale.port` in the host configuration). Without Tailscale it listens on `http://127.0.0.1:7800` only.

1. When `host apply` created the database and runs in a terminal, it asks for the console's admin password (minimum 8 characters) with echo off and passes it to `lcm admin set-password` through a pipe. No process of another account gets the terminal.
2. Without a terminal `apply` skips the prompt. Set the password later: `sudo -u lcm /usr/local/bin/lcm admin set-password --data-dir /var/lib/lcm`. The same command changes it again, and so does *Change password…* in the console ([console.md](console.md#account-and-preferences)).
3. Open the console and log in as `admin`.
4. For the CLI, the operator's first admin API token is in `~/.config/lcm/token` (see [cli.md](cli.md#connection-and-authentication)).

Run the `lcm` CLI's database commands as `lcm` (`sudo -u lcm`), never as root, because self-deploy replaces the binary.

## Rerun and check

Rerun `sudo bin/lcm host apply` from a reviewed build for upgrades and repairs. It changes only what differs from the configuration and the embedded files. For a storage schema change use [`lcm host upgrade`](operations.md#upgrade) instead.

Each step prints one line per result:

| Output | Meaning |
|---|---|
| `unchanged` | Nothing to do |
| `would change: <what>` | `--check` only |
| `changed: <what>` | Changed |
| `needs manual action: <what>` | A difference it does not fix itself |

Exit status of `host apply`:

| Status | Meaning |
|---|---|
| 0 | Converged |
| 1 | An error, or a manual action remains |
| 2 | Usage error |
| 3 | `--check` while changes or manual actions are pending |

`--check` changes nothing; it stages the binary in a temporary directory to validate it. `bootstrap.sh` passes `--replace-binary` and `--check` on to `host apply`. Its first-run flags fail once `host.json` exists, and `--ts-host NAME` only refuses to run when the node's tailnet name differs (it excludes `--no-tailscale`).

### What it fixes and keeps

- Fixed: changed, missing or replaced root files (a file owned by someone else is replaced, never taken over), their modes, directory owners and modes, toolchain copies that differ from their source, a missing checkout, token file or `tailscale serve` handler (when `tailscale` is configured), and a disabled, stopped or not reloaded unit.
- Kept: an existing `lcm.env`. It is reported when it differs from the embedded one, and one owned by someone other than root needs manual action.
- Kept: the installed `/usr/local/bin/lcm`, because self-deploy keeps it current. `--replace-binary` installs this build instead.
- Kept: components switched off in `host.json`. They are reported as `installed but disabled` and never removed. The exception is the security component: switched off, it needs manual action until `apply --remove` removes it (see [host-components.md](host-components.md#security-component)).
- Warning: when the installed `/usr/local/bin/lcm` reports a later commit time (`lcm version`) than the build running `apply`, `apply` and `--check` print a warning first and mark each file they would replace. They do not stop.

### Who may run it

Root runs only a build of a reviewed checkout, because whoever can push to `main` controls the self-deployed binary. `bootstrap.sh`, `host init` and `host apply` refuse to run as root from the installed binary, its `.prev`/`.failed` copies, a path under `/var/lib/lcm` or a file owned by `lcm`. That catches mistakes only, because the check runs inside the binary it judges.

`lcm host status` runs as any user, only reads, and compares installed files with this build; see [operations.md](operations.md#component-status).

## Self-deploy

The `lcm` service builds and installs LCM like any other service. The auto-deploy policy runs it for every new commit on `main` whose `ci.yml` run passed. The files come from [seeding](#install-a-new-host); the root part is the `self-install` script behind the sudoers rule.

1. `trigger.git` sees the commit. `ci.status` waits for CI through the unauthenticated GitHub API (60 requests per hour per IP).
2. `lifecycle.deploy` points `origin` of `work/lcm` at the service's `source.url`, fetches and detaches the checkout at the commit, and runs `make build` (console and binary) with the copied toolchains. Then the install step runs, a short script that ends with `sudo -n /usr/local/libexec/lcm/self-install /var/lib/lcm/work/lcm/bin/lcm`.
3. Before that command the script compares `lcm storage-schema` of the installed binary (the running server's) with the candidate's. When they differ, or the candidate cannot report one, it stops with exit status 75 and the line `storage schema <old> -> <new> needs the operator: make build && sudo bin/lcm host upgrade`. See [Schema changes](#schema-changes).
4. `self-install` reads the binary as `lcm` (so a swapped link cannot expose root-only files), checks `lcm version` and requires the installed and candidate `lcm storage-schema` values to match. A changed schema, or an older binary without that command, refuses automatic installation. Otherwise it keeps the current binary as `lcm.prev`, moves the new one into place and schedules `self-install --verify` in a transient unit `lcm-self-update-<time>` 3 seconds later.
5. The verification restarts `lcm.service` and waits up to 60 s for `/api/v1/health` to report the new version. If it does not, it restores `lcm.prev` (keeping the rejected binary as `lcm.failed`), restarts again, logs at error priority and leaves the transient unit failed.
6. The policy's `wait.until` is suspended across the restart and resumes in the new process. The service's `version` check passes only when the running server reports the version of the binary built in the checkout. After a verification rollback the service stays unhealthy, the wait times out after 3 minutes and `lifecycle.rollback` rebuilds and reinstalls the previous successful commit.

`self-install` exits at once, so the deployment is recorded as finished before LCM restarts. For the same reason the runtime has only a status command (start, stop and restart are not offered) and the deployment skips its restart step.

Verification restores only the binary, not the database. That is why the schema-equality guard exists.

### Repository

Self-deploy follows the `repository` key of the [host configuration](#host-configuration), branch `main`. A fork sets its own URL before `host apply` (`host init --repository`, or edit `host.json`) and needs no change to tracked files: `host apply` clones that repository into `work/lcm`, and `seed.sh` substitutes it as the `lcm` service's `source.url` and the policy's git trigger. Choose it before the first apply: `host apply` refuses a checkout whose origin differs. The console's documentation links point to the same repository when it is on GitHub.

CI gating uses the GitHub API, so it needs a repository on `https://github.com/OWNER/REPO`. `seed.sh` then sets the policy's `ciRepo` to `OWNER/REPO`. For any other repository it sets `ciRepo` to an empty string and `requireCI` to `false`, and deployments do not wait for CI.

### Schema changes

A build or install script that exits with status 75 is recorded as a failed deployment with the code `deploy.needsUpgrade`. It changes nothing and leaves the service in the state it had (running). The auto-deploy policy recognises the code and announces it when notifications are on. It does not roll back, because a rollback would only rebuild and reinstall the version that already runs.

To continue, run the command on the host as described under [Upgrade](operations.md#upgrade). The next commit with an unchanged schema deploys normally. After `lcm host upgrade` the server records the upgrade itself, so the `version` check turns up without redeploying.

A manual `lcm resource action lcm deploy` has no policy to roll back. If the verification restores `lcm.prev`, the catalog still records the new commit, and the failing `version` check shows the mismatch until you deploy a good commit.

### Trust boundary

Code on `main` that passes CI is built and run by LCM as `lcm`, the same model as any other auto-deployed project, and installed as the root-owned `/usr/local/bin/lcm`. Anyone who can push to `main`, or write the `lcm` service Resource document, therefore controls the `lcm` account and the content of that binary.

- Never run that binary as root. `self-install` runs it only as `lcm`; run `lcm host` as root only from a build of a reviewed checkout.
- The sudoers rule accepts one fixed argv. Rules for other units are separate, reviewed changes.
- The shared write gate blocks the self-deploy path during machine maintenance, and a pending self-install verification also blocks entering Machine maintenance (see [machines.md](machines.md#maintenance-and-power-requests)).

### Pause and inspect

To pause self-deploy, pause the policy `lcm-auto-deploy` in the console. To inspect or undo a self-update see [Troubleshooting](operations.md#troubleshooting).

### Self-deploy notifications

The shipped policy has `notifyTarget: system`: a failed, blocked or rolled-back deployment is reported through the notification channels of the server configuration ([security.md](security.md#notification-channels)), and no progress messages are sent. To get one message per deployment, set a destination as described below ([policies.md](policies.md#templates)).

For a Konata relay:

1. Define a route for LCM in the relay's configuration.
2. Store the relay's bearer key as an LCM secret ([operations.md](operations.md#managing-secrets)). In the shell:

   ```sh
   sudo -u lcm sh -c 'umask 077 && cat > /var/lib/lcm/secrets/<secret-name>'
   ```

   Paste the key, then press Ctrl-D. The console's *Settings > API and integrations > Secrets* writes the same file.
3. Seed with the route and the secret's name:

   ```sh
   LCM_SEED_NOTIFY_URL=http://127.0.0.1:<port>/notifications/<route> \
     LCM_SEED_NOTIFY_TOKEN_SECRET=<secret-name> deploy/seed.sh
   ```

   `seed.sh` applies a rendered copy of the policy with `notifyTarget: konata` and leaves the tracked file unchanged. Set both variables on every rerun: a rerun without them applies the shipped `notifyTarget: system` policy again.

For Discord, store a webhook URL as a secret (the same two ways) and set `notifyTarget: discord` and `notifySecret: <secret-name>` in the policy's `spec.params`.

A configured destination whose secret is missing fails its notification node, and with it the run.

## Join another machine

Another Linux machine reports to LCM as a [remote machine](machines.md#remote-machines) once its administrator runs one root command that LCM prints. The machine needs systemd, `curl`, `sha256sum` and a network path to LCM: either its `tailscale serve` address or, without Tailscale, the TCP port of the [agent channel](operations.md#agent-channel) (`LCM_AGENT_LISTEN`, which needs `LCM_AGENT_URL`; open that one port in the firewall); `--security` also needs Python 3 and a Debian or Ubuntu family system, like the [security component](host-components.md#security-component).

1. In LCM, create the machine document with `adapter: agent` ([Remote machine document](machines.md#remote-machine-document)), then a join code: `lcm resource enroll <name>`, with `--security` to install the security component too. The code works once, for one hour.
2. Review the printed command, `echo <code> | sudo sh -c '...'`. It downloads `lcm` from LCM into a temporary directory, checks the SHA-256 written in the command before running it, and runs `lcm host join`, which reads the code from standard input. `echo` is built into the shell, so the code never appears in a process's arguments, which every local user can read while the binary downloads, nor in sudo's log. Like any command line it is kept in your shell history, where the code is useless once used or expired.
3. Run it on the machine. It ends when LCM has accepted the agent's first report, or after 60 seconds with the agent's last error.

LCM serves the binary only to clients in `LCM_AGENT_NETWORKS`, the tailnet by default ([Configuration](operations.md#components)). Keep `/api/v1/agent/` off any public proxy.

With the agent channel the command also carries `--ca-cert-hash sha256:<hash>`, the pin of LCM's own certificate authority, and downloads with `curl --insecure`. That is safe because the machine runs the binary only after the SHA-256 in the command matches, and the request carries no secret: the code goes to `lcm host join`, which checks the pin before it sends anything.

### What host join does

`lcm host join` checks everything before it changes anything, and exchanges the code only after the checks pass. It refuses to run:

- Without root, or on LCM's own host (`/etc/lcm/host.json` exists).
- Without `systemctl` and `systemd-analyze`, or `python3` with `--security`.
- When `/etc`, `/etc/systemd/system`, `/usr/local/lib` or an existing agent file is not owned by root.
- When the machine is already joined to another LCM.

The code is exchanged over HTTPS, without a proxy from the environment and without following redirects. Without a pin it uses the system's certificate authorities. With `--ca-cert-hash` it takes the CA from the TLS handshake and accepts it only when the SHA-256 of its public key equals the pin and the server certificate chains to it for the host named in `--server`; the server must be `https`, and nothing is sent before that check passes. Then it writes, all owned by root:

| Path | Mode | Contents |
|---|---|---|
| `/etc/lcm-agent/` | 0755 | Configuration directory |
| `/etc/lcm-agent/agent.json` | 0644 | LCM's address, the machine's ID and name, the relay socket, the granted items and with a pin the path of `ca.pem` |
| `/etc/lcm-agent/ca.pem` | 0644 | With `--ca-cert-hash`: LCM's agent CA certificate, the only authority the agent trusts |
| `/etc/lcm-agent/credential` | 0600 | The machine's credential |
| `/etc/lcm-agent/relay-token` | 0600 | With `--security`: the token the collector uses for the agent's relay |
| `/usr/local/lib/lcm-agent/lcm` | 0755 | The verified binary |
| `/etc/systemd/system/lcm-agent.service` | 0644 | The agent's unit, checked with `systemd-analyze verify` before it is used |
| `/etc/systemd/system/lcm-agent.socket` | 0644 | With `--security`: the relay socket's unit, checked the same way |

- The unit runs `lcm agent run` as a dynamic user without capabilities, with a read-only system, the `systemd-journal` group, and the credential passed by systemd (`LoadCredential=`). Its state is in `/var/lib/lcm-agent`.
- With `--security` it installs the security component with the collector sending to the agent's relay socket, `/run/lcm-agent/relay.sock`, which systemd creates for root and the collector's group only ([Collectors on remote machines](security.md#collectors-on-remote-machines)). No sudoers rule and no LCM environment file are written.
- It enables and starts `lcm-agent` (and `lcm-agent.socket` with `--security`) and waits for the first report. With `--security` it also fails when the agent's relay is not listening; the agent keeps reporting in that case.

The granted items (`monitor`, plus `security` with `--security`) are written to `agent.json`. LCM and documents cannot widen them; granting more means running a new join command. Running the same command again after a failure resumes with the installed credential, as long as it belongs to the same LCM.

### Removing a joined machine

On the machine:

```sh
sudo systemctl disable --now lcm-agent.socket lcm-agent.service   # without --security there is no socket; disable lcm-agent alone
sudo /usr/local/lib/lcm-agent/lcm host security revert --apply   # only after a join with --security
sudo rm -rf /etc/lcm-agent /usr/local/lib/lcm-agent /etc/systemd/system/lcm-agent.service /etc/systemd/system/lcm-agent.socket /var/lib/private/lcm-agent /var/lib/lcm-agent
sudo systemctl daemon-reload
```

After a join with `--security`, the revert leaves what the component wrote since (`/var/lib/workstation-security`: reports and the transaction records, and Nginx's `/var/log/nginx/workstation-security.jsonl`), its `workstation-security` account and the installed packages ([Transactions and revert](host-components.md#transactions-and-revert)). Delete them by hand when the machine should be clean.

In LCM, revoke the credential (`lcm resource revoke-agent <name> --reason <text> --confirm <name>`), then retire or unmanage the machine ([Revoking an agent](machines.md#revoking-an-agent)). Unmanaging revokes as well.

## Remote access

LCM serves plain HTTP. The standard installation publishes it through `tailscale serve`; an installation without Tailscale leaves it on localhost. For access beyond that or beyond localhost, run a TLS-terminating reverse proxy (nginx, Caddy) in front, keep LCM on `127.0.0.1`, and set `LCM_COOKIE_SECURE=true`.

- The installed `lcm.env` sets `LCM_COOKIE_SECURE=true`, which suits HTTPS in front of LCM. Some browsers (Safari, for one) may refuse the session cookie over a plain `http://127.0.0.1` tunnel; then set it to `false` in `/etc/lcm/lcm.env` and restart LCM.
- Login rate limiting counts failures per client address. Behind a proxy every client has the proxy's address, so one client can lock out all of them.
- When the proxy sets `X-Forwarded-For` (replacing or appending to a client-supplied value), set `LCM_TRUSTED_PROXIES` to its address, for example `127.0.0.1/32,::1/128` for a local proxy. See [operations.md](operations.md#configuration).
- The event stream (`/api/v1/events`) needs response buffering turned off in the proxy.
- To watch the proxy's certificate, give a resource a `tls` check (days left and `notAfter` show in its message). To be told before it expires, instantiate the `cert-expiry` template ([policies.md](policies.md#templates)). It connects without privileges and does not renew anything.

## Manual install

On a host without `deploy/` follow the same pattern by hand:

- A dedicated system account owning the data directory, settings in an environment file, a unit like [`deploy/lcm.service`](../deploy/lcm.service), and a sudoers rule for the system units LCM may start, stop and restart (see [architecture.md](architecture.md#security-model)).
- Read access of the account to the repositories it deploys (an SSH key without passphrase or a credential helper). LCM clones each service's `source.url` into `<data dir>/work/<name>` itself ([services.md](services.md#source)).
- Secret files in `<data dir>/secrets/`: one file per secret, `chmod 600`, owned by the account.

Check that the server answers: `curl -s http://127.0.0.1:7800/api/v1/health` returns `{"status":"ok",...}`.

The shipped unit sets neither `NoNewPrivileges=` (it would disable sudo) nor `ProtectSystem=` (it would make `/usr/local/bin` read-only for the commands LCM runs through sudo). Where LCM needs sudo only for `systemctl`, `ProtectSystem=full` is possible.

## Uninstall

```sh
sudo deploy/uninstall.sh            # keeps data
sudo deploy/uninstall.sh --purge    # removes data and the account as well
```

- Without `--purge` the script stops and disables LCM and removes the unit, the sudoers rule, `self-install`, the binaries and LCM's `tailscale serve` handler (skipped when `tailscale` or `jq` is not installed). The database, secrets and checkout stay, so running `bootstrap.sh` again restores the installation.
- With `--purge` it also removes `/var/lib/lcm`, `/etc/lcm`, `/opt/lcm` and the `lcm` account.
- The `tailscale serve` handler is removed only when it still proxies to `http://127.0.0.1:7800`. Pass `--ts-port` if the port is not 9443.
- The operator's token file (`~/.config/lcm/token`) is left alone; delete it yourself.
- Files of optional components and of managed services are not removed; see [migration.md](migration.md#steps) for the list of what to remove by hand.
