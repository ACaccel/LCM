import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../components/toast";
import { s } from "../../strings";
import { jsonResponse } from "../resource/test-fixtures";
import { LocksPanel } from "./locks";
import { OwnershipPanel } from "./ownership";
import { SourcesPanel } from "./sources";
import { TokensPanel } from "./tokens";

afterEach(() => vi.unstubAllGlobals());

const more = `${s.common.moreActions}`;

function show(ui: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** Serves list endpoints by path and records every other request. */
function serve(lists: Record<string, unknown[]>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname in lists) return jsonResponse({ items: lists[url.pathname], nextCursor: null });
    calls.push(`${req.method} ${url.pathname}`);
    return jsonResponse({});
  });
  return calls;
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("tokens tab", () => {
  const token = (over: object) => ({ id: 1, name: "alerts", scope: "ingest", createdAt: ago(86_400_000), lastUsedAt: null, revokedAt: null, ...over });

  it("starts with one sentence, folds revoked tokens and revokes only after a confirmation", async () => {
    const calls = serve({
      "/api/v1/tokens": [token({}), token({ id: 2, name: "ci", lastUsedAt: ago(120_000) }), token({ id: 3, name: "old", revokedAt: ago(1000) })],
    });
    const user = userEvent.setup();
    show(<TokensPanel />);
    expect(await screen.findByText(s.settings.tokens.count(2))).toBeTruthy();
    expect(screen.getByText(s.settings.tokens.unusedCount(1))).toBeTruthy();
    // The revoked token is behind a disclosure, not in the main list.
    const main = screen.getByRole("list", { name: s.settings.tabs.tokens });
    expect(within(main).queryByText("old")).toBeNull();
    expect(screen.getByText(s.settings.tokens.revokedGroup(1))).toBeTruthy();

    await user.click(within(within(main).getAllByRole("listitem")[0]!).getByRole("button", { name: more }));
    await user.click(screen.getByRole("menuitem", { name: s.settings.tokens.revoke }));
    expect(calls).toEqual([]);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: s.settings.tokens.revoke }));
    await waitFor(() => expect(calls).toEqual(["DELETE /api/v1/tokens/1"]));
  });
});

describe("sources tab", () => {
  const source = (over: object) => ({
    name: "main",
    repo: "git@github.com:acme/lcm-config.git",
    branch: "main",
    path: ".",
    interval: "1m",
    enabled: true,
    lastCommit: "0123456789abcdef0123456789abcdef01234567",
    lastSyncAt: ago(180_000),
    lastError: "",
    syncing: false,
    createdAt: ago(1e9),
    updatedAt: ago(1e9),
    ...over,
  });

  it("says that everything is synced and keeps the full commit in the details", async () => {
    serve({ "/api/v1/config/sources": [source({}), source({ name: "extra", lastSyncAt: ago(60_000) })] });
    show(<SourcesPanel />);
    expect(await screen.findByText(s.settings.sources.count(2))).toBeTruthy();
    expect(screen.getByText(s.settings.sources.allSynced("3 分鐘前"))).toBeTruthy();
    expect(screen.getAllByText("lcm-config").length).toBeGreaterThan(0);
    expect(screen.getAllByText("0123456").length).toBeGreaterThan(0);
  });

  it("reports failures first and deletes only after a confirmation", async () => {
    const calls = serve({ "/api/v1/config/sources": [source({ lastError: "auth failed" })] });
    const user = userEvent.setup();
    show(<SourcesPanel />);
    expect(await screen.findByText(s.settings.sources.failedCount(1))).toBeTruthy();
    await user.click(screen.getByRole("button", { name: more }));
    await user.click(screen.getByRole("menuitem", { name: s.common.delete }));
    expect(calls).toEqual([]);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: s.common.delete }));
    await waitFor(() => expect(calls).toEqual(["DELETE /api/v1/config/sources/main"]));
  });

  it("shows the add form only after pressing the button", async () => {
    serve({ "/api/v1/config/sources": [] });
    const user = userEvent.setup();
    show(<SourcesPanel />);
    expect(await screen.findByText(s.settings.sources.empty)).toBeTruthy();
    expect(screen.queryByLabelText(s.settings.sources.repo)).toBeNull();
    await user.click(screen.getByRole("button", { name: s.settings.sources.add }));
    expect(screen.getByLabelText(s.settings.sources.repo)).toBeTruthy();
  });
});

describe("ownership tab", () => {
  const owned = (over: object) => ({
    kind: "Policy",
    name: "deploy",
    source: "main",
    path: "policies/deploy.yaml",
    commit: "fedcba9876543210fedcba9876543210fedcba98",
    appliedVersion: 1,
    appliedAt: ago(1000),
    drifted: false,
    missing: false,
    conflict: false,
    conflictCommit: "",
    acknowledged: false,
    orphaned: false,
    ...over,
  });

  it("says there are no conflicts, or counts the ones that need a decision", async () => {
    serve({ "/api/v1/config/ownership": [owned({})] });
    const first = show(<OwnershipPanel />);
    expect(await screen.findByText(s.settings.ownership.noConflicts)).toBeTruthy();
    first.unmount();

    serve({ "/api/v1/config/ownership": [owned({}), owned({ name: "backup", conflict: true })] });
    show(<OwnershipPanel />);
    expect(await screen.findByText(s.settings.ownership.conflicts(1))).toBeTruthy();
    expect(screen.getByRole("button", { name: s.config.resolveGit })).toBeTruthy();
  });

  it("releases ownership from the menu after a confirmation", async () => {
    const calls = serve({ "/api/v1/config/ownership": [owned({})] });
    const user = userEvent.setup();
    show(<OwnershipPanel />);
    await user.click(await screen.findByRole("button", { name: more }));
    await user.click(screen.getByRole("menuitem", { name: s.config.release }));
    expect(calls).toEqual([]);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: s.config.release }));
    await waitFor(() => expect(calls).toEqual(["DELETE /api/v1/config/ownership/policy/deploy"]));
  });
});

describe("locks tab", () => {
  it("counts the held locks and forces a release only after a confirmation", async () => {
    const calls = serve({ "/api/v1/locks": [{ name: "deploy/web", owner: "run-1", acquiredAt: ago(1000), expiresAt: ago(-60_000) }] });
    const user = userEvent.setup();
    show(<LocksPanel />);
    expect(await screen.findByText(s.settings.locks.count(1))).toBeTruthy();
    await user.click(screen.getByRole("button", { name: more }));
    await user.click(screen.getByRole("menuitem", { name: s.settings.locks.release }));
    expect(calls).toEqual([]);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: s.settings.locks.release }));
    await waitFor(() => expect(calls).toEqual(["DELETE /api/v1/locks/deploy%2Fweb"]));
  });

  it("says when no lock is held", async () => {
    serve({ "/api/v1/locks": [] });
    show(<LocksPanel />);
    expect(await screen.findByText(s.settings.locks.none)).toBeTruthy();
  });
});
