import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "../api/types";
import { daysAgo } from "../lib/automation";
import { s } from "../strings";
import { HistoryPage } from "./history";
import { jsonResponse } from "./resource/test-fixtures";

const entry = (id: number, over: Partial<AuditEntry> = {}): AuditEntry => ({
  id,
  time: "2026-11-01T10:00:00Z",
  actor: { kind: "user", id: "1", name: "admin" },
  action: "service.restart",
  target: "web",
  details: { actionId: "act-1" },
  outcome: "ok",
  ...over,
});

function setup(initial = "/history/audit") {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname !== "/api/v1/audit") return jsonResponse({ error: { code: "not_found", message: url.pathname, details: {} } }, 404);
    urls.push(url);
    if (url.searchParams.get("before") === "9") return jsonResponse({ items: [entry(8, { action: "token.create", target: "token:3", details: {}, outcome: "denied" })], nextBefore: null });
    return jsonResponse({ items: [entry(10), entry(9, { actor: { kind: "token", id: "2", name: "ci" }, action: "service.deploy", outcome: "error" })], nextBefore: 9 });
  });
  const router = createMemoryRouter([{ path: "/history/:tab?", element: <HistoryPage /> }], { initialEntries: [initial] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { urls, router };
}
const openFilter = () => userEvent.click(screen.getByText(`${s.common.filter} ▾`));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("audit tab", () => {
  it("lists entries newest first with actor, action, target and outcome, details folded", async () => {
    const { urls } = setup();
    const [link] = await screen.findAllByRole("link", { name: "web" });
    expect(link?.getAttribute("href")).toBe("/resources/web");
    expect(screen.getByText("ci")).toBeTruthy();
    expect(screen.getByText(new RegExp(s.audit.outcomes["error"]!))).toBeTruthy();
    expect(urls[0]?.searchParams.get("limit")).toBe("100");

    const row = link!.closest("li")!;
    await userEvent.click(within(row).getByText(s.audit.showDetails));
    expect(within(row).getByText(/"actionId": "act-1"/)).toBeTruthy();
  });

  it("leaves routine collection out by default and shows it on request", async () => {
    const { urls, router } = setup();
    await screen.findAllByRole("link", { name: "web" });
    expect(urls[0]?.searchParams.get("routine")).toBe("false");
    await openFilter();
    expect((screen.getByRole("checkbox", { name: s.audit.showRoutine }) as HTMLInputElement).checked).toBe(false);
    await userEvent.click(screen.getByRole("checkbox", { name: s.audit.showRoutine }));
    await userEvent.click(screen.getByRole("button", { name: s.common.confirm }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.has("routine")).toBe(false));
    expect(new URLSearchParams(router.state.location.search).get("routine")).toBe("1");
  });

  it("starts with the routine entries shown when the address says so", async () => {
    const { urls } = setup("/history/audit?routine=1");
    await screen.findAllByRole("link", { name: "web" });
    expect(urls[0]?.searchParams.has("routine")).toBe(false);
    await openFilter();
    expect((screen.getByRole("checkbox", { name: s.audit.showRoutine }) as HTMLInputElement).checked).toBe(true);
  });

  it("keeps the actor, action and target inputs in the filter, off the page", async () => {
    setup();
    await screen.findAllByRole("link", { name: "web" });
    const popover = document.querySelector(".chip-popover")!;
    for (const label of [s.audit.actor, s.audit.action, s.audit.target]) expect(within(popover as HTMLElement).getByLabelText(label)).toBeTruthy();
    expect(document.querySelector(".page > .filters")).toBeNull();
  });

  it("sends every filter to the server and keeps them in the next page request", async () => {
    const { urls } = setup();
    await screen.findAllByRole("link", { name: "web" });
    await openFilter();
    await userEvent.type(screen.getByLabelText(s.audit.actor), "admin");
    await userEvent.type(screen.getByLabelText(s.audit.action), "service");
    await userEvent.type(screen.getByLabelText(s.audit.target), "web");
    await userEvent.click(screen.getByRole("button", { name: s.common.confirm }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get("actor")).toBe("admin"));
    expect(Object.fromEntries(urls.at(-1)!.searchParams)).toMatchObject({ actor: "admin", action: "service", target: "web", routine: "false" });

    await userEvent.click(await screen.findByRole("button", { name: s.common.more }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get("before")).toBe("9"));
    expect(Object.fromEntries(urls.at(-1)!.searchParams)).toMatchObject({ before: "9", actor: "admin", action: "service", target: "web" });
    expect(await screen.findByText("token.create")).toBeTruthy();
    // The last page has no cursor, and a target such as token:3 is not a resource.
    expect(screen.queryByRole("button", { name: s.common.more })).toBeNull();
    expect(screen.queryByRole("link", { name: "token:3" })).toBeNull();
  });

  it("starts from the filters in the address and clears them", async () => {
    const { urls } = setup("/history/audit?actor=ci&action=service.deploy");
    await screen.findAllByRole("link", { name: "web" });
    expect(Object.fromEntries(urls[0]!.searchParams)).toMatchObject({ actor: "ci", action: "service.deploy" });
    await openFilter();
    expect((screen.getByLabelText(s.audit.actor) as HTMLInputElement).value).toBe("ci");
    await userEvent.click(screen.getByRole("button", { name: s.audit.clear }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.has("actor")).toBe(false));
    expect((screen.getByLabelText(s.audit.actor) as HTMLInputElement).value).toBe("");
  });
});

describe("history time range", () => {
  it("shows today by default and sends its start to the server", async () => {
    const { urls } = setup();
    await screen.findAllByRole("link", { name: "web" });
    expect(screen.getByRole("button", { name: s.history.range.today }).getAttribute("aria-pressed")).toBe("true");
    expect(Date.parse(urls[0]!.searchParams.get("from")!)).toBe(daysAgo(0).getTime());
    expect(urls[0]!.searchParams.has("to")).toBe(false);
  });

  it("switches to 7 and 30 days and keeps the range when changing tabs", async () => {
    const { urls, router } = setup();
    await screen.findAllByRole("link", { name: "web" });
    await userEvent.click(screen.getByRole("button", { name: s.history.range["7d"]! }));
    await waitFor(() => expect(Date.parse(urls.at(-1)!.searchParams.get("from")!)).toBe(daysAgo(6).getTime()));
    expect(router.state.location.search).toBe("?range=7d");
    await userEvent.click(screen.getByRole("button", { name: s.history.range["30d"]! }));
    await waitFor(() => expect(Date.parse(urls.at(-1)!.searchParams.get("from")!)).toBe(daysAgo(29).getTime()));
    expect(screen.getByRole("link", { name: s.timeline.title }).getAttribute("href")).toBe("/history/timeline?range=30d");
  });

  it("reveals from and to for a custom range and refuses a reversed one", async () => {
    const { urls, router } = setup();
    await screen.findAllByRole("link", { name: "web" });
    expect(screen.queryByLabelText(s.timeline.from)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: s.history.range.custom! }));
    fireEvent.change(await screen.findByLabelText(s.timeline.from), { target: { value: "2026-11-01T00:00" } });
    fireEvent.change(screen.getByLabelText(s.timeline.to), { target: { value: "2026-11-02T00:00" } });
    await waitFor(() => expect(urls.at(-1)?.searchParams.get("to")).toBe(new Date("2026-11-02T00:00").toISOString()));
    expect(urls.at(-1)?.searchParams.get("from")).toBe(new Date("2026-11-01T00:00").toISOString());
    const count = urls.length;
    fireEvent.change(screen.getByLabelText(s.timeline.to), { target: { value: "2026-10-01T00:00" } });
    expect((await screen.findByRole("alert")).textContent).toBe(s.timeline.rangeInvalid);
    expect(urls).toHaveLength(count);
    expect(new URLSearchParams(router.state.location.search).get("to")).toBe(new Date("2026-11-02T00:00").toISOString());
  });

  it("treats an older address with only from and to as a custom range", async () => {
    const from = new Date("2026-11-01T00:00").toISOString();
    const { urls } = setup(`/history/audit?from=${encodeURIComponent(from)}`);
    await screen.findAllByRole("link", { name: "web" });
    expect(screen.getByRole("button", { name: s.history.range.custom! }).getAttribute("aria-pressed")).toBe("true");
    expect(urls[0]?.searchParams.get("from")).toBe(from);
  });
});
