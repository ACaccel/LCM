# LCM

Self-hosted lifecycle control plane for `lcm/v2` resources (services, the local Linux machine, network routers): a single Go binary with SQLite, a web console and a CLI. Current delivery and validation status is in `README.md`; long-term development is maintained in `docs/roadmap.md`. Temporary implementation and acceptance records stay in ignored `.plan/`. The legacy implementation is at commit `18a24f6`. User documentation: `README.md` (setup, CLI, configuration) and `docs/` (below).

## Stack

- Go 1.26+, standard library first: `net/http` with `ServeMux` patterns, `log/slog`, `flag`. No web framework, no ORM, no CLI framework.
- SQLite via `modernc.org/sqlite` (pure Go; keep `CGO_ENABLED=0` builds working).
- Optional security component in `deploy/security/` (root installer, collector, restricted helper): Python 3 standard library, run with `python3 -I`; the installer takes its input as JSON on stdin and records every change in a reversible transaction.
- Web console in `web/`: React 19, TypeScript (strict), Vite, `@xyflow/react`, TanStack Query, React Router, CodeMirror 6, `yaml`; API types generated from OpenAPI (`openapi-typescript`/`openapi-fetch`); plain CSS with variables; Vitest. Built output is embedded through `internal/webui`.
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
```

Opt-in end-to-end scenarios (a real throwaway user-scope systemd unit, git repositories and the real clock; about 90 s): `LCM_IT_E2E=1 go test ./internal/app -run TestRealScenarios -v -count=1`. Diagnosis: `LCM_PPROF_LISTEN=127.0.0.1:6060` serves pprof (off by default).

Web development: Node 24 (`export PATH=$HOME/.local/node/bin:$PATH` here), `cd web && npm run dev` proxies `/api` to a running `lcm serve`. After editing `internal/api/openapi.yaml` run `npm run gen:api` in `web/`.

## Directory map

| Path | Contents |
|---|---|
| `cmd/lcm/` | Entry point and subcommands: `serve` (a thin wrapper over `internal/app`), `admin`, `token`, `version`, `storage-schema`, restricted `machine-helper` and `deploy-helper`, root `host init`/`host apply`/`host allow`/`host upgrade`/`host cert`/`host ingress`/`host security` and `host status`, offline `convert` (`lcm/v1` -> `lcm/v2`), and the API client commands `apply`, `export`, `validate`, `get`, `run`, `resource` (`client.go` holds shared token/document handling) |
| `internal/app/` | Composition root: builds every component in dependency order, registers resource types, adapters (lock -> catalog, execx -> monitor), the `resource` expression variable, monitor sync, retention jobs, `Run`/`Close` |
| `internal/config/` | Env and flag configuration, validation, slog setup |
| `internal/store/` | SQLite handles (writer + reader pool), migrator (including the Go part of the v2 resource migration, `migrate_resources.go`), `storetest.Open(t)` test helper |
| `internal/auth/` | Password hashing, sessions, API tokens, `Actor` and its context helpers |
| `internal/audit/` | Audit log writer and reader |
| `internal/clock/` | Injectable clock (`clock.Real`, `clock.Fake` for tests) and clock-driven context timeouts |
| `internal/signal/` | In-process signal bus (check, health, lifecycle, alert, `resource.config.*`), signals carry `resource`/`resourceType`; lossy by design |
| `internal/model/` | `lcm/v2` Resource (typed config per type/adapter, checks, relations), Policy and Module documents: strict decoding, value normalization, structural validation, resource type registry, `lcm/v1` converter |
| `internal/expr/` | Expression and `{{ }}` template compiler over expr-lang, with static reference extraction |
| `internal/node/` | Node SDK: `Spec[P]` (including `ResourceProp`, the prop naming the resource a node acts on), registry, props schema reflection and validation, `RunContext` |
| `internal/nodes/core/` | Built-in flow, data and module nodes |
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
| `internal/monitor/` | Health checks, history, rollups, health aggregation combining checks with native machine/router health, alert ingestion; `alert/` parses Alertmanager, Uptime Kuma, Gatus and generic payloads |
| `internal/machine/` | Machine resource type: identity, snapshots/minute points, health transitions, journal checkpoints, maintenance and durable operations; `observe/` contains bounded native probes, `power/` the restricted privileged protocol and independent receipts |
| `internal/router/` | Router resource type: observation loops, native health, durable reboot operations; `xiaomi/` the allowlisted Xiaomi router web API client (`xiaomitest/` simulator) |
| `internal/hostsetup/` | `lcm host`: host configuration (`/etc/lcm/host.json`), validation before any change, converging steps over an `FS`/`Runner` with in-memory fakes in tests, optional components (the security component through `deploy/security/install.py`), installed-vs-embedded status |
| `internal/upgrademarker/` | Format of `<data dir>/host-upgrade.json`, the dependency-free file `lcm host upgrade` leaves and the server consumes at start (`internal/app/hostupgrade.go`, `catalog.RecordHostUpgrade`) to record the upgrade as a deployment |
| `internal/ingress/` | Route presentation options and the deterministic renderer of LCM's nginx site (standard library only; shared by the model, host setup and the deploy helper); locations set `$lcm_service`/`$lcm_category` and include the security component's hooks |
| `internal/connection/` | Host connections file (`LCM_CONNECTIONS_FILE`): strict loading, validation, secret references; documents can name but not widen a connection |
| `internal/maintenance/` | Common local write gate held across resource/service/config-sync writes and persisted across machine maintenance; shared by all components in the controller |
| `internal/trigger/` | `trigger.*` nodes and the manager running signal, git, cron and webhook watchers |
| `internal/lock/` | Durable named locks with expiry |
| `internal/retention/` | Cross-component retention as bounded SQL batches: document versions and their references, finished operations, failed-login audit entries |
| `internal/state/` | Per-policy key-value state and the `state` expression variable |
| `internal/secret/` | Secret resolution from files and environment; values never logged |
| `internal/message/` | `Message` (code, params, English text) for server text that clients translate |
| `internal/events/` | In-process event hub behind SSE: bounded, filtered subscriptions fed by the bus, engine/catalog hooks, resource changes and machine/router observations |
| `internal/modules/` | Versioned module store; also the engine's module resolver |
| `internal/api/` | HTTP handlers (one file per resource), middleware chain, error envelope, `openapi.yaml` |
| `internal/configsync/` | Policy-as-code: apply/export of Resource, Policy and Module documents, config sources (LCM's own git clones), ownership, drift and conflicts, sync loop; semantics in `configsync.go` |
| `internal/client/` | HTTP client of the API behind the `lcm` client commands; sends the token to the configured server only |
| `internal/webui/` | Embeds `dist/` (built console) and serves it with SPA fallback, caching and CSP; `dist/.gitkeep` is the only committed file there |
| `web/` | React 19 + TypeScript + Vite console; `src/api` (generated types, client, SSE), `src/policy` (YAML/graph logic), `src/pages`, `src/i18n` (UI text dictionaries; `src/strings.ts` exports the active one) |
| `internal/templates/` | Built-in policy templates: descriptors and the renderer over `examples/templates/*.yaml` (embedded through the data-only `examples` package) |
| `internal/buildinfo/` | Version metadata |
| `deploy/` | Host installation files, embedded through the data-only `deploy.go` and installed by `lcm host apply`: `bootstrap.sh` (root wrapper of `lcm host init`/`apply`), `seed.sh`, `uninstall.sh`, `self-install` (the only sudo command of the `lcm` account), unit, env, sudoers, the self-deploy documents and `security/` (the optional security component's installer, collector and helper); tested by `internal/app/deploy_test.go`, opt-in end-to-end `LCM_IT_SELFDEPLOY=1 go test ./internal/app -run TestRealSelfDeploy` |
| `docs/` | `roadmap.md` (Traditional Chinese long-term priorities/status), `resources.md` (shared Resource model, connections, routers), `services.md` (service behavior), `machines.md` (local machine monitoring/control/recovery), `policies.md` (policies/templates/Git), `architecture.md` (components/security, key decisions), `operations.md` (install, helper readiness, router connections, self-deploy, backup, upgrade), `migration.md` (new machine checklist, moving a host and its services), `security.md` (security component and console); `zh-TW/` holds the Traditional Chinese translations of `README.md` and those pages |

See the README status for planned capabilities; export is currently the way back to git.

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
- Config sync never overwrites a drifted resource and never deletes one; documents carry no privileges (allowlists and unit scopes stay in host config). Git runs only through `execx` with a fixed environment and the repository after `--`.
- Token and user management stays session-only: an API token must never be able to mint or revoke tokens.
- LCM never records a state change it did not make: an action the runtime cannot perform is refused (`catalog.ErrUnsupported`), never configured as a no-op command.
- Behavior visible to users is documented in one place: `README.md` for setup, CLI and configuration, `docs/resources.md`, `docs/services.md`, `docs/machines.md`, `docs/policies.md`, `docs/architecture.md`, `docs/operations.md`, `docs/migration.md` and `docs/security.md` for the rest; update the page that owns a fact and link to it elsewhere. English is the source: `docs/zh-TW/` mirrors `README.md` and every page except `roadmap.md` (Traditional Chinese only), each file starts with the shared language switcher line, and a translation changes in the same commit as its source.
- Lint findings are fixed, not disabled; a justified `//nolint:<linter> // reason` is the only exception.
- Web console: UI text only in the `web/src/i18n/` dictionaries, Traditional Chinese (`zh-TW.ts`, technical terms in English) and English (`en.ts`), always both and key for key (types and `dictionaries.test.ts` enforce it); server text reaches the UI as `message.Message` codes translated in both (`server-codes.test.ts` scans the Go sources for codes); no node types or validation rules duplicated from the server (palette and forms come from `/node-types`, validation from `/validate`); the generated `web/src/api/schema.d.ts` is never edited by hand; no UI framework, no chart library.
