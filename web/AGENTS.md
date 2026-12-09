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
- Pages work at 390 px width without horizontal page scrolling and in light and dark themes (CSS variables in `src/styles/base.css`).
- A renamed or removed route keeps working through a redirect in `src/layout/redirects.tsx`, with a test.
