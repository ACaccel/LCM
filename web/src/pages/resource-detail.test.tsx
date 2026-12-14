import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResourceDetail, ResourceImpact } from "../api/types";
import { ToastProvider } from "../components/toast";
import { s } from "../strings";
import { stubGraphEnvironment } from "../test-graph-env";
import { ResourceDetailPage, tabsOf } from "./resource-detail";
import { freshMachine, jsonResponse, noImpact, resourceFixture, routerFixture } from "./resource/test-fixtures";

interface Write {
  method: string;
  path: string;
  body: unknown;
}

/** Shows where the router currently is, so a test can check a redirect and its query string. */
function Where() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

const where = () => document.querySelector("output")?.textContent;

let policies: unknown[] = [];
let hostComponents: unknown[] = [];
let connections: unknown[] = [];

function setup(detail: ResourceDetail, entry: string, impact: ResourceImpact = noImpact(detail.name), grantItems: unknown[] = []) {
  const writes: Write[] = [];
  const reads: string[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    const path = decodeURIComponent(url.pathname);
    if (req.method !== "GET") {
      const text = await req.text();
      writes.push({ method: req.method, path, body: text ? JSON.parse(text) : undefined });
      return jsonResponse({ ...detail, phase: "retired" });
    }
    reads.push(path);
    if (path.endsWith("/impact")) return jsonResponse({ ...impact, ...(url.searchParams.get("action") ? { action: url.searchParams.get("action") } : { acknowledgementRequired: false }) });
    if (path === "/api/v1/resources") return jsonResponse({ items: [], nextCursor: null });
    if (path === "/api/v1/host/components") return jsonResponse({ items: hostComponents, nextCursor: null });
    if (path === "/api/v1/connections") return jsonResponse({ items: connections, nextCursor: null });
    if (path.endsWith("/series")) {
      const to = Date.now();
      return jsonResponse({ resource: detail.name, check: "http", from: new Date(to - 86_400_000).toISOString(), to: new Date(to).toISOString(), stepMs: 900_000, points: [] });
    }
    if (path.endsWith("/summary")) return jsonResponse({ resource: detail.name, window: "24h", uptime: 1, count: 10, failures: 0, checks: {} });
    if (path.endsWith("/grants")) return jsonResponse({ host: { readable: true }, items: grantItems, commands: [] });
    if (path.endsWith("/agent")) return jsonResponse({ resource: detail.name, state: "pending", server: { version: "1", commit: "" }, versionMatches: null, credential: null, enrollment: null });
    if (path.endsWith("/timeline")) return jsonResponse({ items: [], nextCursor: null });
    if (path.endsWith("/checks")) return jsonResponse({ checks: detail.checks });
    if (path.endsWith("/policies") || path === "/api/v1/policies") return jsonResponse({ items: policies, nextCursor: null });
    if (path.endsWith("/versions") || path.endsWith("/history") || path.endsWith("/events") || path.endsWith("/operations") || path.endsWith("/capabilities") || path.endsWith("/deployments") || path.endsWith("/backups")) {
      return jsonResponse({ items: [], nextCursor: null });
    }
    return jsonResponse(detail);
  });
  // A data router, because the config tab guards unsaved edits with a navigation blocker.
  const router = createMemoryRouter(
    [
      {
        path: "/resources/:name/:tab?",
        element: (
          <>
            <Where />
            <ResourceDetailPage />
          </>
        ),
      },
      { path: "/resources", element: <p>list</p> },
    ],
    { initialEntries: [entry] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { writes, reads };
}

const tabsNav = () => document.querySelector("nav.tabs") as HTMLElement;
const tabNames = () => within(tabsNav()).getAllByRole("link").map((a) => a.childNodes[0]?.textContent);
const current = () => within(tabsNav()).getByRole("link", { current: "page" }).childNodes[0]?.textContent;
const ready = () => screen.findByText((_, el) => el?.classList.contains("tabs") ?? false);

/** Opens the "More" menu of the page head and returns it. */
async function openMore() {
  const group = await screen.findByRole("group", { name: "可執行的動作" });
  await userEvent.click(within(group).getByRole("button", { name: /^更多/ }));
  return within(screen.getByRole("menu"));
}

const withDeploy = (over: Partial<ResourceDetail> = {}) => {
  const base = resourceFixture(over);
  return { ...base, actions: [{ ...base.actions[2]!, name: "deploy" }, ...base.actions] };
};

beforeEach(() => {
  policies = [];
  hostComponents = [];
  connections = [];
});
afterEach(() => vi.unstubAllGlobals());

describe("tabs", () => {
  it("has overview, security, records and config for services and machines, and no security tab for routers", async () => {
    expect(tabsOf("service")).toEqual(["overview", "security", "records", "config"]);
    expect(tabsOf("machine")).toEqual(["overview", "security", "records", "config"]);
    expect(tabsOf("router")).toEqual(["overview", "records", "config"]);
    const names = ["概況", "資安", "紀錄", "設定"];
    setup(resourceFixture(), "/resources/web");
    await ready();
    expect(tabNames()).toEqual(names);
    cleanup();
    setup(freshMachine(), "/resources/workstation");
    await ready();
    expect(tabNames()).toEqual(names);
    cleanup();
    setup(routerFixture, "/resources/gateway");
    await ready();
    expect(tabNames()).toEqual(["概況", "紀錄", "設定"]);
  });

  it("shows the overview for a tab the type does not have", async () => {
    setup(routerFixture, "/resources/gateway/security");
    await ready();
    expect(screen.getByRole("link", { name: "概況" }).getAttribute("aria-current")).toBe("page");
  });

  it("reads the kind chip of a machine's records from the URL and asks for its observation events", async () => {
    const { reads } = setup(freshMachine(), "/resources/workstation/records?kind=health");
    const chip = await screen.findByRole("button", { name: "健康" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(where()).toBe("/resources/workstation/records?kind=health");
    expect(current()).toBe("紀錄");
    await waitFor(() => expect(reads).toContain("/api/v1/resources/workstation/events"));
  });

  it("offers deployment and backup chips on the records of a service but not of a machine or router", async () => {
    setup(resourceFixture(), "/resources/web/records");
    expect(await screen.findByRole("button", { name: "部署" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "備份" })).toBeTruthy();
    cleanup();
    setup(freshMachine(), "/resources/workstation/records");
    expect(await screen.findByRole("button", { name: "健康" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "部署" })).toBeNull();
  });

  it("falls back to the overview for a tab the type does not have", async () => {
    setup(resourceFixture(), "/resources/web/monitoring");
    await ready();
    expect(current()).toBe("概況");
  });

  it("shows an archive read only, without actions", async () => {
    setup(resourceFixture({ phase: "unmanaged", id: "old-1", actions: [] }), "/resources/@old-1");
    expect(await screen.findByText("這是已解除納管的封存紀錄，只能檢視。")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "可執行的動作" })).toBeNull();
  });
});

const summaryText = () => document.querySelector(".ui-sum")?.textContent ?? "";

describe("overview", () => {
  it("says the state in one pill and one summary sentence instead of a row of badges", async () => {
    setup(freshMachine(), "/resources/workstation");
    await screen.findByText("CPU 與記憶體");
    const head = document.querySelector(".ui-ph h1")!;
    expect(head.textContent).toContain("正常");
    expect(summaryText()).toMatch(/最近觀測/);
    expect(screen.queryByText("納管中")).toBeNull();
    expect(screen.queryByText("版本 3")).toBeNull();
  });

  it("shows the router's status and charts and no service panels", async () => {
    const { reads } = setup(routerFixture, "/resources/gateway");
    expect(await screen.findByText("RA70")).toBeTruthy();
    expect(screen.getAllByText("13").length).toBeGreaterThan(0);
    await waitFor(() => expect(reads).toContain("/api/v1/resources/gateway/history"));
    expect(screen.queryByRole("heading", { name: /^實例/ })).toBeNull();
  });

  it("lists the machine's unavailable sources with their reason and folds the available ones into a count", async () => {
    setup(freshMachine(), "/resources/workstation");
    const heading = await screen.findByRole("heading", { name: /觀測來源/ });
    const card = heading.closest("section")!;
    expect(within(card).getByText(/4 \/ 7 可用/)).toBeTruthy();
    // PSI is an optional source that did not answer; it is named, not hidden in a table.
    expect(within(card).getByText("PSI cpu")).toBeTruthy();
    expect(within(card).queryAllByRole("row")).toHaveLength(0);
    const available = within(card).getByText("4 個可用的來源").closest("details")!;
    expect(available.open).toBe(false);
  });

  it("summarises a service in the header and at a glance and keeps the technical details closed", async () => {
    const detail = resourceFixture({
      checks: [
        { name: "http", type: "http", critical: true, intervalMs: 30_000, status: "up", stale: false, since: null, message: "status 200", messageDetail: { code: "", params: {}, message: "status 200" }, lastResult: "2026-11-01T00:00:00Z", lastLatencyMs: 12, consecutiveFailures: 0 },
        { name: "tcp", type: "tcp", critical: false, intervalMs: 30_000, status: "up", stale: false, since: null, message: "", messageDetail: { code: "", params: {}, message: "" }, lastResult: "2026-11-01T00:00:00Z", lastLatencyMs: 12, consecutiveFailures: 0 },
      ],
      document: {
        apiVersion: "lcm/v2",
        kind: "Resource",
        metadata: { name: "web" },
        spec: { type: "service", adapter: "systemd", config: { unit: "web.service" }, checks: [{ name: "http", type: "http", props: { url: "http://127.0.0.1:8080/health" } }] },
      },
      service: {
        deployedVersion: "abcdef0123456789",
        lastDeployment: { id: 1, resource: "web", action: "deploy", version: "abcdef0123456789", previousVersion: "", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), outcome: "succeeded", actor: { kind: "user", id: "u", name: "pleiades-auto-deploy" }, runId: "", error: "", logExcerpt: "" },
        route: null,
      },
    });
    setup(detail, "/resources/web");
    const runtime = (await screen.findByRole("heading", { name: /執行環境/ })).closest("section")!;
    expect(within(runtime).getByText(/web\.service/)).toBeTruthy();
    expect(screen.getAllByText("目前版本").length).toBeGreaterThan(0);
    expect(summaryText()).toMatch(/2 項檢查都通過/);
    expect(summaryText()).toMatch(/版本 abcdef0，.+由 pleiades-auto-deploy 部署/);
    // Every check is a row, even while all of them pass.
    const checks = screen.getByRole("heading", { name: /^檢查/ }).closest("section")!;
    expect(within(checks).getByText("status 200")).toBeTruthy();
    expect(within(checks).getAllByText("正常").length).toBeGreaterThan(0);
    const technical = screen.getByText(/^技術細節/).closest("details")!;
    expect(technical.open).toBe(false);
    expect(within(technical).getByText("res-1")).toBeTruthy();
  });

  it("leaves out the deployment facts of a service LCM only watches", async () => {
    const detail = resourceFixture({ adapter: "external", state: "registered" });
    setup(detail, "/resources/web");
    expect(await screen.findByText("只監控，不控制", { exact: false })).toBeTruthy();
    expect(summaryText()).not.toMatch(/版本/);
  });

  it("names a failing check and its message in the check list", async () => {
    const detail = resourceFixture({
      checks: [
        { name: "http", type: "http", critical: true, intervalMs: 30_000, status: "up", stale: false, since: null, message: "", messageDetail: { code: "", params: {}, message: "" }, lastResult: "2026-11-01T00:00:00Z", lastLatencyMs: 12, consecutiveFailures: 0 },
        { name: "tcp", type: "tcp", critical: false, intervalMs: 30_000, status: "down", stale: false, since: null, message: "refused", messageDetail: { code: "", params: {}, message: "refused" }, lastResult: "2026-11-01T00:00:00Z", lastLatencyMs: 0, consecutiveFailures: 3 },
      ],
    });
    setup(detail, "/resources/web");
    expect(await screen.findByText("refused")).toBeTruthy();
    expect(summaryText()).toMatch(/2 項檢查有 1 項失敗/);
    const card = screen.getByRole("heading", { name: /^檢查/ }).closest("section")!;
    const row = within(card).getByText("tcp").closest("tr")!;
    expect(within(row).getByText("失敗")).toBeTruthy();
    expect(within(card).getByText("http").closest("tr")!.textContent).not.toContain("refused");
  });

  it("lists the auto-deploy and backup policies with plain triggers, and what the service depends on", async () => {
    policies = [
      { name: "web-auto-deploy", labels: {}, latestVersion: 1, deployedVersion: 1, deployed: true, paused: false, deployedAt: null, updatedAt: "2026-11-01T00:00:00Z", triggers: [{ id: "push", type: "trigger.git", props: {} }], targets: [], lastRun: null, relation: { kind: "acts", types: ["lifecycle.deploy"] } },
      { name: "web-backup", labels: {}, latestVersion: 1, deployedVersion: 1, deployed: true, paused: false, deployedAt: null, updatedAt: "2026-11-01T00:00:00Z", triggers: [{ id: "nightly", type: "trigger.cron", props: { schedule: "30 3 * * *" } }], targets: [], lastRun: null, relation: { kind: "acts", types: ["lifecycle.backup"] } },
    ];
    stubGraphEnvironment();
    const base = resourceFixture();
    setup({ ...base, document: { ...base.document, spec: { ...base.document.spec, relations: [{ type: "dependsOn", target: "db" }] } } }, "/resources/web");
    const automation = (await screen.findByRole("heading", { name: /自動化/ })).closest("section")!;
    await waitFor(() => expect(automation.textContent).toContain("web-auto-deploy"));
    expect(automation.textContent).toContain(s.automation.trigger.git("main"));
    expect(automation.textContent).toContain("每天 03:30");
    const relations = screen.getByRole("heading", { name: /相依關係/ }).closest("section")!;
    expect(relations.textContent).toContain("相依於");
    expect(relations.textContent).toContain("db");
  });
});

describe("records and config tabs", () => {
  it("shows the management items on the config tab and the records filters on the records tab", async () => {
    const grants = [{ key: "monitor", state: "notRequired", via: "none" }];
    const base = resourceFixture();
    setup(base, "/resources/web/config", undefined, grants);
    expect(await screen.findByRole("heading", { name: /主機授權/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "部署" })).toBeNull();
    cleanup();
    setup(base, "/resources/web/records", undefined, grants);
    expect(await screen.findByRole("button", { name: "部署" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "備份" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /主機授權/ })).toBeNull();
    cleanup();
    setup(base, "/resources/web", undefined, grants);
    await ready();
    expect(screen.queryByRole("heading", { name: /主機授權/ })).toBeNull();
  });

  it("shows the management items of a monitor-only service instead of a sentence", async () => {
    const external = resourceFixture({ adapter: "external", document: { ...resourceFixture().document, spec: { type: "service", adapter: "external" } } });
    setup(external, "/resources/web/config", undefined, [{ key: "monitor", state: "notRequired", via: "none" }]);
    expect(await screen.findByRole("heading", { name: /主機授權/ })).toBeTruthy();
    expect(await screen.findByText("監測")).toBeTruthy();
  });

  it("lists the policies of the resource on the overview and keeps them off the records", async () => {
    policies = [{ name: "web-backup", version: 1, paused: false, triggers: [], relation: { kind: "acts", types: ["lifecycle.backup"] } }];
    setup(resourceFixture(), "/resources/web/overview");
    expect((await screen.findAllByRole("link", { name: /web-backup/ })).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /範本/ })).toBeTruthy();
    cleanup();
    setup(resourceFixture(), "/resources/web/records");
    await screen.findByRole("button", { name: "部署" });
    expect(screen.queryByRole("link", { name: /web-backup/ })).toBeNull();
  });

  describe("external dashboard", () => {
    const annotated = <T extends ResourceDetail>(detail: T, url: string): T => ({
      ...detail,
      document: { ...detail.document, metadata: { ...detail.document.metadata, annotations: { "lcm.dev/dashboard-url": url } } },
    });

    it("is a link row of the runtime card showing the host name, opened in a new tab, and not an item of the More menu", async () => {
      setup(annotated(withDeploy(), "https://grafana.example/d/web"), "/resources/web/overview");
      const link = await screen.findByRole("link", { name: /grafana\.example/ });
      expect(link.getAttribute("href")).toBe("https://grafana.example/d/web");
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.closest("section")?.querySelector("h2")?.textContent).toBe(s.rd.runtime.title);
      expect(within(link.closest("div")!).getByText(s.resource.dashboard)).toBeTruthy();
      const menu = await openMore();
      expect(menu.queryByRole("menuitem", { name: new RegExp(s.resource.dashboard) })).toBeNull();
    });

    it("is hidden when the annotation is absent or not a plain web address", async () => {
      setup(withDeploy(), "/resources/web/overview");
      await screen.findByRole("heading", { name: s.rd.runtime.title });
      expect(screen.queryByText(s.resource.dashboard)).toBeNull();
      cleanup();
      setup(annotated(withDeploy(), "javascript:alert(1)"), "/resources/web/overview");
      await screen.findByRole("heading", { name: s.rd.runtime.title });
      expect(screen.queryByText(s.resource.dashboard)).toBeNull();
    });

    it("has a side card of its own on machine and router overviews", async () => {
      setup(annotated(routerFixture, "https://netdata.example:19999/"), "/resources/gateway");
      const link = await screen.findByRole("link", { name: /netdata\.example:19999/ });
      expect(link.closest("section")?.querySelector("h2")?.textContent).toBe(s.resource.dashboard);
      cleanup();
      setup(annotated(freshMachine(), "https://netdata.example:19999/"), "/resources/workstation");
      expect(await screen.findByRole("link", { name: /netdata\.example:19999/ })).toBeTruthy();
    });
  });
});

describe("page actions", () => {
  it("leaves out actions the resource can never perform and keeps the ones unavailable now, with a short reason", async () => {
    const base = withDeploy();
    const actions = base.actions.map((a) => (a.name === "stop" ? { ...a, available: false, reason: "unsupported" } : a));
    setup({ ...base, actions }, "/resources/web");
    const menu = await openMore();
    expect(menu.queryByRole("menuitem", { name: /^停止/ })).toBeNull();
    const start = menu.getByRole("menuitem", { name: /^啟動/ }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(menu.queryByText(/adapter/)).toBeNull();
  });

  it("shows only Deploy, Restart and More as buttons, with the rest of a service in the menu", async () => {
    setup(withDeploy(), "/resources/web");
    const group = await screen.findByRole("group", { name: "可執行的動作" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["部署", "重啟", "更多 ▾"]);
    const menu = await openMore();
    const items = menu.getAllByRole("menuitem");
    // Destructive changes come last, in red.
    expect(items.map((i) => i.querySelector("span")?.textContent)).toEqual(["停止", "啟動", "退役…", "解除納管…"]);
    expect(items.slice(2).map((i) => i.className)).toEqual(["danger", "danger"]);
    expect(items[1]!.hasAttribute("disabled")).toBe(true);
    expect(menu.getByText("已在執行")).toBeTruthy();
  });

  it("opens the same confirmation from the Restart button as from the menu", async () => {
    setup(withDeploy(), "/resources/web");
    const group = await screen.findByRole("group", { name: "可執行的動作" });
    await userEvent.click(within(group).getByRole("button", { name: "重啟" }));
    expect(within(screen.getByRole("dialog")).getByText(/重啟 web/)).toBeTruthy();
  });

  it("opens the dialog of an action named in the address and removes the parameter", async () => {
    setup(withDeploy(), "/resources/web/overview?action=restart");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/重啟 web/)).toBeTruthy();
    await waitFor(() => expect(where()).toBe("/resources/web/overview"));
  });

  it("opens a phase change from the address like the menu does", async () => {
    setup(withDeploy(), "/resources/web?action=retire");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("退役");
    await waitFor(() => expect(where()).toBe("/resources/web"));
  });

  it.each(["start", "no-such-action", "observe"])("ignores %s in the address but still removes the parameter", async (name) => {
    setup(withDeploy(), `/resources/web/overview?action=${name}&x=1`);
    await screen.findByRole("group", { name: "可執行的動作" });
    await waitFor(() => expect(where()).toBe("/resources/web/overview?x=1"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("phase changes", () => {
  it.each([
    { label: "退役…", phase: "managed" as const, body: { phase: "retired", version: 3, reason: "Hardware swap" } },
    { label: "恢復納管", phase: "retired" as const, body: { phase: "managed", version: 3, reason: "Hardware swap" } },
  ])("confirms $label for the named target before changing the phase", async ({ label, phase, body }) => {
    const machine = freshMachine();
    machine.phase = phase;
    machine.actions = machine.actions.map((a) => (a.kind === "phase" ? { ...a, available: true, reason: "" } : a));
    const { writes } = setup(machine, "/resources/workstation");
    let menu = await openMore();
    // Only the change that applies to the current phase is offered.
    expect(menu.queryByRole("menuitem", { name: phase === "managed" ? "恢復納管" : "退役…" })).toBeNull();
    await userEvent.click(menu.getByRole("menuitem", { name: label }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("workstation");
    expect(dialog.textContent).toContain("不會關機");
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(writes).toHaveLength(0);
    menu = await openMore();
    await userEvent.click(menu.getByRole("menuitem", { name: label }));
    await userEvent.type(screen.getByLabelText("理由（選填）"), "Hardware swap");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: phase === "managed" ? "確認退役" : "確認恢復納管" }));
    await waitFor(() => expect(writes).toEqual([{ method: "POST", path: "/api/v1/resources/workstation/phase", body }]));
  });

  it("keeps an unavailable phase change in the menu with the server's reason", async () => {
    setup(freshMachine(), "/resources/workstation");
    const menu = await openMore();
    const unmanage = menu.getByRole("menuitem", { name: /^解除納管/ }) as HTMLButtonElement;
    expect(unmanage.disabled).toBe(true);
    expect(unmanage.textContent).toContain("machine must be retired first");
  });

  it("returns to the list after unmanaging", async () => {
    const machine = freshMachine();
    machine.phase = "retired";
    machine.actions = machine.actions.map((a) => (a.name === "unmanage" ? { ...a, available: true, reason: "" } : a));
    const { writes } = setup(machine, "/resources/workstation");
    const menu = await openMore();
    await userEvent.click(menu.getByRole("menuitem", { name: /^解除納管/ }));
    expect(screen.getByRole("dialog").textContent).toContain("釋出名稱");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "確認解除納管" }));
    expect(await screen.findByText("list")).toBeTruthy();
    expect(writes[0]).toEqual({ method: "POST", path: "/api/v1/resources/workstation/phase", body: { phase: "unmanaged", version: 3 } });
  });
});

describe("power requests in the header", () => {
  it("opens the router reboot confirmation from the menu without leaving the tab", async () => {
    setup(routerFixture, "/resources/gateway");
    const menu = await openMore();
    const reboot = menu.getByRole("menuitem", { name: /^重新開機/ }) as HTMLButtonElement;
    await waitFor(() => expect((screen.getByRole("menuitem", { name: /^重新開機/ }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(reboot);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/重開路由器會中斷網路/)).toBeTruthy();
    expect(current()).toBe("概況");
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leads a router and a machine with observation and keeps power requests in the menu until the helper reports them", async () => {
    setup(freshMachine(), "/resources/workstation");
    const group = await screen.findByRole("group", { name: "可執行的動作" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["立即觀測", "進入維護…", "更多 ▾"]);
    const menu = await openMore();
    const reboot = menu.getByRole("menuitem", { name: /^重新開機/ }) as HTMLButtonElement;
    expect(reboot.disabled).toBe(true);
    expect(reboot.className).toBe("danger");
  });

  it("gives a remote machine its agent instead of maintenance, power and the local host notice", async () => {
    const remote = { ...freshMachine(), name: "edge", adapter: "agent", actions: freshMachine().actions.filter((a) => a.kind === "phase") };
    setup(remote, "/resources/edge/config");
    expect(await screen.findByRole("heading", { name: "代理程式連線" })).toBeTruthy();
    expect(await screen.findByText("等待第一次回報")).toBeTruthy();
    // Unsupported controls are absent, not disabled.
    expect(screen.queryByText("維護")).toBeNull();
    expect(screen.queryByRole("heading", { name: "直接管理員操作" })).toBeNull();
    const group = screen.getByRole("group", { name: "可執行的動作" });
    expect(within(group).queryByRole("button", { name: "立即觀測" })).toBeNull();
  });

  it("keeps the agent card off the local machine and gives it the host grants instead", async () => {
    setup(freshMachine(), "/resources/workstation/config", undefined, [{ key: "monitor", state: "notRequired", via: "none" }]);
    expect(await screen.findByRole("heading", { name: /主機授權/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "代理程式連線" })).toBeNull();
  });
});

const dependentImpact: ResourceImpact = {
  ...noImpact("web"),
  dependents: [{ name: "api", type: "service", relation: "dependsOn", via: "web", depth: 1 }],
  controlDependents: [{ name: "nas", type: "machine", relation: "controlPath", via: "api", depth: 2 }],
  acknowledgementRequired: true,
};

describe("relations and impact", () => {
  beforeEach(stubGraphEnvironment);

  const withDb = () =>
    resourceFixture({
      document: { ...resourceFixture().document, spec: { ...resourceFixture().document.spec, relations: [{ type: "dependsOn", target: "db" }] } },
      unresolvedRelations: ["db"],
    });

  it("shows declared relations, dependents, control dependents and a graph in the overview side card", async () => {
    setup(withDb(), "/resources/web", dependentImpact);
    const card = (await screen.findByRole("heading", { name: /相依關係/ })).closest("section")!;
    expect(await within(card).findByRole("link", { name: "api" })).toBeTruthy();
    expect(within(card).getByRole("link", { name: "api" }).getAttribute("href")).toBe("/resources/api");
    // A control path dependent reached through another resource says through which.
    expect(within(card).getByRole("link", { name: "nas" })).toBeTruthy();
    expect(card.textContent).toContain("經由 api");
    expect(within(card).getByText("目標資源不存在")).toBeTruthy();
    // The compact graph outlines this resource and links to the full graph focused on it.
    expect(await within(card).findByRole("button", { name: /^開啟資源 web，服務/ })).toBeTruthy();
    expect(within(card).getByRole("button", { name: /^開啟資源 web，服務/ }).closest(".topo-node")?.className).toContain("focus");
    expect(within(card).getByRole("link", { name: "完整關係圖 →" }).getAttribute("href")).toBe("/resources?view=graph&focus=web");
  });

  it("shows no graph and no full-graph link for a resource without relations", async () => {
    setup(resourceFixture(), "/resources/web");
    const card = (await screen.findByRole("heading", { name: /相依關係/ })).closest("section")!;
    await waitFor(() => expect(card.textContent).not.toContain("…"));
    expect(card.querySelector(".react-flow")).toBeNull();
    expect(within(card).queryByRole("link", { name: /完整關係圖/ })).toBeNull();
  });

  it("shows the relations card on a router and a machine overview", async () => {
    setup(routerFixture, "/resources/gateway");
    expect(await screen.findByRole("heading", { name: /相依關係/ })).toBeTruthy();
    cleanup();
    setup(freshMachine(), "/resources/workstation");
    expect(await screen.findByRole("heading", { name: /相依關係/ })).toBeTruthy();
  });

  it("no longer shows relations on the config tab", async () => {
    setup(withDb(), "/resources/web/config", dependentImpact);
    expect(await screen.findByRole("heading", { name: /定義/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "關係與影響範圍" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /相依關係/ })).toBeNull();
  });

  it("shows the impact in the retire dialog and acknowledges it on confirm", async () => {
    const service = resourceFixture();
    const { writes } = setup(service, "/resources/web", dependentImpact);
    const menu = await openMore();
    await userEvent.click(menu.getByRole("menuitem", { name: "退役…" }));
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByText("api（依賴 web）")).toBeTruthy();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    const confirm = within(dialog).getByRole("button", { name: "確認退役（影響 2 個資源）" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    await userEvent.click(confirm);
    await waitFor(() => expect(writes).toEqual([{ method: "POST", path: "/api/v1/resources/web/phase", body: { phase: "retired", version: 3, acknowledgeImpact: true } }]));
  });
});

const outdatedComponent = { name: "deploy", state: "outdated", files: [{ path: "/usr/local/bin/lcm-self-install", state: "outdated", installed: "aaa", embedded: "bbb", detail: "" }] };
const upToDate = { name: "core", state: "up_to_date", files: [{ path: "/usr/local/bin/lcm", state: "up_to_date", installed: "aaa", embedded: "aaa", detail: "" }] };

describe("host components on the local machine", () => {
  it("lists them in the side column of the config tab with the update notice and its command inside the card", async () => {
    hostComponents = [outdatedComponent, upToDate, { name: "security", state: "not_installed", files: [] }];
    setup(freshMachine(), "/resources/workstation/config");
    const list = await screen.findByRole("list", { name: "主機元件" });
    expect(list.closest(".rd-side")).toBeTruthy();
    expect(within(list).getAllByRole("listitem").filter((li) => li.parentElement === list)).toHaveLength(3);
    expect(screen.getByText(s.hostDrift.command, { selector: "code" }).closest(".rd-side")).toBeTruthy();
    expect(screen.getByRole("button", { name: s.settings.host.copyCommand })).toBeTruthy();
    expect(screen.getByRole("link", { name: s.hostDrift.docs }).getAttribute("href")).toContain("install.md");
    // The notice lives in the card: no banner of the page head or above the card repeats it.
    expect(screen.queryByText(s.hostDrift.title)).toBeNull();
  });

  it("shows the notice at the top of the other tabs, not only on the config tab", async () => {
    hostComponents = [outdatedComponent];
    for (const tab of ["overview", "records", "security"]) {
      setup(freshMachine(), `/resources/workstation/${tab}`);
      expect(await screen.findByText(s.hostDrift.title)).toBeTruthy();
      cleanup();
    }
  });

  it("is not on a remote machine, a service or a router", async () => {
    hostComponents = [outdatedComponent];
    const remote = { ...freshMachine(), name: "edge", adapter: "agent" };
    setup(remote, "/resources/edge/config");
    await screen.findByRole("heading", { name: "代理程式連線" });
    expect(screen.queryByRole("heading", { name: /^主機元件/ })).toBeNull();
    cleanup();
    setup(resourceFixture(), "/resources/web/config");
    await screen.findByRole("heading", { name: /主機授權/ });
    expect(screen.queryByRole("heading", { name: /^主機元件/ })).toBeNull();
    cleanup();
    setup(routerFixture, "/resources/gateway/config");
    await screen.findByRole("heading", { name: /^連線/ });
    expect(screen.queryByRole("heading", { name: /^主機元件/ })).toBeNull();
  });
});

describe("router connection", () => {
  it("shows the connection the router uses on its config tab, read only", async () => {
    connections = [
      { name: "home-router", type: "xiaomi", allowActions: ["reboot"], allowResources: ["gateway"], resources: ["gateway"] },
      { name: "other", type: "xiaomi", allowActions: [], allowResources: [], resources: [] },
    ];
    setup(routerFixture, "/resources/gateway/config");
    const card = (await screen.findByRole("heading", { name: /^連線/ })).closest("section")!;
    expect(within(card).getByText("home-router")).toBeTruthy();
    expect(await within(card).findByText(s.actionName["reboot"]!)).toBeTruthy();
    expect(within(card).getByText("gateway")).toBeTruthy();
    expect(screen.getByText(s.settings.connections.hostOnlyNote)).toBeTruthy();
    // Another connection is not this router's.
    expect(screen.queryByText("other")).toBeNull();
    expect(within(card).queryByRole("button")).toBeNull();
  });
});
