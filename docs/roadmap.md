English | [繁體中文](zh-TW/roadmap.md)

# Roadmap

This page lists only unfinished work and possible directions. It is the single source for long-term priorities and the scope of requirements, not a delivery commitment.

What exists today is in the [README status](../README.md#status). Current behavior and limits are governed by [resources](resources.md), [machines](machines.md), [services](services.md), [policies](policies.md), [architecture](architecture.md), [operations](operations.md) and [migration](migration.md).

## Near term: host platform follow-ups

- **Demo mode.** A command that loads sample resources, policies and history into a throwaway data directory, so a new user sees a populated console without preparing a service. Priority: low. Done when one command starts a console with sample data that touches no real unit, host or secret, and removing the data directory removes it all.
- **Multi-instance display.** An instance column in `lcm get`, and a paused marker on the checks of a stopped instance in the console checks tab.
- **Backup worker account.** For MongoDB-source backups only, run the backup worker under an account other than the service's own. Today the service account can read the connection string in `backup.env` while the tool runs.
- **Services with their own root helper.** First design and confirm an adapter and a unified operation protocol for service-owned helpers. Then move such services under LCM management.

## Near term: safe automation and reproducible decisions

### Advanced guardrails, approvals and controlled recovery

The `restart-on-down` template limits restarts with a cooldown kept in policy state, and the time-window node guards deployments. Still missing are guard nodes for action budgets, stability judgement and circuit breakers, and a generic approval flow (approve, reject, timeout, restart recovery, operator audit). An approval binds to the exact request that was reviewed, re-checks preconditions before execution and never bypasses locks or guardrails. Automatic reboot of a whole machine stays out of scope.

### Decision replay and policy testing

Persist trigger data, read results, state snapshots and decisions so a chosen policy version can be re-run on recorded inputs with writes simulated, and old and new decisions compared. Deliver `lcm replay`, `*.test.yaml` scenarios and an `lcm test` usable in CI after operation side effects and the recording contract are stable. Fixed inputs must reproduce decisions, and tests must not send real writes.

## Later: more targets and resource collaboration

### Remote machines: control and agent follow-ups

Remote Linux machines report through an agent today, observation only ([machines.md](machines.md#remote-machines)). Open:

- **Control.** Maintenance and power need a channel the machine's administrator grants in the join command, with the same durable operations, receipts, unknown outcomes and identity checks as the local machine. An agent that stops reporting is not "off", and whole-machine power stays a direct administrator request.
- **Agent upgrades and platforms.** The agent is upgraded by revoking and joining again, and the server serves only its own platform's binary, so a machine of another architecture cannot join. An upgrade path that keeps the credential is open.
- **Security on remote machines.** Incidents from native machine observations, operator controls through the component's helper, and traffic without an LCM nginx site.
- **Control dependencies.** Identify the control host and required dependencies such as gateway or storage, so a remote channel cannot bypass same-machine safeguards. Where software runs on a remote machine is designed separately.

### Deeper machine monitoring and external observation

Evaluated on demand: lm-sensors and smartmontools collectors for temperature and disk health (no auto-probing or self-tests), a Netdata or Prometheus connector for long-term metrics (LCM does not rebuild a monitoring platform), and an independent monitor that notices an offline LCM or workstation. Full log search and high-frequency metrics belong to dedicated tools.

### Resource model follow-ups

Evaluated on actual need:

- **Cross-resource maintenance orchestration.** Order stop and recovery by relations, with explicit failure stop points.
- **Group actions beyond services.** Each type first needs repeatable, verifiable operation semantics. Whole-machine power and router reboot stay direct-administrator-only.
- **New types.** Network devices of other brands, databases, storage and backup targets, certificates and an independent power channel (BMC, Wake-on-LAN). Each is delivered separately on the same document, phase, health and operation contract.

### Not scheduled

Non-systemd Linux control, other operating systems, sleep and hibernate, RTC, OS install and update, provisioning, forced power operations, RBAC and HA each need separate requirements and acceptance. Multi-user authorization, controller ownership, fencing and the failure model cannot be assumed from the current single-process architecture.

## Optional: MCP and AI management

Off by default and never a dependency of ordinary management or policy execution. A first step would be read-only, redacted MCP tools with per-actor records; any AI actor stays reserved as an actor kind and goes through the same operation, approval, guardrail and audit paths.

## Technical debt

Behavior-neutral; handle as needed:

- The resource detail DTO still carries `machine`, `router` and `service` fields per type.
- The resource list still reads each service's deployed version one by one, and the overview still reads state one by one.

## Evaluated, not planned

- **Full privilege isolation of document commands.** The `lcm` account's sudo scope consists only of fixed operations, with no arbitrary root. A separate execution account and a reworked self-deploy would cost a lot for little gain. What a document writer can reach is described in [architecture.md](architecture.md#security-model).
