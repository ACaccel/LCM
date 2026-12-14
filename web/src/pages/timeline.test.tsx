import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "../api/types";
import type { TimeRange } from "../components/range-switch";
import { s } from "../strings";
import { jsonResponse } from "./resource/test-fixtures";
import { ActivityTab, entryParam } from "./timeline";

let n = 0;
/** A code the console translates gives the entry text of its own, and keeps the server's English as the original. */
function entry(resource: string, time: string, kind: string, data: Record<string, unknown>, ref = "", code = ""): TimelineEntry {
  n += 1;
  return { id: n, resource, time, kind, ref, summary: `${kind} (english)`, summaryMessage: { code, params: code ? { previous: "running", state: "updating" } : {}, message: `${kind} (english)` }, data };
}
const local = (day: number, time: string) => new Date(`2026-11-${String(day).padStart(2, "0")}T${time}`).toISOString();

const deploy = (time: string, version: string, ref = "") => entry("pleiades", time, "deployment", { action: "deploy", outcome: "succeeded", version, durationMs: 78000 }, ref);
const entries = [
  deploy(local(5, "13:56:00"), "cb3347be512f", "run-77"),
  entry("pleiades", local(5, "13:55:30"), "lifecycle.changed", { action: "deploy", previous: "updating", state: "running" }, "", "timeline.lifecycle"),
  entry("pleiades", local(5, "13:55:00"), "lifecycle.changed", { action: "deploy", previous: "running", state: "updating" }, "", "timeline.lifecycle"),
  deploy(local(4, "23:42:00"), "a26eb5dfb3ff"),
  deploy(local(4, "20:00:00"), "b26eb5dfb3ff"),
  deploy(local(4, "12:00:00"), "c26eb5dfb3ff"),
  entry("site", local(4, "14:13:00"), "health.changed", { previous: "down", health: "healthy" }),
  entry("site", local(4, "14:12:00"), "health.changed", { previous: "healthy", health: "down" }),
  entry("pleiades", local(4, "03:30:00"), "backup", { action: "backup", outcome: "succeeded" }),
  entry("card", local(4, "03:31:00"), "backup", { action: "backup", outcome: "succeeded" }),
  entry("pleiades", local(3, "03:30:00"), "backup", { action: "backup", outcome: "succeeded" }),
];
const sorted = [...entries].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

const RANGE: TimeRange = { id: "30d", from: "2026-10-01T00:00:00Z" };

/** Serves the timeline in pages of `pageSize` (all of it by default), the resource list and the alerts. */
function setup(initial: string, pageSize = 1000) {
  const reads: URLSearchParams[] = [];
  const alertReads: URLSearchParams[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/v1/resources") return jsonResponse({ items: [{ name: "pleiades", type: "service" }, { name: "site", type: "service" }], nextCursor: null });
    if (url.pathname === "/api/v1/alerts") {
      alertReads.push(url.searchParams);
      return jsonResponse({ items: [], nextCursor: null });
    }
    reads.push(url.searchParams);
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const next = start + pageSize;
    return jsonResponse({ items: sorted.slice(start, next), nextCursor: next < sorted.length ? String(next) : null });
  });
  const router = createMemoryRouter([{ path: "/history/:tab?", element: <ActivityTab range={RANGE} /> }], { initialEntries: [initial] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { reads, alertReads, router };
}
const search = (r: ReturnType<typeof setup>) => new URLSearchParams(r.router.state.location.search);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("activity tab", () => {
  it("folds several deploys, a health episode and a day's backups into one row each", async () => {
    setup("/history/activity");
    expect(await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0))).toBeTruthy();
    expect(screen.getByText(s.timeline.fold.recovered("site", s.health.down, s.ui.duration.minutes(1)))).toBeTruthy();
    expect(screen.getByText(s.timeline.fold.backups(["card", "pleiades"].join(s.punct.list)))).toBeTruthy();
    // The backup of another day is a row of its own.
    expect(screen.getAllByText(s.timeline.fold.backups("pleiades"))).toHaveLength(1);
  });

  it("groups the rows under a heading per day, each row with its time, kind and result", async () => {
    setup("/history/activity");
    await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0));
    const days = screen.getAllByRole("heading", { level: 3 });
    expect(days).toHaveLength(3);
    for (const day of days) expect(day.textContent).toMatch(/\d{2}\/\d{2}/);
    const region = screen.getByRole("region", { name: days[0]!.textContent! });
    const row = within(region).getAllByRole("listitem")[0]!;
    expect(row.querySelector("time")).toBeTruthy();
    expect(within(row).getByText(s.timeline.kindNames["deployment"]!)).toBeTruthy();
    expect(within(row).getByText(s.ui.status.succeeded)).toBeTruthy();
  });

  it("has the six kind chips of the spec, and asks the server for the kinds of the chosen one", async () => {
    const r = setup("/history/activity");
    await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0));
    const group = screen.getByRole("group", { name: s.timeline.kinds });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(Object.values(["all", "deploys", "backups", "health", "config", "alerts"]).map((c) => s.history.chips[c]!));
    await userEvent.click(within(group).getByRole("button", { name: s.history.chips["backups"]! }));
    await waitFor(() => expect(r.reads.at(-1)?.getAll("kinds")).toEqual(["backup"]));
    expect(search(r).get("type")).toBe("backups");
    await userEvent.click(within(group).getByRole("button", { name: s.history.chips["all"]! }));
    await waitFor(() => expect(r.reads.at(-1)?.has("kinds")).toBe(false));
  });

  it("switches to the external alerts from the last chip and leaves the timeline alone", async () => {
    const r = setup("/history/activity");
    await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0));
    await userEvent.click(screen.getByRole("button", { name: s.history.chips["alerts"]! }));
    expect(await screen.findByText(s.alerts.empty)).toBeTruthy();
    expect(search(r).get("type")).toBe("alerts");
    expect(r.alertReads[0]?.get("state")).toBe("all");
    expect(screen.queryByText(s.timeline.fold.deployedMany("pleiades", 3, 0))).toBeNull();
  });

  it("filters by resource", async () => {
    const r = setup("/history/activity");
    await screen.findByText(s.timeline.fold.deployedMany("pleiades", 3, 0));
    await userEvent.selectOptions(screen.getByLabelText(s.timeline.resource), "site");
    expect(search(r).get("resource")).toBe("site");
    await waitFor(() => expect(r.reads.some((x) => x.has("kinds") === false && x.get("limit") !== null)).toBe(true));
  });

  it("opens the alerts for the address of older links and understands their kind filter", async () => {
    setup("/history/activity?kind=alert");
    expect(await screen.findByText(s.alerts.empty)).toBeTruthy();
    expect(screen.getByRole("button", { name: s.history.chips["alerts"]! }).getAttribute("aria-pressed")).toBe("true");
    cleanup();
    const r = setup("/history/activity?kind=health.changed&kind=backup");
    await waitFor(() => expect(r.reads[0]?.getAll("kinds")).toEqual(["health.changed", "backup"]));
    for (const c of ["all", "deploys", "backups", "health", "config", "alerts"]) {
      expect(screen.getByRole("button", { name: s.history.chips[c]! }).getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("shows the empty state in one sentence", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ items: [], nextCursor: null }));
    const router = createMemoryRouter([{ path: "/history/:tab?", element: <ActivityTab range={RANGE} /> }], { initialEntries: ["/history/activity"] });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(s.timeline.empty)).toBeTruthy();
  });
});

describe("activity drawer", () => {
  it("opens from a row with the entries behind it, the run, and the original text folded", async () => {
    const r = setup("/history/activity");
    const title = s.timeline.fold.deployedOne("pleiades", "cb3347b", `${s.deployments.outcomes.succeeded} · ${s.ui.duration.minutesSeconds(1, 18)}`);
    await userEvent.click(await screen.findByRole("button", { name: title }));
    expect(search(r).get("entry")).toBe(String(entries[0]!.id));
    const drawer = screen.getByRole("complementary", { name: title });
    for (const link of within(drawer).getAllByRole("link", { name: s.timeline.viewRun })) expect(link.getAttribute("href")).toBe("/automation/runs?run=run-77");
    expect(within(drawer).getByRole("link", { name: s.history.activity.openRecords }).getAttribute("href")).toBe("/resources/pleiades/records");
    // The deploy and its two lifecycle steps are inside the drawer, not rows of their own.
    expect(drawer.querySelectorAll(".ev")).toHaveLength(3);
    const original = within(drawer).getByText(s.history.activity.original).closest("details")!;
    expect(original.open).toBe(false);
    expect(within(original).getAllByText(/\(english\)/).length).toBe(2);
    await userEvent.click(within(drawer).getByRole("button", { name: s.ui.drawer.close }));
    expect(search(r).has("entry")).toBe(false);
  });

  it("steps through the rows with the arrow keys", async () => {
    const r = setup("/history/activity");
    const first = s.timeline.fold.deployedOne("pleiades", "cb3347b", `${s.deployments.outcomes.succeeded} · ${s.ui.duration.minutesSeconds(1, 18)}`);
    await userEvent.click(await screen.findByRole("button", { name: first }));
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(search(r).get("entry")).not.toBe(String(entries[0]!.id)));
    expect(screen.queryByRole("complementary", { name: first })).toBeNull();
  });

  it("loads further pages to reach an entry that a link names", async () => {
    const oldest = sorted.at(-1)!;
    const r = setup(`/history/activity?entry=${oldest.id}`, 3);
    const drawer = await screen.findByRole("complementary", {}, { timeout: 3000 });
    expect(drawer.textContent).toContain("pleiades");
    expect(r.reads.length).toBeGreaterThan(1);
  });

  it("says when the entry is not there", async () => {
    setup("/history/activity?entry=99999");
    expect(await screen.findByRole("complementary", { name: s.history.activity.notFoundTitle })).toBeTruthy();
  });

  it("names a live entry without an id by its time and kind", () => {
    const live = { ...entries[0]!, id: 0 };
    expect(entryParam(live)).toBe(`t${Date.parse(live.time)}-deployment-pleiades`);
    expect(entryParam(entries[0]!)).toBe(String(entries[0]!.id));
  });
});
