English | [繁體中文](zh-TW/migration.md)

# Moving a host

How to move an existing LCM host, with its managed services, to another machine. The procedure is built from documented commands; LCM does not automate the move. To install a fresh machine without moving anything see [install.md](install.md); for backups and upgrades of one host see [operations.md](operations.md).

Examples use `example.org` as the domain, `<svc>` as a managed service and `alice` as the operator.

## What lives where

| What | Where | How it moves |
|---|---|---|
| LCM state, secrets, calendars, agent CA | `/var/lib/lcm/{lcm.db,secrets,calendars}` and `agent-ca` when the [agent channel](operations.md#agent-channel) is on | Copy from the stopped controller. The daily self backup in `/var/lib/lcm/backups` is the fallback |
| Host configuration | `/etc/lcm/host.json` | Copy, then review: operator, toolchain paths, ports and `ingress.listen` addresses are host specific |
| Server settings, connections file | `/etc/lcm/lcm.env`, the file named by `LCM_CONNECTIONS_FILE` | Copy the settings you changed by hand. The connections file stays root-owned in root-owned directories ([resources.md](resources.md#connections)) |
| Service secrets | `/etc/<svc>/env`, `<instance>.env`, `backup.env` | Copy by hand as root (root:`<svc>` 0640; `backup.env` root:root 0600). They are not in any backup set |
| Service data | `/var/lib/<svc>` | Moves through the typed backup sets of the sources the document declares. Anything undeclared is lost |
| Backup sets | `<backup.dir>/<svc>/<id>/` | Copy as root, unchanged (layout) |
| Certificates | `/etc/letsencrypt` | Copy preserving owners and links (`tar --numeric-owner`), or issue anew |

Not copied:

- `/var/lib/lcm/{work,cache,backups}`: build checkouts are fetched again, and caches refill. Self backups stay with the old host.
- `/var/lib/lcm-deploy`, `/var/lib/lcm-machine-power`, `/var/lib/workstation-security`, `/var/lib/lcm-ingress` and `/opt/<svc>` are not portable. Helper ledgers, receipts and the security baseline belong to one host and are never copied. Releases come from a deploy, route options from `apply-route`.

## Before you start

- Install the new host from the same commit the old host runs, so the storage schemas are equal ([operations.md](operations.md#upgrade)).
- Choose a quiet window, and lower the DNS TTL of the domain in advance.
- The repositories of the services must be reachable by the `lcm` account of the new host at the same URLs. A local development repository is copied and owned by `lcm` ([services.md](services.md#source)).
- Plan a root-only staging directory on the new host, for example `/root/move`, and a trusted channel to copy to it.
- Never run both controllers with automation on against the same services, repositories or domain.

## Steps

The numbering is continuous across the groups below; "step 5" always means the same step.

### Old host: freeze and back up

1. Pause every deployed policy so nothing deploys or restarts meanwhile: `lcm policy pause <policy>`. Active runs continue, so wait for them.
2. Note the commit each service runs (console deployments, or `lcm get resources <svc> -o json`, field `service.deployedVersion`), and note `lcm version` together with `lcm storage-schema`.
3. For each service, stop it and back it up:

   ```sh
   lcm resource action <svc> stop --wait --acknowledge-impact
   lcm resource action <svc> backup --wait
   lcm get backups <svc>
   ```

   Stopped services make the sets consistent across sources. In the listing of the new set, `restorable` must be `true`.
4. Copy `/etc/<svc>/*.env`, `host.json`, `lcm.env` and the connections file to the staging directory on the new host over a trusted channel. Copy the backup sets as root:

   ```sh
   sudo tar -C /var/backups/lcm-services --numeric-owner -cf - <svc>/<id> \
     | ssh new-host 'sudo install -d -m 0700 /var/backups/lcm-services /var/backups/lcm-services/<svc> \
       && sudo tar -C /var/backups/lcm-services -xpf - --numeric-owner'
   ```

   The new host has no backup directory yet, and `tar` would create the missing `<svc>` directory with mode 0755, which the helper refuses (`must be accessible by root only`). `install -d` creates both as root 0700, the mode `host apply` requires of an existing `backup.dir`. Afterwards the set directory must be root 0700 with root 0600 files and an unchanged `manifest.json`.
5. Stop LCM with `sudo systemctl stop lcm.service`. Copy `lcm.db` with any `-wal` and `-shm` files (a clean stop leaves none), `secrets/`, `calendars/` and `agent-ca/` (when it exists) with `tar --numeric-owner` or `rsync` to a root-only (0700) staging directory on the new host. Do not restart the old LCM: this is the rollback point.

### New host: install

6. Do steps 1 to 3 of [Install a new host](install.md#install-a-new-host), with these differences:
   - Instead of `host init`, create `/etc/lcm` (root:root 0755) and install the copied `host.json` there as root:root 0644, then review it. `host init` never replaces a file. The grants of its `services` are applied by `host apply`.
   - Build from the commit the old host ran. Keep `components.security` `null` for now.
   - If the file enables `components.ingress`, copy `/etc/letsencrypt` before this `apply` (step 10), so that it reuses the certificate.
   - `host apply` writes `/etc/lcm/lcm.env` only when missing. Add the settings you changed by hand (compare with the copied file) and set `LCM_AUTOMATION=off` there, then run `sudo systemctl restart lcm.service`. No policy or trigger runs until step 12; API and CLI actions still work.
   - The admin password asked for during `apply` is replaced by the restore in step 7.

### New host: restore state

7. Restore LCM's state:
   1. Stop `lcm.service`.
   2. Replace `lcm.db` (removing stale `-wal` and `-shm` files), `secrets/`, `calendars/` and `agent-ca/` from the staging directory.
   3. Set the owner to the new host's `lcm` account with `chown -R lcm:lcm`. User IDs differ between hosts, so do not extract with `--same-owner`. Use modes 0600 for files and 0700 for directories.
   4. Start LCM.

   After the restore the old admin account and tokens apply. The token file `~alice/.config/lcm/token` from step 6 does not, so create a new one:

   ```sh
   (umask 077; sudo -u lcm /usr/local/bin/lcm token create --name cli --data-dir /var/lib/lcm > ~/.config/lcm/token)
   ```

### New host: accept device identity

8. The restored machine resource keeps the old host's device identity, which reads as `changed` and blocks verified control ([machines.md](machines.md#changed-device-identity)).
   1. Wait for the first observation of the new host: `lcm resource observe <name>`. `machine.status.identity` reads `changed`.
   2. Accept the new identity:

      ```sh
      lcm resource rebind-identity <name> --reason "host moved" --confirm <name>
      ```

      The command shows the plan and asks; add `--yes` without a terminal.

   The rebound resource keeps its ID and history, so `components.security.machineId` and the helper's `controllerID` stay valid. Operations still open from the old host are closed unverified when they can no longer act; the rebind command is refused when one still can.

### New host: restore services

9. Restore the services one at a time:
   1. Copy the service secrets into place and create the empty databases and users.
   2. Deploy the commit noted in step 2, which creates the account, unit and release: `lcm resource action <svc> deploy --version <commit> --wait`.
   3. Restore the data: `lcm resource action <svc> restore --backup-id <id> --wait`. The newest set is used when `--backup-id` is omitted. `lcm get backups <svc>` lists the copied sets, and the helper verifies every artifact against the manifest. MongoDB users are restored only with `--restore-users --confirm <svc>` ([host-components.md](host-components.md#deploy-helper)).
   4. Send the route options to the ingress: `lcm resource action <svc> apply-route`.

### New host: ingress and certificates

10. If the ingress is enabled:
    - Copy `/etc/letsencrypt` before the first `host apply` that has `components.ingress`; it then reuses the certificate. Otherwise switch DNS first and run `sudo bin/lcm host cert issue`.
    - Set `ingress.listen` to this host's addresses.
    - Check the site before the switch: `curl --resolve example.org:443:203.0.113.10 https://example.org/<svc>/`.

### New host: security and power helper

11. If you use the security component, set `components.security.machineId` to the machine ID of the copied `host.json` (unchanged by step 8) and run `sudo bin/lcm host apply`. Review and accept a new baseline ([host-components.md](host-components.md#security-component)).

    For machine power, provision the ledger and `machine-power.json` again by hand on this host with the same ID as `controllerID`. The old host's receipts do not move ([host-components.md](host-components.md#machine-power-helper)).

### Switch and verify

12. Switch DNS to the new host and verify:
    - `sudo bin/lcm host status`.
    - `lcm get resources` (health, deployments).
    - Routes over HTTPS.
    - A fresh backup of each service: `lcm resource action <svc> backup --wait`. Retention keeps only the newest set of each UTC day, so the fresh backup removes a copied set made the same day; the old host keeps its copy until step 13.
    - The admin login.

    Then remove `LCM_AUTOMATION=off` from `lcm.env`, restart LCM, resume the policies (`lcm policy resume <policy>`) and check that the policies run as before.

### Decommission the old host

13. Keep the old host stopped for a few days, then decommission it as far as LCM goes:
    1. While LCM and `host.json` exist, remove what needs them: `sudo bin/lcm host ingress revert`, and with `components.security` `null` run `sudo bin/lcm host apply --remove`. This is an `apply`, so it converges the host as well.
    2. Run `sudo deploy/uninstall.sh --purge`. It removes LCM, its data, `/etc/lcm` and the account. It does not remove the managed services' units, accounts, `/opt/<svc>` and `/var/lib/<svc>`, the helper files and ledgers (`/usr/local/libexec/lcm-deploy*`, `/etc/sudoers.d/lcm-deploy`, `/var/lib/lcm-deploy`, `/var/{lib,cache}/lcm-build`, the backup directory) or the ingress site; remove those by hand.
    3. Remove the old node from the tailnet.
    4. Tokens of the old LCM (the operator's seed token too) were copied with the database. Revoke on the new host those that must not work any more: `lcm token list`, then `lcm token revoke <id>`.

## Rollback

- **Before the DNS switch.** The old host is untouched apart from stopped services and paused policies. Start `lcm.service`, start the services (`lcm resource action <svc> start`), resume the policies, and stop the new host's LCM. Nothing is lost.
- **After the DNS switch.** The new host holds newer data. Take a backup of each service there, copy the sets back and `restore` them on the old host (its LCM state is then older than the new one's). Switch DNS back only after that.

Never run both controllers with automation on against the same services, repositories or domain.

## Known limits

- LCM does not automate the move itself; every step is an explicit command.
- Router connections need the new host to reach the router, and the connections file in place before LCM starts ([routers.md](routers.md#connection-setup)).
- Online backups are not point-in-time across databases, which is why step 3 stops the services first.
- MongoDB: the user of `MONGODB_URI` must exist in the new `mongod`, with the same password, before a users restore, and must be in the set, because a users restore replaces every account.
