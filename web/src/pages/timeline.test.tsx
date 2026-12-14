import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "../api/types";
import { s } from "../strings";
import { HistoryPage } from "./history";
import { jsonResponse } from "./resource/test-fixtures";

let n = 0;
function entry(resource: string, time: string, kind: string, data: Record<string, unknown>, ref = ""): TimelineEntry {
  n += 1;
  return { id: n, resource, time, kind, ref, summary: kind, summaryMessage: { code: "", params: {}, message: kind }, data };
}
const local = (day: number, time: string) => new Date(`2026-11-${String(day).padStart(2, "0")}T${time}`).toISOString();

const deploy = (time: string, version: string, ref = "") => entry("pleiades", time, "deployment", { action: "deploy", outcome: "succeeded", version, durationMs: 78000 }, ref);
const entries = [
  deploy(local(5, "13:56:00"), "cb3347be512f", "run-77"),
  entry("pleiades", local(5, "13:55:30"), "lifecycle.changed", { action: "deploy", previous: "updating", state: "running" }),
  entry("pleiades", local(5, "13:55:00"), "lifecycle.changed", { action: "deploy", previous: "running", state: "updating" }),
  deploy(local(4, "23:42:00"), "a26eb5dfb3ff"),
  deploy(local(4, "20:00:00"), "b26eb5dfb3ff"),
  deploy(local(4, "12:00:00"), "c26eb5dfb3ff"),
  entry("site", local(4, "14:13:00"), "health.changed", { previous: "down", health: "healthy" }),
  entry("site", local(4, "14:12:00"), "health.changed", { previous: "healthy", health: "down" }),
  entry("pleiades", local(4, "03:30:00"), "backup", { action: "backup", outcome: "succeeded" }),
  entry("card", local(4, "03:31:00"), "backup", { action: "backup", outcome: "succeeded" }),
  entry("pleiades", local(3, "03:30:00"), "backup", { action: "backup", outcome: "succeeded" }),
];

function setup(initial: string) {
  const reads: URLSearchParams[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/v1/resources") return jsonResponse({ items: [{ name: "pleiades", type: "service" }, { name: "site", type: "service" }], nextCursor: null });
    reads.push(url.searchParams);
    return jsonResponse({ items: [...entries].sort((a, b) => Date.parse(b.time) - Date.parse(a.time)), nextCursor: null });
  });
  const router = createMemoryRouter([{ path: "/history/:tab?", element: <HistoryPage /> }], { initialEntries: [initial] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { reads, router };
}

afterEach(() => vi.unstubAllGlobals());

describe("history tabs", () => {
  it("names each tab for what it holds and says it in one line", async () => {
    setup("/history/timeline");
    await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0));
    const tabs = within(screen.getByRole("navigation", { name: s.nav.history })).getAllByRole("link").map((a) => a.textContent);
    expect(tabs).toEqual([s.timeline.title, s.audit.title, s.alerts.title]);
    expect(s.timeline.title).not.toBe(s.audit.title);
    expect(screen.getByText(s.timeline.about)).toBeTruthy();
  });
});

describe("activity tab", () => {
  it("folds a deploy into one row that opens to its steps and the run behind it", async () => {
    setup("/history/timeline?range=30d");
    const title = s.timeline.fold.deployedOne("pleiades", "cb3347b", `${s.deployments.outcomes.succeeded} · 1m18s`);
    const row = (await screen.findByText(title)).closest("li")!;
    expect(row.querySelector("details")).toBeTruthy();
    expect(within(row).getByRole("link", { name: s.timeline.viewRun }).getAttribute("href")).toBe("/automation/runs/run-77");
    // The lifecycle steps are inside the row, not rows of their own.
    expect(row.querySelectorAll(".ev")).toHaveLength(3);
  });

  it("folds several deploys, a health episode and a day's backups into one row each", async () => {
    setup("/history/timeline?range=30d");
    expect(await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0))).toBeTruthy();
    expect(screen.getByText(s.timeline.fold.recovered("site", s.health.down, "1m"))).toBeTruthy();
    expect(screen.getByText(s.timeline.fold.backups(["card", "pleiades"].join(s.punct.list)))).toBeTruthy();
    // The backup of another day is a row of its own.
    expect(screen.getAllByText(s.timeline.fold.backups("pleiades"))).toHaveLength(1);
  });

  it("groups the rows under a heading per day", async () => {
    setup("/history/timeline?range=30d");
    await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0));
    const days = screen.getAllByRole("heading", { level: 3 });
    expect(days).toHaveLength(3);
    for (const day of days) expect(day.textContent).toMatch(/\d{2}\/\d{2}/);
    const first = screen.getByRole("region", { name: days[0]!.textContent! });
    expect(within(first).getAllByRole("listitem").length).toBeGreaterThan(0);
  });

  it("has five category chips and asks the server for the kinds of the chosen one", async () => {
    const { reads, router } = setup("/history/timeline?range=30d");
    await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0));
    const group = screen.getByRole("group", { name: s.timeline.kinds });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual([s.timeline.chips.all, s.timeline.chips.deploys, s.timeline.chips.backups, s.timeline.chips.health, s.timeline.chips.config]);
    await userEvent.click(within(group).getByRole("button", { name: s.timeline.chips.backups! }));
    await waitFor(() => expect(reads.at(-1)?.getAll("kinds")).toEqual(["backup"]));
    expect(new URLSearchParams(router.state.location.search).get("type")).toBe("backups");
    await userEvent.click(within(group).getByRole("button", { name: s.timeline.chips.all! }));
    await waitFor(() => expect(reads.at(-1)?.has("kinds")).toBe(false));
  });

  it("filters by resource", async () => {
    const { reads, router } = setup("/history/timeline?range=30d");
    await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0));
    await userEvent.selectOptions(screen.getByLabelText(s.timeline.resource), "site");
    expect(new URLSearchParams(router.state.location.search).get("resource")).toBe("site");
    await waitFor(() => expect(reads.some((r) => r.has("kinds") === false && r.get("limit") !== null)).toBe(true));
  });

  it("still understands the kind filter of older links", async () => {
    const { reads } = setup("/history/timeline?kind=alert&kind=backup");
    await waitFor(() => expect(reads[0]?.getAll("kinds")).toEqual(["alert", "backup"]));
    for (const c of Object.values(["all", "deploys", "backups", "health", "config"])) {
      expect(screen.getByRole("button", { name: s.timeline.chips[c]! }).getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("sends only today's start to the server by default", async () => {
    const { reads } = setup("/history/timeline");
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    expect(reads[0]?.has("from")).toBe(true);
    expect(reads[0]?.has("to")).toBe(false);
  });
});
