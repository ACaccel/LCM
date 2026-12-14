English | [繁體中文](docs/zh-TW/README.md)

# LCM

LCM is a self-hosted lifecycle control plane. It manages software services, the Linux workstation that runs the controller and network routers as one kind of object, the `lcm/v2` [Resource](docs/resources.md). It checks resources and performs deployments, rollbacks, restarts, backups and jobs from a web console, a CLI or policies. Relations between resources drive impact previews, acknowledgement of disruptive actions and ordered group actions. LCM ships as one Go binary with SQLite; Kubernetes is outside its scope.

## Status

Available today:

- **Services.** Runtime adapters for systemd, Docker, Compose, commands and external processes, plus `managed` services built and run through a restricted root helper; deployments, rollbacks, health checks, typed backups, static publishing and a timeline.
- **Machines.** Native OS observations, bounded event history, maintenance and durable manual power requests for the local machine; other Linux machines report through an agent installed by one root command (observation only).
- **Routers.** Xiaomi router observation and controlled reboots.
- **Policies.** Node-graph automation, built-in templates and applying or exporting documents as files.
- **Host platform.** `lcm host` installs and upgrades the host components: deploy helper, nginx ingress with certificates, and the optional security component.

Known limits:

- One controller process; there is no HA or multi-user authorization.
- Remote machines are observed but not controlled. Their control, cloud VMs and other resource types are in the [roadmap](docs/roadmap.md), as are services that keep their own root helper.
- Machine power is off by default and needs a separately installed restricted helper.

## Quick start

Requires Go 1.26 or newer (no cgo), and Node.js 24 to build the console.

```sh
make build                       # bin/lcm, with the console embedded when Node is installed
bin/lcm admin set-password       # create the admin account (minimum 8 characters)
bin/lcm serve                    # http://127.0.0.1:7800, data in ./data
```

1. Open `http://127.0.0.1:7800` and log in as `admin`.
2. Add a service with *+ Add resource* on *Resources* ([services.md](docs/services.md)), then attach a policy with *Apply template* on its overview ([policies.md](docs/policies.md#templates)).
3. For the CLI and scripts, create a token under *Settings > API and integrations*, or run `bin/lcm token create --name cli > token && chmod 600 token` ([cli.md](docs/cli.md#connection-and-authentication)).

To run LCM on a real host, follow [docs/install.md](docs/install.md).

### Development

`make check` runs the format check, vet, golangci-lint, `go test -race` and, when Node is installed, the console checks (`make web-check`). `make web` builds the console into `internal/webui/dist`. To work on the console, start `bin/lcm serve`, then run `cd web && npm ci && npm run dev` (`http://127.0.0.1:5173`, proxying `/api`; set `LCM_DEV_API` when the server listens elsewhere). After changing `internal/api/openapi.yaml`, run `npm run gen:api` in `web/` and commit `web/src/api/schema.d.ts`. See [architecture.md](docs/architecture.md#console-build).

## Documentation

| Document | Contents |
|---|---|
| [docs/install.md](docs/install.md) | Install a host: `host.json`, `lcm host apply`, first login, self-deploy, remote access, uninstall |
| [docs/operations.md](docs/operations.md) | Configuration variables, component status, data directory, backup, upgrade, troubleshooting |
| [docs/host-components.md](docs/host-components.md) | Optional root components: deploy helper, ingress, machine power helper, security component |
| [docs/migration.md](docs/migration.md) | Moving a host and its managed services to another machine |
| [docs/console.md](docs/console.md) | What each console page shows and how to do things in it |
| [docs/resources.md](docs/resources.md) | The shared Resource model: document, phases, state and health, actions, relations, group actions, connections |
| [docs/services.md](docs/services.md) | Service resources: runtimes, managed services, deployments, health checks, lifecycle, timeline |
| [docs/machines.md](docs/machines.md) | Machine resources: observation, events, maintenance, power requests, archives, remote machines and their agent |
| [docs/routers.md](docs/routers.md) | Router resources: connections, observation, reboot |
| [docs/policies.md](docs/policies.md) | Policies, templates, apply and export |
| [docs/security.md](docs/security.md) | Security incidents, traffic, notifications, collector contract |
| [docs/cli.md](docs/cli.md) | Every `lcm` command and flag |
| [docs/api.md](docs/api.md) | API conventions, authentication, events, inbound endpoints |
| [`internal/api/openapi.yaml`](internal/api/openapi.yaml) | The API v1 reference, also served at `GET /api/v1/openapi.yaml` |
| [docs/architecture.md](docs/architecture.md) | Components, data flow, engine semantics, security model, key decisions |
| [docs/roadmap.md](docs/roadmap.md) | Planned capabilities, priorities and completion criteria |
