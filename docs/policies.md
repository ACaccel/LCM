English | [繁體中文](zh-TW/policies.md)

# Policies

A policy is an automation that reacts to what happens to your resources. This page covers the policy document, how policies refer to resources, the built-in templates, and managing documents as code in a Git repository. Editor and run views are in [console.md](console.md#automation); how the engine executes a policy is in [architecture.md](architecture.md#engine-semantics).

## Overview

A policy is an `lcm/v2` `Policy` document: a graph of nodes that one trigger starts.

- Triggers watch signals (check, health, lifecycle, alert and config sync changes of any resource), Git branches, cron schedules and webhooks.
- Other nodes branch, wait, call HTTP and CI APIs, notify, keep state and locks, and run service lifecycle actions through the same manager as the console buttons.
- Node types and their props come from the server (`GET /api/v1/node-types`); the editor's palette is built from it.
- Policies are edited in the console's graph editor or as YAML, validated by the server, and take effect when deployed. Every run is recorded node by node and can be watched live ([console.md](console.md#automation)).
- `lcm run <policy> --dry-run` (or the editor's dry run) plans write nodes instead of acting.
- Old policy and module versions are pruned by `LCM_VERSION_RETENTION_KEEP` ([operations.md](operations.md#configuration)).

```yaml
apiVersion: lcm/v2
kind: Policy
metadata:
  name: web-restart
spec:
  concurrency: { mode: queue }
  nodes:
    - id: down
      type: trigger.signal
      props: { kinds: [health.changed], resources: [web], statuses: [down] }
      next: { out: [restart] }
    - id: restart
      type: lifecycle.restart
      props: { resource: web }
```

### Policy document

| Field | Type | Default | Meaning |
|---|---|---|---|
| `metadata.name` | string | required | As for resources ([resources.md](resources.md#document)). |
| `metadata.labels`, `metadata.annotations` | map | none | The editor keeps node positions in the annotation `lcm.dev/layout`, which the engine ignores. |
| `spec.concurrency.mode` | string | `queue` | What happens when an event arrives while runs of the policy are active: `queue` (one active run, later events wait in order), `drop`, `replace` or `parallel`. |
| `spec.concurrency.limit` | integer | none | Active runs of `parallel` mode; required for it and refused for the other modes. |
| `spec.timeout` | duration | none | Limit of one run, counted from its start. |
| `spec.onInterrupt` | string | `resume` | What startup recovery does with runs that were active when LCM stopped: `resume` or `abort`. |
| `spec.params` | map | none | Parameters the nodes read as `params.*`. |
| `spec.nodes` | list | required | 1-2000 nodes. |

Each node has these fields:

| Field | Meaning |
|---|---|
| `id` | Required; lowercase letters, digits and `_`, starting with a letter; unique. |
| `type` | Required; a node type from `/node-types`. |
| `props` | The props of the type. Values may be `{{ }}` expressions, except trigger props. |
| `next` | Edges by port: `{ out: [node ids], error: [...] }`. A node cannot connect to itself. |
| `timeout` | Limit of one attempt. |
| `retry` | `max` (0-100), `backoff`, `maxBackoff`. Expression and prop errors are never retried. |
| `joinMode` | `all` (default) or `any`: when a node with several inbound edges becomes ready. |

A Module (`kind: Module`) is a reusable subgraph with `spec.params` (a parameter without `default` is required) and exactly one `module.input` and at least one `module.output` node. Policies include it as a node.

### Where the server resolves resources

The server resolves the `resource` prop of `lifecycle.*` nodes when it is a literal or uses `params` only (such as the templates' `{{ params.resource }}`, including static module parameters). A node whose target depends on the trigger event is shown as decided at run time ([console.md](console.md#resource-detail)).

## Resources in policies

- `trigger.signal` filters on `kinds`, `resources` (names), `types` (`service`, `machine`, `router`), `labels`, `severities` and `statuses`.
- Health changes of machines and routers are `health.changed` signals like those of services.
- Config sync problems with resources are `resource.config.conflict` and `resource.config.invalid` signals, not `alert`. A signal filter receives them only when `kinds` names them.
- `lifecycle.*` nodes (`start`, `stop`, `restart`, `deploy`, `rollback`, `backup`, `run-job`) name their target in the prop `resource`, a service. Their output and the action result carry `resource`.
- `lifecycle.start`, `stop` and `restart` also take `instance`: one instance of a managed service. Empty acts on the service. An instance stopped this way stays stopped until started by name ([services.md](services.md#instances)).
- Prop `acknowledgeImpact: true` allows a disruptive action on a service that other managed resources depend on or are controlled through. Without it the node fails permanently, also in dry runs ([resources.md](resources.md#relations-and-impact)).
- The expression variable `resource` holds every managed and retired resource by name (fields in [architecture.md](architecture.md#engine-semantics)), for example `resource[params.resource].health`. Its `checks` leave out paused checks (those of an instance an operator stopped), so a condition over all critical checks, such as `auto-deploy`'s, still passes.
- Machine and router power operations have no node: policies cannot reboot or shut down anything but services.

## Templates

Five built-in templates (`examples/templates/`, embedded in the binary) cover the common loops. Pick one from *Apply template* on a service's *Automation* tab or *Create from template* on the policy list ([console.md](console.md#automation), [console.md](console.md#resource-detail)), or use the API:

```sh
curl -H "Authorization: Bearer $LCM_TOKEN" localhost:7800/api/v1/templates          # parameters of each template
curl -H "Authorization: Bearer $LCM_TOKEN" -X POST localhost:7800/api/v1/templates/restart-on-down/instantiate \
     -d '{"name":"web-restart","params":{"resource":"web","notifySecret":"discord-ops"},"dryRun":true}'
```

The target service is the parameter `resource`. The result is an ordinary policy: its parameters sit in `spec.params` and nodes read `params.*`, so changing one later means editing the document. Trigger props cannot be expressions, so what a trigger uses (repository, branch, schedule, watched service) is written into the trigger when the template is instantiated.

| Template | Flow |
|---|---|
| `auto-deploy` | New commit on a branch, optional GitHub CI check (`ci.status`, optionally by workflow file), deploy window, optional `lifecycle.backup`, `lifecycle.deploy`, wait for the service to turn healthy, otherwise `lifecycle.rollback`. |
| `scheduled-backup` | Cron (runs once after downtime), `lifecycle.backup` with retry and backoff, optional wait for a heartbeat check, notify on failure. |
| `post-deploy-verify` | After any deployment of the service, wait for health and roll back on timeout. Not for services that also use `auto-deploy`, which does this itself. |
| `cert-expiry` | A `tls` check of the resource turns `down` (certificate close to expiry, failing verification or unreachable), then notify. |
| `restart-on-down` | Health turns `down`, restart, wait for recovery, notify. |

Requirements and limits:

- The target service needs at least one critical health check: a service counts as recovered only when it is `healthy` with check results newer than the deployment or restart.
- A rollback needs an earlier successful deployment recorded by LCM. Deploy a known-good version once (`lcm resource action <service> deploy --version <sha>`) before relying on `auto-deploy`.
- `restart-on-down` needs a runtime that can restart the service ([services.md](services.md#runtimes)); on an `external` service the restart is refused. It has no rate limit: a service that keeps failing is restarted every time.
- `cert-expiry` needs a `tls` check on the resource; the check's `minValidity` sets the lead time.
- `trigger.git` refuses a `repo` inside LCM's build directory (`<data dir>/work/`): those checkouts only move to commits LCM deploys, so a trigger watching one would never fire. Watch the repository new versions come from, the service's `source.url` ([services.md](services.md#source)).

### Parameters

`notifySecret` names a secret holding a Discord webhook URL; leave it empty to send nothing.

| Parameter | Default | Meaning |
|---|---|---|
| `resource` | required | The service the policy acts on (`cert-expiry`: a resource with a `tls` check). |
| `healthTimeout` | `5m` | How long to wait for the service to become healthy (`auto-deploy`, `post-deploy-verify`, `restart-on-down`). |
| `notifySecret` | empty | Secret with the Discord webhook URL. |
| `schedule` | `0 3 * * *` | `scheduled-backup`: five-field cron expression. |
| `timezone` | `Asia/Taipei` | `auto-deploy` and `scheduled-backup`: IANA time zone of the windows or the schedule. This is the templates' default, not a general one. |
| `heartbeatCheck` | empty | `scheduled-backup`: name of a heartbeat check the backup command reports to. Empty skips the confirmation; a typed backup of a managed service needs none. |
| `heartbeatTimeout` | `30m` | `scheduled-backup`: how long to wait for the heartbeat after the backup started. |

`auto-deploy` parameters:

| Parameter | Default | Meaning |
|---|---|---|
| `repo` | required | Git repository URL or local path polled for new commits; normally the service's `source.url`. |
| `branch` | `main` | Branch to watch. |
| `requireCI` | `true` | Deploy only commits whose GitHub Actions checks passed. |
| `ciRepo` | none | GitHub repository as `owner/name`; required while `requireCI` is true. |
| `ciWorkflows` | `[]` | Workflow files that must have succeeded, such as `ci.yml`. Empty checks every check run of the commit. |
| `ciTokenSecret` | empty | Secret with a GitHub token; needed for private repositories. |
| `ciWait` | `30m` | How long to wait for pending checks before giving up. |
| `windows` | every time | List of `{days, start, end}`: days `mon` to `sun` (every day when omitted), `HH:MM`, end up to `24:00`. An end before the start runs into the next day. Checked when the template is instantiated. |
| `backupBeforeDeploy` | `false` | Run the service's backup before each deployment. The service needs a `backup` section ([services.md](services.md#backup-and-restore)). When the backup fails, the commit is not deployed and nothing is rolled back; the message says so with the backup's error. |
| `notifyTarget` | `discord` | `discord` or `konata`; nothing else is accepted. |
| `notifyUrl`, `notifyTokenSecret` | empty | For `konata`: the route URL and a secret holding the relay's bearer key. |

`auto-deploy` does not roll back after a deploy that fails with `deploy.needsUpgrade` ([services.md](services.md#source)); that is announced instead. With notifications on, it sends one message per deployment that shows the stages as they finish. A konata notification relay can replace Discord: set `notifyTarget: konata`, `notifyUrl` to the route (`http://127.0.0.1:<NOTIFY_API_PORT>/notifications/<route>`, the route defined in the relay's `notificationRoutes`) and `notifyTokenSecret` to a secret holding the relay's `NOTIFY_API_KEY`. With konata each run gets its own message; it shows the stages (CI, deploy window, build and install, health check, rollback) and colors it by the outcome.

`cert-expiry` sends no notifications until `notifySecret` is set.

## Policy-as-code

The console and API are the default way to configure LCM and take effect at once. Git management is opt-in per document: resources, policies and modules can live as YAML in a repository that LCM pulls and applies. Documents describe resources only. Command allowlists, the `systemctl` privilege prefix and the units LCM may touch stay in host configuration.

Register a repository as a config source with `lcm source add`, the admin API, or *Settings > Config sources* in the console ([console.md](console.md#settings)):

```sh
lcm source add --name infra --repo git@host:me/infra.git --branch main --path lcm --interval 1m
lcm source sync infra --wait   # sync now; `source delete <name>` removes it
```

| Field | Default | Meaning |
|---|---|---|
| `name` | required | 1-63 characters of `a-z`, `0-9`, `.`, `_` or `-`, starting with a letter or digit. |
| `repo` | required | The repository URL (see below). |
| `branch` | `main` | Branch to follow. |
| `path` | `.` | Directory or file inside the repository that holds the documents. |
| `interval` | `1m` | Sync interval, 10 seconds to 24 hours. |
| `enabled` | `true` | Whether the source syncs periodically. |

### Repository access

- The repository URL (of a source or a `trigger.git` node) must not embed credentials: `https://token@host/...` is refused like `user:password@`. A URL with a scheme may only carry the ssh user `git` (`ssh://git@host/...`). The scp-like form `git@host:path` is accepted.
- Use an SSH key without passphrase or a credential helper. Git runs with `BatchMode` and children get a short environment allowlist, so `SSH_AUTH_SOCK` is unavailable.
- Git runs only through the bounded executor with a fixed environment, and LCM clones into its own directory `<data dir>/sources`.

### Sync

LCM fetches the branch into its own clone, reads every `*.yaml` and `*.yml` under `path` (recursively; several documents per file; `*.test.yaml` is skipped), validates them and applies modules, then resources, then policies.

- Sync runs every `interval`, on `lcm source sync` (`POST /config/sources/{name}/sync` answers 202 at once; read `lastSyncAt`, `lastCommit`, `lastError` and `syncing`; concurrent requests join the running sync), and when a GitHub push webhook (`/hooks/github`) names the repository and branch.
- A document that fails validation leaves its resource unchanged. The error is on the source (`lastError`), on the resource timeline (`config.invalid`) and published with source `configsync`: a `resource.config.invalid` signal for a Resource, a warning `alert` signal for a Policy or Module.
- A source that holds any `lcm/v1` document is not synced at all: nothing is applied, and `lastError` names the files and `lcm convert`. Convert them first ([Converting lcm/v1 documents](#converting-lcmv1-documents)).
- A policy undeployed in the console is not redeployed by a sync unless its document changes.
- Opening a pull request from the console is not built; `lcm export` is the way back to Git ([roadmap.md](roadmap.md)).

### Ownership, drift and conflicts

- Documents applied from a source are owned by it: `managedBy` in resource and policy views, `GET /config/ownership` with the kinds `resource`, `policy` and `module`. A resource belongs to one source; a second claim is refused.
- A source never overwrites a resource without an owner (one made in the console or API). If the document equals the resource, the source adopts it, which is how resources move under Git: `lcm export`, commit, register. If it differs, nothing is written and the claim is a conflict.
- Editing an owned resource in the console or API works at once and makes it drifted: its content differs from what the repository last said. Nothing is overwritten silently.
- When a new commit changes the document of a drifted resource, or defines a different document for an unowned one, the sync skips it, marks a conflict and notifies: a `config.conflict` timeline entry and a `resource.config.conflict` signal for resources, a warning `alert` signal for policies and modules. Documents unchanged in the repository never conflict.
- `POST /config/ownership/{kind}/{name}/resolve` with `{"use":"git"}` writes the repository document and drops the local edits. `{"use":"current"}` keeps the current content, owns it and closes the conflict; it stays drifted, acknowledged. Drift clears by itself once the repository matches.
- A sync or apply writes a document only if it is still at the version the sync read. When the console or API changes it in between, that write fails with a version conflict (the source's `lastError` and the apply result) and the next sync sees the edit as drift.
- Documents that disappear from the repository mark their resource orphaned. It is kept, never deleted.
- `lcm source release <resource|policy|module> <name>` (`DELETE /config/ownership/{kind}/{name}`) releases a document to the console. Deleting a source releases everything it owned.

### Apply and export

- `lcm apply -f` works for unowned resources. For an owned resource it refuses (`skipped`, exit status 3) unless the document equals the current content or `--force` is given. A forced apply leaves the resource owned and drifted, so the repository stays the source of truth.
- `--dry-run` only validates and diffs.
- `lcm export` prints canonical YAML in apply order, sorted by name, ready to commit. Applying the export back changes nothing.

## Converting lcm/v1 documents

`lcm convert -f <file|dir>` rewrites `Service`, `Machine`, `Policy` and `Module` documents of `lcm/v1` as `lcm/v2` offline and prints them. `lcm/v2` input passes through unchanged. LCM refuses `lcm/v1` documents everywhere else, with a pointer to this command.

Mapping for resources:

- The runtime `type` becomes `adapter`; the runtime, `backup` and `jobs` (or a machine's `monitoring`) move into `config`.
- `dependsOn` becomes relations. A `host` other than `local` is refused.
- A v1 `source` with `repo` or `remote` is refused: its replacement `source.url` is in the checkout's Git configuration, which an offline conversion cannot read. Remove `source` from the v1 file, convert it, then add `source.url` (`git -C <repo> remote get-url <remote>`) and the other source fields to the result.

Mapping for policies and modules:

- Renamed: the `lifecycle.*` prop `service`, the `trigger.signal` prop `services`, the `service` expression variable, the signal field `trigger.service` (also `trigger?.service` and `trigger["service"]`) and `nodes.<id>.service` of lifecycle nodes. `params.service` and string literals are left alone.
- `acknowledgeImpact: true` is added to `lifecycle.stop`, `restart`, `deploy`, `rollback` and `run-job` nodes that do not set it, because v1 had no impact guard. Convert warns once per document. Remove the prop where the impact should stop the node.
- A `lock` or `unlock` name with the literal prefix `service:` becomes `resource:`, the lock lifecycle actions now hold.
- References convert cannot rewrite (a name assembled from strings, a computed lock name with `service:`, any other `service` member) are printed as warnings and need review. Exit status 3 means some documents did not convert.

Convert a whole source in one commit, for example per file: `lcm convert -f lcm/web.yaml > web.yaml.new && mv web.yaml.new lcm/web.yaml`.
