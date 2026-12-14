import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Attention, AttentionItem, Overview, TimelineEntry } from "../api/types";
import { s } from "../strings";
import { HomePage, attentionHref } from "./home";
import { jsonResponse } from "./resource/test-fixtures";

type Card = Overview["resources"][number];

const card = (name: string, over: Partial<Card> = {}): Card => ({
  name,
  type: "service",
  state: "running",
  health: "healthy",
  deployedVersion: "a41c9e2f0b7d",
  lastDeployedAt: "2026-11-01T00:00:00Z",
  managedBy: null,
  hasChecks: true,
  uptime: 1,
  buckets: [],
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
  title: { code: "security.aideChanged", params: {}, message: "File integrity changes (AIDE)" },
  detail: { code: "", params: {}, message: "AIDE result=changed" },
  since: "2026-11-01T09:00:00Z",
  count: 3,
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

function setup(data: Overview, attention: Attention, timeline: TimelineEntry[] = []) {
  const requests: { method: string; path: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    requests.push({ method: req.method, path: url.pathname, body: req.method === "PUT" ? await req.json() : undefined });
    if (url.pathname === "/api/v1/overview") return jsonResponse(data);
    if (url.pathname === "/api/v1/attention") return jsonResponse(attention);
    if (url.pathname === "/api/v1/timeline") return jsonResponse({ items: timeline, nextCursor: null });
    if (url.pathname === "/api/v1/security/incidents/i1") return jsonResponse({ incident: { id: "i1", handling: { version: 4 } }, history: [] });
    if (url.pathname === "/api/v1/security/incidents/i1/handling") return jsonResponse({ version: 5, acknowledged: true });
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
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain(s.overview.status.needs(2));
    expect(status.textContent).toContain(s.overview.status.resources(3, 1));
    expect(status.textContent).toContain(s.overview.status.deploys(2));

    const list = await screen.findByRole("list", { name: s.overview.attention.title });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("檔案完整性有變更（AIDE）");
    expect(rows[0]?.textContent).toContain(s.overview.attention.times(3));
    expect(within(rows[0] as HTMLElement).getByRole("link", { name: s.overview.attention.view }).getAttribute("href")).toBe(
      "/security/incidents?incident=i1",
    );
    expect(rows[1]?.textContent).toContain("deploy-web 最近一次執行失敗");
  });

  it("says all clear when nothing needs attention and every resource is healthy", async () => {
    setup(overview({ attention: [], resources: [card("api")] }), { generatedAt: "2026-11-01T12:00:00Z", items: [], truncated: false });
    expect((await screen.findByRole("status")).textContent).toContain(s.overview.status.allClear);
    expect(await screen.findByText(s.overview.attention.empty)).toBeTruthy();
  });

  it("shows unhealthy resources with their reasons and the rest as chips", async () => {
    setup(overview({ resources: [card("api"), card("db", { health: "unknown" }), card("web", { health: "down" })] }), {
      generatedAt: "2026-11-01T12:00:00Z",
      items: [],
      truncated: false,
    });
    const unhealthy = await screen.findByLabelText(s.overview.resources.unhealthyFirst);
    expect(within(unhealthy).getByText("檢查 http 失敗")).toBeTruthy();
    // A dot alone does not say what a warning color means, so only healthy chips go without a word.
    const chips = document.querySelectorAll(".resource-chips a");
    expect([...chips].map((a) => a.textContent)).toEqual(["api", `db ${s.health.unknown}`]);
  });

  it("acknowledges a security incident with a reason and the current version", async () => {
    const requests = setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: [item({})], truncated: false });
    await userEvent.click(await screen.findByRole("button", { name: s.overview.attention.acknowledge }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: s.overview.attention.acknowledge });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(s.overview.attention.ackReason), "Expected deploy");
    await vi.waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(confirm);
    await vi.waitFor(() => expect(requests.some((r) => r.method === "PUT")).toBe(true));
    const put = requests.find((r) => r.method === "PUT");
    expect(put?.body).toEqual({ action: "acknowledge", reason: "Expected deploy" });
  });

  it("dismisses a failed run in this browser and keeps it hidden", async () => {
    setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: [runItem], truncated: false });
    await userEvent.click(await screen.findByRole("button", { name: s.overview.attention.dismiss }));
    expect(await screen.findByText(s.overview.attention.empty)).toBeTruthy();
    expect(window.localStorage.getItem("lcm.dismissed")).toContain("run:r1");
  });

  it("shows the first five items and the rest on request", async () => {
    const many = Array.from({ length: 7 }, (_, i) => item({ id: `security:i${i}`, ref: `i${i}` }));
    setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: many, truncated: false });
    const list = await screen.findByRole("list", { name: s.overview.attention.title });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    await userEvent.click(screen.getByRole("button", { name: s.overview.attention.more(2) }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(7);
  });

  it("folds today's deployments of a resource into one line", async () => {
    setup(overview(), { generatedAt: "2026-11-01T12:00:00Z", items: [], truncated: false }, [
      deployEntry("2026-11-01T11:00:00Z", "cb3347be512f6eca"),
      deployEntry("2026-11-01T10:00:00Z", "a26eb5dfb3ff2404"),
    ]);
    expect(await screen.findByText(s.timeline.fold.deployedMany("web", 2, 0))).toBeTruthy();
  });

  it("offers to create the first resource when there are none", async () => {
    setup(overview({ types: [], resources: [], attention: [] }), { generatedAt: "2026-11-01T12:00:00Z", items: [], truncated: false });
    expect(await screen.findByText(s.overview.createFirst)).toBeTruthy();
  });
});

describe("attention links", () => {
  it("leads each kind to the page that handles it", () => {
    expect(attentionHref(runItem)).toBe("/automation/runs/r1");
    expect(attentionHref(item({ kind: "alert", subject: "api" }))).toBe("/resources/api");
    expect(attentionHref(item({ kind: "alert", subject: "" }))).toBe("/history/alerts");
    expect(attentionHref(item({ kind: "conflict" }))).toBe("/settings/ownership");
    expect(attentionHref(item({ kind: "sync" }))).toBe("/settings/sources");
  });
});
