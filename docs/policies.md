English | [繁體中文](zh-TW/policies.md)

# Policies

A policy is an `lcm/v2` `Policy` document: a graph of nodes that one trigger starts. Triggers watch signals (check, health, lifecycle, alert and config sync changes of any [resource](resources.md)), git branches, cron schedules and webhooks; other nodes branch, wait, call HTTP and CI APIs, notify, keep state and locks, and run service lifecycle actions through the same manager as the console buttons. The node types and their props come from the server (`GET /api/v1/node-types`, the editor's palette); the execution rules are in [`internal/engine/doc.go`](../internal/engine/doc.go) and summarized in [architecture.md](architecture.md#engine-semantics).

Policies are edited in the console's graph editor or as YAML, validated by the server, and take effect when deployed. The editor keeps node positions in the annotation `lcm.dev/layout`, which the engine ignores. Saving a deployed policy deploys it, so the editor first shows the diff against the running version; Ctrl+Z takes back the last deleted nodes or edges while nothing else has changed. Every run is recorded node by node and can be watched live; `lcm run <policy> --dry-run` (or the editor's dry run) plans write nodes instead of acting. Old policy and module versions are pruned by the [retention settings](../README.md#configuration).

A service's *History* tab lists the deployed policies that act on it or listen to it (its overview names the auto-deploy and backup policies in one line). The server resolves the `resource` prop of `lifecycle.*` nodes when it is a literal or uses `params` only (the templates' `{{ params.resource }}`, including static module parameters); a node whose target depends on the trigger event is shown as decided at run time.

## Resources in policies

- `trigger.signal` filters on `kinds`, `resources` (names), `types` (`service`, `machine`, `router`), `labels`, `severities` and `statuses`. Health changes of machines and routers are `health.changed` signals like those of services. Config sync problems with resources are `resource.config.conflict` / `resource.config.invalid` signals, not `alert`.
- `lifecycle.*` nodes name their target in the prop `resource` (a service). Their output and the action result carry `resource`. `lifecycle.start`, `stop` and `restart` also take `instance`: one [instance](services.md#instances) of a managed service (empty acts on the service); an instance stopped this way stays stopped until started by name. The prop `acknowledgeImpact: true` allows a disruptive action on a service that other managed resources depend on or are controlled through; without it the node fails permanently, also in dry runs ([impact](resources.md#relations)).
- The expression variable `resource` holds every managed and retired resource by name ([fields](architecture.md#engine-semantics)), for example `resource[params.resource].health`. Its `checks` leave out paused checks (those of an instance an operator stopped), so a condition over all critical checks, such as `auto-deploy`'s, still passes.
- Machine and router power operations have no node: policies cannot reboot or shut down anything but services.

## Templates

Five built-in templates ([`examples/templates/`](../examples/templates), embedded in the binary) cover the common loops. Pick one from *Apply template* on a service's *History* tab or *Create from template* on the policy list, or use the API. The target service is the parameter `resource`.

| Template | What it does |
|---|---|
| `auto-deploy` | New commit on a branch -> optional GitHub CI check (`ci.status`, optionally by workflow file) -> deploy window -> optional `lifecycle.backup` (`backupBeforeDeploy`) -> `lifecycle.deploy` -> wait for the service to turn healthy -> otherwise `lifecycle.rollback` (not after a deploy that fails with `deploy.needsUpgrade`, see [services](services.md#source); that is announced instead); optional: one message per deployment, on Discord or a konata relay, shows the stages as they finish |
| `scheduled-backup` | Cron (default `Asia/Taipei`, runs once after downtime) -> `lifecycle.backup` with retry and backoff -> optional wait for a heartbeat check -> notify on failure |
| `post-deploy-verify` | After any deployment of the service, wait for health and roll back on timeout |
| `cert-expiry` | A `tls` check of the resource turns `down` (certificate close to expiry, failing verification or unreachable) -> notify; notifications are off until `notifySecret` is set, and the check's `minValidity` sets the lead time |
| `restart-on-down` | Health turns `down` -> restart -> wait for recovery -> notify. It has no rate limit: a service that keeps failing is restarted every time |

```sh
curl -H "Authorization: Bearer $LCM_TOKEN" localhost:7800/api/v1/templates          # parameters of each template
curl -H "Authorization: Bearer $LCM_TOKEN" -X POST localhost:7800/api/v1/templates/restart-on-down/instantiate \
     -d '{"name":"web-restart","params":{"resource":"web","notifySecret":"discord-ops"},"dryRun":true}'
```

- The result is an ordinary policy. Its parameters sit in `spec.params` and the nodes read `params.*`, so changing one later means editing the document. Trigger props cannot be expressions, so what a trigger uses (repository, branch, schedule, watched service) is written into the trigger.
- The target service needs at least one critical health check: a service counts as recovered only when it is `healthy` with check results newer than the deployment or restart.
- `notifySecret` names a secret holding a Discord webhook URL; leave it empty to send nothing.
- `auto-deploy` can optionally report to a konata notification relay (for example the one in BotFleet) instead of Discord: set `notifyTarget: konata`, `notifyUrl` to the route (`http://127.0.0.1:<NOTIFY_API_PORT>/notifications/<route>`, the route defined in konata's `notificationRoutes`) and `notifyTokenSecret` to a secret holding konata's `NOTIFY_API_KEY`. Each run gets its own message; konata shows the stages (CI, deploy window, build and install, health check, rollback) and colours it by the outcome.
- `windows` of `auto-deploy` is a list of `{days, start, end}` (days `mon`..`sun`, every day when omitted; `HH:MM`, end up to `24:00`, an end before the start runs into the next day) and is checked when the template is instantiated; `notifyTarget` accepts only `discord` or `konata`. The console edits windows as rows, fills `repo` and `branch` from the chosen service's [`source.url`](services.md#source) and `source.branch` until you edit them, and shows only the notification fields of the chosen `notifyTarget` (a hidden field keeps its default).
- `trigger.git` refuses a `repo` inside LCM's build directory (`<data dir>/work/`): those checkouts only move to commits LCM deploys, so a trigger watching one would never fire. Watch the repository new versions come from, the service's [`source.url`](services.md#source).
- `backupBeforeDeploy` (default `false`) of `auto-deploy` runs the service's backup before each deployment, so the service needs a [`backup` section](services.md#backup-and-restore-of-managed-services). When the backup fails, the commit is not deployed and nothing is rolled back; the message says so with the backup's error.
- A rollback needs an earlier successful deployment recorded by LCM: deploy a known-good version once (`lcm resource action <service> deploy --version <sha>`) before relying on `auto-deploy`.
- `restart-on-down` needs a runtime that can restart the service ([services](services.md#runtime)); on an `external` service the restart is refused.

## Policy-as-code

The console and API are the default way to configure LCM and take effect at once. Git management is opt-in per document: resources, policies and modules can also live as YAML in a repository that LCM pulls and applies. Documents describe resources only; command allowlists, the `systemctl` privilege prefix and the units LCM may touch stay in host configuration.

Register a repository as a **config source** (`lcm source add`, the admin API, or *Settings > Config sources* in the console):

```sh
lcm source add --name infra --repo git@host:me/infra.git --branch main --path lcm --interval 1m
lcm source sync infra --wait   # sync now; `source delete <name>` removes it
```

**Sync.**

- LCM fetches the branch into its own clone under `<data dir>/sources`, reads every `*.yaml` and `*.yml` under `path` (recursively; several documents per file; `*.test.yaml` skipped), validates, and applies modules, then resources, then policies.
- It syncs every `interval` (default 1m, 10s to 24h), on `lcm source sync` (`POST /config/sources/{name}/sync`; 202 at once; read `lastSyncAt`, `lastCommit`, `lastError` and `syncing`; concurrent requests join the running sync), and when a GitHub push webhook (`/hooks/github`) names the repository and branch.
- A document that fails validation leaves its resource unchanged; the error is on the source (`lastError`), on the resource timeline (`config.invalid`) and published with source `configsync`: a `resource.config.invalid` signal for a Resource, a warning `alert` signal for a Policy or Module. A source that holds any `lcm/v1` document is not synced at all: nothing is applied, and `lastError` names the files and `lcm convert`; convert them (below). A service document that still has `source.repo` or `source.remote` fails validation: the issue names the field; replace them with [`source.url`](services.md#source).
- The repository URL (of a source or a `trigger.git` node) must not embed credentials: `https://token@host/...` is refused like `user:password@`, and a URL with a scheme may only carry the ssh user `git` (`ssh://git@host/...`); scp-like `git@host:path` is accepted. Sources stored before this rule are shown without their userinfo, and a policy with such a URL is refused at deploy and not restored at startup; replace them with a credential-free URL. Use an SSH key without passphrase (git runs with `BatchMode`, and children get a short environment allowlist, so `SSH_AUTH_SOCK` is unavailable) or a credential helper.

**Ownership.** Documents applied from a source are owned by it (`managedBy` in resource and policy views, `GET /config/ownership`, kinds `resource`, `policy`, `module`). A resource belongs to one source; a second claim is refused. A source never overwrites a resource without an owner (one made in the console or API): if the document equals the resource the source adopts it, which is how resources move under git (`lcm export`, commit, register); if it differs, nothing is written and the claim is a conflict.

**Drift and conflicts.** Editing an owned resource in the console or API works at once and makes it **drifted** (its content differs from what the repository last said). Nothing is overwritten silently:

- When a new commit changes the document of a drifted resource, or defines a different document for an unowned one, the sync skips it, marks a **conflict** and notifies (a `config.conflict` timeline entry and a `resource.config.conflict` signal for resources; a warning `alert` signal for policies and modules). Documents unchanged in the repository never conflict.
- `POST /config/ownership/{kind}/{name}/resolve` with `{"use":"git"}` writes the repository document and drops the local edits; `{"use":"current"}` keeps the current content, owns it and closes the conflict (it stays drifted, acknowledged). Drift clears by itself once the repository matches.
- A sync or apply writes a document only if it is still at the version the sync read: when the console or API changes it in between, that write fails with a version conflict (the source's `lastError` and the apply result) and the next sync sees the edit as drift.
- Documents that disappear from the repository mark their resource **orphaned**; it is kept, never deleted. `lcm source release <resource|policy|module> <name>` (`DELETE /config/ownership/{kind}/{name}`) releases a document to the console; deleting a source releases everything it owned.

**Manual apply and export.** `lcm apply -f` works for unowned resources. For an owned resource it refuses (`skipped`, exit status 3) unless the document equals the current content or `--force` is given; a forced apply leaves the resource owned and drifted, so the repository stays the source of truth. `--dry-run` only validates and diffs. `lcm export` prints canonical YAML in apply order, sorted by name, ready to commit; applying the export back changes nothing. A policy undeployed in the console is not redeployed by a sync unless its document changes.

**Converting `lcm/v1` documents.** `lcm convert -f <file|dir>` rewrites `Service`, `Machine`, `Policy` and `Module` documents as `lcm/v2` offline and prints them; `lcm/v2` input passes through unchanged. It maps the runtime `type` to `adapter`, moves runtime, `backup` and `jobs` (or machine `monitoring`) into `config`, turns `dependsOn` into relations and drops `host`. A v1 `source` (`repo`, `remote`) is refused: its replacement [`source.url`](services.md#source) is in the checkout's git configuration, which an offline conversion cannot read. Remove `source` from the v1 file, convert it, then add `source.url` (`git -C <repo> remote get-url <remote>`) and the other source fields to the result. In policies and modules it renames the `lifecycle.*` prop `service` and the `trigger.signal` prop `services`, and rewrites the `service` expression variable, the signal field `trigger.service` (also `trigger?.service` and `trigger["service"]`) and `nodes.<id>.service` of lifecycle nodes; `params.service` and string literals are left alone. It adds `acknowledgeImpact: true` to `lifecycle.stop`, `restart`, `deploy`, `rollback` and `run-job` nodes that do not set it, because v1 had no impact guard, and warns once per document; remove it where the impact should stop the node. A `lock`/`unlock` name with the literal prefix `service:` becomes `resource:`, the lock lifecycle actions now hold. References it cannot rewrite (a name assembled from strings, a computed lock name with `service:`, any other `service` member) are printed as warnings and need review; exit status 3 means some documents did not convert. Convert a whole source in one commit, for example `lcm convert -f lcm/web.yaml > web.yaml.new && mv web.yaml.new lcm/web.yaml` per file; converted documents equal the upgraded stored ones, so no drift appears ([older releases](operations.md#upgrading-from-older-releases)).

Opening a pull request from the console is not built; export is the way back to git.
