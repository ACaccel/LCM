import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Attention, AttentionItem, Overview, TimelineEntry } from "../api/types";
import { s, sec, secLabels } from "../strings";
import { HomePage, attentionHref } from "./home";
import { jsonResponse } from "./resource/test-fixtures";

type Card = Overview["resources"][number];

const card = (name: string, over: Partial<Card> = {}): Card => ({
  firingAlerts: 0,
  name,
  type: "service",
  state: "running",
  health: "healthy",
  deployedVersion: "a41c9e2f0b7d",
  lastDeployedAt: "2026-11-01T00:00:00Z",
  hasChecks: true,
  uptime: 1,
  buckets: [],
  lastActivity: null,
  ...over,
});

function overview(over: Partial<Overview> = {}): Overview {
  return {
    generatedAt: "2026-11-01T12:00:00Z",
    types: [{ type: "service", total: 3, retired: 0, health: { healthy: 2, degraded: 0, down: 1, unknown: 0 } }],
    attention: [
      {
        name: "web",
        type: "service",
        state: "running",
        health: "down",
        since: "2026-11-01T10:00:00Z",
        firingAlerts: 0,
        reasons: [{ code: "health.checkDown", params: { check: "http" }, message: "check http is down" }],
      },
    ],
    resources: [card("api"), card("db"), card("web", { health: "down" })],
    activeRuns: 0,
    deploys: { since: "2026-11-01T00:00:00Z", count: 2 },
    firingAlerts: 0,
    ...over,
  };
}

const item = (over: Partial<AttentionItem>): AttentionItem => ({
  id: "security:i1",
  kind: "security",
  ref: "i1",
  subject: "",
  severity: "warning",
  title: { code: "security.aideChanged", params: {}, message: "File integrity changes" },
  detail: { code: "", params: {}, message: "AIDE result=changed" },
  since: "2026-11-01T09:00:00Z",
  count: 3,
  source: "aide",
  ...over,
});

const runItem = item({
  id: "run:r1",
  kind: "run",
  ref: "r1",
  subject: "deploy-web",
  title: { code: "attention.runFailed", params: { policy: "deploy-web" }, message: "The latest run of deploy-web failed" },
  detail: { code: "", params: {}, message: "" },
  count: 1,
});

const deployEntry = (time: string, version: string): TimelineEntry => ({
  id: 1,
  resource: "web",
  time,
  kind: "deployment",
  ref: `d-${time}`,
  summary: "deploy succeeded",
  summaryMessage: { code: "timeline.action", params: { action: "deploy", outcome: "succeeded", version }, message: "deploy succeeded" },
  data: { action: "deploy", outcome: "succeeded", version },
});

function setup(data: Overview, attention: Attention, timeline: TimelineEntry[] = [], host: { components?: unknown[]; machines?: unknown[] } = {}, routes: Record<string, unknown> = {}) {
  const requests: { method: string; path: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    requests.push({ method: req.method, path: url.pathname, body: undefined });
    if (routes[url.pathname]) return jsonResponse(routes[url.pathname]);
    if (url.pathname === "/api/v1/overview") return jsonResponse(data);
    if (url.pathname === "/api/v1/attention") return jsonResponse(attention);
    if (url.pathname === "/api/v1/timeline") return jsonResponse({ items: timeline, nextCursor: null });
    if (url.pathname === "/api/v1/policies") return jsonResponse({ items: [], nextCursor: null });
    if (url.pathname === "/api/v1/host/components" && host.components) return jsonResponse({ items: host.components, nextCursor: null });
    if (url.pathname === "/api/v1/resources" && host.machines) return jsonResponse({ items: host.machines, nextCursor: null });
    return jsonResponse({ error: { code: "not_found", message: `unexpected ${url.pathname}`, details: {} } }, 404);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem("lcm.dismissed");
});

describe("home page", () => {
  it("says in one line how things stand and lists what needs attention", async () => {
    setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: [item({}), runItem], truncated: false });
    // The failed resource, the security incident and the failed run.
    const status = await screen.findByText(s.overview.head.open(3));
    expect(status.closest("[role=status]")?.textContent).toContain(s.overview.head.resources(3, 2));

    const list = await screen.findByRole("list", { name: s.overview.attention.title });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    // Red before amber: the unavailable resource leads, then the older incident.
    expect(rows[0]?.textContent).toContain(s.overview.attention.resource.down("web"));
    expect(rows[0]?.textContent).toContain("檢查 http 失敗");
    expect(within(rows[0] as HTMLElement).getByRole("link", { name: s.overview.attention.view }).getAttribute("href")).toBe("/resources/web");
    expect(rows[1]?.textContent).toContain("檔案完整性有變更");
    // A security row names the monitoring layer that reported it.
    expect(within(rows[1] as HTMLElement).getByText(secLabels.source.aide)).toBeTruthy();
    // An incident reads as pending with its severity as colour, not with the resource status words.
    expect(within(rows[1] as HTMLElement).getByText(sec.incidents.status.pending, { selector: ".status" }).className).toContain("warn");
    expect(within(rows[0] as HTMLElement).getByText(s.ui.status.bad, { selector: ".status" })).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByRole("link", { name: s.overview.attention.handle }).getAttribute("href")).toBe(
      "/security/incidents?incident=i1",
    );
    expect(rows[2]?.textContent).toContain("deploy-web 最近一次執行失敗");
    expect(within(rows[2] as HTMLElement).getByRole("link", { name: s.overview.attention.viewRun }).getAttribute("href")).toBe(
      "/automation/runs?run=r1",
    );
  });

  it("splits the open runs the way the runs page does: executing is running, queued or suspended is waiting", async () => {
    const run = (id: string, status: string) => ({ id, policy: "deploy-web", status, createdAt: "2026-11-01T11:00:00Z" });
    setup(overview({ attention: [], resources: [card("api")], activeRuns: 3 }), { generatedAt: "2026-11-01T12:00:00Z", items: [], truncated: false }, [], {}, {
      "/api/v1/policies": { items: [{ name: "deploy-web", lastRun: null, triggers: [] }], nextCursor: null },
      "/api/v1/runs": { items: [run("r1", "running"), run("r2", "suspended"), run("r3", "queued")], nextCursor: null },
    });
    expect(await screen.findByText(s.overview.cards.automation.detail(1, 1, 2))).toBeTruthy();
    expect(s.overview.cards.automation.detail(1, 1, 2)).toContain("進行中");
    expect(s.overview.cards.automation.detail(1, 1, 2)).toContain("等待中");
  });

  it("lists host components that are behind this build as a row that leads to the local machine's config tab, and counts it among the resources", async () => {
    const machine = { id: "m1", name: "workstation", type: "machine", adapter: "local", phase: "managed", labels: {}, state: "online", health: "healthy", version: 1, relations: [] };
    setup(overview({ attention: [], resources: [card("api")] }), { generatedAt: "2026-11-01T12:00:00Z", items: [], truncated: false }, [], { components: [{ name: "deploy", state: "outdated", files: [] }], machines: [machine] });
    const list = await screen.findByRole("list", { name: s.overview.attention.title });
    const row = within(list).getByText(s.overview.attention.hostComponents).closest("li") as HTMLElement;
    expect(row.textContent).toContain(s.settings.host.names["deploy"]!);
    expect(within(row).getByRole("link", { name: s.overview.attention.view }).getAttribute("href")).toBe("/resources/workstation/config");
    const resources = [...document.querySelectorAll<HTMLAnchorElement>("a.ui-stat")].find((a) => a.getAttribute("href") === "/resources");
    await vi.waitFor(() => expect(resources?.querySelector(".v")?.textContent).toContain("1"));
  });

  it("shows the open count of each area as the navigation does", async () => {
    setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: [item({}), item({ id: "security:i2", ref: "i2" })], truncated: false });
    await screen.findByRole("list", { name: s.overview.attention.title });
    const cards = [...document.querySelectorAll<HTMLAnchorElement>("a.ui-stat")];
    const security = cards.find((a) => a.getAttribute("href") === "/security");
    await vi.waitFor(() => expect(security?.querySelector(".v")?.textContent).toContain("2"));
    const resources = cards.find((a) => a.getAttribute("href") === "/resources");
    expect(resources?.querySelector(".v")?.textContent).toContain("1");
  });

  it("says all clear when nothing needs attention and every resource is healthy", async () => {
    setup(overview({ attention: [], resources: [card("api")] }), { generatedAt: "2026-11-01T12:00:00Z", items: [], truncated: false });
    expect(await screen.findByText(s.overview.head.allClear)).toBeTruthy();
    expect(await screen.findByText(s.overview.attention.empty)).toBeTruthy();
  });

  it("merges an external alert about a failing resource into its row", async () => {
    const alert = item({
      id: "alert:a1",
      kind: "alert",
      ref: "a1",
      subject: "web",
      title: { code: "", params: {}, message: "Alert HighLatency" },
      detail: { code: "", params: {}, message: "" },
      count: 1,
    });
    setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: [alert], truncated: false });
    const list = await screen.findByRole("list", { name: s.overview.attention.title });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain(s.overview.attention.resource.alsoAlerts(1));
  });

  it("shows unhealthy resources as tiles and the rest as chips", async () => {
    setup(overview({ resources: [card("api"), card("db", { health: "unknown" }), card("web", { health: "down" })] }), {
      generatedAt: "2026-11-01T12:00:00Z",
      items: [],
      truncated: false,
    });
    const title = await screen.findByText(s.overview.resources.title);
    const panel = title.closest(".ui-card") as HTMLElement;
    const tiles = panel.querySelectorAll(".home-tile");
    expect([...tiles].map((a) => a.querySelector(".name")?.textContent)).toEqual(["web"]);
    const chips = panel.querySelectorAll(".home-chip");
    expect([...chips].map((a) => a.textContent?.trim())).toEqual(expect.arrayContaining(["api"]));
    expect(chips).toHaveLength(2);
  });

  it("dismisses a failed run from the row menu and keeps it hidden", async () => {
    setup(overview({ attention: [], resources: [card("api")] }), { generatedAt: "2026-11-01T12:00:00Z", items: [runItem], truncated: false });
    await userEvent.click(await screen.findByRole("button", { name: s.overview.attention.rowMenu("deploy-web 最近一次執行失敗") }));
    await userEvent.click(await screen.findByRole("menuitem", { name: s.overview.attention.dismiss }));
    expect(await screen.findByText(s.overview.attention.empty)).toBeTruthy();
    expect(window.localStorage.getItem("lcm.dismissed")).toContain("run:r1");
  });

  it("does not offer to hide a security incident", async () => {
    setup(overview({ attention: [], resources: [card("api")] }), { generatedAt: "2026-11-01T12:00:00Z", items: [item({})], truncated: false });
    await screen.findByRole("list", { name: s.overview.attention.title });
    expect(screen.queryByRole("button", { name: s.overview.attention.rowMenu("檔案完整性有變更") })).toBeNull();
  });

  it("shows the first eight items and the rest on request", async () => {
    const many = Array.from({ length: 11 }, (_, i) => item({ id: `security:i${i}`, ref: `i${i}` }));
    setup(overview({ attention: [], resources: [card("api")] }), { generatedAt: "2026-11-01T12:00:00Z", items: many, truncated: false });
    const list = await screen.findByRole("list", { name: s.overview.attention.title });
    expect(within(list).getAllByRole("listitem")).toHaveLength(8);
    await userEvent.click(screen.getByRole("button", { name: s.overview.attention.more(3) }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(11);
  });

  it("folds today's deployments of a resource into one line", async () => {
    setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: [], truncated: false }, [
      deployEntry("2026-11-01T11:00:00Z", "cb3347be512f6eca"),
      deployEntry("2026-11-01T10:00:00Z", "a26eb5dfb3ff2404"),
    ]);
    expect(await screen.findByText(s.timeline.fold.deployedMany("web", 2, 0))).toBeTruthy();
  });

  it("keeps the result and duration of a single deployment unbreakable and leaves a missing time empty", async () => {
    setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: [item({ since: "" })], truncated: false }, [deployEntry("2026-11-01T11:00:00Z", "cb3347be512f6eca")]);
    const list = await screen.findByRole("list", { name: s.overview.attention.title });
    expect(within(list).getAllByRole("listitem").find((li) => li.textContent?.includes("AIDE"))?.querySelector(".when")?.textContent).toBe("");
    const today = (await screen.findByText(s.overview.today.title)).closest(".ui-card") as HTMLElement;
    expect([...today.querySelectorAll(".home-today .nowrap")].length).toBeGreaterThan(0);
  });

  it("offers to create the first resource when there are none", async () => {
    setup(overview({ types: [], resources: [], attention: [] }), { generatedAt: "2026-11-01T12:00:00Z", items: [], truncated: false });
    expect(await screen.findByText(s.overview.createFirst)).toBeTruthy();
  });
});

describe("attention links", () => {
  it("leads each kind to the page that handles it", () => {
    expect(attentionHref(runItem)).toBe("/automation/runs?run=r1");
    expect(attentionHref(item({ kind: "alert", subject: "api" }))).toBe("/resources/api");
    expect(attentionHref(item({ kind: "alert", subject: "" }))).toBe("/history/activity?kind=alert");
  });
});
