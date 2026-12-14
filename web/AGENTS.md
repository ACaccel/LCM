# Web console

React 19 + TypeScript (strict) + Vite console, built into `internal/webui/dist` and embedded in the binary. Root rules in [`../AGENTS.md`](../AGENTS.md) apply; what the console does for users is documented in [`docs/console.md`](../docs/console.md).

## Stack

`@xyflow/react`, TanStack Query, React Router, CodeMirror 6, `yaml`; API types generated from `internal/api/openapi.yaml` (`openapi-typescript`, `openapi-fetch`); plain CSS with variables (`src/styles/`); Vitest with Testing Library (plain DOM assertions, no jest-dom). No UI framework, no chart library.

## Commands

```sh
export PATH=$HOME/.local/node/bin:$PATH   # Node 24 on this host
npm ci                 # when node_modules is missing
npm run dev            # dev server; proxies /api to a running lcm serve (LCM_DEV_API overrides the target)
npm run check          # tsc, eslint, vitest, generated API types up to date (make web-check)
npm run gen:api        # after editing internal/api/openapi.yaml; commit src/api/schema.d.ts
```

## Layout

| Path | Contents |
|---|---|
| `src/api/` | Generated `schema.d.ts` (never edit by hand), client, queries, SSE |
| `src/i18n/` | `en.ts` and `zh-TW.ts` dictionaries, locale selection; `src/strings.ts` exports the active one |
| `src/pages/` | One module per page; tests next to them |
| `src/components/`, `src/lib/` | Shared components and pure helpers |
| `src/policy/` | Policy YAML and graph logic |
| `src/layout/` | Shell, navigation, redirects of moved pages |

## Rules

- UI text lives only in `src/i18n/en.ts` and `src/i18n/zh-TW.ts`, always both, key for key (types, `dictionaries.test.ts` and `source-text.test.ts` enforce it). zh-TW uses Taiwan vocabulary with technical terms in English. Remove keys a change no longer uses.
- Server text arrives as `message.Message` (code, params, English text) and is translated through `msg` in both dictionaries; `server-codes.test.ts` fails when a code emitted by the Go sources has no entry.
- Nothing the server owns is duplicated: the palette and forms come from `/node-types`, validation from `/validate`.
- Component tests run with `lcm.lang=zh-TW` (`test-setup.ts`), so they assert Chinese text.
- The console is dark only and designed for desktop widths; there is no light theme and no narrow-screen layout. Colors, spacing and type sizes come from the CSS variables in `src/styles/base.css`; never write a color literal in a component or page style.
- Page styles live in `src/styles/<area>.css`; styles of the shared building blocks below live in `src/styles/ui.css`.
- Build pages from the building blocks below instead of new markup. The old `.card`, `.chip`, `.banner`, `.pill` classes and `PageHead` in `components/ui.tsx` are legacy; pages that still use them move to the new blocks and the legacy pieces are then deleted.
- A renamed or removed route keeps working through a redirect in `src/layout/redirects.tsx`, with a test.

## UI building blocks

All in `src/components/` unless noted. Read the component before using it.

| Block | Use |
|---|---|
| `PageHeader` | Page title, optional breadcrumb, status badge, subtitle and actions. Every page starts with it |
| `StatusBadge` | The only way to show a state. `state` is one of bad, warn, ok, info, off (object state); `outcome` is a record result (succeeded, failed, waiting, running, cancelled, ended); `tone` plus `label` is free text |
| `Tabs` | Tab strip of links with optional count and tone; `active` comes from the route |
| `Card`, `Stat`, `SettingRow`, `Banner`, `EmptyState` | Panels, key figures, label-and-control rows, notices (info, warn, bad) and empty lists |
| `Fold` | Collapsed detail with a summary line |
| `FilterChips`, `Segmented` (both in `filter-chips.tsx`), `RangeSwitch` | List filters, small exclusive choices, time range |
| `MoreMenu` | Secondary actions; an item with `disabledReason` stays visible and shows why it is unavailable |
| `Time`, `Duration` (`lib/time.ts`) | Every time and duration; relative within 24 hours, `MM/DD HH:mm` after, full time on hover |
| `Drawer`, `useDrawerParam(name)` | Detail of a list row, addressed by a search parameter (`?record=`, `?run=`, `?incident=`, `?entry=`) so it can be linked; closing and stepping use replace history |
| `ConfirmDialog` | Every confirmation. Tier by risk: preview (what will happen), diff, reason (optional or required note), typed (type the resource name); a disabled confirm shows why; `progress` turns it into a live progress view. Do not write ad hoc confirm dialogs |
| `Toast` | Short result messages; errors that need a decision belong in a `Banner` or the dialog |

Status rule: `lib/resource-status.ts` (`resourceState`, `countProblems`) is the single place that turns health, phase, alerts and operations into one of the five states and the problem count; the navigation badges, lists and headers all use it. Security incidents never change a resource's state. Navigation counts come from `layout/nav-counts.ts`.
