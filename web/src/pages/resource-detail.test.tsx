import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResourceDetail, ResourceImpact } from "../api/types";
import { ToastProvider } from "../components/toast";
import { stubGraphEnvironment } from "../test-graph-env";
import { ResourceDetailPage, TABS } from "./resource-detail";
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

function setup(detail: ResourceDetail, entry: string, impact: ResourceImpact = noImpact(detail.name)) {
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
    if (path.endsWith("/series")) {
      const to = Date.now();
      return jsonResponse({ resource: detail.name, check: "http", from: new Date(to - 86_400_000).toISOString(), to: new Date(to).toISOString(), stepMs: 900_000, points: [] });
    }
    if (path.endsWith("/summary")) return jsonResponse({ resource: detail.name, window: "24h", uptime: 1, count: 10, failures: 0, checks: {} });
    if (path.endsWith("/timeline")) return jsonResponse({ items: [], nextCursor: null });
    if (path.endsWith("/checks")) return jsonResponse({ checks: detail.checks });
    if (path.endsWith("/policies") || path === "/api/v1/policies") return jsonResponse({ items: policies, nextCursor: null });
    if (path.endsWith("/history") || path.endsWith("/events") || path.endsWith("/operations") || path.endsWith("/capabilities") || path.endsWith("/deployments") || path.endsWith("/backups")) {
      return jsonResponse({ items: [], nextCursor: null });
    }
    return jsonResponse(detail);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route
              path="/resources/:name/:tab?"
              element={
                <>
                  <Where />
                  <ResourceDetailPage />
                </>
              }
            />
            <Route path="/resources" element={<p>list</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { writes, reads };
}

const tabNames = () => within(screen.getByRole("navigation")).getAllByRole("link").map((a) => a.textContent);
const current = () => within(screen.getByRole("navigation")).getByRole("link", { current: "page" }).textContent;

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
});
afterEach(() => vi.unstubAllGlobals());

describe("tabs", () => {
  it("has the same four tabs for every type and names the delivery tab after its content", async () => {
    expect(TABS).toEqual(["overview", "delivery", "history", "config"]);
    setup(resourceFixture(), "/resources/web");
    await screen.findByRole("navigation");
    expect(tabNames()).toEqual(["概況", "部署與備份", "紀錄", "設定"]);
    cleanup();
    setup(freshMachine(), "/resources/workstation");
    await screen.findByRole("navigation");
    expect(tabNames()).toEqual(["概況", "維護", "紀錄", "設定"]);
    cleanup();
    setup(routerFixture, "/resources/gateway");
    await screen.findByRole("navigation");
    expect(tabNames()).toEqual(["概況", "操作", "紀錄", "設定"]);
  });

  it.each([
    { type: "service", from: "deployments", to: "delivery" },
    { type: "service", from: "backups", to: "delivery" },
    { type: "service", from: "checks", to: "overview" },
    { type: "service", from: "timeline", to: "history" },
    { type: "service", from: "policies", to: "history" },
    { type: "service", from: "relations", to: "history" },
    { type: "machine", from: "maintenance", to: "delivery" },
    { type: "machine", from: "monitoring", to: "overview" },
    { type: "router", from: "operations", to: "delivery" },
  ])("sends the old $from tab of a $type to $to", async ({ type, from, to }) => {
    const detail = type === "service" ? resourceFixture() : type === "machine" ? freshMachine() : routerFixture;
    setup(detail, `/resources/${detail.name}/${from}`);
    await screen.findByRole("navigation");
    await waitFor(() => expect(where()).toBe(`/resources/${detail.name}/${to}`));
  });

  it("keeps the query string when it redirects an old tab", async () => {
    setup(resourceFixture(), "/resources/web/timeline?kind=deployment");
    await screen.findByRole("navigation");
    await waitFor(() => expect(where()).toBe("/resources/web/history?kind=deployment"));
    expect(current()).toBe("紀錄");
  });

  it("sends the old events URL of a machine to the history with the observation filter", async () => {
    const { reads } = setup(freshMachine(), "/resources/workstation/events");
    const filter = (await screen.findByRole("checkbox", { name: "觀測事件" })) as HTMLInputElement;
    expect(filter.checked).toBe(true);
    expect(where()).toBe("/resources/workstation/history?kind=observation");
    expect(current()).toBe("紀錄");
    await waitFor(() => expect(reads).toContain("/api/v1/resources/workstation/events"));
    // Only observation events were asked for.
    expect(reads.filter((p) => p.endsWith("/timeline"))).toHaveLength(0);
  });

  it("offers the observation filter on the history of a machine or router but not of a service", async () => {
    setup(resourceFixture(), "/resources/web/history");
    expect(await screen.findByRole("checkbox", { name: "部署" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "觀測事件" })).toBeNull();
  });

  it("falls back to the overview for a tab the type does not have", async () => {
    setup(resourceFixture(), "/resources/web/monitoring");
    await screen.findByRole("navigation");
    expect(current()).toBe("概況");
  });

  it("shows an archive read only, without actions", async () => {
    setup(resourceFixture({ phase: "unmanaged", id: "old-1", actions: [] }), "/resources/@old-1");
    expect(await screen.findByText("這是已解除納管的封存紀錄，只能檢視。")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "可執行的動作" })).toBeNull();
  });
});

describe("overview", () => {
  it("says the state in one sentence instead of a row of badges", async () => {
    setup(freshMachine(), "/resources/workstation");
    await screen.findByRole("heading", { name: "資源使用" });
    const line = document.querySelector(".status-line")!;
    expect(line.textContent).toContain("線上");
    expect(screen.queryByText("納管中")).toBeNull();
    expect(screen.queryByText("版本 3")).toBeNull();
    expect(screen.queryByText("階段", { exact: true })).toBeNull();
  });

  it("shows the router's status and charts and no service panels", async () => {
    const { reads } = setup(routerFixture, "/resources/gateway");
    expect(await screen.findByText("RA70")).toBeTruthy();
    expect(screen.getAllByText("12.5%").length).toBeGreaterThan(0);
    await waitFor(() => expect(reads).toContain("/api/v1/resources/gateway/history"));
    expect(screen.queryByRole("heading", { name: /^實例/ })).toBeNull();
  });

  it("folds the source coverage of a machine into one line", async () => {
    setup(freshMachine(), "/resources/workstation");
    const summary = (await screen.findByText("4/9 個觀測來源可用")).closest("summary")!;
    expect(summary.parentElement!.hasAttribute("open")).toBe(false);
    expect(screen.queryByRole("heading", { name: "來源涵蓋狀態" })).toBeNull();
  });

  it("states version, time and deployer of a service and keeps the technical details closed", async () => {
    const detail = resourceFixture({
      checks: [
        { name: "http", type: "http", critical: true, intervalMs: 30_000, status: "up", stale: false, since: null, message: "", lastResult: "2026-11-01T00:00:00Z", lastLatencyMs: 12, consecutiveFailures: 0 },
        { name: "tcp", type: "tcp", critical: false, intervalMs: 30_000, status: "up", stale: false, since: null, message: "", lastResult: "2026-11-01T00:00:00Z", lastLatencyMs: 12, consecutiveFailures: 0 },
      ],
      service: {
        deployedVersion: "abcdef0123456789",
        lastDeployment: { id: 1, resource: "web", action: "deploy", version: "abcdef0123456789", previousVersion: "", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), outcome: "succeeded", actor: { kind: "user", id: "u", name: "pleiades-auto-deploy" }, runId: "", error: "", logExcerpt: "" },
        route: null,
      },
    });
    setup(detail, "/resources/web");
    await screen.findByText("2 項檢查全部正常");
    const line = document.querySelector(".status-line")!;
    expect(line.textContent).toMatch(/^執行中，2\/2 項檢查通過/);
    expect(line.textContent).toMatch(/版本 abcdef0，今天 \d\d:\d\d 由 pleiades-auto-deploy 部署/);
    // All checks pass: the list stays closed and says so in one line.
    const checks = (await screen.findByText("2 項檢查全部正常")).closest("details")!;
    expect(checks.open).toBe(false);
    const technical = screen.getByText("技術細節").closest("details")!;
    expect(technical.open).toBe(false);
    expect(within(technical).getByText("res-1")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("img", { name: "可用率分段" })).toBeTruthy());
  });

  it("opens the checks of a service while one of them fails", async () => {
    const detail = resourceFixture({
      checks: [
        { name: "http", type: "http", critical: true, intervalMs: 30_000, status: "up", stale: false, since: null, message: "", lastResult: "2026-11-01T00:00:00Z", lastLatencyMs: 12, consecutiveFailures: 0 },
        { name: "tcp", type: "tcp", critical: false, intervalMs: 30_000, status: "down", stale: false, since: null, message: "refused", lastResult: "2026-11-01T00:00:00Z", lastLatencyMs: 0, consecutiveFailures: 3 },
      ],
    });
    setup(detail, "/resources/web");
    const summary = (await screen.findAllByText("1/2 項檢查通過")).map((e) => e.closest("summary")).find(Boolean)!;
    expect(summary.parentElement!.hasAttribute("open")).toBe(true);
    expect(await screen.findByText("refused")).toBeTruthy();
  });

  it("lists the auto-deploy and backup policies with plain triggers, and what the service depends on", async () => {
    policies = [
      { name: "web-auto-deploy", labels: {}, latestVersion: 1, deployedVersion: 1, deployed: true, paused: false, deployedAt: null, updatedAt: "2026-11-01T00:00:00Z", triggers: [{ id: "push", type: "trigger.git", props: {} }], targets: [], lastRun: null, managedBy: null, relation: { kind: "acts", types: ["lifecycle.deploy"] } },
      { name: "web-backup", labels: {}, latestVersion: 1, deployedVersion: 1, deployed: true, paused: false, deployedAt: null, updatedAt: "2026-11-01T00:00:00Z", triggers: [{ id: "nightly", type: "trigger.cron", props: { schedule: "30 3 * * *" } }], targets: [], lastRun: null, managedBy: null, relation: { kind: "acts", types: ["lifecycle.backup"] } },
    ];
    const base = resourceFixture();
    setup({ ...base, document: { ...base.document, spec: { ...base.document.spec, relations: [{ type: "dependsOn", target: "db" }] } } }, "/resources/web");
    const line = (await screen.findByText("相關")).closest("p")!;
    await waitFor(() => expect(line.textContent).toContain("web-auto-deploy"));
    expect(line.textContent).toContain("自動部署：web-auto-deploy (Git 推送時)");
    expect(line.textContent).toContain("備份：web-backup (每天 03:30)");
    expect(line.textContent).toContain("依賴：db");
  });
});

describe("page actions", () => {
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
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "確認" }));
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
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "確認" }));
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
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["立即觀測", "更多 ▾"]);
    const menu = await openMore();
    const reboot = menu.getByRole("menuitem", { name: /^重新開機/ }) as HTMLButtonElement;
    expect(reboot.disabled).toBe(true);
    expect(reboot.className).toBe("danger");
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

  it("lists declared relations, dependents and control dependents", async () => {
    const detail = resourceFixture({
      document: { ...resourceFixture().document, spec: { ...resourceFixture().document.spec, relations: [{ type: "dependsOn", target: "db" }] } },
      unresolvedRelations: ["db"],
    });
    setup(detail, "/resources/web/history", dependentImpact);
    await userEvent.click(await screen.findByText("關係與影響範圍"));
    expect(await screen.findByRole("heading", { name: "依賴此資源的資源" })).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "api" })[0]!.getAttribute("href")).toBe("/resources/api");
    expect(screen.getByRole("link", { name: "nas" })).toBeTruthy();
    // The name is in the graph and in the table.
    expect(screen.getAllByText("db")).toHaveLength(2);
    expect(await screen.findByText("目標資源不存在")).toBeTruthy();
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
