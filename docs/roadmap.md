English | [繁體中文](zh-TW/roadmap.md)

# Roadmap

This page lists only unfinished work and possible directions. It is the single source for long-term priorities and the scope of requirements, not a delivery commitment.

What exists today is in the [README status](../README.md#status). Current behavior and limits are governed by [resources](resources.md), [machines](machines.md), [services](services.md), [policies](policies.md), [architecture](architecture.md), [operations](operations.md) and [migration](migration.md).

## Near term: host platform follow-ups

- **Multi-instance display.** An instance column in `lcm get`, instances and a paused marker in the console checks tab, and a plan that lists the instances kept stopped.
- **Backup worker account.** For MongoDB-source backups only, run the backup worker under an account other than the service's own. Today the service account can read the connection string in `backup.env` while the tool runs.
- **Services with their own root helper.** First design and confirm an adapter and a unified operation protocol for service-owned helpers. Then move such services under LCM management.

## Near term: safe automation and reproducible decisions

### Advanced guardrails, approvals and controlled recovery

Beyond the existing time windows, add durable cooldown, action budgets, stability judgement and circuit breakers. Machine maintenance already has its own required gate; a complete generic approval center is delivered separately from it.

- Approval nodes, an API and a console flow cover approve, reject, timeout, restart recovery and operator audit.
- An approval binds to the exact request that was reviewed. Preconditions are re-checked before execution. An approval must not bypass locks, guardrails or operation-source limits.
- Examples to complete: "stable anomaly, bounded software restarts, verification with a new health result, stop and notify when the limit is exceeded", and the closed loop observe, decide, execute, verify. They do not authorize automatic reboot of a whole machine.
- Acceptance: boundary tests with a fake clock, approval resume and expiry, and an end-to-end scenario in which a failure stops the action.

### Decision replay and policy testing

Persist trigger data, required read results, time inputs, state snapshots, decisions, guardrail results and operation requests. Re-run a chosen policy version on the recorded inputs, replace writes with simulated or recorded results, and compare old and new decisions.

- Deliver `lcm replay`, `*.test.yaml` scenarios, an `lcm test` usable in CI, and replay results in the console.
- Previewing a policy against live state is defined separately from replaying history. The existing action dry-run and engine interruption recovery are neither replay nor simulation.
- Delivered after operation side effects and the recording contract are stable.
- Acceptance: fixed inputs reproduce decisions, missing data gives an explicit result, and tests and replay cannot send real writes.

## Later: more targets and resource collaboration

### SSH remote Linux machines

Adopt other existing Linux machines only after the local monitoring, operation and maintenance contracts are stable. Adding host configuration alone does not make a machine "usable".

- Direct SSH uses a pinned host key, an explicit account, identity and timeout, and least privilege. It accepts no arbitrary ProxyCommand, forwarding or unknown host key. Secrets never appear in documents or logs.
- The SSH host key verifies the channel; device identity is a separate target; the boot ID identifies one boot. Same-machine aliases, cloned identity, address or host-key changes, OS reinstalls and device replacement must not automatically continue dangerous operations.
- Use a fixed restricted helper with schema'd structured stdin. OpenSSH remote commands are not equal to local argv isolation, and there is no arbitrary root shell. Reachability, OS observation and power permission are separate, and without a helper LCM does not pretend to observe the OS.
- Reuse durable operations, receipts, deduplication, unknown-outcome and maintenance semantics. An SSH disconnect is not "off", SSH alone cannot power on, and whole-machine power stays direct-administrator-manual.
- Identify the control host itself and required control dependencies such as gateway or storage, so a remote channel cannot bypass same-machine safeguards. Unhandled dangerous dependent operations are refused by default.
- Unmanaged workloads are marked partial and manual maintenance readiness is recorded. A remote Machine does not automatically become a deployable Service host; where software runs is designed separately.
- Acceptance needs a test target with a different device identity: host key and permission, helper version, disconnect and unknown-accept states, reconnect is not reboot, deduplication, and control-host recovery. Local SSH cannot stand in for a different device.

### Deeper machine monitoring and external observation

The local machine type offers limited state and events and a short history. Further work is evaluated on demand:

- **lm-sensors and smartmontools collectors** for temperature, fans and disk health. Verify hardware, driver and permissions first. No auto-probing, driver changes, self-tests or waking sleeping disks.
- **Netdata or Prometheus.** A Netdata dashboard link or connector, or node_exporter with Prometheus for long-term metrics, chosen to fit the existing environment. LCM does not rebuild a monitoring platform. The Prometheus check queries an API and is separate from an exporter's `/metrics`.
- **Logs and high-frequency metrics.** Full log search, longer retention, high-frequency metrics and centralized journals belong to dedicated tools. A new LCM integration needs its own contract for source verification, redaction, capacity and alert reliability.
- **External monitor.** An independent monitor detects an offline LCM or workstation, because a process on the same host cannot alert in real time while the host shuts down. Reliable notification, replay and durable subscriptions need a separate design; the current SSE stream is not a reliable queue.

### Resource model follow-ups

The unified model and relations exist. The rest is evaluated on actual need:

- **Cross-resource maintenance orchestration.** Order stop and recovery by relations, with explicit failure stop points. Retire, unmanage, stop executing and actual destruction remain different operations.
- **Group actions beyond services.** Each type first needs repeatable, verifiable operation semantics. Whole-machine power and router reboot stay direct-administrator-only.
- **New types.** Each is delivered separately on the same document, phase, health and operation contract, without a parallel model.

### Cloud VMs, remote software and other resources

- **Cloud VMs.** Pick a provider by real need and adopt existing VMs first. Confirm account and region scope, stable identity, async tasks, permissions and completion evidence. Create and delete, quota, cost and snapshot restore are scoped separately.
- **Remote software services.** After the machine SSH channel is stable, define where status, checks, source checkout, build, install, backup and jobs run. Unsupported remote capabilities are refused, never silently run locally.
- **Independent power channel.** BMC/Redfish or an independent Wake-on-LAN sender needs hardware, network, permission and real off/on evidence. A sent wake packet is not proof of boot. Do not assume the current workstation has these.
- **Databases.** Add a type only when dedicated maintenance and data-recovery semantics are needed. Clarify instance versus logical database, backup consistency, restore target and overwrite protection.
- **Storage and backup targets.** Distinguish volume, NAS, snapshot and backup. Define consistency, retention cleanup and safe deletion.
- **Network devices.** Xiaomi router observation and controlled reboot exist. Other brands, config backup, push and verify, and recovery channels are still to be evaluated. Changes must not cut the controller off; mark such paths with a `controlPath` relation.
- **Certificates.** Integrate with an existing CA or provider for expiry, renewal, publishing and reload verification. LCM does not build a CA.
- **Scheduled jobs and resource groups.** First judge whether policies, run-job and labels are enough. Add a type only when an independent identity and lifecycle are really needed.

### Not scheduled

Non-systemd Linux control, other operating systems, sleep and hibernate, RTC, OS install and update, provisioning, forced power operations, RBAC and HA each need separate requirements and acceptance. Multi-user authorization, controller ownership, fencing, data storage and the failure model cannot be assumed from the current single-process architecture.

## Later: operations decisions and config collaboration

### SLOs and error budgets

Support availability and latency targets, rolling-window error budgets, console presentation and policy conditions, for example pausing a deployment when the budget is low. First define the computation semantics for missing or stale data and for maintenance periods.

Reuse existing checks and external metric sources; do not grow into a full metrics database or dashboard platform. Acceptance covers window computation and policy behavior when data is insufficient.

### Git PRs from the console

Turn console edits to Git-managed documents into a pull request, keeping ownership, drift, conflict handling and optimistic locking. Use a separate checkout and a new branch; never write to the source branch or touch the operator's working directory.

This can be developed independently of SLOs and replay once the document and ownership contracts are stable. Verify concurrent Git changes, stale versions, insufficient permission, secret masking, and that a failed PR creation loses no edits. Until it is delivered, `lcm export` is the way back to Git.

## Optional: MCP and AI management

Off by default. MCP and AI management must never become a dependency of ordinary machine management or deterministic policy execution.

### Governed MCP tools

First provide read-only, structured, redacted tools to query machines and resources, the timeline, decisions and runs, with complete read-only permission and per-actor activity records. Future write tools must use the same operation, approval, guardrail and audit paths; they cannot become another control channel.

Acceptance: out-of-scope calls are refused, secrets are excluded, operator attribution and operation limits hold. An MCP client cannot get secrets, change permissions or edit the audit log.

### Supervised AI executor

Model execution stays an independent, replaceable worker that supports remote or local providers. It starts in supervised mode, can be fully disabled, and is bounded per round and per day. An AI failure or exhausted quota does not affect ordinary policies.

Conversation is console-first; messaging integrations are added on demand. AI cannot change its own permissions, guardrails, budget or audit, and cannot run irreversible actions. The manual restriction on whole-machine power stays unless redesigned separately.

### Investigation, reporting and proposals

Provide incident investigation with evidence, daily summaries, and operation and policy proposals. New policies are validated and tested first. Once replay exists, attach a decision comparison over a configurable history range before review. If `ai.analyze` becomes part of policies, its output must match a schema and allowed options and still go through ordinary guardrails.

Telemetry text is untrusted input. A session that has read raw logs or alerts needs manual approval for its writes, and scenarios that need only structured data do not receive extra raw text. Redacted model input and output are stored for replay; comparing new models or prompts is run separately and its usage counted.

Writable AI proposals depend on approval, reliable operations, permissions and audit. Policy proposals with replay evidence additionally depend on decision records and simulation. Cross-system delegation and A2A are research candidates until a concrete interoperability need appears.

## Technical debt

Behavior-neutral; handle as needed:

- The resource detail DTO still carries `machine`, `router` and `service` fields per type.
- The resource list still reads each service's deployed version one by one, and the overview still reads state one by one.
- Machine and router action availability still queries Git ownership directly.

## Evaluated, not planned

- **Full privilege isolation of document commands.** The `lcm` account's sudo scope consists only of fixed operations, with no arbitrary root. A separate execution account and a reworked self-deploy would cost a lot for little gain. What a document writer can reach is described in [architecture.md](architecture.md#security-model).

## Requirements to clarify

These are historical requirements to be checked, not confirmed defects, and not prerequisites for other work:

- Module deletion, and the version and redeploy semantics when a Module changes for deployed dependent policies.
- Trigger state cleanup after a policy is disabled, undeployed, deleted or changed while offline.
- Permission and execution boundaries of the trigger Git runner and other command execution paths.
- A policy-level failure handler, and differences between the originally planned and the current behavior of target and label selection.
- Optional Prometheus metrics exposure, evaluated separately from the current Prometheus health check.

After a gap is confirmed, create a task with acceptance criteria; close those already satisfied.
