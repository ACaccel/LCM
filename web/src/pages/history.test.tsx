import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { daysAgo } from "../lib/automation";
import { s } from "../strings";
import { HistoryPage } from "./history";
import { jsonResponse } from "./resource/test-fixtures";

const timelineEntry = (id: number) => ({ id, resource: "web", time: "2026-11-01T10:00:00Z", kind: "backup", ref: "", summary: "b", summaryMessage: { code: "", params: {}, message: "backup" }, data: { outcome: "succeeded" } });
const auditEntry = (id: number) => ({ id, time: "2026-11-01T10:00:00Z", actor: { kind: "user", id: "1", name: "admin" }, action: "service.restart", target: "web", details: {}, outcome: "ok" });

interface Opts {
  timeline?: number;
  timelineMore?: boolean;
  audit?: number;
}

function setup(initial: string, { timeline = 3, timelineMore = false, audit = 2 }: Opts = {}) {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    urls.push(url);
    if (url.pathname === "/api/v1/timeline") return jsonResponse({ items: Array.from({ length: timeline }, (_, i) => timelineEntry(i + 1)), nextCursor: timelineMore ? "next" : null });
    if (url.pathname === "/api/v1/audit") return jsonResponse({ items: Array.from({ length: audit }, (_, i) => auditEntry(audit - i)), nextBefore: null });
    if (url.pathname === "/api/v1/resources") return jsonResponse({ items: [], nextCursor: null });
    return jsonResponse({ items: [], nextCursor: null });
  });
  const router = createMemoryRouter([{ path: "/history/:tab?", element: <HistoryPage /> }], { initialEntries: [initial] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { urls, router };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("history page", () => {
  it("names the two tabs and sums the period up in one sentence under the title", async () => {
    setup("/history/activity");
    expect(await screen.findByText(s.history.summary(s.history.periods["today"]!, "3", "2"))).toBeTruthy();
    const tabs = within(screen.getByRole("navigation", { name: s.nav.history })).getAllByRole("link").map((a) => a.textContent);
    expect(tabs).toEqual([s.history.tabs.activity, s.history.tabs.audit]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(s.nav.history);
  });

  it("marks a count that reached the page limit with a plus", async () => {
    setup("/history/audit?range=7d", { timelineMore: true });
    expect(await screen.findByText(s.history.summary(s.history.periods["7d"]!, "3+", "2"))).toBeTruthy();
  });

  it("counts the audit entries without the routine system work", async () => {
    const { urls } = setup("/history/activity");
    await screen.findByText(s.history.summary(s.history.periods["today"]!, "3", "2"));
    const count = urls.find((u) => u.pathname === "/api/v1/audit" && u.searchParams.get("limit") === "1000")!;
    expect(count.searchParams.getAll("excludeAction")).toContain("security.prune");
  });

  it("redirects an unknown tab to the activity tab", async () => {
    const { router } = setup("/history/nothing");
    await waitFor(() => expect(router.state.location.pathname).toBe("/history/activity"));
  });

  it("shows the audit log on its tab", async () => {
    setup("/history/audit");
    expect(await screen.findByRole("table", { name: s.audit.title })).toBeTruthy();
  });
});

describe("history time range", () => {
  it("shows today by default and sends its start to the server", async () => {
    const { urls } = setup("/history/audit");
    await screen.findByRole("table", { name: s.audit.title });
    expect(screen.getByRole("button", { name: s.history.range.today }).getAttribute("aria-pressed")).toBe("true");
    const tab = urls.find((u) => u.pathname === "/api/v1/audit" && u.searchParams.get("limit") === "100")!;
    expect(Date.parse(tab.searchParams.get("from")!)).toBe(daysAgo(0).getTime());
    expect(tab.searchParams.has("to")).toBe(false);
  });

  it("switches to 7 and 30 days and keeps the range when changing tabs", async () => {
    const { urls, router } = setup("/history/audit");
    await screen.findByRole("table", { name: s.audit.title });
    await userEvent.click(screen.getByRole("button", { name: s.history.range["7d"]! }));
    await waitFor(() => expect(urls.some((u) => u.pathname === "/api/v1/audit" && u.searchParams.get("limit") === "100" && Date.parse(u.searchParams.get("from")!) === daysAgo(6).getTime())).toBe(true));
    expect(router.state.location.search).toBe("?range=7d");
    await userEvent.click(screen.getByRole("button", { name: s.history.range["30d"]! }));
    await waitFor(() => expect(urls.some((u) => Date.parse(u.searchParams.get("from") ?? "") === daysAgo(29).getTime())).toBe(true));
    expect(screen.getByRole("link", { name: s.history.tabs.activity }).getAttribute("href")).toBe("/history/activity?range=30d");
  });

  it("reveals from and to for a custom range and refuses a reversed one", async () => {
    const { urls, router } = setup("/history/audit");
    await screen.findByRole("table", { name: s.audit.title });
    expect(screen.queryByLabelText(s.timeline.from)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: s.history.range.custom! }));
    fireEvent.change(await screen.findByLabelText(s.timeline.from), { target: { value: "2026-11-01T00:00" } });
    fireEvent.change(screen.getByLabelText(s.timeline.to), { target: { value: "2026-11-02T00:00" } });
    await waitFor(() => expect(urls.some((u) => u.pathname === "/api/v1/audit" && u.searchParams.get("to") === new Date("2026-11-02T00:00").toISOString())).toBe(true));
    fireEvent.change(screen.getByLabelText(s.timeline.to), { target: { value: "2026-10-01T00:00" } });
    expect((await screen.findByRole("alert")).textContent).toBe(s.timeline.rangeInvalid);
    expect(new URLSearchParams(router.state.location.search).get("to")).toBe(new Date("2026-11-02T00:00").toISOString());
  });

  it("treats an older address with only from and to as a custom range", async () => {
    const from = new Date("2026-11-01T00:00").toISOString();
    const { urls } = setup(`/history/audit?from=${encodeURIComponent(from)}`);
    await screen.findByRole("table", { name: s.audit.title });
    expect(screen.getByRole("button", { name: s.history.range.custom! }).getAttribute("aria-pressed")).toBe("true");
    expect(urls.some((u) => u.pathname === "/api/v1/audit" && u.searchParams.get("from") === from)).toBe(true);
  });
});
