English | [繁體中文](zh-TW/operations.md)

# Operations

How to run an installed LCM: server configuration, component status, the data directory, backups and restores, upgrades, resource use and troubleshooting. To install a host see [install.md](install.md); for the optional root components see [host-components.md](host-components.md); to move a host to another machine see [migration.md](migration.md); for the CLI see [cli.md](cli.md).

## Configuration

Environment variables configure the server (`lcm serve`); each can be overridden by the flag shown. Flags take precedence over the environment. The installed server reads its variables from `/etc/lcm/lcm.env`. Invalid values stop startup with an error.

Secrets are never configured here: the admin password is set through the CLI only ([install.md](install.md#first-login)).

### Server and logging

| Variable / flag | Default | Meaning |
|---|---|---|
| `LCM_LISTEN` / `--listen` | `127.0.0.1:7800` | Listen address. A warning is logged when it is not loopback |
| `LCM_DATA_DIR` / `--data-dir` | `./data` | Data directory (mode 0700); the database is `lcm.db` inside it ([Data directory](#data-directory)) |
| `LCM_LOG_FORMAT` / `--log-format` | `text` | `text` or `json` |
| `LCM_LOG_LEVEL` / `--log-level` | `info` | `debug`, `info`, `warn` or `error` |
| `LCM_COOKIE_SECURE` / `--cookie-secure` | `false` | Set the `Secure` attribute on the session cookie; enable behind HTTPS ([install.md](install.md#remote-access)) |
| `LCM_SESSION_TTL` / `--session-ttl` | `168h` | Login session lifetime |
| `LCM_TRUSTED_PROXIES` / `--trusted-proxies` | empty | Comma-separated CIDR prefixes (or single addresses) of reverse proxies. Only when the peer is one of them, failed logins are counted against the rightmost `X-Forwarded-For` address that is not a trusted proxy; empty uses the peer address. Invalid entries stop startup |
| `LCM_ENGINE_WORKERS` / `--engine-workers` | `0` | Policy engine worker pool size; `0` selects `max(GOMAXPROCS*2, 4)` (at most 1024) |
| `LCM_AUTOMATION` / `--automation` | `on` | `off` starts the controller without resuming interrupted policy runs and without policy triggers or config sync (so no self-deploy either); the API, observation and retention still run. `lcm host upgrade` sets it for its validation start and refuses a `lcm.env` that sets it ([Upgrade](#lcm-host-upgrade)) |
| `LCM_GITHUB_WEBHOOK_SECRET` / `--github-webhook-secret` | empty | Name (not value) of the secret that verifies GitHub push webhooks on `POST /api/v1/hooks/github`; when empty that endpoint needs an API token ([api.md](api.md#inbound-endpoints)) |

### Files, secrets and programs

| Variable / flag | Default | Meaning |
|---|---|---|
| `LCM_SECRETS_DIR` / `--secrets-dir` | `<data dir>/secrets` | Directory of secret files: one regular file per secret, mode 0600 (a looser mode or a symlink is refused). Created with mode 0700 |
| `LCM_SECRET_<NAME>` | none | Environment variables are the fallback for secrets |
| `LCM_CALENDAR_DIR` / `--calendar-dir` | `<data dir>/calendars` | Directory that `trigger.cron` calendar files are confined to |
| `LCM_CONNECTIONS_FILE` / `--connections-file` | empty | Host connections file for network-reached resources such as routers ([resources.md](resources.md#connections)); read once at startup. The file must be owned by root in root-owned directories. An invalid file or an unresolvable password secret stops startup; empty means no connections |
| `LCM_HOST_CONFIG` / `--host-config` | `/etc/lcm/host.json` | Host configuration that LCM only reads, to show which grants the host has given a resource ([resources.md](resources.md#host-grants)). A file that is not root-owned and protected like the helpers require is treated as unreadable |
| `LCM_SYSTEMCTL`, `LCM_DOCKER`, `LCM_GIT` / `--systemctl`, `--docker`, `--git` | `systemctl`, `docker`, `git` | Program paths. A missing program only logs a warning at startup |
| `LCM_JOURNALCTL` / `--journalctl` | `journalctl` | Program used for bounded local Machine journal reads; unavailable access is shown as source coverage |
| `LCM_SYSTEMCTL_PRIVILEGE` / `--systemctl-privilege` | `sudo -n` | Prefix for system-scope `systemctl` start, stop and restart. `none` (or an empty flag value) runs it directly |

### Timeouts and limits

| Variable / flag | Default | Meaning |
|---|---|---|
| `LCM_RUNTIME_STATUS_TIMEOUT` / `--runtime-status-timeout` | `15s` | Timeout of runtime status queries |
| `LCM_RUNTIME_ACTION_TIMEOUT` / `--runtime-action-timeout` | `5m` | Timeout of runtime start, stop and restart |
| `LCM_LOCK_TTL` / `--lock-ttl` | `1h` | Expiry of a resource lock whose holder crashed. Running actions renew their lock, so it may be shorter than an action. Maximum `168h` |
| `LCM_MONITOR_CONCURRENCY` / `--monitor-concurrency` | `8` | Health probes running at the same time (1 to 1024) |
| `LCM_ALERT_RESOURCE_LABELS` / `--alert-resource-labels` | `lcm_resource,resource,lcm_service,service` | Comma-separated alert labels that name the affected resource; the first present wins |
| `LCM_MEMORY_LIMIT` / `--memory-limit` | `40MiB` | Soft memory limit of the Go runtime: a size such as `40MiB` or `64M`; `0` or `off` disables it. A `GOMEMLIMIT` in the environment is respected unless this is set explicitly |
| `LCM_PPROF_LISTEN` / `--pprof-listen` | empty | Serve `net/http/pprof` on this loopback address for diagnosis; off when empty |

### Retention

The retention jobs run every `LCM_PRUNE_INTERVAL` (see [Resource use](#resource-use)).

| Variable / flag | Default | Meaning |
|---|---|---|
| `LCM_PRUNE_INTERVAL` / `--prune-interval` | `1h` | How often the retention jobs run |
| `LCM_MONITOR_RAW_RETENTION` / `--monitor-raw-retention` | `168h` | How long raw check results and machine/router snapshots are kept |
| `LCM_MONITOR_ROLLUP_RETENTION` / `--monitor-rollup-retention` | `2160h` | How long check rollups and machine/router minute points are kept. Must not be shorter than raw retention |
| `LCM_TIMELINE_RETENTION` / `--timeline-retention` | `2160h` | How long timeline entries and machine/router events are kept; unresolved evidence has retention exceptions |
| `LCM_RUN_RETENTION_KEEP` / `--run-retention-keep` | `200` | Finished runs kept per policy regardless of age |
| `LCM_RUN_RETENTION_AGE` / `--run-retention-age` | `720h` | Finished runs younger than this are kept; older ones beyond the newest N are deleted |
| `LCM_DEPLOYMENT_RETENTION_KEEP` / `--deployment-retention-keep` | `100` | Deployment records kept per service. Idempotency records of finished actions follow the run retention age |
| `LCM_VERSION_RETENTION_KEEP` / `--version-retention-keep` | `50` | Versions kept per Resource, Policy and Module document. Older versions are deleted unless still in use: the current or deployed version, a version a stored run uses, the version config sync last applied |
| `LCM_OPERATION_RETENTION` / `--operation-retention` | `2160h` | How long finished machine/router operations, security host operations and notification test episodes are kept after their last update, and the routine security entries in the audit log (collection, intake and pruning, from this host and from remote machines). Unresolved, running and indeterminate ones are kept until they finish |
| `LCM_FAILED_LOGIN_RETENTION_KEEP` / `--failed-login-retention-keep` | `10000` | Failed-login audit entries kept, oldest removed first. Every other audit entry is kept forever, except the routine security entries (see `LCM_OPERATION_RETENTION`) |
| `LCM_SELF_BACKUP_KEEP` / `--self-backup-keep` | `7` | Days of backups of LCM's own database and secrets kept in `<data dir>/backups`, one per day (0 to 366); `0` turns them off ([Backup and restore](#backup-and-restore)) |

### Components

| Variable / flag | Default | Meaning |
|---|---|---|
| `LCM_MACHINE_POWER` / `--machine-power` | `false` | Permits new Machine power submissions only after the separately installed helper and recovery prerequisites pass. Receipt queries remain available when disabled ([host-components.md](host-components.md#machine-power-helper)) |
| `LCM_AGENT_URL` / `--agent-url` | empty | LCM's address in the join commands of [remote machines](machines.md#remote-machines), `https://host[:port]` as the machines reach it (usually the `tailscale serve` address). Empty uses the address of the request that creates the code, never a loopback one (an administrator reaching LCM through an SSH tunnel must pass the address with `--server-url`); `http` is accepted only for a loopback IP. When LCM listens on a loopback address and this is a non-loopback address, startup fails unless `LCM_TRUSTED_PROXIES` names the proxy: otherwise every machine shares the proxy's client address, so 20 wrong join codes block all joins for ten minutes |
| `LCM_AGENT_NETWORKS` / `--agent-networks` | `100.64.0.0/10,fd7a:115c:a1e0::/48` | Client networks allowed to download the agent binary, by default the Tailscale address ranges. The client address follows `LCM_TRUSTED_PROXIES`: behind `tailscale serve` set it to `127.0.0.1/32,::1/128`, or every download is refused. Invalid entries stop startup |
| `LCM_SECURITY_ENABLED`, `LCM_SECURITY_MACHINE_ID`, `LCM_SECURITY_KONATA_URL`, `LCM_SECURITY_TOKEN_SECRET`, `LCM_SECURITY_WEBHOOK_URL_SECRET`, `LCM_SECURITY_WEBHOOK_TOKEN_SECRET` | `false`, empty, empty, empty, empty, empty | Optional security module. Environment only (no flags); described in [security.md](security.md#configuration) |

## Component status

`lcm host status` runs as any user and only reads. For each component (`core`, `machine-power`, `security`, `deploy`) and its root files it compares the installed SHA-256 with this build's:

| State | Meaning |
|---|---|
| `up to date` | Matches this build |
| `outdated` | Content, owner or mode differs |
| `missing` | The component is partly installed |
| `not installed` | The component is not installed |
| `unknown` | Not readable as this user (as the sudoers rules are); run it with `sudo` |

The pinned machine and deploy helpers have no embedded version. Status checks only their owner and mode and shows their digest, and `host apply` replaces them with the reviewed build it runs from.

LCM never changes root files itself. When a self-deployed commit changes a host file, `lcm host status` shows `outdated`. Review the change, then run `make build && sudo bin/lcm host apply` in the updated reviewed checkout ([install.md](install.md#rerun-and-check)). The security component upgrades the same way ([host-components.md](host-components.md#security-component)).

The upgrade command installs only the binary. When the build also changes embedded host files (for example the `self-install` script), `core` shows `outdated` until `sudo bin/lcm host apply` installs them.

## Data directory

`LCM_DATA_DIR` has mode 0700. The installed host uses `/var/lib/lcm`.

| Entry | Contents |
|---|---|
| `lcm.db` (+ `-wal`, `-shm`) | Controller state: resources, policies, modules, runs, history, audit log, locks, tokens, maintenance and operations. Privileged helper receipts are stored separately |
| `controller.lock` | Exclusive file lock held by `serve`. A second controller using this directory is refused. Never delete or replace it to bypass the lock |
| `secrets/` | Secret files, unless `LCM_SECRETS_DIR` moves them |
| `calendars/` | Calendar files for `trigger.cron` |
| `sources/` | LCM's own clones of config-source repositories. Safe to delete; they are fetched again |
| `work/<name>` | Build checkout of each service with a source. Cloned again by the next deploy when deleted; backups and jobs run in it, so delete one only when its build output is disposable |
| `backups/` (mode 0700) | LCM's own backups, one directory per backup with `lcm.db`, `secrets/` and `manifest.json` |

## Backup and restore

This section covers LCM's own database and secrets. Backups of managed services are described in [services.md](services.md#backup-and-restore) and [host-components.md](host-components.md#deploy-helper).

### Self backups

The server backs itself up once a day: the retention loop makes a backup when the last one is 23 hours old.

- It uses `VACUUM INTO` to write a consistent copy of `lcm.db` while LCM runs. The readable secret files of the secrets directory are copied next to it, and `manifest.json` records the schema and every file's SHA-256.
- It runs as the `lcm` account without privileges, so it also works without the deploy component.
- Backups are in `<data dir>/backups/<id>/` (0700). The newest one of each of the last `LCM_SELF_BACKUP_KEEP` days is kept (default 7; `0` turns it off).
- Each backup is a record of the resource `lcm` (`GET /api/v1/resources/lcm/backups`, kind `self`), so the console shows when the last one was made.
- They sit on the same disk as the database. They protect against a damaged or wrongly changed database, not against losing the disk; copy the directory elsewhere for that.
- A secret that was rotated stays readable in copies made before the rotation, for up to `LCM_SELF_BACKUP_KEEP` days. After rotating one, delete the older backups (or wait) if the old value must not survive.

### Manual backup

The database runs in WAL mode, so copy it with SQLite rather than `cp`:

```sh
sudo -u lcm sqlite3 /var/lib/lcm/lcm.db ".backup '/var/backups/lcm/lcm-$(date +%F).db'"
sudo tar -C /var/lib/lcm -czf /var/backups/lcm/secrets-$(date +%F).tgz secrets calendars
```

Without the `sqlite3` CLI, stop LCM and copy `lcm.db` together with its `-wal` file.

Back up `secrets/` separately and store it more carefully than the database. Preserve the matching binary and host configuration too, including the connections file.

### Restore

LCM never restores itself. For a normal same-version restore:

1. Stop LCM: `sudo systemctl stop lcm.service`.
2. Replace `lcm.db` with the backup's copy and remove `lcm.db-wal` and `lcm.db-shm`.
3. Restore `secrets/` if needed.
4. Start the matching binary.

Afterwards:

- Reconcile Machine operations and maintenance before restoring automation. A database backup can predate an accepted OS request.
- Resources and policies kept in git config sources can be rebuilt, but Git cannot reconstruct runtime state or power receipts.
- The root helper ledger is independent: preserve its current state and never roll it back with a controller backup.
- For a schema rollback follow [Upgrade](#upgrade).

## Upgrade

Before choosing a path compare the installed and candidate `lcm storage-schema` outputs. The command reports the binary's schema contract without starting a controller.

| Schema | Path |
|---|---|
| Equal | Self-deploy, or `sudo bin/lcm host apply --replace-binary`, installs the build |
| Candidate is higher | `make build && sudo bin/lcm host upgrade` (below). Self-deploy refuses it and fails with that command |
| Candidate is lower | Refused (migrations are forward-only) |
| Unknown, or `lcm host upgrade` cannot run | [Manual upgrade](#manual-upgrade) |

A database older than the binary's schema is migrated at the first start, forward only. Back it up first and follow this section. Startup migrations are forward-only, so a binary-only rollback after a migration is unsafe.

### `lcm host upgrade`

```sh
make build && sudo bin/lcm host upgrade --check    # preflight and plan, changes nothing
sudo bin/lcm host upgrade
```

Run it as root from a build of a reviewed checkout, like `host apply`; the self-deployed binary is refused. It prints one line per step in the `host apply` format.

- On SSH run it inside `tmux` or `systemd-run --scope`. It rolls back on `SIGHUP`, `SIGINT` and `SIGTERM`, but not when something kills it with `SIGKILL`.
- Pause `lcm-auto-deploy` first if a commit could arrive meanwhile.
- Review unresolved Machine operations and maintenance gates beforehand: the command does not read them.

Flags: `--check` (report only), `--allow-older` (install a build older than the installed one), `--config` (host configuration file).

Exit status: 0 done or nothing to upgrade; 1 error, including a completed or failed rollback; 2 usage; 3 with `--check` when an upgrade would run.

Steps:

1. **Preflight** (no changes). It requires:
   - Root, and a valid `host.json`.
   - The installed binary's `version` and `storage-schema` (run as `lcm`, strict parsing) against this build's (run as `nobody` from the staged copy of the running executable, the file `host apply` installs).
   - The database at the installed schema (read by this build as `lcm`, read-only).
   - No `lcm.env` setting of `LCM_AUTOMATION`.
   - Self-install's lock `/run/lcm-self-install.lock` taken (held until the command ends; a running self-install refuses the upgrade) and no update still being verified (10 minutes).
   - `/var/backups/lcm` root-owned.
   - Free space for the backup set (twice the database with its WAL, plus the binary, `/etc/lcm` and the secrets) and for a restore next to the database.

   It refuses a lower schema and a build whose commit is older than the installed binary's unless `--allow-older`, printing both versions. Equal schemas exit 0 without changes.
2. **Stop** `lcm.service` and wait until it is inactive (60 s).
3. **Back up** to `/var/backups/lcm/upgrade-<UTC stamp>/` (root, 0700):
   - `database/lcm.db` with any `-wal`/`-shm`: a plain copy of the stopped database, as this build has no online backup path.
   - `bin/lcm`: the old binary (`lcm.prev` stays self-install's).
   - `etc-lcm/`: all of `/etc/lcm`.
   - `secrets/`: `LCM_SECRETS_DIR` from `lcm.env`, default `<data dir>/secrets`.
   - `manifest.json`: both versions and schemas, the SHA-256 and size of every file, and the original source, owner and mode of the files a rollback restores.
4. **Install** the staged build as `/usr/local/bin/lcm` (atomic replace) and verify it.
5. **Start with automation off** and wait up to 120 s for `/api/v1/health` to report the new version. Then the database must report the new storage schema.
6. **Write the upgrade marker** `/var/lib/lcm/host-upgrade.json` (versions, commits and schemas of both builds, the time), owned by `lcm`, mode 0600.
7. **Restart normally** with automation on: remove the drop-in, check the effective setting is no longer `off`, restart and wait for health again with the same unit checks.
8. **Prune**: keep the newest three `upgrade-*` sets (and always the one just written). Other entries of the directory are never touched.

Details of the steps:

- Backup safety: each backup file is opened below its directory and its size, mode and owner come from the opened descriptor, which must be the file first looked at; copies are checked against what was read. The database files must belong to `lcm` and the binary to root, in the preflight and again on the opened descriptor; anything else is refused, not copied. A set of the same name that already exists (two runs in one second) is refused and left alone; only a set this run created is ever removed.
- Backup limits: the copy stops, removing the partial set, when less than 8 MiB would stay free before any file, or when `/etc/lcm` or the secrets grew by more than 1 MiB since the preflight sized them. `etc-lcm/` and `secrets/` keep modes but not owners (a manual restore sets them: `lcm` owns secrets); entries of other owners than root and `lcm` are refused.
- Health: it counts only while systemd reports the unit `active` with a main process in the unit's control group that holds every IPv4 socket listening on port 7800 (found through `/proc/net/tcp` and `/proc/<MainPID>/fd`), with the same process and restart count (`NRestarts`) across the answer and across a settle delay of the unit's `RestartSec` plus one second. Another process on the health port, or a process that exits right after answering, cannot pass.
- Automation off: a runtime drop-in `/run/systemd/system/lcm.service.d/zz-lcm-upgrade.conf` sets `LCM_AUTOMATION=off` for this start only, so interrupted runs, policy triggers, config sync and self-deploy stay idle while the migration is checked. The command checks that the effective (last) `LCM_AUTOMATION` systemd loaded is `off` before starting. Admin-initiated actions through the API (manual runs, config sync, lifecycle actions) still work during that start, so nobody should use the console meanwhile.
- Marker: it is created exclusively next to its name, owned and moded through its descriptor and renamed over the name, so a link or file `lcm` left there is replaced, never followed. It is bookkeeping: if it cannot be written the upgrade still succeeds, a warning names the command that records the deployment by hand (`lcm resource action lcm deploy --version <commit>`), and a rollback removes the marker.
- Recording: the restart in step 7 reads the marker. When it names the commit this server runs, the server adds a successful deployment of the `lcm` service attributed to the system actor `host-upgrade` (action `deploy`, log naming both builds, previous version taken from the catalog) and removes the marker. Nothing is added when the newest successful deployment already is that commit; a marker for another build, or an unreadable one, is left alone and logged. The `version` check then agrees with the catalog again.

### Failure and rollback

Any error after the stop, including `Ctrl-C` or a termination signal, rolls back.

- Before step 4 only the stop happened, and LCM starts again.
- After step 4: LCM is stopped (and confirmed stopped), backup files are verified against the manifest, database files are replaced (stale `-wal`/`-shm` removed first), the old binary is put back, and only then the old binary starts and must report its own version healthy. The old binary never runs on a migrated database. The set is kept and its path printed.
- If the rollback itself fails (unverifiable backup, stop not confirmed, old version not healthy), the message says `ROLLBACK FAILED` and the host is left as it is, for the manual steps below.
- After step 7 the new controller has run with automation on, so a rollback then also discards what it did since. External effects of resumed runs are not undone.
- A rollback never touches the root helper ledger.

A killed `host upgrade` (power loss, `SIGKILL`) can leave LCM stopped or the drop-in in `/run`. Restore from the set by the manual steps. A reboot removes the drop-in, and the next run removes it too.

### Manual upgrade

Use it when `lcm host upgrade` cannot run (no `host.json`, an unusual layout, a failed rollback), and for a schema-changing or unknown-version upgrade.

1. Prepare an independent recovery path and disable old and new automation, including self-deploy, deployed policy triggers and config sync. Review and preserve unresolved Machine operations and gates, because an old binary may not recognize them. Do not rely solely on a new-version gate to constrain an older controller.
2. Stop LCM and take a consistent pre-migration database backup using the WAL-aware procedure ([Manual backup](#manual-backup)), paired with the exact old binary, configuration and secrets. Preserve independent root helper receipts in place and do not restore an earlier ledger as part of this set.
3. Install the candidate manually, keeping the recovery set. Start one `serve` process for the data directory with automation disabled and validate migration, data integrity, API health, observations, operation evidence and maintenance gates before enabling automation.
4. If validation fails, stop the new controller and restore the matched pre-migration database, binary and configuration set.
   - Keep automation disabled while operations or gates remain unresolved, especially when rolling back to a version that cannot interpret them.
   - Reconcile with current helper receipts and independent observations before resuming.
   - Never run the old binary against the migrated database as a fallback.

Rollback cannot undo an OS reboot or shutdown request the helper already accepted. A timeout, restored database or older binary does not cancel it. Keep unknown outcomes unverified and require explicit maintenance exit under the Machine recovery contract ([machines.md](machines.md#maintenance-and-power-requests)).

### Startup recovery

At startup LCM recovers machine and router operation and maintenance state before writes and automation, then reconciles service states ([services.md](services.md#lifecycle-states-and-actions)) and resumes interrupted policy runs where the gate permits. Reconciliation continues every minute. An interrupted deployment is recorded rather than assumed complete.

## Resource use

The target is under 50 MB resident. `LCM_MEMORY_LIMIT` and `LCM_PPROF_LISTEN` are in the [configuration](#configuration).

- The retention settings bound the database through the hourly job, which prunes in bounded batches. Pruning frees pages for reuse but does not shrink `lcm.db`.
- Per-resource ceilings of machine and router history are in [machines.md](machines.md#events-gaps-and-history).
- The privileged helper ledger has its own capacity limits ([host-components.md](host-components.md#machine-power-helper)).

## Troubleshooting

Entries read symptom, cause, fix. Server logs are in `journalctl -u lcm`.

### Server does not start

| Symptom | Cause | Fix |
|---|---|---|
| Startup fails with a configuration error | An invalid value in `lcm.env` or a flag (for example `LCM_TRUSTED_PROXIES`, a retention below its minimum) | Read the error in `journalctl -u lcm`, correct the value ([Configuration](#configuration)) and restart |
| Startup fails naming the connections file or a secret | `LCM_CONNECTIONS_FILE` is invalid, not root-owned, or a password secret does not resolve | Fix the file or add the secret ([resources.md](resources.md#connections), [routers.md](routers.md#connection-setup)) and restart |
| A second `serve` is refused | `controller.lock` is held by another controller on the same data directory | Stop the other controller. Do not delete the lock file |
| Warning that a program is missing | `systemctl`, `docker` or `git` is not on the path | Install it or set `LCM_SYSTEMCTL`, `LCM_DOCKER` or `LCM_GIT`. This only logs; the server runs |

### Install and host apply

| Symptom | Cause | Fix |
|---|---|---|
| `host apply` exits 1 with `needs manual action: <what>` | A difference it does not fix itself, for example `lcm.env` owned by someone other than root, or the security component switched off | Fix the named item; for the security component run `sudo bin/lcm host apply --remove` ([install.md](install.md#rerun-and-check)) |
| `host apply` refuses to run | It runs as root from the installed binary, a `.prev`/`.failed` copy, a path under `/var/lib/lcm` or a file owned by `lcm` | Run `make build` in a reviewed checkout and use that binary |
| `host apply` refuses the `tailscale serve` port | Something else uses `tailscale.port` | Set another `tailscale.port` in `host.json` |
| `host apply` fails with no tailnet name | Tailscale is not signed in, or HTTPS certificates are not enabled | Sign in and enable HTTPS certificates |
| Backup and restore operations of a service are refused | `backup.dir` is not set in `host.json` | Set `backup.dir` ([install.md](install.md#host-configuration)) and run `host apply` |
| Backup fails with `must be accessible by root only` | The backup directory or a service directory was created with mode 0755, for example by an unprivileged `tar` | Make the directories root-owned 0700 with root 0600 files |
| `host status` shows `unknown` for root files | The command ran as a plain user | Run `sudo bin/lcm host status` |

### Self-deploy and upgrade

| Symptom | Cause | Fix |
|---|---|---|
| A deployment of `lcm` fails with `deploy.needsUpgrade` (exit status 75) | The candidate's storage schema differs from the running one | Run `make build && sudo bin/lcm host upgrade` on the host ([Upgrade](#upgrade)); the next commit with an unchanged schema deploys normally |
| A self-update did not take effect | The verification did not see the new version within 60 s and restored the previous binary | Inspect the logs (below). The service stays unhealthy until a good commit is deployed; the auto-deploy policy rolls back after its wait times out |
| `host upgrade` refuses | A self-deployed binary, `LCM_AUTOMATION` set in `lcm.env`, a running self-install (lock held), an update still being verified, a lower schema, or a commit older than the installed one | Use a reviewed build, remove the `lcm.env` setting, wait for the other process, or pass `--allow-older` for the commit case |
| `ROLLBACK FAILED` | The rollback could not verify the backup, confirm the stop, or get the old version healthy | Restore from the kept set by the [manual steps](#manual-upgrade) |
| LCM is stopped after a killed `host upgrade` | The command died without rolling back | Restore from the set by the manual steps; a reboot removes the drop-in under `/run` |
| A secret-backed notification node fails the run | The configured destination's secret is missing | Create the secret ([install.md](install.md#self-deploy)) |
| Deployments wait long for CI | `ci.status` uses the unauthenticated GitHub API, limited to 60 requests per hour per IP | Wait for the limit to reset |

Inspect and recover a self-update:

```sh
journalctl -u lcm -f                                   # the server
journalctl -u 'lcm-self-update-*' -n 50 --no-pager     # restarts and verifications
systemctl list-units --failed 'lcm-self-update-*'      # rejected updates; clear with systemctl reset-failed
```

A manual binary-only rollback is appropriate only for a verified equal-schema update. For schema changes or unknown compatibility follow [Upgrade](#upgrade) and restore the matching database and binary. After a safe equal-schema rollback, deploy the matching commit from the console or with `lcm resource action lcm deploy --version <sha>` so the catalog agrees.

### Services

| Symptom | Cause | Fix |
|---|---|---|
| A deploy fails with `fatal: repository ... does not exist` for a local repository | `lcm` cannot reach it: a parent directory is not searchable by `lcm`, or the files are not readable (for example a repository below a home directory with mode `0750`) | Put the repository in a shared location such as `/srv` ([services.md](services.md#source)) |

### Remote machines

| Symptom | Cause | Fix |
|---|---|---|
| The join command stops at the download with `403` | The client address is not in `LCM_AGENT_NETWORKS`, often because `LCM_TRUSTED_PROXIES` does not name `tailscale serve` | Set both ([Components](#components)) |
| `lcm resource enroll` answers 422 `the request came to a loopback address` | LCM was reached through a loopback address (an SSH tunnel) and `LCM_AGENT_URL` is not set | Pass `--server-url https://host` or set `LCM_AGENT_URL` ([Components](#components)) |
| `lcm resource enroll` answers 409 | The machine already has an active credential | Revoke it first ([machines.md](machines.md#revoking-an-agent)) |
| The join ends with `no report reached LCM` | The agent cannot reach LCM or LCM refuses its reports | On the machine: `journalctl -u lcm-agent` and `sudo /usr/local/lib/lcm-agent/lcm agent status` |
| The join ends with `relay socket did not start` or `security relay is unavailable` | `lcm-agent.socket` did not start (for example the collector's group is missing) or the relay token is unreadable; the agent reports anyway | On the machine: `journalctl -u lcm-agent.socket -u lcm-agent` and `sudo /usr/local/lib/lcm-agent/lcm agent status` |
| A remote machine's health is `unknown` | Its agent stopped reporting | The same two commands on the machine; `lcm resource agent <name>` shows the last report |

### Behind a reverse proxy

| Symptom | Cause | Fix |
|---|---|---|
| One client's failed logins lock out everyone | Every client has the proxy's address | Set `LCM_TRUSTED_PROXIES` to the proxy ([install.md](install.md#remote-access)) |
| Console updates stop arriving | The proxy buffers the event stream `/api/v1/events` | Turn response buffering off for that path |
