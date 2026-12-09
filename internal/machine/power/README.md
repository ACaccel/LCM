# Restricted local power helper

Package `power` is the handoff between the Machine coordinator and a root helper that asks systemd to reboot or power off the local host. The coordinator calls a fixed sudo wrapper, which runs the `lcm machine-helper` command as root. It records receipts of the handoff, never proof that power changed, and requires Linux with systemd.

Installation and its operator checks are in [host-components.md](../../../docs/host-components.md#machine-power-helper). Request rules and outcomes are in [machines.md](../../../docs/machines.md#maintenance-and-power-requests). This page is the contract for maintainers.

`lcm host apply` installs the wrapper, the pinned binary and the sudoers rule only with `components.machinePower: true`, which is off by default. It never creates the configuration or the ledger. No actual power operation is part of the tests.

## Coordinator API

Preparing a request:

1. Build a `Binding` with lowercase UUIDs for the controller, the operation and the current boot, the action (`Reboot` or `GracefulShutdown`) and `IssuedAt` and `ExpiresAt` in Unix milliseconds, at most five minutes apart.
2. Set `RequestHash = power.Hash(binding)`.
3. Call `Client{Runner: runner}.Call(ctx, Request{Version: power.Version, Method: power.Prepare, Binding: binding})`. Do this only after durable controller intent, identity, administrator authorization, maintenance and recovery gates exist.
4. Persist the exact binding and the prepared receipt before `Submit`.

Rules for every call:

- `Prepare`, `Submit` and `Query` use the same binding. IDs are never reused, including after expiry or a controller restore.
- After a timeout, transport error, lost response or controller restart, query first.
- An absent receipt is not permission to create a replacement operation or to retry an uncertain handoff. A new operation requires coordinator reconciliation.

### Receipt states

| State | `OSRequested` | Meaning |
|---|---|---|
| `Accepted` | false | Prepared only. No OS command was issued. |
| `Submitting` | false | The durable fence before the OS command. A recovered `Submitting` becomes `Indeterminate` without issuing a command. |
| `Accepted` | true | The fixed OS request returned success, and nothing more. |
| `Failed` | false | Terminal; no OS command was issued. Either a prepared request expired before submission, or the validity window ended or the call was cancelled after the fence and before the command. |
| `Indeterminate` | false | The handoff outcome is unknown. Every OS command error is uncertain, including a timeout. |

`OSRequested` is only ever true together with `Accepted`.

No receipt proves completion. Reboot completion needs independent coordinator verification of identity, a new boot and health. Shutdown cannot prove power-off locally, even if the machine boots again later.

## Protocol

Protocol version 1 is one JSON object on stdin followed by EOF, and one JSON response on stdout, at most 4 KiB each. The privileged entry bounds pipe reads to 30 seconds. The client bounds its whole invocation to 35 seconds.

Decoding fails closed on unknown fields, duplicate keys, trailing values, invalid UTF-8, invalid bindings and unsupported versions, methods or actions.

| Method | Effect |
|---|---|
| `prepare` | Creates the receipt in `Accepted` with `OSRequested=false` after all checks pass. An existing receipt is returned unchanged. |
| `submit` | Requires an existing receipt; repeats the checks, writes `Submitting`, runs the OS request and records the result. |
| `query-operation` | Returns the stored receipt. It never creates one and works while control is disabled. A stored `Submitting` receipt becomes `Indeterminate` on any method. |

The request hash is the SHA-256 hex of Go `encoding/json`'s encoding of `Binding` in declared field order, with `requestHash` set to the empty string and still present. It binds the helper request, not an arbitrary controller document hash.

The validity window is checked before the system checks and again after them, and once more after the `Submitting` fence, so a slow check or write cannot extend the authorization. The OS request itself runs with a deadline at `ExpiresAt`.

### Response codes

A rejection is `{"version":1,"code":"<code>"}` on stdout. A response carries exactly one of `receipt` and `code`.

| Code | Reason |
|---|---|
| `invalid-request` | The request failed decoding or validation. |
| `not-configured` | The helper has no store, system or clock, or the binding's controller ID differs from the configured one. |
| `control-disabled` | Control is disabled and the method is not `query-operation`. |
| `storage-unavailable` | Lock contention, or a storage, permission, corruption or write error. |
| `id-collision` | The ID exists with a different binding. |
| `receipt-missing` | `query-operation` or `submit` found no receipt. |
| `expired-or-future` | The validity window does not contain the current time and no receipt exists. |
| `boot-mismatch` | The boot ID differs from the binding or cannot be read. |
| `preconditions-failed` | The OS checks failed. |
| `cancelled` | The context ended after the checks. |

The receipt `reason` values are `handoff-interrupted`, `expired-or-future`, `expired-or-cancelled-before-request` and `os-request-uncertain`.

The command entry returns success for such a rejection, so only the JSON response reaches the combined `execx` output and it stays valid JSON. `Client.Call` turns a code into an error, and also rejects a response that is truncated or cannot be decoded (query the receipt before retrying), a receipt whose binding differs from the request, and an unknown receipt state.

### Go interfaces

`Helper`, `System`, `ReceiptStore`, `ReceiptTx` and `clock.Clock` allow deterministic coordinator and crash-window fixtures. Production uses `ServeLocal`; the command entry is `(*app).machineHelper(ctx, args)` in `cmd/lcm/machine_helper.go`.

## Deployment contract for parent integration

This is the contract an installation must meet, whoever performs it.

1. Install a root-owned wrapper at exactly `/usr/local/libexec/lcm-machine-power`.
   - It accepts no arguments, and rejects any.
   - It clears the environment and executes exactly `/usr/local/libexec/lcm-machine-helper machine-helper`, a root-owned, version-pinned copy of the binary.
   - It never forwards caller arguments, and never uses a caller PATH, interpreter, command, config path or storage path.
   - Its directories and the pinned executable are root-owned and unwritable by other users.
   - Never execute the service-account-writable self-deploy binary.
   - Enforce an overall deadline including stdin reading; the client already bounds its invocation to 35 seconds.
2. Grant only that exact wrapper, with no arguments, to the dedicated LCM account through noninteractive sudo.
   - Do not grant sudo to `lcm`, `systemctl`, a shell or an arbitrary executable.
   - The client argv is exactly `/usr/bin/sudo -n -- /usr/local/libexec/lcm-machine-power`.
   - The sudoers rule is `lcm ALL=(root) NOPASSWD: /usr/local/libexec/lcm-machine-power ""`. The final empty argument string is essential to match no arguments.
3. Provision `/etc/lcm/machine-power.json` as root, a regular file with mode 0600: `{"version":1,"controllerID":"<stable lowercase UUID>","systemdVersion":258,"recoveryReady":false}`.
   - Pin the systemd major to the locally validated version (minimum 248). A different installed version fails closed until validated and configured.
   - `recoveryReady` stays false until startup restores unresolved operations and maintenance gates before all write paths and automation.
   - `recoveryReady` false, or a configured version below 248, disables control and keeps queries available.
   - The helper also requires `lcm.service` to report `is-enabled` exactly `enabled`.
4. Initially provision `/var/lib/lcm-machine-power`, root-owned with mode 0700, with a root-owned regular single-link `lock` and `receipts.json`, both mode 0600.
   - The lock is empty. The initial ledger is `{"version":1,"receipts":{}}`.
   - Durably sync the initial files and their directory before enabling control.
   - All configuration and storage ancestors are root-owned, unwritable by group and others, and free of symlinks.
   - Existing insecure paths are rejected, never repaired by the helper.
5. Preserve the ledger and lock across reboot, binary rollback and controller backup and restore.
   - Never initialize a missing ledger during recovery.
   - Never replace or delete a live lock, or reset or roll back the ledger.
   - A stale but valid ledger backup cannot be detected from local files alone. Restoring one requires disabling control and external reconciliation first.

The privileged entry takes no paths, flags or environment configuration. It requires root and a pipe on stdin; regular files and terminals fail closed.

### Ledger limits

The ledger permanently retains every ID. There is deliberately no automatic pruning and no ID reuse, so a deployment needs a reviewed capacity and migration strategy before it reaches a limit.

| Limit | Behavior at the limit |
|---|---|
| 10,000 retained receipts | New receipts are refused. |
| 16 MiB ledger | A larger write fails closed. |

Every transaction takes an exclusive nonblocking `flock`. A write goes through a same-directory exclusive temporary file, file `fsync`, atomic rename and directory `fsync`. Lock contention and storage, permission or corruption errors fail closed. A crash may leave a root-only unused temporary file, which is never used as receipt evidence.

## Fixed OS boundary and limitations

Only `/usr/bin/systemctl` and `/usr/bin/busctl` are used, through bounded direct argv with a clean environment and no shell. Each command takes at most 5 seconds and 16 KiB of output.

The checks run in this order, and `Submit` repeats them:

1. The installed systemd major equals the pinned version, at least 248.
2. `lcm.service` is enabled, so the controller autostarts.
3. logind `CanReboot` or `CanPowerOff` returns `yes`.
4. There is no login session and no inhibitor. Every one is conservatively rejected, including idle sessions and unrelated or delay inhibitors. There is no caller override.

The final command is `/usr/bin/systemctl --system --no-ask-password --check-inhibitors=yes reboot`, or the same with `poweroff`. There is no `--force`, `systemd-run`, remote transport, power-on or arbitrary unit or path option.

- OS checks are snapshots, so the final explicit inhibitor check stays necessary.
- Errors do not reveal session identities, inhibitor contents or raw OS diagnostics.
- Actual systemd and logind compatibility, root installation, recovery ordering and a real reboot or shutdown need separately authorized integration validation. The fake-command tests of this package do not establish those deployment properties.

References: [systemctl inhibitor checks](https://www.freedesktop.org/software/systemd/man/258/systemctl.html), [logind capability, session and inhibitor interfaces](https://www.freedesktop.org/software/systemd/man/258/org.freedesktop.login1.html), [busctl structured output](https://www.freedesktop.org/software/systemd/man/258/busctl.html).
