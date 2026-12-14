English | [繁體中文](zh-TW/routers.md)

# Routers

A router resource observes a Xiaomi router with stock firmware through its local web API and reboots it on a direct administrator request. This page covers the connection setup, the document, what LCM observes and how a reboot is verified. The shared model (phases, health, operations, impact) is in [resources.md](resources.md); the connections file format is in [resources.md](resources.md#connections).

## Overview

`type: router`, `adapter: xiaomi`. A router always names a connection (`spec.connection`): its address and credentials are host configuration, never part of the document.

- LCM reads the router's status and reports native health, events and history in the same shapes as the local machine ([machines.md](machines.md#events-gaps-and-history)).
- The only write is a controlled reboot. Configuration changes, Wi-Fi or client management and power-on are not supported.
- Rebooting a router can cut the operator's or LCM's own network path. Declare that with a `controlPath` relation from the resource that depends on the router ([resources.md](resources.md#relations-and-impact)).

## Connection setup

Before the router document can be saved, the host needs a secret and a connection.

1. Store the router's web password as a secret file owned by `lcm` with mode 0600, in `LCM_SECRETS_DIR` (default `<data dir>/secrets`). The console writes the same file under *Settings > API and integrations > Secrets* ([operations.md](operations.md#managing-secrets)); in the shell:

   ```sh
   sudo -u lcm sh -c 'umask 077; cat > /var/lib/lcm/secrets/home-router-password'
   ```

   Type the password, press Enter, then Ctrl-D. Trailing line breaks are removed.
2. Write the connections file, for example `/etc/lcm/connections.yaml` with mode `root:lcm 0640`, owned by root in root-owned directories, and list the router in `allowResources` and `reboot` in `allowActions`. The format and file rules are in [resources.md](resources.md#connections).
3. Set `LCM_CONNECTIONS_FILE=/etc/lcm/connections.yaml` in `/etc/lcm/lcm.env` and restart LCM.
4. Apply the router document ([Document](#document)).

The console shows the connection of a router, with the actions and resources it allows, on the router's *Config* tab ([Console](console.md#config-tab)).

A wrong connections file or an unresolvable secret stops startup, so check `journalctl -u lcm` when LCM does not come back. Two commands find the usual causes:

- `namei -l /etc/lcm/connections.yaml` shows the owner and mode of the file and of every directory above it.
- `sudo find /var/lib/lcm/secrets -mindepth 1 \( ! -type f -o -perm /077 \) -ls` lists secret files that are not regular files with mode 0600.

See also [operations.md](operations.md#troubleshooting).

## Document

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: home-router
spec:
  type: router
  adapter: xiaomi
  connection: home-router
  config:
    interval: 60s          # 15s-1h; default 60s
    staleAfter: 180s       # at least 2x interval, at most 24h; default 3x interval
    thresholds: { cpuPercent: 90, memoryPercent: 90, consecutive: 3, hysteresis: 5 }   # defaults
```

| Field | Type | Default | Meaning |
|---|---|---|---|
| `spec.connection` | string | required | Name of a connection of type `xiaomi` that lists this resource in `allowResources`. |
| `config.interval` | duration | `60s` | Time between observations, from `15s` to `1h`. The floor is higher than for machines because routers answer slowly and rate-limit their admin interface. |
| `config.staleAfter` | duration | 3 x `interval` | Age after which the latest observation no longer counts as fresh. At least 2 x `interval`, at most `24h`. |
| `config.thresholds.cpuPercent` | number | `90` | CPU percent at which health can turn `degraded`; above 0 and at most 100. |
| `config.thresholds.memoryPercent` | number | `90` | The same for memory. |
| `config.thresholds.consecutive` | integer | `3` | Fresh samples in a row required before a threshold fires; 1-120. |
| `config.thresholds.hysteresis` | number | `5` | Percentage points below the threshold the value must fall to before recovery; above 0 and below both thresholds. |

Checks and relations work as on every resource ([resources.md](resources.md#document)).

## Observation

Each managed router has its own loop at `interval`, at least every 30 seconds while a reboot waits for evidence. At most four router requests run at once, so a router that is down never delays the others. `lcm resource observe <name>` (or `POST .../observe`) takes one sample now.

Every attempt is stored with an `outcome`:

| Outcome | Meaning |
|---|---|
| `ok` | The router answered with status. |
| `unreachable` | No HTTP answer: refused, dropped or timed out. |
| `auth-failed` | The credentials were rejected. |
| `unavailable` | An answer without usable status. |
| `not-configured` | No usable connection or secret on this host. |

A rejected login is never retried within a call, so a wrong password costs one attempt per sample. After an authentication failure the password is read again from the secret on the next attempt, so a rotated secret takes effect without a restart.

### Measurements

CPU percent and cores, memory percent, uptime, temperature, client count, WAN link, status, uptime and type, traffic rates and totals, model and firmware, each with per-source coverage. WAN addresses, DNS servers, MAC addresses and the serial number are never read.

### State and health

- `state` is `online` while the latest attempt is fresh and `ok`, `offline` while it is fresh and `unreachable`, and `unknown` otherwise.
- Native health is `down` for a fresh `unreachable` attempt.
- CPU or memory at or above its threshold for `consecutive` fresh samples makes health `degraded`, until the value falls to the threshold minus `hysteresis`.
- A missing CPU or memory value, any other failed outcome and stale data are `unknown`.

Native health is combined with the resource's checks as described in [resources.md](resources.md#state-and-health).

### Events and history

- Events (`lcm resource events`, SSE `observation`): `router.reachability.changed`, `router.boot.changed`, `router.health.changed`, `router.threshold.firing` and `router.threshold.recovered`, `router.collector.changed`.
- History: `lcm resource history` or `GET .../history[?resolution=minute&from=&to=&step=]`. Items carry the measurements under `data`; shape, ranges and order are in [machines.md](machines.md#events-gaps-and-history).
- Snapshots, minute points and events share the machine retention settings and row ceilings ([machines.md](machines.md#retention)).

## Reboot

```sh
lcm resource reboot home-router --reason 'Clear stuck WAN' --confirm home-router
lcm resource operation home-router <operation-id>
```

The CLI prints the impact, the version and the generated idempotency key, and asks before sending. Pass `--yes` when stdin is not a terminal, plus `--acknowledge-impact` when the router has dependents ([resources.md](resources.md#relations-and-impact)).

A reboot is a durable operation ([resources.md](resources.md#operations)). It is allowed only when all of these hold; `lcm resource capabilities <name>` shows them:

- The router is managed, its connection is configured, matches the adapter, allows this resource and lists `reboot` in `allowActions`.
- The latest observation is fresh and `ok`, and reports uptime.
- No other operation of the router is unresolved, and local machine maintenance is not active.
- The request is a direct administrator request with a reason, the router's exact name in `confirm`, the current version, an idempotency key and, when the router has dependents or control dependents, `acknowledgeImpact`.

The request is stored, sent once and never resent, also after a restart. Submitting it makes the router's loop observe at once. The outcome is one of:

| Outcome | When |
|---|---|
| `succeeded` | A fresh `ok` observation after the submission, within 10 minutes, shows a boot after the submission (observed time minus uptime, 1 minute tolerance) and after the boot seen before the request. |
| `failed` | The router rejected the request, or it was never delivered: rejected authentication, or a request LCM could not record or was stopped before sending. |
| `indeterminate` | The request was accepted or its answer was lost, and no evidence arrived within 10 minutes; or LCM stopped after sending it but before recording the outcome. |

A retry with the same idempotency key returns the stored operation, closed first if its submission was abandoned.

To close an `indeterminate` operation after reviewing the router, run `lcm resource resolve <name> <id>`. It needs a reason and the current version and is allowed only after the 10-minute deadline. It never turns the operation into a success and is audited as unverified.

Retiring or unmanaging a router with an unresolved operation is refused.

## Endpoints and limitations

The client calls only these endpoints: `xqsystem/init_info`, `xqsystem/login`, `misystem/status`, `xqnetwork/wan_info`, `xqsystem/reboot` and `web/logout`. It handles the SHA-1 and SHA-256 login modes the router announces.

- Endpoints that return WAN or Wi-Fi passwords (such as `pppoe_status`, `misystem/newstatus`, `wifi_detail_all`) are never called. Redirects are not followed.
- Routers sharing a connection share one session and login sequence.
- The router accepts a login nonce only if it is newer than the last one from the same device ID, so at most one login per second succeeds per device ID.
- Give each connection to the same router its own `deviceId`, a locally administered MAC such as `02:...`. The default is `02:4c:43:4d:00:01`.
- Not supported: configuration changes, Wi-Fi or client management, power-on.
