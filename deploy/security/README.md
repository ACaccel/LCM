# Security component: restricted helper contract

`helper.py` is the fixed JSON RPC helper of the optional security component. LCM calls it with `sudo -n` for the console's host controls, and it never offers a root shell. The component also holds `install.py` (the root installer that `lcm host apply` runs) and `runtime.py` (the collector and its reports).

Installation is in [host-components.md](../../docs/host-components.md#security-component), behavior and operator controls in [security.md](../../docs/security.md). This page is the contract for maintainers of the helper.

## Trust boundary

The helper exposes six fixed operations. It accepts no arbitrary root shell, file read or write, service name, destination URL or baseline acceptance.

- It is one Python script invoked as `/usr/bin/python3 -I /usr/local/libexec/lcm/security-host/helper.py` with no other arguments; the sudoers rule allows exactly that command.
- Every privileged input, configuration ancestor, journal and file destination is root-owned, not group- or world-writable, and not a symlink.
- Files it reads are regular files with a single link and are read without following symlinks.
- Private collector status runs with the collector UID, its GID and no supplementary groups. Root never follows paths the collector controls.
- The helper lives under `/usr/local/libexec/lcm/security-host` and its policy under `/etc/lcm/security-host`, both inside the curated integrity and audit roots.
- Installation does not accept resulting AIDE differences and does not rebuild the baseline.

### Policy

The policy has version 2. It pins the SHA-256 digests of exactly the files the component renders:

- the AIDE timer and the AIDE configuration
- the managed core audit rules
- the Nginx observation configuration
- the hook of every granted service and category

Optional files the helper writes itself (the AIDE schedule drop-in and the optional audit rules) are recorded separately. A pinned file whose digest changed, an optional file present without a matching recorded digest, and a recorded optional file that is missing are drift.

While there is drift, every operation except `aide.check` and `baseline.request` is disabled with the reason "Managed configuration drift requires local review."

## Protocol

Requests and replies are bounded JSON on stdin and stdout, protocol version 1.

| Limit | Value |
|---|---|
| Request size | 16 KiB |
| Nesting of arrays and objects | 8 levels |
| Reply size | 64 KiB |

A request must carry `version` 1 and the `machineId` of the policy, and exactly the keys of its command. Anything else is `invalid`.

| Command | Further keys | Reply key |
|---|---|---|
| `status` | none | `status` |
| `preview` | `requestId`, `action`, `reason`, `actor`, `expectedDigest`, `settings` | `preview` |
| `apply` | `requestId`, `previewHash`, `reason`, `actor` | `operation` |
| `operation` | `requestId` | `operation` |

A failed request answers `{"version":1,"error":"<code>"}`.

| Error | Meaning |
|---|---|
| `invalid` | Malformed, oversized or too deeply nested request, unknown keys, or settings that fail validation. |
| `busy` | Another helper call or a root installer operation holds or waits for the lock. |
| `conflict` | The request ID was reused with different intent, or the `expectedDigest`, preview hash, reason or actor does not match, or the preview expired. |
| `not-found` | No journal exists for the request ID. |
| `unavailable` | Any other failure, including a disabled action and a full journal. A failure while applying is recorded in the operation as `failed` or `indeterminate` instead. |

Field rules:

- `requestId` matches `[A-Za-z0-9][A-Za-z0-9._:-]{0,99}`.
- `reason` and `actor` are printable text of 1 to 500 characters.
- `expectedDigest` must equal the effective digest of the policy, files and optional files at preview time.
- A preview expires after ten minutes.

## Fixed operations

| Action | Effective behavior |
|---|---|
| `aide.check` | Start the existing single-instance systemd comparison; poll the operation for a fresh protected report. |
| `aide.schedule` | Change one drop-in on the existing daily timer, preserve jitter, reload and restart, and verify the read-back. |
| `nginx.configure` | Render the thresholds of `auth`, `api`, `upload` and `socket` into the observation configuration and every service hook, validate, reload and verify; dry-run stays on. |
| `audit.profile` | Select only locally approved optional rules; the required core remains intact; load and verify the essential keys. |
| `aide.profile` | Record a selected approved profile set for local baseline review; keep the active scope unchanged. |
| `baseline.request` | Record a baseline review request without altering or accepting the baseline. |

Settings per action:

| Action | Settings |
|---|---|
| `aide.check`, `baseline.request` | None. |
| `aide.schedule` | `hour` 0 to 23 and `minute` 0 to 59. |
| `nginx.configure` | `limits`: exactly one entry per category with `rate` (`<n>r/s` or `<n>r/m`, n up to 99999), `burst` 1 to 10000 and `connections` 1 to 4096. |
| `audit.profile`, `aide.profile` | `profiles`: every approved profile once as `{name, enabled}`, at most 16. A required profile cannot be disabled. |

Behavior that holds for several actions:

- Optional audit changes use only exact managed watch additions and removals and generate boot rules without `augenrules --load`. Unrelated runtime rules are preserved.
- `nginx.configure` keeps `limit_req_dry_run` and `limit_conn_dry_run` on in every hook. Nothing in the rendered configuration rejects traffic.
- `aide.profile` and `baseline.request` end in `awaiting-local-approval`.
- The default installer provides no optional profiles: the policy starts with the required `reviewed-baseline` and `core` profiles. An administrator must review and add optional templates to the root policy before those controls become available.
- The helper has no R11 enabling operation. Enforcement needs a separately reviewed helper revision after the representative traffic review.

## Deployment

`lcm host apply` installs and upgrades the helper with the rest of the component. It installs the sudoers rule last, after the installer verified that the helper answers a status request. An installation that needs review is reported and left unchanged, and the installer's transactions make each change reversible ([security component](../../docs/host-components.md#security-component)).

The LCM unit must permit the narrow sudo entry point: it sets neither `NoNewPrivileges` nor `RestrictSUIDSGID`. Do not broadly relax a sandbox automatically. After installation, verify an actual unprivileged status invocation with `GET /api/v1/security/host`.

## Locks and busy states

- The helper and the installer hold `/run/lcm-security.lock` while they change the component.
- `nginx.configure` also takes `/run/lcm-ingress.lock`, which the ingress component holds while it changes Nginx. It does so before it re-reads and changes the files.
- While `/run/lcm-security.pending` exists, is root-owned and is less than an hour old, a root installer operation is waiting for or holding the lock. The helper then refuses every request with `busy`, so the `lcm` account cannot keep the lock from root by calling the helper repeatedly.
- A lock held by another process is `busy` immediately; the helper does not wait.

## Recovery and local approval

Operations are recorded in a protected journal under `/var/lib/lcm-security-host/operations`, one file per request ID. LCM's audit log is the authoritative record of who requested a change ([security](../../docs/security.md)).

### Journal and rollback

1. A preview persists root-protected intent, digest, expiry, actor and reason. The actor is declared by the caller and is only a reference.
2. A request ID cannot change intent: a different intent for a known ID is `conflict`.
3. Apply rechecks the digest under the global control lock and persists `running` before any side effect.
4. A later query reconciles `aide.check` using the actual unit and a report newer than the recorded execution start.
5. An interrupted configuration change becomes `indeterminate`. It is never executed again implicitly.

The journal keeps one digest each of the files before the change, of the candidate files and of the policy before it, never their content. This keeps it far below its read limit whatever the number of services. The content to restore stays in the helper's memory.

- Verified command failures restore only candidate files that are still unchanged.
- A failed rollback leaves the operation `indeterminate` and requires administrator review.

### Journal capacity

The journal holds at most 2,000 operations. When it is full, a preview first removes finished operations: `succeeded`, `failed`, or `prepared` with an expired preview. Only those whose last update and preview expiry are both more than 90 days old go, so old history cannot block new previews forever.

- `running`, `indeterminate` and `awaiting-local-approval` operations are never removed.
- Journals the helper cannot read are kept for local review.
- While the journal is still full, previews are refused. Approval receipts are never removed.

### Time budget

| Budget | Seconds |
|---|---|
| One fixed command | 5 |
| One request | 25 |
| Rollback, its own budget | 12 |

When the request deadline passes, the change unwinds through the same rollback. Both budgets together stay below the 45 second limit of LCM's client, so the outcome is in the protected journal before LCM stops waiting.

LCM writes a `security.host.apply.start` audit entry before it hands an apply to the helper. It stores the result with its `security.host.apply` entry even if the requesting client disconnects.

### Local approval receipt

After manually reviewing differences and completing the existing local sudo baseline or profile workflow, an administrator records completion with a receipt at `/var/lib/lcm-security-host/approvals/<requestId>.json`. The web API cannot write it.

```json
{"requestId":"<request ID>","previewHash":"<64-character preview SHA-256>","approvedAt":"<UTC time, RFC 3339>","baselineDigest":"<SHA-256 of the accepted baseline>"}
```

| Field | Value |
|---|---|
| `requestId` | The exact protected journal request ID. |
| `previewHash` | The preview hash of that journal. |
| `approvedAt` | The actual approval time, with a time zone, in UTC. |
| `baselineDigest` | SHA-256 of `/var/lib/workstation-security/aide/aide.db`. |

- Create the file root-owned with mode 0600. The helper rejects non-root ownership, group- or world-writable files, symlinks and files with extra links, and accepts exactly these four keys.
- A receipt records completion only. It does not update the baseline or the active profile configuration.
- The helper verifies the receipt's ownership and that `baselineDigest` equals the current baseline.
- `baseline.request` completes once a valid receipt exists. It never changes an active scope itself.

`aide.profile` has an additional condition:

1. The local administrator applies the requested approved scope and reviews or updates its baseline through the existing local procedure.
2. They reconcile the root policy's enabled profile selection and managed configuration hashes.
3. Completion requires a fresh, drift-free root policy whose complete `{name, enabled}` profile selection matches the original request.

A receipt alone cannot complete a profile change while the previous scope remains active. The request then stays awaiting local approval, with a scope review reason in its result.

## Integrity records

The daily check explains each difference from the baseline before it reports ([host components](../../docs/host-components.md#aide-baseline)). Two root-only inputs make that possible.

`/etc/workstation-security/integrity.json`, written by `install.py`:

```json
{"version": 1, "accept": true, "paths": ["/etc/ssh", "/usr/local/bin/lcm"], "ignore": ["/opt/web"]}
```

- `paths` and `ignore` are the scope of `aide.conf`. A path is watched when it is one of `paths` or below one, and not one of `ignore` or below one.
- `accept` is the host's `acceptExplained`. Without readable settings nothing is accepted automatically.

`/var/lib/workstation-security/expected/<SHA-256 of the path>.json`, one record per watched path, replaced atomically by whichever of LCM's root programs last changed the path:

```json
{"version": 1, "path": "/usr/local/bin/lcm", "kind": "file", "sha256": "<hex>", "mode": 493, "uid": 0, "gid": 0, "writer": "self-install", "at": "<UTC time, RFC 3339>"}
```

| Field | Value |
|---|---|
| `kind` | `file` (with `sha256`, `mode`, `uid`, `gid`), `dir` (with `mode`, `uid`, `gid`), `link` (with `link`, the target) or `removed`. |
| `mode` | Permission bits as a number, including set-user-ID, set-group-ID and sticky. |
| `writer` | `host-setup`, `deploy-helper`, `self-install`, `security-installer` or `security-helper`. Informational. |

- A writer records what is at the path after its own change, never what a caller asked for, and only inside the watched scope.
- A writer that enables or disables a unit also records the links systemd makes or removes for it in the `.wants` and `.requires` directories. Only a link named after the unit that points at the unit's own file counts.
- A record that cannot be written is skipped. The path then stays unexplained and is reported for review.
- The check accepts a record only when its file name matches its `path` and the scanned entry equals it in type, owner, mode and content.
- The directory is `root:workstation-security` 0750 and each record 0644, so the collector can read `path` and `at`. It reports an audited change as `origin=recorded` when records cover every path of that minute's changes within two minutes ([security](../../docs/security.md#origin-of-audited-changes)); it never reads the recorded files themselves.

A run that accepts a baseline writes `/var/lib/workstation-security/acceptances/<run ID>.json` with the digests of the previous and the new baseline and every accepted entry (`path`, `change`, `source`). The latest 400 are kept.

## Validation

`make security-check` runs the Python tests of the installer, collector and helper; `make check` includes it. The tests use only temporary files and fake OS commands and never invoke live sudo or systemctl.
