English | [繁體中文](zh-TW/policies.md)

# Policies

A policy is an automation that reacts to what happens to your resources. This page covers the policy document, how policies refer to resources, the built-in templates, and applying and exporting documents as code. Editor and run views are in [console.md](console.md#automation); how the engine executes a policy is in [architecture.md](architecture.md#engine-semantics).

## Overview

A policy is an `lcm/v2` `Policy` document: a graph of nodes that one trigger starts.

- Triggers watch signals (check, health, lifecycle and alert changes of any resource), Git branches, cron schedules and webhooks.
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

### Failed runs and `flow.fail`

A node that fails and has an `error` edge is handled: the run goes on, and a run that handles every failure ends `succeeded`. A failure that a policy announces (a notify step on the `error` path) is still a failure for the operator, so a path that handles one ends in a `flow.fail` node. A run that handles a failure still ends `failed` when it reaches `flow.fail`; [Home](console.md#needs-attention) lists every deployed policy whose latest run failed, so every policy follows the same rule and no kind of failure needs a case of its own.

- `flow.fail` has one prop, `message`, a required template string. It is reduced to one line of at most 500 characters and recorded as the run error (`node <id> failed: <message>`), which Home shows as the detail of the item.
- It ends the run at once: nodes still running are cancelled, as for any unhandled failure. It is never retried and has no output port. Do not connect its `error` edge; a handled error would end the run `succeeded` again. A dry run ends `failed` the same way.
- Put it after the step that reports the failure, so that the notify step still runs first. A path that is not a failure (blocked by a time window, a commit whose CI did not pass, nothing to do) does not end in it.

### Where the server resolves resources

The server resolves the `resource` prop of `lifecycle.*` nodes when it is a literal or uses `params` only (such as the templates' `{{ params.resource }}`, including static module parameters). A node whose target depends on the trigger event is shown as decided at run time ([console.md](console.md#resource-detail)).

### What the policy list reports

Besides triggers, targets and the last run, `GET /policies` reports two summaries that the console shows without opening each policy:

- `notifications` lists the `notify` steps of the deployed version that can send. Each has the node id, the target (`discord`, `konata`, `webhook`, `ntfy`, `system`) and the name of the secret that holds the destination. The address itself is never reported. A step marked `optional` whose address is empty (a template parameter left blank) sends nothing and is left out. `GET /policies/{p}` carries the same list.
- `recentRuns` counts the finished runs (succeeded, failed or interrupted) of each of the last seven days, today last. The days are cut in the time zone named by the `tz` query parameter (an IANA name such as `Asia/Taipei`), UTC when omitted.

## Resources in policies

- `trigger.signal` filters on `kinds`, `resources` (names), `types` (`service`, `machine`, `router`), `labels`, `severities` and `statuses`.
- Health changes of machines and routers are `health.changed` signals like those of services.
- `lifecycle.*` nodes (`start`, `stop`, `restart`, `deploy`, `rollback`, `backup`, `run-job`) name their target in the prop `resource`, a service. Their output and the action result carry `resource`.
- `lifecycle.start`, `stop` and `restart` also take `instance`: one instance of a managed service. Empty acts on the service. An instance stopped this way stays stopped until started by name ([services.md](services.md#instances)).
- Prop `acknowledgeImpact: true` allows a disruptive action on a service that other managed resources depend on or are controlled through. Without it the node fails permanently, also in dry runs ([resources.md](resources.md#relations-and-impact)).
- The expression variable `resource` holds every managed and retired resource by name (fields in [architecture.md](architecture.md#engine-semantics)), for example `resource[params.resource].health`. Its `checks` leave out paused checks (those of an instance an operator stopped), so a condition over all critical checks, such as `auto-deploy`'s, still passes.
- Machine and router power operations have no node: policies cannot reboot or shut down anything but services.

## Templates

Five built-in templates (`examples/templates/`, embedded in the binary) cover the common loops. Pick one from *Apply template* on the *Automation* panel of a service's overview or *Create from template* on the policy list ([console.md](console.md#automation), [console.md](console.md#resource-detail)), or use the API:

```sh
curl -H "Authorization: Bearer $LCM_TOKEN" localhost:7800/api/v1/templates          # parameters of each template
curl -H "Authorization: Bearer $LCM_TOKEN" -X POST localhost:7800/api/v1/templates/restart-on-down/instantiate \
     -d '{"name":"web-restart","params":{"resource":"web","notifyTarget":"discord","notifySecret":"discord-ops"},"dryRun":true}'
```

The target service is the parameter `resource`. The result is an ordinary policy: its parameters sit in `spec.params` and nodes read `params.*`, so changing one later means editing the document. Trigger props cannot be expressions, so what a trigger uses (repository, branch, schedule, watched service) is written into the trigger when the template is instantiated.

| Template | Flow |
|---|---|
| `auto-deploy` | New commit on a branch, optional GitHub CI check (`ci.status`, optionally by workflow file), deploy window, optional `lifecycle.backup`, `lifecycle.deploy`, wait for the service to turn healthy, otherwise `lifecycle.rollback`. |
| `scheduled-backup` | Cron (runs once after downtime), `lifecycle.backup` with retry and backoff, optional wait for a heartbeat check, notify on failure. |
| `post-deploy-verify` | After any deployment of the service, wait for health and roll back on timeout. Not for services that also use `auto-deploy`, which does this itself. |
| `cert-expiry` | A `tls` check of the resource turns `down` (certificate close to expiry, failing verification or unreachable), then notify. |
| `restart-on-down` | Health turns `down`, restart unless one happened within the cooldown, wait for recovery, notify. Inside the cooldown it notifies that it gave up. |

The paths that report a failure end in `flow.fail`, so the run ends `failed` after its notify step ([Failed runs and `flow.fail`](#failed-runs-and-flowfail)):

| Template | Ends `failed` | Ends `succeeded` |
|---|---|---|
| `auto-deploy` | A failed deploy or an unhealthy service that was rolled back, a failed rollback, a failed backup before the deploy, a deploy that needs an operator action, CI that could not be checked, any other step failing | A healthy deployment, a commit whose CI did not pass or is still pending after `ciWait`, a commit outside the deploy window |
| `restart-on-down` | The service is still down after the restart, the restart failed, the cooldown stopped the restart, any other step failing | The service recovered |
| `scheduled-backup` | The backup failed, the heartbeat did not arrive, any other step failing | The backup succeeded and was confirmed |
| `post-deploy-verify` | The service was rolled back, the rollback failed, any other step failing | The service became healthy |
| `cert-expiry` | A step failing unexpectedly | The notification about a failing `tls` check, which the resource's health already shows |

Requirements and limits:

- The target service needs at least one critical health check: a service counts as recovered only when it is `healthy` with check results newer than the deployment or restart.
- A rollback needs an earlier successful deployment recorded by LCM. Deploy a known-good version once (`lcm resource action <service> deploy --version <sha>`) before relying on `auto-deploy`.
- `restart-on-down` needs a runtime that can restart the service ([services.md](services.md#runtimes)); on an `external` service the restart is refused. The time of the last restart is kept in the policy's state, so use one policy per service. A failure within `cooldown` of the last restart is not restarted: the policy sends the give-up notification and waits for the next health change.
- `cert-expiry` needs a `tls` check on the resource; the check's `minValidity` sets the lead time.
- `trigger.git` refuses a `repo` inside LCM's build directory (`<data dir>/work/`): those checkouts only move to commits LCM deploys, so a trigger watching one would never fire. Watch the repository new versions come from, the service's `source.url` ([services.md](services.md#source)).

### Parameters

Every template asks where its messages go, as the explicit parameter `notifyTarget`: `system` (the default) for the notification channels of the server configuration, `discord` for the webhook that the secret `notifySecret` names, or `none`. The rendered policy states the choice in its notify steps, and nothing else decides it: an empty `notifySecret` sends nothing, and `none` sends nothing. Create the secret in the console or on the host ([operations.md](operations.md#managing-secrets)); the template dialog offers the existing names.

| Parameter | Default | Meaning |
|---|---|---|
| `resource` | required | The service the policy acts on (`cert-expiry`: a resource with a `tls` check). |
| `healthTimeout` | `5m` | How long to wait for the service to become healthy (`auto-deploy`, `post-deploy-verify`, `restart-on-down`). |
| `cooldown` | `15m` | `restart-on-down`: the minimum time between two restarts. |
| `notifyTarget` | `system` | `system`, `discord` or `none` (`auto-deploy` also accepts `konata`); nothing else is accepted. |
| `notifySecret` | empty | For `discord`: the secret with the webhook URL. While it is empty nothing is sent. |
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
| `notifyUrl`, `notifyTokenSecret` | empty | For `konata`: the route URL and a secret holding the relay's bearer key. While `notifyUrl` is empty nothing is sent. |

The messages about a failure, a rollback, a blocked deployment or a refused backup go to the chosen destination. Only `discord` and `konata` also get the progress messages of a deployment; with `system` or `none` they are not sent.

`auto-deploy` does not roll back after a deploy that fails with `deploy.needsUpgrade` ([services.md](services.md#source)); that is announced instead. With notifications on, it sends one message per deployment that shows the stages as they finish.

A konata notification relay can replace Discord: set `notifyTarget: konata`, `notifyUrl` to the route (`http://127.0.0.1:<NOTIFY_API_PORT>/notifications/<route>`, the route defined in the relay's `notificationRoutes`) and `notifyTokenSecret` to a secret holding the relay's `NOTIFY_API_KEY`. With konata each run gets its own message; it shows the message, the stages (CI, deploy window, build and install, health check, rollback) and a `Status` line, and is colored by the outcome.

### Notifications from policies

A policy reports what happens to it, and only through its own notify steps. The server sends nothing in its place: a message exists only when a notify step ran and had a destination. Every template routes every failure path, including the error output of each other node, to a notify step that sends to the destination the policy document names ([Parameters](#parameters)).

These cases therefore produce no message and are visible only in the console (the run list, the policy page and the activity log). A policy that does not end its failure paths in `flow.fail` is also not listed on Home ([Failed runs and `flow.fail`](#failed-runs-and-flowfail)):

- A policy that fails without a notify step on the failing path.
- A run that is interrupted, for example by a restart, before it reaches its notify step.
- A new service without a health policy: nothing watches its health, so a service going down is reported only by the console.
- A notify step with no destination (no `url` or `urlSecret`, or an empty secret): it succeeds with `sent: false` and nothing else takes its place.

The one destination that needs no address is the notify node's `system` target. It sends the title and message to the notification channels of the server configuration, the same ones as the [security notifications](security.md#notification-channels); how the server queues and delivers these messages is in [operations.md](operations.md#system-notifications).

A policy chooses it explicitly with `target: system`. The step takes no address of its own: `url`, `urlSecret` and `payload` are refused when the policy is deployed, and `stateKey`, `stages`, `link` and `tokenSecret` are ignored. Its key is the run and the step, so a retry never sends twice. The text is reduced to one sanitized line, with addresses replaced by `[address]`. When no channel is configured the step succeeds with `sent: false`.

## Backup of LCM itself

The `lcm.backup` node takes one backup of LCM's own database and secret files into the self backup directory and applies the retention (`LCM_SELF_BACKUP_KEEP`). It has no props: where backups go and how long they stay is server configuration ([operations.md](operations.md#self-backups)). A dry run takes no backup.

- Output: `backupId`, `size` (bytes), `directory` (the backup's directory) and `pruned` (how many old backups the retention removed).
- A failed backup fails the node with the reason on its `error` port, for example that a backup directory set with `LCM_SELF_BACKUP_DIR` does not exist; `nodes.<id>.message` holds it. A second run while one is being made fails, and a retry policy tries again.
- With `LCM_SELF_BACKUP_KEEP=0` the node fails permanently with a message naming the setting.
- Every backup is audited as `lcm.backup`, with the actor of the policy run.

The default policy `lcm-backup` (cron, `lcm.backup`, on failure a notify step and then `flow.fail`) is deployed by the server once; see [operations.md](operations.md#self-backups). It is not a template, because a template names a service resource and this policy acts on none.

## Policy-as-code

Resources, policies and modules are documents, and `lcm apply` and `lcm export` move them between LCM and files. Keep the exported files in a Git repository of your own to review or back up definitions; LCM never reads that repository itself. Documents describe resources only. Command allowlists, the `systemctl` privilege prefix and the units LCM may touch stay in host configuration.

### Apply and export

- `lcm apply -f` (`POST /apply`) validates the documents and applies modules, then resources, then policies, whatever their order in the files. It is not transactional: every document gets its own result (`create`, `update`, `unchanged` or `failed`) and a failing one does not stop the others. Exit status 3 means at least one document failed.
- A document equal to the current one changes nothing, so applying an export back is a no-op.
- `--dry-run` only validates and diffs.
- A document is written only if it is still at the version apply read. When the console or API changes it in between, that write fails with a version conflict.
- A policy undeployed in the console is not redeployed by an apply unless its document changes.
- `lcm export` prints canonical YAML in apply order, sorted by name, ready to commit. Applying the export back changes nothing.

### Repository access

- The repository URL of a `trigger.git` node must not embed credentials: `https://token@host/...` is refused like `user:password@`. A URL with a scheme may only carry the ssh user `git` (`ssh://git@host/...`). The scp-like form `git@host:path` is accepted.
- Use an SSH key without passphrase or a credential helper. Git runs with `BatchMode` and children get a short environment allowlist, so `SSH_AUTH_SOCK` is unavailable.
- Git runs only through the bounded executor with a fixed environment.
