English | [繁體中文](zh-TW/host-components.md)

# Host components

The optional root components of an LCM host: the machine power helper, the deploy helper, the nginx ingress site and the security component. This page describes what each installs, what it trusts and what it refuses. Fields of `host.json` are in [install.md](install.md#host-configuration), the install steps are in [install.md](install.md#install-a-new-host), and the behavior of services, machines and security observations is in [services.md](services.md), [machines.md](machines.md) and [security.md](security.md).

## Overview

All components are off by default and are installed by `sudo bin/lcm host apply` from a reviewed checkout. LCM never gets a general root command: each component is a restricted helper behind one fixed `sudo` rule, and each helper reads `/etc/lcm/host.json` itself, which only root writes.

| Component | `host.json` key | Installs | What the `lcm` account may run as root |
|---|---|---|---|
| Core (always) | none | the binary, unit, `self-install` and its sudoers rule | `/usr/local/libexec/lcm/self-install /var/lib/lcm/work/lcm/bin/lcm` |
| [Machine power helper](#machine-power-helper) | `components.machinePower` (default `false`) | wrapper, pinned helper binary, sudoers rule | `/usr/local/libexec/lcm-machine-power ""` |
| [Deploy helper](#deploy-helper) | `components.deploy` (default `false`) | wrapper, pinned helper binary, sudoers rule, ledger, service accounts and directories | `/usr/local/libexec/lcm-deploy ""` |
| [Ingress](#ingress) | `components.ingress` (default `null`) | LCM's nginx site, certbot renewal settings, reload hook, and the deploy helper files | none of its own: route changes go through the deploy helper |
| [Security component](#security-component) | `components.security` (default `null`) | collector, restricted helper, audit and AIDE configuration, Nginx observation | `/usr/bin/python3 -I /usr/local/libexec/lcm/security-host/helper.py` |

- `host apply` installs the enabled components in this order after the core: machine power, deploy helper, ingress, security.
- A component switched off in `host.json` is reported as `installed but disabled` and not removed. The security component is the exception: see [Removal](#removal).
- A helper binary is a pinned copy of the reviewed build that ran `host apply`, never the self-deployed binary. Updating it takes `make build && sudo bin/lcm host apply` from a reviewed checkout; `lcm host status` shows when a file is outdated ([operations.md](operations.md#component-status)).

## Deploy helper

With `components.deploy: true`, `lcm host apply` installs what managed services are built, installed and run with. LCM can only send requests to one restricted helper, and the helper does only what the `services` allowlist of `host.json` grants. The protocol (operations, fields, replies, error codes, ledger) is documented in [`internal/deployhelper/protocol.go`](../internal/deployhelper/protocol.go); see also [architecture.md](architecture.md#package-contracts).

LCM calls `sudo -n -- /usr/local/libexec/lcm-deploy` with one JSON request on stdin. The helper reads `/etc/lcm/host.json` itself, with the same trust checks as `host apply`, and refuses every service, runtime or input it does not grant.

### Trust boundary

- The helper is a pinned copy of a reviewed build. Whoever can push to LCM's `main` controls the `lcm` account, not the helper.
- Documents and requests cannot widen the allowlist. Ports, runtimes, build inputs and data directories come only from `host.json`, which only root writes (`lcm host allow`).
- Builds run third-party code as the service's own build account `lcmb-<service>`. That account owns nothing but that service's build trees and cache: no LCM data, tokens or secrets, no env file or data of any service, nothing of another service's builds.
- Whoever can push to a service's deployed branch controls that service's accounts, never root, the `lcm` account or another service.
- Root copies other accounts' trees (the `lcm`-owned checkout, the build account's artifact) only through descriptors confined to the tree. It accepts entries of their owner only, bounded in entries and size, and refuses links that leave the copy. A release is root-owned, so a service cannot change its own code.
- The helper uses only accounts that host setup created (comment `LCM service <name>` or `LCM build <name>`).
- The helper never replaces a unit it did not write: `/etc/systemd/system/<service>.service` must be absent or start with its marker line.
- It refuses a unit of that name anywhere else in the systemd search path (including generated, transient and runtime-control units), any `<service>.service.d` drop-in directory, and drop-ins systemd applies to every unit whose name starts with a prefix ending in `-` (`web-.service.d` changes `web-app.service`).
- For a service with instances the same holds for each `<service>@<instance>.service`. A template `<service>@.service` or its `<service>@.service.d` anywhere in the search path is refused too.
- A top-level `service.d`, which changes every unit of the host, is noted by `apply`.

### Deploy helper files

| Path | Owner and mode | Contents |
|---|---|---|
| `/usr/local/libexec/lcm-deploy` | root 0755 | Wrapper `deploy/lcm-deploy`: no arguments, a cleared environment, executes only the pinned helper's `deploy-helper` command |
| `/usr/local/libexec/lcm-deploy-helper` | root 0755 | The pinned helper, a copy of the reviewed build that ran `host apply` (status `pinned`) |
| `/etc/sudoers.d/lcm-deploy` | root 0440 | `deploy/lcm-deploy-sudoers`: `lcm ALL=(root) NOPASSWD: /usr/local/libexec/lcm-deploy ""`. Installed last and checked with `visudo` (staged, then the whole configuration); the previous rule is restored, or the new one removed, when that fails |
| `/var/lib/lcm-deploy/` | root 0700 | The helper's operation ledger and locks. `apply` creates it; the helper refuses to run without it |
| `/var/lib/lcm-build/`, `/var/cache/lcm-build/` | root 0755 | Build and cache roots, one directory per service grant |
| `/opt/lcm/runtimes/<name>/` | root | Runtime copies |
| `<backup.dir>/` | root 0700 | Backup sets of managed services, one directory per service. `apply` creates it when `backup.dir` is set |

### Operations and ledger

- Every changing request carries an operation ID chosen by LCM. The helper records the operation before and after it runs it, so after a lost reply or timeout LCM queries the ledger instead of guessing, and a repeated ID never runs twice.
- Ledger records of finished operations are removed after 90 days, and the oldest finished ones beyond 10,000 records.
- A build holds its service's build lock and other operations the service lock, so a long build never blocks stop or restart. A second operation needing a held lock is refused as `busy`. The client's timeouts exceed the helper's own worst case for each operation.

### Sandbox requirements

Two sandbox restrictions depend on the host. They are not refused when missing, because systemd accepts the settings either way.

| Restriction | Needs | Without it |
|---|---|---|
| `SocketBindAllow=` / `SocketBindDeny=`: the service may bind only its port | systemd built with libbpf (`+BPF_FRAMEWORK` in `systemctl --version`). Ubuntu 24.04's systemd 255.4 lacks it | No per-service port restriction: any port the account may bind is allowed |
| `IPAddressDeny=localhost`: a build cannot reach loopback, including the LCM API | cgroup v2 mounted at `/sys/fs/cgroup` and a kernel that attaches cgroup BPF programs (the journal logs `bpf-firewall ... failed` when it cannot, as in containers without `CAP_BPF`) | Builds can reach loopback services |

- `sudo bin/lcm host apply` checks the systemd feature string and the cgroup v2 mount and prints a `WARNING` note in its `deploy` step. `lcm host status` repeats the note when the deploy component is installed. Neither can detect a kernel or container that refuses the BPF attach.
- Where the port restriction matters, use a systemd with `+BPF_FRAMEWORK`, or treat the service's account permissions and the firewall as the only barrier.

### Runtimes

`runtimes` in `host.json` names the execution environments services may use, so documents refer to `node24` rather than a path.

- `host apply` copies each runtime to `/opt/lcm/runtimes/<name>` like the toolchains: read without leaving the source, entries of root or the operator only, links must stay inside.
- It checks the copy as `nobody` by running `bin/node --version`, `bin/python3 --version` or `bin/go version` when present. A copy without one of them is not run.
- The copy is root-owned, so neither LCM nor a service can change it.

### Service grants

A grant is the entry `services.<name>` in `host.json`. Add or change it with `lcm host allow`, never by hand:

```sh
sudo bin/lcm host allow web --port 3200 --runtime node24 --input assets=/srv/inputs/web/assets [--check]
```

`host allow` adds or updates the entry. It validates the whole configuration, rewrites the file atomically keeping the order and values of everything else (refusing when the file changed after it was read), and creates the service's account and directories with the same steps as `apply`. It does not copy runtimes or install the deploy helper; it names `sudo bin/lcm host apply` when those are missing. `--check` changes nothing and exits 3 while changes are pending. It replaces the whole entry, so repeat every flag.

#### Fields and rules

| Flag | Field | Rule |
|---|---|---|
| `<name>` (argument) | the key | Matches `^[a-z][a-z0-9-]{0,26}$` (room for the build account's `lcmb-` prefix in a 32-character user name) and does not start with `lcm` |
| `--port` | `port` | 1024-65535, unique, and neither 7800 nor `tailscale.port`. Not checked against other listeners. Optional with `--external --static`, and with `--publish` for a service that only publishes |
| `--runtime` (repeatable) | `runtimes` | Names from the `runtimes` of `host.json` |
| `--input NAME=PATH` (repeatable) | `inputs` | Absolute directories outside LCM's data, owned by root or the operator and writable by no one else, like the toolchains |
| `--route`, `--static`, `--publish`, `--external` | `route`, `external` | See [Routes](#routes) |
| `--instance NAME[:PORT]` (repeatable) | `instances` | Replaces `--port`: the service has no port of its own and its route can only `--publish`. Names follow the document rule ([services.md](services.md#instances)). Instance ports follow the port rules and are unique across all services and instances |
| `--instance-group NAME=GROUP` (repeatable) | `instances.<name>.groups` | The instance must be listed with `--instance` |
| `--group GROUP` (repeatable) | `groups` | Supplementary group of every unit of the service; see [Groups](#groups) |
| `--after UNIT`, `--wants UNIT` (repeatable) | `after`, `wants` | At most 8 each. Units end in `.service`, `.socket`, `.mount`, or are one of the targets `network-online.target`, `nss-lookup.target`, `time-sync.target`, `remote-fs.target`. Not a unit of the service, `lcm.service` or `lcm-*` |

- Other targets are refused because starting them changes the state of the whole machine (`reboot.target`, `rescue.target`, `suspend.target`, ...). `Wants=` can start a unit as root, which is why only `host.json` names it.
- A service without a port only publishes static content: its route must serve its publish directory (`--publish`, see [Routes](#routes)), and the helper writes no unit for it.
- A grant with instances, groups and ordering:

```sh
sudo bin/lcm host allow worker --runtime node24 --instance alpha:4100 --instance beta:4000 --instance gamma:4001 --instance log-archive --instance-group log-archive=worker-db --after worker-db.service --wants worker-db.service --check
```

#### Accounts and directories

For each service `apply` creates the system accounts `<name>` (comment `LCM service <name>`, home `/var/lib/<name>`) and `lcmb-<name>` (comment `LCM build <name>`, home `/var/lib/lcm-build/<name>`), both without a login shell.

| Directory | Owner and mode | Purpose |
|---|---|---|
| `/opt/<name>`, `/opt/<name>/releases` | root 0755 | Releases |
| `/var/lib/<name>` | `<name>:<name>` 0750 | Service data |
| `/etc/<name>` | root:`<name>` 0750 | Configuration |
| `/etc/<name>/env` | root:`<name>` 0640 | Empty at creation and never replaced: put the service's secrets there |
| `/var/lib/lcm-build/<name>` | root:`lcmb-<name>` 0750 | Build trees |
| `/var/cache/lcm-build/<name>` | `lcmb-<name>` 0750 | Build cache |
| `/opt/<name>/www` | root 0755 | Publish directory, only for a service with a route |

- An existing account must be one host setup created (its comment, a system account with that home and no login shell), and existing directories must already have the owners above. Otherwise, and when another unit or a drop-in of that name exists, `apply` reports a manual action and `allow` refuses. Nothing is taken over.
- For each instance `apply` and `allow` create an empty `/etc/<name>/<instance>.env` (root:`<name>` 0640; the instance's own settings and secrets). An existing instance env file is never changed: root:`<name>` 0640 and the stricter root:root 0600 (systemd reads it as root) are kept, anything else is a manual action.
- The env file and helper-written unit of an instance no longer granted are reported and kept; such a unit keeps running until the next deployment or a stop. A `*.env` file of a service without instances is reported only when the helper wrote a unit for that name.

#### Groups

A granted group must be a dedicated, dynamically allocated system group (`groupadd --system`): an ID above 100 and below `GID_MIN` of `/etc/login.defs` (1000). So neither a static system group (`disk`, `adm`, `shadow`, `sudo`, `users`, ...) nor a person's group is accepted.

- Deny list: `root`, `sudo`, `admin`, `wheel`, `adm`, `shadow`, `disk`, `kmem`, `tty`, `utmp`, `docker`, `lxd`, `incus`, `incus-admin`, `libvirt`, `libvirt-qemu`, `kvm`, `systemd-journal`, `systemd-network`, `staff`, `video`, `render`, `input`, `sgx`, `netdev`, `plugdev`, `crontab`, `_ssh`, `ssh`, `lpadmin`, `sambashare`, `ssl-cert`, `users`, `microk8s`, `plocate`, `mlocate`, `postdrop`, `sasl`, `lcm`, `workstation-security`.
- A granted group must also not be the primary group of `lcm`, of the security component's `workstation-security`, of a build account or of another granted service's account.
- The ID range carries most of the check, and the name list covers dynamic groups with known powers. A dynamic group not on the list grants whatever its files allow, so review what a group can read before granting it.
- `apply` and `allow` check the groups on the host (`getent group`), and the helper checks them again at every activation. A group that disappeared is reported as a manual action and refuses the activation.

#### Order of operations and removal

- Pinned helper first: `host allow` refuses `instances`, `groups`, `after`, `wants` or `backup.tools` while `/usr/local/libexec/lcm-deploy-helper` is not the running build. An older pinned helper parses `host.json` strictly and would refuse every operation of every service. Run `sudo bin/lcm host apply` first.
- A service removed from `services` is reported by `apply` when the account (or build account) `apply` created for it still exists (comment `LCM service <name>` or `LCM build <name>`). A root-owned `/opt/<name>/releases` of another deploy tool is not reported.
- Its account, directories, releases and unit are kept. Its stored route options (`/var/lib/lcm-ingress/routes/<name>.json`) are removed so that a service granted again starts without them. LCM also removes the options of a service it unmanages, through the helper, while the service is still granted.

### Journal grants

The deploy helper's `output` operation reads the journal for the console's [service output](services.md#service-output). It only reads, changes nothing and is not recorded in the ledger.

- For a managed service it reads the units the helper wrote for that service (all instances together unless one is named). The service's `services.<name>` entry is the grant.
- For a plain systemd unit LCM does not deploy, `components.journal` in `host.json` lists the system units that may be read, at most 32, each a unit name such as `app.service`, `app.socket`, `app.timer` or `app.target`. `lcm.service` and units starting with `lcm-` are refused. The list needs `components.deploy`.
- Add or remove a unit with `lcm host journal`, never by hand:

```sh
sudo bin/lcm host journal app.service [--check]
sudo bin/lcm host journal --remove app.service [--check]
```

  It validates the whole configuration, rewrites `host.json` atomically keeping everything else, and refuses while the installed helper is older than this build (run `sudo bin/lcm host apply` first). `--check` changes nothing and exits 3 while a change is pending.
- `lcm host status` (under `deploy`), `GET /api/v1/host/components` and the console's host components card list the units of `components.journal` ([operations.md](operations.md#component-status)).
- The helper runs `journalctl -u <unit> -n N -o short-iso --no-pager` from `/` with a fixed environment and 30 seconds, with nothing from the request but the unit and the line count. It removes control characters, cuts long lines and the total, and never writes the text to its own logs. There is no general journal rule for `lcm`.

### Build

`build` copies the checkout without its `.git` directory. Builds get the commit as `LCM_COMMIT` and must not rely on git metadata. The checkout's `HEAD` must be the requested commit, read from `.git` without running git as root.

#### Build sandbox

The build runs `sh build.sh` (the command is written to a root-owned file so systemd expands nothing) with `systemd-run --wait --pipe --collect` as the build account `lcmb-<service>`, in the build's `src/`.

- Hardening: `ProtectSystem=strict` (writable only `src/`, `home/` and the service's cache), `ProtectHome=yes`, `PrivateTmp=yes`, `PrivateDevices=yes`, `NoNewPrivileges=yes`, no capabilities, `RestrictSUIDSGID=yes`, kernel, clock and hostname protections.
- `/var/lib/lcm-build` and `/var/cache/lcm-build` are replaced by empty read-only file systems with only this build's directories bound back. `ProtectProc=invisible` hides other processes (`/proc/cpuinfo`, `meminfo` and `stat` stay readable).
- `InaccessiblePaths=`: LCM's data, `/etc/lcm`, the helper ledgers and `backup.dir`.
- Limits: `RuntimeMaxSec=` the request's timeout, `MemoryMax=4G`, `TasksMax=4096`.
- Environment is fixed: `PATH` (requested runtimes' `bin` first), `HOME` (the build's `home/`), `LANG`, `LCM_COMMIT`, `LCM_CACHE_DIR`, `XDG_CACHE_HOME`, `npm_config_cache`, `GOCACHE`, `GOMODCACHE` and, with inputs, `LCM_INPUTS_DIR=/run/lcm-build/inputs`.
- Each build input is bound read-only at `/run/lcm-build/inputs/<name>` (on a read-only tmpfs). The build account needs read permission on its files.

Build network: `IPAddressDeny=localhost` leaves the network available for dependencies but blocks loopback (`127.0.0.0/8` and `::1`). Name servers of `/etc/resolv.conf` on another loopback address than `127.0.0.1` and `::1` are allowed (`IPAddressAllow=`, for example systemd-resolved's stub `127.0.0.53`). A resolver only on `127.0.0.1` or `::1` stays blocked, so builds then cannot resolve names. This works where cgroup v2 and its BPF firewall work ([Sandbox requirements](#sandbox-requirements)).

This is not isolation from the host: other addresses of the machine (LAN, tailnet), Unix sockets (including abstract) and address families are not restricted. A service listening on a non-loopback address, or a Unix socket the build account may open, stays reachable from a build.

#### Build disk use

- A build does not start with less than 2 GiB or 100,000 inodes free on `/var/lib/lcm-build` (and on `/var/cache/lcm-build` when that is another file system). It empties a cache that grew beyond 4 GiB first.
- A running build is stopped when its source, home and cache together exceed 16 GiB or 2,000,000 entries, or when less than 512 MiB or 20,000 inodes remain free. Both are measured every 10 s.
- A tree nested deeper than 256 directory levels, or one that takes more than 30 s to measure, counts as over the limit (the cache is emptied, a running build stopped). Trees are walked through directory descriptors, so deep chains cost no more per entry.
- The last 3 builds per service are kept. Older ones are removed after a build, and only while no other operation holds the service's lock, so an install never loses the build it copies.
- `install` removes the oldest releases beyond 20 that are neither current nor previous.

### Service units

`activate` writes `/etc/systemd/system/<service>.service` from the built-in template:

| Setting | Value |
|---|---|
| `User=`, `Group=` | the service account |
| `WorkingDirectory=` | `/opt/<service>/current` |
| `ExecStart=` | the runtime's `node` or `python3` with the release file, or the release's own executable, plus start arguments |
| `EnvironmentFile=` | `/etc/<service>/env` |
| `Environment=` | `PORT=<port> HOST=127.0.0.1` (and `PATH` with the runtime) |
| `Restart=` | `on-failure` |
| `ReadWritePaths=` | `/var/lib/<service>` |
| `After=`, `Wants=`, `SupplementaryGroups=` | the grant's `after`, `wants` and `groups` (`after` extends `After=`) |

- Hardening is the build sandbox's, plus `UMask=0027` and `ProtectProc=invisible` (also hiding the build trees), `SocketBindAllow=tcp:<port>` with `SocketBindDeny=any`, `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK` (netlink lets Node list the network interfaces) and `PrivateIPC=yes`.
- The port restriction needs a libbpf-enabled systemd ([Sandbox requirements](#sandbox-requirements)). Without it systemd accepts the two settings and ignores them.
- systemd cannot also restrict the address, so `HOST=127.0.0.1` is what the service is told rather than enforced. Outbound connections stay open.
- The service env file must not set `PORT` or `HOST` in any form (it is read the way systemd reads it, including `export`, quotes and continuations); they come from `host.json`.

Activation order:

1. An optional migration runs first, as the service account in the new release with the same sandbox and env file. When it fails nothing is switched.
2. The `current` and `previous` links switch atomically.
3. A changed unit is checked with `systemd-analyze verify`, and systemd reloads when the unit changed or reports `NeedDaemonReload`. When either fails the previous unit and links are put back.
4. The unit is enabled and restarted.
5. Releases beyond `keepReleases` (2-20, default 3) are removed, never the current or previous one.

Health checks and switching back are LCM's: a rollback of the managed service activates the earlier release ([services.md](services.md#managed-services)).

#### Instance units

A grant with `instances` gets one fully rendered unit per instance, `/etc/systemd/system/<service>@<instance>.service` (no systemd template, no drop-ins). It is the service's template with:

- `EnvironmentFile=/etc/<service>/env`, then `/etc/<service>/<instance>.env`;
- `Environment=LCM_SERVICE=<service> LCM_INSTANCE=<instance>`;
- the instance's `PORT`, `HOST` and `SocketBindAllow=` only when granted a port (`SocketBindDeny=any` always);
- the service's and the instance's groups, and the instance's `ExecStart` and limits.

The instance env file must not set `PORT`, `HOST`, `LCM_SERVICE` or `LCM_INSTANCE`. The shared env file of a service with instances must not set `LCM_SERVICE` or `LCM_INSTANCE`. systemd lets `EnvironmentFile=` override `Environment=` whatever their order.

For instances `activate`:

1. Migrates (with the shared env file and no `PORT`, `HOST` or port to bind) and publishes once.
2. Writes the changed units, switches the links once, verifies all changed units in one `systemd-analyze verify` and reloads. Everything is put back on failure.
3. Runs `systemctl disable --now` on units of instances no longer requested and on the `<service>.service` of a converted service, and `systemctl enable` on new units.
4. Runs one `systemctl restart` of every enabled instance and removes the orphaned files.

- Enablement is each instance's desired state: an instance stopped by name (`disable --now`) keeps its new unit but is not started. The last enabled instance cannot be stopped by name.
- `stop` of a service stops every unit the helper wrote for it. `backup` and `restore` in stopped mode stop all of them and start again exactly those that ran.

### Backups

With `backup.dir` set, the deploy helper backs up and restores the data of a managed service ([services.md](services.md#backup-and-restore)). Its operations `backup`, `restore`, `backups` and `prune` are described in the protocol reference; this section is the host side. Without `backup.dir` the operations are refused ([install.md](install.md#host-configuration)).

#### Prerequisites

- `sqlite` and `files` sources need nothing installed. `pg_dump`/`pg_restore` and `mongodump`/`mongorestore` must be installed for their sources.
- Do not put `backup.dir` under `/home`, `/root` or `/run/user`: the sandbox hides them.

#### Layout

`<backup.dir>/<service>/<id>/` (root 0700) holds `manifest.json` and one artifact per source, all root 0600. Ids are like releases' (UTC time and eight hex digits), with `pre-restore-` before them for the copy a restore takes.

| Artifact | Source |
|---|---|
| `000-files.tar` | `files` |
| `001-sqlite.db` | `sqlite` |
| `002-postgres.dump` | `postgres` |
| `003-mongodb.archive` | `mongodb`; with `users: true` also `003-mongodb-admin.archive` (the `admin` database) and `003-mongodb-users.bson` (its users, read by the check before a users restore) |
| `004-command.out` | `command` |

- The manifest (strictly decoded, root-written) records service, id, kind, mode, creation time, the release that was current, each source with its artifacts or `absent` (and a SQLite database's permission bits), and each artifact's name, size and SHA-256.
- Nothing in the backup directory is writable by the service; the unit and the build sandbox hide it.
- `.stage-*`, `.tmp-*` and `.del-*` entries are leftovers of an unfinished operation and are removed by the next backup, restore or prune. A tree that cannot be removed is renamed `.del-stuck-*`. A leftover the sweep cannot remove is skipped and named in the reply's log; neither blocks the service's operations, and the next sweep tries again.

#### Backup worker and trust

The backup worker is a restricted subcommand of the pinned helper (`lcm backup-worker`), started with `systemd-run` as the service account.

- Sandbox: `ProtectSystem=strict` with only the staging output and the service's own data directory writable (a backup does not write it, but SQLite must create the `-shm` file of a cleanly closed WAL database there), `ProtectHome`, `PrivateTmp`, `PrivateDevices`, no capabilities, `NoNewPrivileges`, `SocketBindDeny=any`, `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`, `UMask=0077`. LCM's data, `/etc/lcm`, the ledgers and build trees are inaccessible. `EnvironmentFile=/etc/<service>/env` is loaded.
- Limits: `RuntimeMaxSec`, `MemoryMax=2G`, `TasksMax=512`, `LimitFSIZE`, `LimitCORE=0`.
- The backup directory is replaced by an empty read-only file system with only this operation's staging directories bound back: `in` (the specification root wrote, read-only) and `out` (the worker's output).
- The worker marks itself undumpable. This only narrows the descriptor risk, because the programs it starts are dumpable again.
- `mode: stopped` stops the unit around the backup and starts it again if it was running, also when the backup failed. The helper always issues the stop for a unit it wrote, so a service that crashes and waits to restart (`activating`, `auto-restart`) is stopped too. If the unit is not inactive or failed afterwards the operation is refused with nothing changed. A restore stops the unit the same way, before the pre-restore copy.

Root treats `out` as hostile:

1. Since the service account may hold a descriptor after the worker ends, root first takes the directory over (owner root, 0700, through a descriptor checked against the directory it looked at) and measures it again. Every directory in it is taken over the same way, through descriptors and within bounds, before it is read or removed.
2. Root refuses any entry but the result and the expected artifacts, and opens the directory through a tree confined to it.
3. It accepts only regular files owned by the service account, and checks the backup file system has room (the 512 MiB and 20,000 inodes a running backup must leave, beyond the set).
4. It copies them into a new root-owned directory while hashing the bytes, writes the manifest and renames the directory into place.

Bounds: a set up to 32 GiB, a file archive up to 2,000,000 entries. Staging output is measured every 10 s like a build, and an operation does not start with less than 2 GiB or 100,000 inodes free.

Restore trust:

- A restore verifies the manifest and the SHA-256 of every artifact while copying it to a staging directory readable by the service account, and the worker checks them again. It runs as the service account, so a restore can write nothing a compromised service could not.
- Before anything is replaced the helper checks the room for the staged set, the pre-restore copy (sized from the data being replaced) and the staging of an undo.
- The restore worker extracts through a root confined to the data directory. It refuses absolute names, `..`, links, devices, pipes, special mode bits and duplicate names, and swaps each source in next to its target. A link planted in the data directory is replaced, never followed. A SQLite file's `-wal`, `-shm` and `-journal` are removed first.
- A restored SQLite database keeps the permission bits of the file it replaces, else those recorded in the set, else `0640`. Special bits are never set.

Database tools:

- Postgres and MongoDB are handled by their official tools (`pg_dump`, `pg_restore`, `mongodump`, `mongorestore`), run by the worker as the service account.
- The helper takes the path `backup.tools` names for a tool, or else finds it in `/usr/bin` or `/usr/local/bin`, as root. It refuses, before stopping anything, a tool that is missing or that anyone but root could have replaced (the file, its links and every directory above must be root's and not group- or world-writable). A named tool that fails the check is refused with no fallback.
- `host apply` runs the same check on `backup.tools` (a failure is a manual action) and notes a tool others cannot execute, since the worker runs it as the service account.
- Database authentication is whatever the service account has: peer authentication or the `PG*` variables of its env file, `MONGODB_URI` for MongoDB.

#### Backup credentials

An optional `/etc/<service>/backup.env` (root:root 0600; the helper refuses one readable by anyone else) is loaded after the service's env file by the backup and restore workers only, never by the service's units. A `MONGODB_URI` there with the `backup` and `restore` roles overrides the service's own.

- Create `backup.env` by hand; `apply` does not. The instance name `backup` is reserved for it.
- A backup with a `command` source is refused while `backup.env` exists, because that source runs a program of the release, which the service's document chooses.
- The worker marks itself undumpable so its own environment (where `backup.env` lands) is closed to the account. `pg_dump` and `pg_restore` read the `PG*` variables from their environment in the same way.
- The MongoDB tools get the connection string only from a 0600 `--config` file in the worker's private `/tmp`, not from environment or arguments. They are dumpable, so while `mongodump` or `mongorestore` runs, any process of the service's account can open `/proc/<tool pid>/root/tmp/lcm-mongo-*/config.yaml` and read the URI. `ProtectProc=invisible`, Yama's `ptrace_scope` and `PrivateTmp` do not stop this.
- Consequence: a compromised service that watches for a backup or restore can obtain the backup credentials. `backup.env` keeps them only from a service that is not compromised, from its configuration and from other services. Give that MongoDB user nothing beyond `backup` and `restore`, and rotate it after a suspected compromise.

#### Residual risk

Taking `out` over stops the account from adding entries or growing the set by creating files. A file it already had open for writing can still keep growing after the worker ended, on the backup file system, until root copies it (the copy takes the size it saw and stops there) and the staging directory is removed. Keep `backup.dir` on the same file system as `/var/lib`, where the service can already fill the disk, or put a quota on the backup file system. `lcm host apply` prints a note when they differ.

#### Retention

`keep` is applied by `prune`. LCM runs `prune` after every successful backup.

- The newest set is never removed, nor a set whose manifest cannot be read, nor a `pre-restore` set younger than 7 days.
- A set is renamed before it is deleted, so a half-removed set is never listed.

#### Restoring

Use the console or `lcm resource action <service> restore [--backup-id <id>]`. A restore stops the service, so schedule it like a deployment.

- If the restore or the check afterwards fails, the pre-restore copy is put back. If even that fails the service is deliberately left stopped on half-restored data (the result says `leftStopped`), and the message names the set to restore by hand (`restore` with that `backupId`). The pre-restore copy is kept for 7 days at least.
- LCM has no record of a copied set, so it asks the helper to list the sets (`backups`) and records the one it restores. A set whose manifest cannot be read is not offered. The restore verifies every artifact against the manifest, so a damaged copy is refused before anything is changed.
- On a new machine, copy a set directory `<backup.dir>/<service>/<id>/` unchanged (root 0700, files root 0600; the `<service>` directory above it must be root 0700 too or the helper refuses the restore) and restore it after the service's first deploy. The full procedure is in [migration.md](migration.md#steps).

#### MongoDB specifics

- For a source with `all` or `users`, `MONGODB_URI` must have no database path: the tools take the path as `--db` and would dump only that database without error, or refuse the `admin` database. A check refuses it before the service is stopped (a stopped-mode backup or a restore), and the worker checks again.
- Name the MongoDB user's database with `authSource`: `mongodb://lcm-backup:<password>@127.0.0.1:27017/?authSource=admin`.
- A users restore needs the user of `MONGODB_URI` (in its `authSource` database) in the set, because `mongorestore` removes every user the set lacks, and later backups and the undo could no longer log in. The restore reads the set's users with `bsondump` first and refuses, with nothing stopped or changed, when the user is missing. Create the backup user before the first backup that it must survive.
- Users and roles are restored with `admin.system.version`, which MongoDB needs to accept them.
- `restoreUsers` ([services.md](services.md#backup-and-restore)) is the only way a restore touches the `admin` users and roles of a MongoDB instance. `users: true` saves them for a `mongod` that serves only this service.
- A set with `all` holds the `admin` database in its main archive as well, password hashes included, even without `users`; the sets are root-only. Use `all` only with a `mongod` dedicated to the service: the worker writes archives as the service's account, so a compromised service can put extra databases or users into a set, which a later restore (with `restoreUsers`, its accounts too) applies.

## Ingress

With `components.ingress` set, LCM owns one nginx site for the domain and renders it as a whole from `host.json` and the services' route options. It keeps certbot and its timer. Nothing is installed for ingress when `components.ingress` is `null`, and turning it off removes nothing.

- `apply` needs nginx (`/usr/sbin/nginx`) and reports certbot when it is missing.
- With the ingress component on, `apply` also installs the deploy helper files (wrapper, pinned helper, sudoers rule, ledger), through which LCM applies route changes. With `components.deploy` false the helper refuses every deploy and backup operation.
- `apply` converges the security component after the deploy helper and the ingress site, so one run installs both. The security component waits while the site needs manual action.

### Ingress configuration

`components.ingress` in `host.json`. The flags `--ingress-domain` and `--ingress-email` (together) and `--ingress-webroot` of `lcm host init` set `domain`, `tls.email` and `acmeWebroot`; everything else is set by editing the file.

```json
{
  "components": {
    "ingress": {
      "domain": "example.org",
      "listen": ["192.0.2.10"],
      "acmeWebroot": "/var/www/lcm-acme",
      "tls": {"email": "ops@example.org", "keyType": "ecdsa"},
      "hsts": false,
      "wellKnown": {"assetlinks.json": "/etc/lcm/ingress/assetlinks.json"},
      "adopt": "example.org",
      "legacyLock": "/run/lock/example-nginx-deploy.lock"
    }
  }
}
```

| Key | Meaning |
|---|---|
| `domain` | Lower-case domain name, the site's `server_name` |
| `listen` | IP addresses (canonical form, at most 8) both servers bind to; empty binds all addresses (IPv4 and IPv6) |
| `acmeWebroot` | Default `/var/www/lcm-acme`. Not in a system tree, home directories or `/var/lib`, and not overlapping a static directory |
| `tls.email`, `tls.keyType` | certbot's account email and key type (`ecdsa`, the default, or `rsa`) |
| `hsts` | Send `Strict-Transport-Security: max-age=31536000` from every location (default off) |
| `wellKnown` | Domain-level files `assetlinks.json`, `security.txt` or `apple-app-site-association`, each naming a root-owned file of at most 64 KiB. The content is copied and served at `/.well-known/<name>` with a fixed media type; the rest of `/.well-known/` answers 404 |
| `adopt` | The hand-made site in `sites-enabled` whose link the first application disables ([Cutover](#cutover)) |
| `legacyLock` | A lock file below `/run` that hand-made scripts still take while they edit nginx. While it exists every change of the site except a revert waits for it (at most a minute for `host` commands, 30 s for the deploy helper) and is refused as busy after that |

- On a host that already has a certificate, set `acmeWebroot` to the webroot certbot uses now (`webroot_path` in the renewal configuration), so that cutover changes nothing in certbot's files.
- Anyone who can read the `legacyLock` file can hold it. Remove `legacyLock` from `host.json` once the projects no longer edit nginx.

### Ingress files

| Path | Owner and mode | Contents |
|---|---|---|
| `/etc/nginx/sites-available/lcm-ingress.conf` | root 0644 | The rendered site. Its first line is LCM's marker; a file without it is never replaced |
| `/etc/nginx/sites-enabled/lcm-ingress.conf` | root link | Link to the site |
| `/var/lib/lcm-ingress/` | root 0700 | `routes/<service>.json` (accepted route options), `last-apply.json`, `previous.conf` (the site before the last change), `adopted.json` (every link cutover disabled), `renewal-original.json` (the renewal configuration before `apply` first changed it), `reverted.json` |
| `/var/www/lcm-ingress/well-known/` | root 0755 | Copies of the domain-level files nginx serves |
| `<acmeWebroot>` (`/var/www/lcm-acme`) | root 0755 | certbot's webroot challenges, served on port 80 |
| `/etc/letsencrypt/renewal-hooks/deploy/lcm-ingress-reload` | root 0755 | `deploy/lcm-ingress-reload`: `nginx -t`, then reload, after certbot saved a renewed certificate |
| `/run/lcm-ingress.lock` | root 0600 | Serializes every change of the site |

### Routes

A route's prefix, port and static directory come only from `services.<name>` in `host.json`. Grant examples:

```sh
sudo bin/lcm host allow web --port 3200 --route /web/
sudo bin/lcm host allow app --port 3100 --runtime node24 --route /app/ --publish
sudo bin/lcm host allow docs --route /docs/ --publish
sudo bin/lcm host allow site --external --route / --static /var/www/site/current
```

- `route.prefix`: `/` or an absolute path ending with `/`, of letters, digits and `._-` components, none starting with `.` (so `/.well-known/` is never a prefix). Unique across services. Prefixes may nest: the longest one wins, and a location of one service may not lie in another service's longer prefix.
- Without route options a route proxies everything below the prefix to `http://127.0.0.1:<port>/` (stripping the prefix), or serves the static directory (`try_files $uri $uri/ =404`). `/prefix` (without the final `/`) redirects to `/prefix/`.
- `external: true`: LCM does not own the service's process or accounts. `apply` and `allow` create nothing for it, the deploy helper refuses its deploy and backup operations, and `port` is optional when the route has a static directory. An external service has no runtimes or inputs.
- The presentation options (proxy locations, SPA fallback, 404 page, immutable directories, downloads, redirects, CSP) belong to the service's document; [services.md](services.md#route) describes them, how LCM sends them to the helper and how a refusal is shown on the service.

#### Static directories

`route.static` is the directory whose content appears at the prefix: `/app/x.js` is `<static>/x.js`, whatever the prefix. LCM writes nginx `root <static>` for prefix `/` and `alias <static>/` for any other prefix. For `/app/` with files in `<dir>/app/...` set `route.static` to `<dir>/app`; with files directly in `<dir>/...` set it to `<dir>`.

- It may not be in a system tree, a home directory, `/var/lib`, `/var/log`, `/var/cache`, `/opt/lcm`, `backup.dir` or the directories of a managed service. Every directory down to it must be root-owned and not writable by group or others.
- A managed service's `route.static` is empty or its publish directory `/opt/<name>/www`, where the deploy helper publishes the static content of each release ([services.md](services.md#static-content)). `--publish` sets it; `allow` and `apply` create it (root 0755) for every managed service with a route.
- Publishing writes new and changed files with the `.html` files last, gives every published file the activation time as its modification time and removes what the release does not contain, except files below the document's `retain` directories younger than `retainDays`. Without a port the service only publishes.
- `route.static` may be a symbolic link, such as `/var/www/site/current` pointing to `releases/<id>`, when the link is root's (in directories only root can write). Its target, resolved once and named without `..`, must pass every rule above, with no further link in its path.
- The site names the link, not the target, so nginx follows it per request and a release switch needs no new site. The target is checked again whenever the site is rendered (`apply`, `ingress.apply`, `host cert issue`), and a refused target stops that change and keeps the installed site.

### What reaches nginx

Documents carry no nginx syntax. Locations come from fixed templates, and every value is checked against a strict grammar and checked again by the renderer, which writes it inside double quotes. The grammar: paths of letters, digits and `._-` components, fixed vocabularies for categories, media types and redirect codes, sizes up to 64m, timeouts up to 1h, and a CSP subset without quotes, backslashes, `$`, braces, commas or line breaks.

- Every static location adds `disable_symlinks if_not_owner from=<static>` (below the static directory a link is followed only to a file of the link's owner; the directory itself may be a link) and answers `404` for a path with a component starting with `.`. The domain's `/.well-known/` is its own location.
- Every location repeats the full header set (`X-Content-Type-Options`, `Referrer-Policy`, HSTS when on, the service's CSP or CSP-Report-Only), because `add_header` in a location replaces inherited ones. It also sets `$lcm_service` and `$lcm_category`.
- Proxy locations include `/etc/nginx/lcm/hooks/<service>/<category>-*.conf` (a glob without matches is valid), where the security component adds its observation rules.

### Applying the site

`apply`, `host cert issue`, `host ingress revert` and the deploy helper's `ingress.apply` change the site the same way, holding `/run/lcm-ingress.lock` (and `legacyLock` while it exists).

1. Render the whole site. It is refused when a value, a static directory, a well-known file or a hook file in `/etc/nginx/lcm/hooks` (which must be root's, like its directories) fails its checks. The site is at most 1 MiB.
2. Copy the well-known files, write the site file atomically (the previous content goes to `previous.conf`), enable it and disable the adopted link.
3. Test the complete configuration with `nginx -t`, exactly what a reload loads.
4. Reload nginx and probe `/.well-known/lcm-probe`, which nginx answers itself with `204` in both servers, on every listen address (or `127.0.0.1`), over HTTP and, with a certificate, HTTPS, with the domain as `Host` and TLS server name. No service's answer decides whether the site is kept. `lcm-probe` is not a name `wellKnown` accepts.
5. On any failure, put the previous file and links back, and reload again if nginx had loaded the change. The result is recorded in `last-apply.json`.

- Stored route options of a service that no longer fit (its grant changed, or the file cannot be decoded) are left out so that route has its defaults. `apply` reports them as a manual action, `ingress.status` and `ingress.apply` as `dropped`.
- `host apply --check` prints the rendered file when it would change it, together with the adoption.
- LCM sends a service's route options to the deploy helper (`ingress.apply`, see the protocol). The helper keeps them in `/var/lib/lcm-ingress/routes/` and puts the previous ones back when the site fails.
- The helper's `ingress.apply` refuses while the site has never been installed, was reverted or is not enabled, and while the adopted site is enabled again (so cutover stays an administrator's step). It checks again after taking the locks, and the options of the service it applies must fit.
- `ingress.status` reports the digest of the site the configuration renders, the installed one and the last result. `lcm host status` run as root compares them too; as another user it only checks that the installed site is LCM's. The console's host components card and notice on the local machine ([console.md](console.md#config-tab)) and `GET /api/v1/host/components` show the rendered digest next to the installed one with the last apply result, read through `ingress.status` when the helper is callable.

### Certificates

certbot keeps the certificate and renews it with its own timer. LCM changes only the renewal configuration and installs a reload hook.

- Once the site is applied, `apply` makes the renewal configuration `/etc/letsencrypt/renewal/<domain>.conf` use the webroot: it sets `authenticator = webroot`, `webroot_path = <acmeWebroot>,` and the domain's `[[webroot_map]]` entry, and keeps every other line. The file's version before its first change is kept in `renewal-original.json`, which `host ingress revert` puts back.
- `apply` reports an `installer` other than `None` in the renewal configuration (certbot would edit nginx's files on renewal) as a manual action. When the site cannot be applied, the renewal configuration is left alone.
- `apply` installs the deploy hook `lcm-ingress-reload` and reports other deploy hooks, such as a hand-made reload, without removing them.

First certificate on a new machine: `apply` serves port 80 with the ACME location until a certificate exists. Then run:

```sh
sudo bin/lcm host cert issue
```

It applies the site without TLS, runs `certbot certonly --webroot -w <acmeWebroot> -d <domain> --email <email> --key-type <keyType> --agree-tos -n`, then applies the full site with the port 443 server. It refuses when the domain already has a certificate. See also [install.md](install.md#install-a-new-host).

### Cutover

To take over a host whose site was written by hand, name that site in `adopt`, then:

1. Run `sudo bin/lcm host apply --check`. Review the rendered site and the line that disables the adopted site (its file in `sites-available` stays).
   - Adoption is refused while `host ingress revert` could not enable the site again: its link must point to a file in `sites-available` that only root can write.
   - The rendered site serves HTTP/1.1; a hand-made site with `http2` loses it.
2. Stop the scripts that still edit nginx, or set `legacyLock`. Avoid the days around a certificate renewal.
3. Run `sudo bin/lcm host apply`. The first application disables the adopted link and records it in `adopted.json` (a later `adopt` is added to the record).
4. Once the projects no longer edit nginx, remove `legacyLock` from `host.json`.

Root deploy tooling that projects still use outside LCM must be listed in `components.security.watch.deploy` or it stops being watched ([Component configuration](#component-configuration)).

### Revert

```sh
sudo bin/lcm host ingress revert --check
sudo bin/lcm host ingress revert
```

`--check` prints `would change: <what>` for each step (the links, the site file, the renewal configuration) or `unchanged: the ingress site is not installed`, and exits 3 while a change is pending. It validates the recorded links and the kept renewal configuration like the real run, but takes no lock and neither tests nor reloads nginx, so only the real run finds an `nginx -t` failure.

The real run:

1. Disables LCM's site and enables every adopted site again with the link it recorded (or `sites-available/<adopt>` without a record).
2. Tests and reloads nginx, putting LCM's site back when that fails.
3. Removes `lcm-ingress.conf`. A copy goes to `previous.conf` when it can be read; the removal only checks the marker line.
4. Puts back the renewal configuration as before `apply` changed it.
5. Marks the site reverted (the deploy helper then refuses `ingress.apply`).

Revert does not wait for `legacyLock`, so going back stays possible while the lock is held. The next `apply` installs the site again; set `components.ingress` to `null` first to stay reverted.

## Machine power helper

Registering a [Machine](machines.md) enables observation without granting power permission. `LCM_MACHINE_POWER` / `--machine-power` defaults to false ([operations.md](operations.md#configuration)). Neither the standard install (`components.machinePower` defaults to false) nor registration establishes helper readiness, and installed files are not evidence that the host was validated. Each installation needs these checks itself: protocol and fake-command tests do not establish the host deployment properties below.

The [helper source contract](../internal/machine/power/README.md#deployment-contract-for-parent-integration) is the authority for fixed paths, file ownership and modes, protocol, ledger initialization and OS checks.

### Files and sudo rule

With `components.machinePower: true`, `lcm host apply` installs:

| Path | Contents |
|---|---|
| `/usr/local/libexec/lcm-machine-power` | Root-owned wrapper `deploy/machine-power`. It accepts no arguments, clears the environment and invokes only the pinned binary's `machine-helper` command |
| `/usr/local/libexec/lcm-machine-helper` | The pinned binary, a copy of the reviewed executable that runs `apply`. `apply` replaces the pin when that executable differs, which requires renewed validation |
| `/etc/sudoers.d/lcm-machine-power` | `deploy/machine-power-sudoers`: `lcm ALL=(root) NOPASSWD: /usr/local/libexec/lcm-machine-power ""`. Installed after the wrapper and the pin, validated with `visudo` (staged, then the whole configuration; removed again when that fails) |

- The final empty argument string in the sudoers rule is required. Do not grant arbitrary `lcm`, shell or `systemctl` execution for machine power.
- The helper bounds stdin and processing to 30 seconds, and the client invocation to 35 seconds.
- Ancestors of the helper must be trusted. Never use the service-account-writable self-deploy executable as the privileged helper.

### Configuration and ledger

The root-only configuration and the receipt ledger are provisioned by hand, once. `lcm host apply` reports them as not provisioned but never creates them, because a ledger initialized again after a loss would hide receipts.

- `/etc/lcm/machine-power.json` is root-only. Its `controllerID` equals the registered Machine's immutable ID, not its name.
- Pin the locally validated systemd major in `machine-power.json`.
- Keep `recoveryReady` false until startup recovery has been validated to restore unresolved operations and maintenance gates before every write path and automation.
- Changing the registration or the helper version requires renewed validation; copying an enabled example is not a readiness check.
- The independent root-owned `/var/lib/lcm-machine-power` receipt ledger and lock are durably provisioned as the contract specifies. Retain them across reboot, controller backup and restore, and binary rollback.
- Never delete or reset the ledger, reuse operation IDs or replace a live lock. Missing or stale restored receipts require control disabled and external reconciliation.
- The ledger permanently retains IDs, refuses new receipts at 10,000 entries and fails closed if a write exceeds 16 MiB. It has no automatic pruning, so arrange a reviewed capacity or migration procedure before those limits.

### Before enabling control

- Independently validate Linux, systemd and logind compatibility, the enabled `lcm.service` autostart, startup gates and manual recovery.
- Disabling new power submissions must still permit receipt queries for recovery. `recoveryReady=false` blocks control while preserving queries against valid existing configuration and storage. Controller queries also remain available with `LCM_MACHINE_POWER=false`.
- The helper refuses login sessions and inhibitors. A power request enters maintenance itself and is confirmed with a reason and the machine name ([machines.md](machines.md#maintenance-and-power-requests)).
- Journal permissions are a separate deployment choice. Basic snapshots remain available when journal access is restricted. Do not run LCM as root or automatically add broad log-reading privileges.

## Security component

The optional `security` component installs the host side of the security observations: kernel audit watches, a curated AIDE integrity check, the sanitized collector, Nginx traffic observation and the restricted helper behind the console's host controls. The source is `deploy/security/` (Python 3 standard library, run with `python3 -I`), embedded in `lcm`. This section owns installation; behavior, incidents and the console are in [security.md](security.md) and [console.md](console.md#security). The helper contract (privileged paths, limits, receipts, recovery) is [`deploy/security/README.md`](../deploy/security/README.md); see [architecture.md](architecture.md#package-contracts).

The console's host controls (incident handling, notification settings, host checks) need this component; see [security.md](security.md#operator-controls) for what they do and how to verify them.

### Component configuration

`components.security` in `host.json`:

```json
{"components": {"security": {"machineId": "<immutable Machine ID>", "watch": {"deploy": ["/opt/extra"]}, "acceptExplained": true}}}
```

- `machineId` is the registered Machine the collector reports for. `lcm host init` sets it with `--security-machine-id`.
- Watched paths are fixed categories plus `watch` (at most 32 absolute paths per category). Paths that do not exist are skipped and reported. Hosts where projects still deploy with their own root tooling must list those directories in `watch.deploy`, or they stop being watched.
- Audit watches record writes and attribute changes. AIDE checks the same paths except the `code` category, plus `sudo`, `sshd`, `nginx`, the Python binary, the component's programs and `/etc/ld.so.preload` even while it does not exist.
- A change to the integrity scope itself (a new grant, a new `watch` path) adds files that nothing explains, so the next AIDE check reports them until the baseline is reviewed and accepted locally.
- `acceptExplained` (default `true`) lets the check accept a new baseline by itself when every difference is explained; see [AIDE baseline](#aide-baseline).

| Category | Paths |
|---|---|
| `accounts` | `/etc/passwd`, `/etc/group`, `/etc/shadow`, `/etc/gshadow` |
| `ssh` | `/etc/ssh`, `~/.ssh` of root and of accounts under `/home` |
| `sudoers` | `/etc/sudoers`, `/etc/sudoers.d` |
| `cron` | `/etc/crontab`, `/etc/cron.*`, `/var/spool/cron/crontabs` |
| `systemd` | `/etc/systemd/system`, `/etc/systemd/user`, `~/.config/systemd/user` |
| `deploy` | `/usr/local/libexec/lcm*`, `/usr/local/bin/lcm`, `/etc/lcm`, and `/etc/<service>` of every grant in `services` ([Service grants](#service-grants)) except `external` ones |
| `nginx` | `/etc/nginx` |
| `auth` | `/etc/pam.d`, `/etc/security`, `/etc/ld.so.preload`, `/etc/ld.so.conf`, `/etc/ld.so.conf.d` |
| `packages` | `/etc/apt/sources.list`, `/etc/apt/sources.list.d`, `/etc/apt/trusted.gpg`, `/etc/apt/trusted.gpg.d`, `/etc/apt/keyrings`, `/etc/apt/apt.conf.d` |
| `login` | `/etc/profile`, `/etc/profile.d`, `/etc/environment`, `/etc/bash.bashrc`, and `.bashrc`, `.profile`, `.bash_profile`, `.bash_login` of root and of accounts under `/home` |
| `firewall` | `/etc/ufw/applications.d` and every file directly in `/etc/ufw` except `user.rules` and `user6.rules`, which ufw rewrites whenever a rule is added or removed (a ban tool does that many times a day) |
| `code` | `/opt/<service>` of every grant in `services` except `external` ones: audited only, never part of the AIDE baseline, because every deployment rewrites it |
| `probe` | `/var/lib/workstation-security/audit-probe`: acceptance probe only, not extendable |

- The collector forwards one audit summary per category, login UID, effective UID and result each minute, with the record count, so a deployment writing thousands of watched files does not fill its queue.
- Summaries take the rule key from the record's own `key=` field and the identities from the fields before `comm=`, so a program name cannot claim another category or account.
- AIDE skips `/opt/<service>` (every deployment changes it, releases are root-owned, and LCM records each deployment); the audit watch on `/opt/<service>` stays. It checks `/etc/<service>` and the system categories.

### Installed files

| Path | Contents |
|---|---|
| `/usr/local/lib/workstation-security/{runtime.py,install.py}` | Collector and report programs; the installer copy for local operator actions |
| `/usr/local/libexec/lcm/security-host/helper.py` | The restricted helper (in a root-only directory) |
| `/etc/sudoers.d/lcm-security-host` | Lets `lcm` run exactly `python3 -I` with the helper |
| `/etc/lcm/security-host/policy.json` | Helper policy: digests of the files the component renders, AIDE schedule, profiles, Nginx thresholds |
| `/var/lib/lcm-security-host/` | Helper journal and local approval receipts |
| `/etc/workstation-security/` | `collector.json`, `aide.conf`, `integrity.json` (the watched scope and `acceptExplained`), `ingest-token` (root 0600) |
| `/var/lib/workstation-security/` | AIDE baseline `aide/aide.db`, reports, collector state, log rotation state, `backups/transactions/`, `expected/` (what LCM's root programs wrote, readable by the collector's group) and `acceptances/` (baselines the check accepted) |
| `/etc/audit/rules.d/50-workstation-security.rules` | Managed watches, keys `wssec_<category>`. Approved optional profiles go to `60-lcm-security-optional.rules` |
| `/etc/nginx/conf.d/20-workstation-security.conf` | Observation log format and dry-run zones per category |
| `/etc/nginx/lcm/hooks/<service>/<category>-10-observation.conf` | Dry-run thresholds that ingress locations include |
| `/var/log/nginx/workstation-security.jsonl` (root:workstation-security 0640), `/etc/logrotate-workstation-nginx-security.conf` | Observation log and its rotation |
| `/etc/lcm/workstation-security.env`, `lcm.service.d/60-workstation-security.conf` | The configuration LCM reads. Written only when missing, then only checked for `LCM_SECURITY_ENABLED=true` and the configured Machine |

Installed units:

| Unit | Role |
|---|---|
| `workstation-security-collector.service` | Collector |
| `workstation-security-audit-status.timer` | Audit health, each minute |
| `workstation-security-aide.timer` | Daily AIDE check |
| `workstation-nginx-security-logrotate.timer` | Observation log rotation |

### Nginx observation

The [ingress](#ingress) component sets `$lcm_service` and `$lcm_category` (`api`, `auth`, `upload`, `socket`, `health`, `static`) in every location it renders. Without Nginx installed, traffic observation is off.

- The observation configuration gives both variables an empty default, so requests outside ingress locations are neither logged nor counted, and `health` is not logged.
- The collector sends traffic per service and category (unknown categories count as `other`). At most 64 services are observed per window, the rest counted as unassigned.
- Thresholds for `auth`, `api`, `upload` and `socket` are kept in the helper policy and rendered into one hook file per granted service and category. They stay in dry-run mode.
- The helper's `nginx.configure` re-renders thresholds under `/run/lcm-ingress.lock`, the lock the ingress component changes Nginx with. `apply`, removal and revert hold the same lock from their first Nginx change to the end of any rollback.
- The helper pins only files the component renders, so ingress changes never count as drift.
- The collector treats every line of the Nginx observation log (writable by the web server's account) as untrusted: a line that is not a well-formed JSON object is discarded and counted.
- Items from the Nginx observation log may hold at most 600 of the 1,000 queue slots and are dropped first, so they never push out audit, AIDE or health events, which are also delivered first. Each input's batch is checkpointed with its cursor.

### Install and upgrade

`sudo bin/lcm host apply` stages `install.py`, `runtime.py` and `helper.py` of its build in a root-only temporary directory. It runs `python3 -I install.py plan`, then `apply` with the wanted state on stdin, and installs the sudoers rule last. `--check` runs only `plan`, which changes nothing. Upgrading the component is the same: `make build && sudo bin/lcm host apply` from the reviewed checkout.

Afterwards verify the component through the `lcm` account's `GET /api/v1/security/host` rather than a root-only status probe.

`apply` also:

- installs `auditd` and `aide` with `apt-get` when missing, and the system account `workstation-security` (no login shell);
- sets `max_log_file = 64` and `num_logs = 32` (2 GiB of audit logs, since the deploy watches record every file a deployment writes), the rotate and `SYSLOG` actions and `log_group` in `/etc/audit/auditd.conf` and `CRON_DAILY_RUN=no` in `/etc/default/aide`, keeping every other line;
- records, then disables, the vendor AIDE timers (`vendor-timers.json`);
- records, then sets, `/var/log/audit` to root:workstation-security 0750 and its logs to 0640, leaving the read-only 0440 that auditd gives rotated logs (`audit-dir.json`);
- loads only the managed audit watches: it never flushes other runtime rules and generates boot rules without `augenrules --load`;
- validates (`nginx -t`) and reloads Nginx when it runs (a stopped Nginx loads the files when it starts), and checks that the helper answers a status request.

`apply` refuses, changing nothing, while:

- the audit configuration is immutable (`-e 2`);
- `auditd.conf` names another log file;
- the collector account has a login shell or other groups;
- an output path has a symbolic link or a non-root ancestor;
- an existing policy or collector configuration names another Machine.

### Transactions and revert

Every `apply` and removal records each change in `/var/lib/workstation-security/backups/transactions/<id>/` with a copy of every file it replaces, and records the units it enables, starts, disables or stops. A failed run undoes its own transaction, including the units and the kernel's audit watches, and restarts the collector when its files were restored.

```sh
sudo bin/lcm host security revert --check
sudo bin/lcm host security revert --apply [--transaction <id>]
```

- Revert undoes the last transaction when no file it changed was changed since; otherwise it names the file and changes nothing. Exactly one of `--check` and `--apply` is required.
- Files the helper rewrites on purpose after install (its policy and files whose current content the policy pins: Nginx zones and hooks, AIDE schedule, optional audit rules) do not block a revert. A hand edit does not match the pin and still does.
- When the revert of an install removes the component, it also removes the optional files the helper wrote since (and unloads their audit watches). Then it removes what host setup installed around it: the sudoers rule, the `lcm.service` drop-in and the settings file the drop-in loads, followed by a restart of `lcm.service`.
- A drop-in that differs from what host setup wrote stays, with its settings file. A settings file with other settings (such as a notification channel) stays too, unread once the drop-in is gone.
- After a revert, data written since (reports, rotation state, recorded permissions), installed packages and the account stay. Revoke the ingest token in LCM.
- The newest 10 transactions are kept; older ones, with their file copies (which can include an ingest token), are deleted.

### Locking

The installer holds `/run/lcm-security.lock`, waiting up to a minute for it. While it waits and works, `/run/lcm-security.pending` makes the helper refuse new requests, so the `lcm` account cannot keep the lock from root by calling the helper repeatedly. A pending file older than an hour, left by an interrupted run, is ignored.

### Ingest token

The collector authenticates to LCM with an ingest-scope API token.

- When `/etc/workstation-security/ingest-token` is missing, `apply` creates an ingest-scope API token named `security-collector` (`lcm token create --scope ingest`, run as `lcm`), hands it to the installer on stdin and stores it root-only (0600). When the installer then fails, `apply` revokes that token again.
- The collector unit reads the token as a systemd credential (`LoadCredential=`).
- To rotate it: revoke the old token (console, or `sudo -u lcm lcm token list` and `token revoke <id>` with `--data-dir /var/lib/lcm`), delete the file, run `sudo bin/lcm host apply`.

### AIDE baseline

The daily check compares the watched files with the baseline and explains every difference before it reports:

| Explanation | Condition |
|---|---|
| Rewritten unchanged | Type, owner, mode, link target and content are those of the baseline; only times or the inode differ. |
| LCM | The path holds exactly what one of LCM's root programs recorded when it last wrote it: the `lcm host` commands, the deploy helper, the self-deploy installer, this component's installer and helper. |
| Package | The package manager owns the file and its database holds the digest of this content, and owner and mode are those of the baseline. A new file must be root-owned and not writable by others. |

- When every difference is explained, the check makes the state it scanned the new baseline and keeps the previous one as `aide.db.previous`. It writes each accepted entry with its explanation to `acceptances/`, and LCM lists the run as a recorded incident without notifying.
- One unexplained difference keeps the whole baseline as it was. The incident names up to ten unexplained paths; the full report stays in the root-only directory.
- Typically unexplained: a configuration file edited by hand, an account that a package's script added, links that `systemctl enable` created, the files of a newly watched path.
- With `"acceptExplained": false` the baseline is never updated automatically. Explained differences are then recorded and stay differences.
- The records and the package database are writable by root alone, like the baseline, so an explanation protects exactly as far as the baseline does. A binary that the `lcm` account installs through the self-deploy installer counts as LCM's own write.

`apply` never creates or accepts a baseline, and neither the console nor the API can. Differences that stay unexplained are accepted locally by root:

1. Review the host: `sudo python3 -I /usr/local/lib/workstation-security/install.py review`. It writes a root-only report with package verification and the digests of LCM's own root tools (`/usr/local/bin/lcm`, `/usr/local/libexec/lcm*`, the component's programs), read without following links.
2. Accept the baseline: `sudo python3 -I /usr/local/lib/workstation-security/install.py baseline --reviewed-source`. `--replace-reviewed` replaces an existing one; the previous one is kept as `aide.db.previous`.
3. Record the receipt that the helper contract describes ([`deploy/security/README.md`](../deploy/security/README.md#recovery-and-local-approval)).

### Removal

With `components.security` set to `null`, `apply` reports the installed component as needing manual action. Remove it with:

```sh
sudo bin/lcm host apply --remove
```

It removes the sudoers rule first, then the units, programs, configuration, managed audit rules, Nginx files and the token, and restores the vendor timers and `/var/log/audit` permissions it recorded.

Removal keeps the baseline, reports, collector state and transactions in `/var/lib/workstation-security` (with a copy of the policy), the helper journal, the packages, the account and the `auditd` settings. Revoke the token in LCM afterwards.
