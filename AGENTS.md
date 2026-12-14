# LCM

Self-hosted lifecycle control plane for `lcm/v2` resources (services, the local Linux machine, network routers): a single Go binary with SQLite, a web console and a CLI. What works today is in `README.md`, planned work in `docs/roadmap.md`; user documentation is `docs/` (map below). Working plans stay in ignored `.plan/`. Subsystem rules: [`web/AGENTS.md`](web/AGENTS.md) (console), [`deploy/security/AGENTS.md`](deploy/security/AGENTS.md) (security component).

## Stack

- Go 1.26+, standard library first: `net/http` with `ServeMux` patterns, `log/slog`, `flag`. No web framework, no ORM, no CLI framework.
- SQLite via `modernc.org/sqlite` (pure Go; keep `CGO_ENABLED=0` builds working).
- Optional security component in `deploy/security/`: Python 3 standard library.
- Web console in `web/`: React 19, TypeScript, Vite; built output is embedded through `internal/webui`.
- Hand-written `database/sql` queries; schema changes are new numbered files in `internal/store/migrations/`, applied at startup.

## Commands

```sh
make build   # bin/lcm with version ldflags
make test    # go test -race ./...
make lint    # golangci-lint run (v2; install: go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest)
make fmt     # golangci-lint fmt (gofmt + goimports)
make check   # fmt-check, vet, lint, test, plus web-check when Node is available: run before finishing any change
make web     # npm ci (if needed) + vite build into internal/webui/dist
make web-check  # in web/: tsc, eslint, vitest, generated API types up to date (npm run check)
make security-check  # Python unittest fixtures for the security component (fake root, fake commands); included in make check
go test ./internal/docscheck/  # docs: links and anchors (also from code), translations, headings, no CJK in English, paragraph length
```

Opt-in end-to-end scenarios (a real throwaway user-scope systemd unit, git repositories and the real clock; about 90 s): `LCM_IT_E2E=1 go test ./internal/app -run TestRealScenarios -v -count=1`. Diagnosis: `LCM_PPROF_LISTEN=127.0.0.1:6060` serves pprof (off by default).

## Directory map

| Path | Contents |
|---|---|
| `cmd/lcm/` | Entry point and subcommands: `serve` (a thin wrapper over `internal/app`), `admin`, `token`, `version`, `storage-schema`, restricted `machine-helper` and `deploy-helper`, the unprivileged `backup-worker` of the deploy helper, root `host init`/`host apply`/`host allow`/`host upgrade`/`host cert`/`host ingress`/`host security`/`host join` and `host status`, the remote machine `agent` (`run`, `enroll`, `status`), and the API client commands `add`, `apply`, `export`, `validate`, `get`, `run`, `resource`, `policy` (`client.go` holds shared token/document handling) |
| `internal/app/` | Composition root: builds every component in dependency order, registers resource types, adapters (lock -> catalog, execx -> monitor), the `resource` expression variable, monitor sync, retention jobs, `Run`/`Close` |
| `internal/config/` | Env and flag configuration, validation, slog setup |
| `internal/store/` | SQLite handles (writer + reader pool), migrator (including the Go part of the v2 resource migration, `migrate_resources.go`), `storetest.Open(t)` test helper |
| `internal/auth/` | Password hashing, sessions, API tokens, `Actor` and its context helpers |
| `internal/audit/` | Audit log writer and reader |
| `internal/clock/` | Injectable clock (`clock.Real`, `clock.Fake` for tests) and clock-driven context timeouts |
| `internal/signal/` | In-process signal bus (check, health, lifecycle, alert, `resource.config.*`), signals carry `resource`/`resourceType`; lossy by design |
| `internal/model/` | `lcm/v2` Resource (typed config per type/adapter, checks, relations), Policy and Module documents: strict decoding, value normalization, structural validation, resource type registry, the `lcm/v1` converters of the store migrations |
| `internal/expr/` | Expression and `{{ }}` template compiler over expr-lang, with static reference extraction |
| `internal/node/` | Node SDK: `Spec[P]` (including `ResourceProp`, the prop naming the resource a node acts on), registry, props schema reflection and validation, `RunContext` |
| `internal/nodes/core/` | Built-in flow, data and module nodes |
| `internal/nodes/lcm/` | `lcm.backup`, the node that takes LCM's own backup |
| `internal/nodes/lifecycle/` | `lifecycle.*` nodes (prop `resource`, `acknowledgeImpact`) over the catalog manager |
| `internal/nodes/{flow,guard,network,notify,stateful}/` | Waiting and polling, time windows, HTTP and CI requests, notifications, state and lock nodes |
| `internal/engine/` | Compiler, scheduler, run state, checkpoints, recovery, concurrency modes, observers, static resource targets of a plan; semantics in `doc.go`; `enginetest/` harness |
| `internal/resource/` | Resource registry for every type: IDs, versioned documents, phases, archives, relations, impact and guard, the `Type`/`TypeHooks` facade the type packages implement; observation retention with per-resource ceilings; `operation/` the durable operation mechanics machines and routers share |
| `internal/catalog/` | Service resource type: lifecycle state machine, deployments, timeline, the `Manager` that performs lifecycle and group actions, action availability and reconciliation |
| `internal/runtime/` | Runtime adapters (systemd, docker, compose, command, external, managed over the deploy helper) and `CapabilitiesOf`, the actions a runtime configuration supports |
| `internal/execx/` | Command execution with bounded lifetime, minimal environment and a `Fake` for tests |
| `internal/security/` | Bounded security incidents and traffic, operator handling, notification settings and durable Konata outbox |
| `internal/securityhost/` | Typed preview/apply/query client and durable intent for the restricted helper of the security component |
| `internal/deployhelper/` | Restricted root deploy helper (`lcm deploy-helper`: build, install, activate, unit control, ledger) and its sudo client and fake; the protocol reference is `protocol.go` |
| `internal/monitor/` | Health checks, history, rollups, health aggregation combining checks with native machine/router health, alert ingestion; `alert/` parses Alertmanager and generic payloads |
| `internal/machine/` | Machine resource type: identity, snapshots/minute points, health transitions, journal checkpoints, maintenance and durable operations; `observe/` contains bounded native probes, `local/` the observer of the machine it runs on, `power/` the restricted privileged protocol and independent receipts |
| `internal/enroll/` | Remote machines: one-time join codes, per-machine agent credentials (hashed, revocable), the join command and the server URL rules |
| `internal/agent/` | The agent of a remote machine (`lcm agent run`): observes with `machine/local`, buffers and pushes reports, relays the security collector from a systemd-created Unix socket |
| `internal/agentca/` | The agent channel's own CA (`<data dir>/agent-ca`): creation, server certificates renewed in place, the public-key pin of the join command and its verification (`pinned.go`) |
| `internal/router/` | Router resource type: observation loops, native health, durable reboot operations; `xiaomi/` the allowlisted Xiaomi router web API client (`xiaomitest/` simulator) |
| `internal/hostsetup/` | `lcm host`: host configuration (`/etc/lcm/host.json`), `host join` (installs the agent of a remote machine, `join.go`), validation before any change, converging steps over an `FS`/`Runner` with in-memory fakes in tests, optional components (the security component through `deploy/security/install.py`), installed-vs-embedded status |
| `internal/upgrademarker/` | Format of `<data dir>/host-upgrade.json`, the dependency-free file `lcm host upgrade` leaves and the server consumes at start (`internal/app/hostupgrade.go`, `catalog.RecordHostUpgrade`) to record the upgrade as a deployment |
| `internal/ingress/` | Route presentation options and the deterministic renderer of LCM's nginx site (standard library only; shared by the model, host setup and the deploy helper); locations set `$lcm_service`/`$lcm_category` and include the security component's hooks |
| `internal/connection/` | Host connections file (`LCM_CONNECTIONS_FILE`): strict loading, validation, secret references; documents can name but not widen a connection |
| `internal/maintenance/` | Common local write gate held across resource/service/document writes and persisted across machine maintenance; shared by all components in the controller |
| `internal/trigger/` | `trigger.*` nodes and the manager running signal, git, cron and webhook watchers |
| `internal/onboard/` | Planning for `lcm add` and the console's add wizard: a draft becomes the Resource document, the management items it asks for, the comparison with what the host grants and the root command that closes the difference; reads and renders only |
| `internal/selfbackup/` | Backups of LCM's own database and secret files, written by the server without privileges when the `lcm.backup` node (`internal/nodes/lcm`) runs; the default policy `deploy/lcm-backup.yaml` is deployed once at server start (`internal/app/backuppolicy.go`) |
| `internal/retention/` | Cross-component retention as bounded SQL batches: document versions and their references, finished operations, failed-login audit entries |
| `internal/state/`, `internal/lock/` | Per-policy key-value state and the `state` expression variable; durable named locks with expiry |
| `internal/secret/`, `internal/message/` | Secret resolution from files and environment (`Resolver`) and the write side the console uses (`Store`: atomic 0600 files, names only), values never logged; `Message` (code, params, English text) for server text that clients translate |
| `internal/secretadmin/` | Console secret management: names with where they are used, create/replace/delete with audit, host-managed names (named by server settings) refused |
| `internal/events/` | In-process event hub behind SSE: bounded, filtered subscriptions fed by the bus, engine/catalog hooks, resource changes and machine/router observations |
| `internal/modules/` | Versioned module store; also the engine's module resolver |
| `internal/api/` | HTTP handlers (one file per resource), middleware chain, error envelope, `openapi.yaml` |
| `internal/docapply/` | Apply and export of Resource, Policy and Module documents (`lcm apply`, `lcm export`): splitting, validation, diff, dependency order; semantics in `docapply.go` |
| `internal/client/` | HTTP client of the API behind the `lcm` client commands; sends the token to the configured server only |
| `internal/webui/` | Embeds `dist/` (built console) and serves it with SPA fallback, caching and CSP; `dist/.gitkeep` is the only committed file there |
| `web/` | React 19 + TypeScript + Vite console; `src/api` (generated types, client, SSE), `src/policy` (YAML/graph logic), `src/pages`, `src/i18n` (UI text dictionaries; `src/strings.ts` exports the active one) |
| `internal/templates/` | Built-in policy templates: descriptors and the renderer over `examples/templates/*.yaml` (embedded through the data-only `examples` package); `internal/buildinfo/` holds the version metadata |
| `deploy/` | Host installation files, embedded through the data-only `deploy.go` and installed by `lcm host apply`: `bootstrap.sh` (root wrapper of `lcm host init`/`apply`), `seed.sh`, `uninstall.sh`, `self-install` (the only sudo command of the `lcm` account), unit, env, sudoers, the self-deploy documents and `security/` (the optional security component's installer, collector and helper); tested by `internal/app/deploy_test.go`, opt-in end-to-end `LCM_IT_SELFDEPLOY=1 go test ./internal/app -run TestRealSelfDeploy` |
| `docs/` | English user docs: `install.md`, `operations.md`, `host-components.md`, `migration.md` (operators); `console.md`; `resources.md`, `services.md`, `machines.md`, `routers.md`, `policies.md`, `security.md` (behavior and documents); `cli.md`, `api.md` (reference); `architecture.md` (components, security model, key decisions); `roadmap.md`. `zh-TW/` mirrors README and every page in Traditional Chinese |

## Repo rules

- All code lives under `internal/` except `cmd/`, `examples/examples.go` and `deploy/deploy.go`, which only embed the example documents and the installed host files; there is no public Go API.
- Every state-changing action writes an audit entry through `audit.Log.Record` with the actor taken from the context (`auth.WithActor`). CLI commands use `auth.CLI`. Never put secrets in audit details or logs.
- Writes go through `store.DB.Write`; reads use `store.DB.Reader()`. Times are stored as Unix milliseconds.
- Code with expiry or time-window logic takes an injected clock (`internal/clock`); tests must not sleep.
- Components are constructed and connected only in `internal/app`; a new component gets wired there, with an end-to-end test in `internal/app`.
- New node types register through `node.Register` in a package under `internal/nodes/`; the engine core does not change for new nodes.
- Tests use a real temp-dir SQLite file (`storetest.Open`); there is no in-memory store implementation.
- API errors use the JSON envelope via `writeError`; component errors are mapped in one place (`fail` in `internal/api/mapping.go`); JSON fields are camelCase.
- Routes are registered in `internal/api/routes.go` and every one must be described in `internal/api/openapi.yaml` (tests enforce both directions and check responses against the schemas). Handlers stay thin: parse, call a component, map errors.
- Documents (Resource, Policy, Module) are versioned; `PUT` takes `If-Match` and a mismatch is 409. Lists page with `limit` and an opaque `cursor`.
- API tokens carry a scope (`admin` or `ingest`); routes use `requireAdmin` unless they are ingest endpoints (`requireAny`) or session-only (`requireSession`).
- Documents carry no privileges (allowlists and unit scopes stay in host config). Git runs only through `execx` with a fixed environment and the repository after `--`.
- Token and user management stays session-only: an API token must never be able to mint or revoke tokens.
- LCM never records a state change it did not make: an action the runtime cannot perform is refused (`catalog.ErrUnsupported`), never configured as a no-op command.
- Behavior visible to users is documented in exactly one page of `docs/` (the README holds only purpose, status, quick start and the page list); update the page that owns a fact and link to it elsewhere. English is the source: a change to `README.md` or `docs/*.md` updates its `docs/zh-TW/` translation in the same commit. Docs describe the present for other readers: no change history, dates or operator-specific names. `internal/docscheck` enforces structure; code that cites a doc anchor is checked too.
- Lint findings are fixed, not disabled; a justified `//nolint:<linter> // reason` is the only exception.
