import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResourceSummary, ResourceType } from "../api/types";
import { ToastProvider } from "../components/toast";
import { s } from "../strings";
import { ResourcesPage } from "./resources";
import { stubGraphEnvironment } from "../test-graph-env";
import { freshMachine, jsonResponse } from "./resource/test-fixtures";

const types: ResourceType[] = [
  { type: "service", adapters: ["systemd", "docker"], needsConnection: false, description: "A service", actions: [] },
  { type: "machine", adapters: ["local"], needsConnection: false, description: "The local machine", actions: [] },
  { type: "router", adapters: ["xiaomi"], needsConnection: true, description: "A router", actions: [] },
];

const summary = (name: string, type: ResourceSummary["type"], over: Partial<ResourceSummary> = {}): ResourceSummary => ({
  id: `id-${name}`,
  name,
  type,
  adapter: type === "service" ? "systemd" : type === "machine" ? "local" : "xiaomi",
  phase: "managed",
  labels: {},
  state: type === "service" ? "running" : "online",
  stateSince: null,
  health: "healthy",
  version: 1,
  updatedAt: "2026-11-01T00:00:00Z",
  deployedVersion: "",
  managedBy: null,
  relations: [],
  ...over,
});

const all = [
  summary("api", "service", { labels: { tier: "web" }, deployedVersion: "cb3347b5a9f0d1e2c3b4a5968778695a4b3c2d1e" }),
  summary("gateway", "router", { health: "degraded" }),
  summary("metube", "service", { adapter: "external", state: "", health: "healthy" }),
  summary("web", "service", { labels: { tier: "web" }, managedBy: { source: "infra", path: "web.yaml", commit: "abc", drifted: false, conflict: false } }),
  summary("workstation", "machine"),
];

const workstation = (() => {
  const m = freshMachine();
  const snapshot = { ...m.machine!.status!.snapshot!, cpuPercent: 2, memoryTotal: 1000, memoryAvailable: 680 };
  return { ...m, machine: { status: { ...m.machine!.status!, snapshot } } };
})();

const impactOfApi = {
  resource: "api",
  action: "stop",
  dependents: [{ name: "web", type: "service", relation: "dependsOn", via: "api", depth: 1 }],
  controlDependents: [],
  unresolved: [],
  acknowledgementRequired: true,
};
const quiet = { ...impactOfApi, resource: "web", dependents: [], acknowledgementRequired: false };
const groupPlan = {
  action: "stop",
  selector: { type: "service", labels: {}, names: ["api", "web"] },
  steps: [
    { resource: "web", plan: { resource: "web", action: "stop", from: "running", to: "stopped", steps: [], stepMessages: [] }, error: "", impact: quiet },
    { resource: "api", plan: { resource: "api", action: "stop", from: "running", to: "stopped", steps: [], stepMessages: [] }, error: "", impact: impactOfApi },
  ],
  acknowledgementRequired: true,
};

function Where() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

const where = () => document.querySelector("output")?.textContent;

function setup(entry = "/resources", extra: ResourceSummary[] = []) {
  const lists: URLSearchParams[] = [];
  const archives: URLSearchParams[] = [];
  const groups: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/v1/resource-groups/actions" && req.method === "POST") {
      const body = JSON.parse(await req.text()) as Record<string, unknown>;
      groups.push(body);
      if (body["dryRun"]) return jsonResponse(groupPlan);
      return jsonResponse(
        {
          id: "grp_1",
          action: "stop",
          status: "running",
          actor: { kind: "user", id: "1", name: "admin" },
          selector: groupPlan.selector,
          startedAt: "2026-11-01T00:00:00Z",
          finishedAt: null,
          steps: [],
        },
        202,
      );
    }
    if (url.pathname === "/api/v1/resource-groups/actions/grp_1") {
      return jsonResponse({
        id: "grp_1",
        action: "stop",
        status: "succeeded",
        actor: { kind: "user", id: "1", name: "admin" },
        selector: groupPlan.selector,
        startedAt: "2026-11-01T00:00:00Z",
        finishedAt: "2026-11-01T00:00:05Z",
        steps: [
          { resource: "web", status: "succeeded", actionId: "a1", result: null, error: "" },
          { resource: "api", status: "failed", actionId: "a2", result: null, error: "unit refused to stop" },
        ],
      });
    }
    if (url.pathname === "/api/v1/resource-types") return jsonResponse({ items: types });
    if (url.pathname === "/api/v1/overview") return jsonResponse({ resources: [{ name: "api", lastDeployedAt: new Date().toISOString() }] });
    if (url.pathname === "/api/v1/resources/workstation") return jsonResponse(workstation);
    if (url.pathname === "/api/v1/resources") {
      lists.push(url.searchParams);
      const label = url.searchParams.getAll("label");
      const phase = url.searchParams.get("phase");
      const items = [...all, ...extra].filter((r) => (!phase || r.phase === phase) && label.every((l) => `${Object.keys(r.labels)[0]}=${Object.values(r.labels)[0]}` === l));
      return jsonResponse({ items, nextCursor: null });
    }
    if (url.pathname === "/api/v1/resource-archives") {
      archives.push(url.searchParams);
      return jsonResponse({ items: [summary("old-web", "service", { id: "old-1", phase: "unmanaged" })], nextCursor: null });
    }
    return jsonResponse({ error: { code: "not_found", message: `unexpected ${url.pathname}`, details: {} } }, 404);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Where />
          <Routes>
            <Route path="/resources" element={<ResourcesPage />} />
            <Route path="/resources/:name/:tab?" element={<p>detail page</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { lists, archives, groups };
}

const rowNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.querySelector("a")?.textContent);

const row = (name: string) => screen.getByRole("link", { name }).closest("tr")!;
const chip = (name: RegExp) => within(screen.getByRole("group", { name: "型別" })).getByRole("button", { name });

/** Opens the "Filter" popover and returns it. */
async function openFilter() {
  await userEvent.click(screen.getByText("篩選 ▾"));
  return within(document.querySelector(".chip-popover") as HTMLElement);
}

beforeEach(stubGraphEnvironment);
afterEach(() => vi.unstubAllGlobals());

describe("resource list", () => {
  it("lists problems first, then by name, with one status column", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    expect(rowNames()).toEqual(["gateway", "api", "metube", "web", "workstation"]);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent?.replace(/ [▲▼]$/, ""))).toEqual(["名稱", "狀態", "目前版本", "最近活動", ""]);
    // No checkboxes in the table until batch mode is switched on.
    expect(document.querySelectorAll("table input[type=checkbox]")).toHaveLength(0);
    expect(document.querySelector(".status-line")?.textContent).toContain("5 個資源中有 1 個有問題");
  });

  it("shows one dot and one word when state and health agree and both when they disagree", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    const words = (name: string) => [...row(name).querySelectorAll(".status-item")].map((x) => x.textContent);
    expect(words("api")).toEqual(["執行中"]);
    expect(words("workstation")).toEqual(["線上"]);
    // Online but degraded: both are shown.
    expect(words("gateway")).toEqual(["線上", "降級"]);
    // A service LCM only observes has no state, so its health stands alone.
    expect(words("metube")).toEqual(["健康"]);
  });

  it("drops type, managed-by and label columns and says what each resource is in the name cell", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    expect(screen.queryByText(s.ownership.managed("infra"))).toBeNull();
    expect(screen.queryByText("tier=web")).toBeNull();
    expect(within(row("metube")).getByText("僅監控")).toBeTruthy();
    expect(within(row("api")).queryByText("僅監控")).toBeNull();
    expect(within(row("workstation")).getByText("機器")).toBeTruthy();
    expect(within(row("gateway")).getByText("路由器")).toBeTruthy();
    // Services show the short commit; the others a dash.
    expect(within(row("api")).getByText("cb3347b")).toBeTruthy();
    expect(within(row("web")).queryByRole("code")).toBeNull();
  });

  it("marks a machine that reports through an agent as remote and leaves the local one alone", async () => {
    setup("/resources", [summary("edge", "machine", { adapter: "agent" })]);
    await screen.findByRole("link", { name: "edge" });
    expect(within(row("edge")).getByText("遠端")).toBeTruthy();
    expect(within(row("edge")).getByText("機器")).toBeTruthy();
    expect(within(row("workstation")).queryByText("遠端")).toBeNull();
  });

  it("shows the latest deployment of a service and the usage of a machine", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await waitFor(() => expect(row("api").textContent).toMatch(/今天 \d\d:\d\d 部署/));
    await waitFor(() => expect(row("workstation").textContent).toContain("CPU 2% · 記憶體 32%"));
  });

  it("filters by the type chips, which count every type, and by name in the page", async () => {
    const { lists } = setup();
    await screen.findByRole("link", { name: "workstation" });
    expect(chip(/^全部/).textContent).toBe("全部5");
    expect(chip(/^服務/).textContent).toBe("服務3");
    expect(chip(/^機器/).textContent).toBe("機器1");
    expect(chip(/^路由器/).textContent).toBe("路由器1");
    expect(chip(/^有問題/).textContent).toBe("有問題1");

    await userEvent.click(chip(/^服務/));
    expect(rowNames()).toEqual(["api", "metube", "web"]);
    expect(chip(/^服務/).getAttribute("aria-pressed")).toBe("true");
    expect(chip(/^全部/).getAttribute("aria-pressed")).toBe("false");
    // The type is filtered in the page, so the counts stay complete.
    expect(lists.every((l) => !l.has("type"))).toBe(true);

    await userEvent.type(screen.getByLabelText("搜尋名稱"), "we");
    expect(rowNames()).toEqual(["web"]);

    await userEvent.click(chip(/^有問題/));
    await userEvent.clear(screen.getByLabelText("搜尋名稱"));
    expect(rowNames()).toEqual(["gateway"]);
    expect(where()).toBe("/resources?problems=1");
  });

  it("selects the chip of a type named in the address", async () => {
    setup("/resources?type=machine");
    await screen.findByRole("link", { name: "workstation" });
    expect(rowNames()).toEqual(["workstation"]);
    expect(chip(/^機器/).getAttribute("aria-pressed")).toBe("true");
  });

  it("searches names ignoring case and sorts by a clicked column, replacing the problems-first order", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.type(screen.getByLabelText("搜尋名稱"), "W");
    expect(rowNames()).toEqual(["gateway", "web", "workstation"]);
    await userEvent.clear(screen.getByLabelText("搜尋名稱"));

    const status = screen.getByRole("columnheader", { name: new RegExp(s.resources.columns.status) });
    expect(status.getAttribute("aria-sort")).toBe("ascending");
    const name = screen.getByRole("columnheader", { name: s.resources.columns.name });
    expect(name.getAttribute("aria-sort")).toBe("none");
    await userEvent.click(within(name).getByRole("button"));
    expect(name.getAttribute("aria-sort")).toBe("ascending");
    expect(rowNames()).toEqual(["api", "gateway", "metube", "web", "workstation"]);
    await userEvent.click(within(name).getByRole("button"));
    expect(rowNames()).toEqual(["workstation", "web", "metube", "gateway", "api"]);
    expect(name.getAttribute("aria-sort")).toBe("descending");
  });

  it("keeps the label filter and the retired switch in the Filter popover", async () => {
    const { lists } = setup();
    await screen.findByRole("link", { name: "workstation" });
    const filter = await openFilter();
    await userEvent.type(filter.getByLabelText("標籤 (key=value)"), "tier=web");
    await waitFor(() => expect(lists.at(-1)?.getAll("label")).toEqual(["tier=web"]));
    await waitFor(() => expect(rowNames()).toEqual(["api", "web"]));
    await userEvent.click(filter.getByRole("checkbox", { name: "只顯示已退役的資源" }));
    await waitFor(() => expect(lists.at(-1)?.get("phase")).toBe("retired"));
  });

  it("shows checkboxes only in batch mode and clears the selection when it is switched off", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    expect(document.querySelectorAll("table input[type=checkbox]")).toHaveLength(0);
    expect(screen.queryByRole("group", { name: s.bulk.bar })).toBeNull();

    const filter = await openFilter();
    await userEvent.click(filter.getByRole("checkbox", { name: s.bulk.mode }));
    expect(screen.getByRole("group", { name: s.bulk.bar })).toBeTruthy();
    // Only managed services can be selected.
    expect((screen.getByRole("checkbox", { name: "選取 gateway" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: "選取 workstation" }) as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: "選取 web" }));
    expect(screen.getByText(s.bulk.selected(1))).toBeTruthy();

    await userEvent.click(filter.getByRole("checkbox", { name: s.bulk.mode }));
    expect(screen.queryByRole("checkbox", { name: "選取 web" })).toBeNull();
    await userEvent.click(filter.getByRole("checkbox", { name: s.bulk.mode }));
    expect(screen.queryByText(s.bulk.selected(1))).toBeNull();
  });

  it("selects services by checkbox or label and previews the ordered plan before acknowledging the impact", async () => {
    const { groups } = setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.click((await openFilter()).getByRole("checkbox", { name: s.bulk.mode }));
    expect(screen.queryByRole("button", { name: s.bulk.preview })).toBeNull();

    await userEvent.type(screen.getByLabelText(s.bulk.byLabel), "tier=web");
    await userEvent.click(screen.getByRole("button", { name: s.bulk.selectByLabel }));
    expect(screen.getByText(s.bulk.selected(2))).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "選取 web" }));
    expect(screen.getByText(s.bulk.selected(1))).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "選取 web" }));

    await userEvent.selectOptions(screen.getByLabelText(s.bulk.action), "stop");
    await userEvent.click(screen.getByRole("button", { name: s.bulk.preview }));
    const dialog = await screen.findByRole("dialog");
    // Nothing runs on preview: the first request is a dry run.
    expect(groups).toEqual([{ selector: { names: ["api", "web"] }, action: "stop", dryRun: true, acknowledgeImpact: false }]);

    const plan = await within(dialog).findByRole("list", { name: s.bulk.planTitle });
    expect([...plan.querySelectorAll("li strong")].map((x) => x.textContent)).toEqual(["web", "api"]);
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(within(dialog).getByText("web（依賴 api）")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "確認停止（影響 1 個資源）" }));

    // Confirming runs the reviewed group and acknowledges its impact.
    await within(dialog).findByText("unit refused to stop");
    expect(groups).toHaveLength(2);
    expect(groups[1]).toEqual({ selector: { names: ["api", "web"] }, action: "stop", dryRun: false, acknowledgeImpact: true });
  });

  it("does not run a plan with a step that cannot run", async () => {
    const { groups } = setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.click((await openFilter()).getByRole("checkbox", { name: s.bulk.mode }));
    vi.stubGlobal("fetch", async (req: Request) => {
      const url = new URL(req.url);
      if (url.pathname === "/api/v1/resource-groups/actions") {
        groups.push(JSON.parse(await req.text()) as Record<string, unknown>);
        return jsonResponse({
          ...groupPlan,
          acknowledgementRequired: false,
          steps: [{ ...groupPlan.steps[0]!, plan: null, error: "service is busy", impact: quiet }],
        });
      }
      if (url.pathname === "/api/v1/resource-types") return jsonResponse({ items: types });
      return jsonResponse({ items: all, nextCursor: null });
    });
    await userEvent.click(await screen.findByRole("checkbox", { name: "選取 web" }));
    await userEvent.click(screen.getByRole("button", { name: s.bulk.preview }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("無法執行：service is busy")).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: "確認啟動（1 個服務）" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens the confirmation of a row action on the detail page through the action address", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.click(within(row("api")).getByRole("button", { name: "api 的動作" }));
    const menu = within(screen.getByRole("menu"));
    expect(menu.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["開啟詳情", "部署…", "重啟…", "停止…", "備份…"]);
    await userEvent.click(menu.getByRole("menuitem", { name: "部署…" }));
    expect(await screen.findByText("detail page")).toBeTruthy();
    expect(where()).toBe("/resources/api/overview?action=deploy");
  });

  it("offers only the details in the menu of a resource LCM does not control", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.click(within(row("metube")).getByRole("button", { name: "metube 的動作" }));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["開啟詳情"]);
  });

  it("lists archives read only, linked by immutable ID", async () => {
    const { archives } = setup();
    await screen.findByRole("link", { name: "web" });
    await userEvent.click((await openFilter()).getByRole("checkbox", { name: "顯示已解除納管的封存紀錄" }));
    const link = await screen.findByRole("link", { name: "old-web" });
    expect(link.getAttribute("href")).toBe("/resources/%40old-1");
    expect(archives).toHaveLength(1);
  });

  it("offers the wizard and the YAML import in the Create menu", async () => {
    setup();
    await screen.findByRole("link", { name: "web" });
    await userEvent.click(screen.getByRole("button", { name: "建立 ▾" }));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["加入資源", "匯入 YAML 文件"]);
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "加入資源" }));
    expect(within(screen.getByRole("dialog")).getByText("要加入哪一種資源？")).toBeTruthy();
    expect(where()).toBe("/resources?create=1");
  });

  it("imports a YAML document from a skeleton of the chosen type", async () => {
    setup();
    await screen.findByRole("link", { name: "web" });
    await userEvent.click(screen.getByRole("button", { name: "建立 ▾" }));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "匯入 YAML 文件" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.selectOptions(within(dialog).getByLabelText("型別"), "router");
    expect(within(dialog).getByText("A router")).toBeTruthy();
    expect((within(dialog).getByLabelText("Adapter") as HTMLSelectElement).value).toBe("xiaomi");
    await userEvent.click(within(dialog).getByRole("button", { name: "下一步" }));
    expect(within(dialog).getByText(/connection 名稱/)).toBeTruthy();
  });

  it("opens the wizard from the old create address", async () => {
    setup("/resources?create=1");
    expect(within(await screen.findByRole("dialog")).getByText("要加入哪一種資源？")).toBeTruthy();
  });

  it("switches to the topology view in the same page and back", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.click(within(screen.getByRole("group", { name: "檢視" })).getByRole("button", { name: "拓撲" }));
    expect(where()).toBe("/resources?view=topology");
    expect(await screen.findByText(/箭頭由宣告者指向目標/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "型別" })).toBeNull();
    await userEvent.click(within(screen.getByRole("group", { name: "檢視" })).getByRole("button", { name: "清單" }));
    expect(await screen.findByRole("link", { name: "workstation" })).toBeTruthy();
    expect(where()).toBe("/resources");
  });

  it("focuses the search box on the slash key unless a field has the focus", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    const search = screen.getByLabelText("搜尋名稱");
    fireEvent.keyDown(document.body, { key: "/" });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: "/" });
    expect((search as HTMLInputElement).value).toBe("");
  });
});
