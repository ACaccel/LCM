English | [繁體中文](docs/zh-TW/README.md)

# LCM

[![CI](https://github.com/ACaccel/LCM/actions/workflows/ci.yml/badge.svg)](https://github.com/ACaccel/LCM/actions/workflows/ci.yml) ![Go version](https://img.shields.io/github/go-mod/go-version/ACaccel/LCM) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

LCM is for one person or a small team who run a handful of services on their own Linux hosts. It gives you deploys, rollbacks, health checks, backups and automation in one web console (and a CLI), without Kubernetes.

Technically, LCM is a self-hosted lifecycle control plane. It manages software services, the Linux workstation that runs the controller and network routers as one kind of object, the `lcm/v2` [Resource](docs/resources.md). It checks resources and performs deployments, rollbacks, restarts, backups and jobs from a web console, a CLI or policies. Relations between resources drive impact previews, acknowledgement of disruptive actions and ordered group actions. LCM ships as one Go binary with SQLite; Kubernetes is outside its scope.

![The Overview page of the console: what needs attention, resource status and today's activity](docs/images/console-overview.png)

![The Resources page of the console, listing services, machines and a router with their health](docs/images/console-resources.png)

## Status

Available today:

- **Services.** Runtime adapters for systemd, Docker, Compose, commands and external processes, plus `managed` services built and run through a restricted root helper; deployments, rollbacks, health checks, typed backups, static publishing and a timeline.
- **Machines.** Native OS observations, bounded event history, maintenance and durable manual power requests for the local machine; other Linux machines report through an agent installed by one root command (observation only).
- **Routers.** Xiaomi router observation and controlled reboots.
- **Policies.** Node-graph automation, built-in templates and applying or exporting documents as files.
- **Host platform.** `lcm host` installs and upgrades the host components: deploy helper, nginx ingress with certificates, and the optional security component.

Known limits:

- One controller process; there is no HA or multi-user authorization.
- Remote machines are observed but not controlled. Their control and other resource types are in the [roadmap](docs/roadmap.md), as are services that keep their own root helper.
- Machine power is off by default and needs a separately installed restricted helper.

## Quick start

Requires Go 1.26 or newer (no cgo), and Node.js 24 to build the console. Install both from the official tarballs; the host install looks for them in `~/.local/go` and `~/.local/node` by default ([install.md](docs/install.md#prerequisites)).

```sh
make build                       # bin/lcm, with the console embedded when Node is installed
bin/lcm admin set-password       # create the admin account (minimum 8 characters)
bin/lcm serve                    # http://127.0.0.1:7800, data in ./data
```

1. Open `http://127.0.0.1:7800` and log in as `admin`. The console starts empty: it shows nothing until you add a resource.
2. Add your first service with *+ Add resource* on *Resources* ([services.md](docs/services.md)), then attach a policy with *Apply template* on its overview ([policies.md](docs/policies.md#templates)).
3. For the CLI and scripts, create a token under *Settings > API and integrations*, or run `bin/lcm token create --name cli > token && chmod 600 token` ([cli.md](docs/cli.md#connection-and-authentication)).

To run LCM on a real host, follow [docs/install.md](docs/install.md), starting with its [minimal install](docs/install.md#minimal-install). Tailscale publishes the console by default and is optional.

## Development

```sh
make check   # format, vet, lint, tests and the console checks: run before finishing a change
make web     # build the console into internal/webui/dist
LCM_IT_E2E=1 go test ./internal/app -run TestRealScenarios -v -count=1   # opt-in end-to-end scenarios, about 90 s
```

The directory map and the repository rules are in [AGENTS.md](AGENTS.md).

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

## License

LCM is released under the [MIT License](LICENSE).
