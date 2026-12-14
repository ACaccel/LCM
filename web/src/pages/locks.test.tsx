import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/toast";
import { s } from "../strings";
import { useLocks } from "./locks";
import { jsonResponse } from "./resource/test-fixtures";

afterEach(() => vi.unstubAllGlobals());

function Harness() {
  const locks = useLocks();
  return (
    <>
      {locks.fold && (
        <details>
          <summary>{locks.fold.summary}</summary>
          {locks.fold.content}
        </details>
      )}
      {locks.none && <p>{s.automation.locks.none}</p>}
      {locks.dialog}
    </>
  );
}

function mount(items: unknown[]) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/api/v1/locks") return jsonResponse({ items, nextCursor: null });
    calls.push(`${req.method} ${url.pathname}`);
    return jsonResponse({});
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return calls;
}

describe("held locks", () => {
  it("is one folded line naming the lock and its holder, and forces a release only after a confirmation", async () => {
    const lock = { name: "deploy/web", owner: "run-1", acquiredAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const calls = mount([lock]);
    const summary = await screen.findByText(new RegExp(s.automation.locks.holder("deploy/web", "run-1").replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")));
    const fold = summary.closest("details")!;
    expect(fold.open).toBe(false);
    await userEvent.click(within(fold).getByRole("button", { name: s.automation.locks.release }));
    expect(calls).toEqual([]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(s.automation.locks.body("deploy/web"))).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: s.automation.locks.confirm }));
    await waitFor(() => expect(calls).toEqual(["DELETE /api/v1/locks/deploy%2Fweb"]));
  });

  it("says in one quiet line when no lock is held", async () => {
    mount([]);
    expect(await screen.findByText(s.automation.locks.none)).toBeTruthy();
  });
});
