import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResourceSummary, ResourceType } from "../api/types";
import { ToastProvider } from "../components/toast";
import { translate } from "../lib/messages";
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
  firingAlerts: 0,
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
  relations: [],
  ...over,
});

const all = [
  summary("api", "service", { labels: { tier: "web" }, deployedVersion: "cb3347b5a9f0d1e2c3b4a5968778695a4b3c2d1e" }),
  summary("gateway", "router", { health: "degraded" }),
  summary("metube", "service", { adapter: "external", state: "", health: "healthy" }),
  summary("web", "service", { labels: { tier: "web" } }),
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

const deploy = {
  id: 7,
  resource: "api",
  time: "2026-11-01T10:00:00Z",
  kind: "deployment",
  ref: "d1",
  summary: "deploy succeeded",
  summaryMessage: { code: "timeline.action", params: { action: "deploy", outcome: "succeeded", version: "cb3347b" }, message: "deploy succeeded" },
  data: {},
};

const overviewData = {
  generatedAt: "2026-11-01T12:00:00Z",
  types: [],
  attention: [{ name: "gateway", type: "router", state: "online", health: "degraded", since: "2026-11-01T09:00:00Z", firingAlerts: 0, reasons: [{ code: "", params: {}, message: "WAN is slow" }] }],
  resources: [{ name: "api", type: "service", state: "running", health: "healthy", firingAlerts: 0, uptime: 0.998, deployedVersion: "cb3347b", lastDeployedAt: "2026-11-01T10:00:00Z", hasChecks: true, buckets: [], lastActivity: deploy }],
  activeRuns: 0,
  deploys: { since: "2026-11-01T00:00:00Z", count: 1 },
  firingAlerts: 0,
};

const securityIncident = {
  id: "security:i1",
  kind: "security",
  ref: "i1",
  subject: "",
  machineId: "id-workstation",
  severity: "warning",
  title: { code: "", params: {}, message: "File integrity changes" },
  detail: { code: "", params: {}, message: "" },
  since: "2026-11-01T09:00:00Z",
  count: 1,
};

function setup(entry = "/resources", extra: ResourceSummary[] = [], incidents: unknown[] = [], hostComponents: unknown[] = []) {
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
    if (url.pathname === "/api/v1/host/components") return jsonResponse({ items: hostComponents });
    if (url.pathname === "/api/v1/overview") return jsonResponse(overviewData);
    if (url.pathname === "/api/v1/attention") return jsonResponse({ generatedAt: "2026-11-01T12:00:00Z", items: incidents, truncated: false });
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

const rowNames = () => [...document.querySelectorAll("tbody tr:not(.group)")].map((r) => r.querySelector(".name a")?.textContent);

const row = (name: string) => screen.getByRole("link", { name }).closest("tr")!;
const chip = (name: RegExp) => within(screen.getByRole("group", { name: s.resources.filterType })).getByRole("button", { name });

/** Opens the "Filter" popover and returns it. */
async function openFilter() {
  await userEvent.click(screen.getByText("篩選 ▾"));
  return within(document.querySelector(".ui-chip-popover") as HTMLElement);
}

const startBatch = () => userEvent.click(screen.getByRole("button", { name: s.bulk.mode }));

beforeEach(stubGraphEnvironment);
afterEach(() => vi.unstubAllGlobals());

describe("resource list", () => {
  it("groups by type, puts problems first and states the totals in the header", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    expect(rowNames()).toEqual(["api", "metube", "web", "workstation", "gateway"]);
    expect([...document.querySelectorAll("tbody tr.group")].map((g) => g.textContent)).toEqual(["服務 3", "機器 1", "路由器 1"]);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["狀態", "名稱", "關鍵指標", "最近活動", ""]);
    // No checkboxes in the table until batch mode is switched on.
    expect(document.querySelectorAll("table input[type=checkbox]")).toHaveLength(0);
    expect(document.querySelector(".ui-sum")?.textContent).toContain("5 個資源，1 個有問題");
  });

  it("shows a status badge per row and the reason under a problem", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    const badge = (name: string) => row(name).querySelector(".st-col .status");
    expect(badge("api")?.className).toContain("ok");
    expect(badge("gateway")?.className).toContain("warn");
    expect(row("gateway").querySelector(".sub")?.textContent).toContain("WAN is slow");
    expect(row("api").querySelector(".sub")).toBeNull();
  });

  it("counts the local machine as a problem when host files are behind this build, keeping its health word", async () => {
    setup("/resources", [], [], [{ name: "deploy", state: "outdated", files: [] }]);
    await screen.findByRole("link", { name: "workstation" });
    await waitFor(() => expect(document.querySelector(".ui-sum")?.textContent).toContain("5 個資源，2 個有問題"));
    expect(row("workstation").querySelector(".st-col .status")?.className).toContain("ok");
    expect(row("workstation").querySelector(".sub")?.textContent).toBe(s.ui.reason.hostBehind);
    expect(chip(/有問題/).textContent).toContain("2");
  });

  it("says what each resource is in the name cell", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    expect(screen.queryByText("tier=web")).toBeNull();
    expect(within(row("metube")).getByText("僅監控")).toBeTruthy();
    expect(within(row("api")).queryByText("僅監控")).toBeNull();
    expect(within(row("workstation")).getByText("本機")).toBeTruthy();
  });

  it("marks a machine that reports through an agent as remote and leaves the local one alone", async () => {
    setup("/resources", [summary("edge", "machine", { adapter: "agent" })]);
    await screen.findByRole("link", { name: "edge" });
    expect(within(row("edge")).getByText("遠端")).toBeTruthy();
    expect(within(row("workstation")).queryByText("遠端")).toBeNull();
  });

  it("shows the key figures and the latest activity of every kind of resource", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    // A service: version and availability, then its latest timeline entry from the overview.
    await waitFor(() => expect(row("api").textContent).toContain("版本 cb3347b・24 小時可用率 99.8%"));
    expect(row("api").textContent).toContain(translate(deploy.summaryMessage));
    // A machine: usage and when it was last observed.
    await waitFor(() => expect(row("workstation").textContent).toContain("CPU 2%・記憶體 32%"));
    expect(row("workstation").textContent).toContain(s.resources.activity.observed);
  });

  it("flags a machine with open security incidents without changing its status", async () => {
    setup("/resources", [], [securityIncident]);
    await screen.findByRole("link", { name: "workstation" });
    const badge = await within(row("workstation")).findByRole("link", { name: s.resources.security.badge(1) });
    expect(badge.getAttribute("href")).toBe("/resources/workstation/security");
    expect(row("workstation").querySelector(".st-col .status")?.className).toContain("ok");
    expect(within(row("api")).queryByText(/資安/)).toBeNull();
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

    await userEvent.type(screen.getByLabelText(s.resources.search), "we");
    // A label matches too: api carries tier=web.
    expect(rowNames()).toEqual(["api", "web"]);

    await userEvent.click(chip(/^有問題/));
    await userEvent.clear(screen.getByLabelText(s.resources.search));
    expect(rowNames()).toEqual(["gateway"]);
    expect(where()).toBe("/resources?problems=1");
  });

  it("selects the chip of a type named in the address", async () => {
    setup("/resources?type=machine");
    await screen.findByRole("link", { name: "workstation" });
    expect(rowNames()).toEqual(["workstation"]);
    expect(chip(/^機器/).getAttribute("aria-pressed")).toBe("true");
  });

  it("searches names and labels ignoring case and keeps the search in the address", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.type(screen.getByLabelText(s.resources.search), "W");
    expect(rowNames()).toEqual(["api", "web", "workstation", "gateway"]);
    await userEvent.clear(screen.getByLabelText(s.resources.search));
    await userEvent.type(screen.getByLabelText(s.resources.search), "tier=web");
    expect(rowNames()).toEqual(["api", "web"]);
    expect(where()).toBe("/resources?q=tier%3Dweb");
  });

  it("keeps the label filter and the archives switch in the Filter popover", async () => {
    const { lists } = setup();
    await screen.findByRole("link", { name: "workstation" });
    const filter = await openFilter();
    await userEvent.type(filter.getByLabelText("標籤（key=value）"), "tier=web");
    await waitFor(() => expect(lists.at(-1)?.getAll("label")).toEqual(["tier=web"]));
    await waitFor(() => expect(rowNames()).toEqual(["api", "web"]));
    await userEvent.click(filter.getByRole("checkbox", { name: s.resources.retiredOnly }));
    await waitFor(() => expect(where()).toContain("phase=retired"));
  });

  it("folds the retired resources into one line that opens them", async () => {
    setup("/resources", [summary("old", "service", { phase: "retired", state: "stopped" }), summary("older", "service", { phase: "retired", state: "stopped" })]);
    await screen.findByRole("link", { name: "workstation" });
    expect(rowNames()).not.toContain("old");
    await userEvent.click(screen.getByRole("button", { name: new RegExp("另有 2 個已退役的資源") }));
    expect(where()).toBe("/resources?phase=retired");
    await waitFor(() => expect(rowNames()).toEqual(["old", "older"]));
  });

  it("shows checkboxes only in batch mode and clears the selection when it is switched off", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    expect(document.querySelectorAll("table input[type=checkbox]")).toHaveLength(0);
    expect(screen.queryByRole("group", { name: s.bulk.bar })).toBeNull();

    await startBatch();
    expect(screen.getByRole("group", { name: s.bulk.bar })).toBeTruthy();
    // Only managed services can be selected.
    expect((screen.getByRole("checkbox", { name: "選取 gateway" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: "選取 workstation" }) as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: "選取 web" }));
    expect(screen.getByText(s.bulk.selected(1))).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: s.bulk.cancel }));
    expect(screen.queryByRole("checkbox", { name: "選取 web" })).toBeNull();
    await startBatch();
    expect(screen.queryByText(s.bulk.selected(1))).toBeNull();
  });

  it("selects services by checkbox or label and previews the ordered plan before acknowledging the impact", async () => {
    const { groups } = setup();
    await screen.findByRole("link", { name: "workstation" });
    await startBatch();
    expect(screen.queryByRole("button", { name: s.bulk.preview })).toBeNull();

    await userEvent.type(screen.getByLabelText(s.bulk.byLabel), "tier=web");
    await userEvent.click(screen.getByRole("button", { name: s.bulk.selectByLabel }));
    expect(screen.getByText(s.bulk.selected(2))).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "選取 web" }));
    expect(screen.getByText(s.bulk.selected(1))).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "選取 web" }));

    await userEvent.selectOptions(within(screen.getByRole("group", { name: s.bulk.bar })).getByLabelText(s.bulk.action), "stop");
    await userEvent.click(screen.getByRole("button", { name: s.bulk.preview }));
    const dialog = await screen.findByRole("dialog");
    // Nothing runs on preview: the first request is a dry run.
    expect(groups).toEqual([{ selector: { names: ["api", "web"] }, action: "stop", dryRun: true, acknowledgeImpact: false }]);

    // The ordered plan: the dependent goes first.
    await within(dialog).findByText(s.bulk.step("web", s.state["running"] ?? "", s.state["stopped"] ?? ""));
    const line = (name: string) => dialog.textContent?.indexOf(s.bulk.step(name, s.state["running"] ?? "", s.state["stopped"] ?? "")) ?? -1;
    expect(line("web")).toBeGreaterThanOrEqual(0);
    expect(line("web")).toBeLessThan(line("api"));
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(dialog.textContent).toContain(s.bulk.impactOf("api"));
    await userEvent.click(within(dialog).getByRole("button", { name: s.ui.confirm.withImpact(s.bulk.confirm("停止"), 1) }));

    // Confirming runs the reviewed group and acknowledges its impact; the dialog then follows the steps.
    await within(dialog).findByText("unit refused to stop");
    expect(groups).toHaveLength(2);
    expect(groups[1]).toEqual({ selector: { names: ["api", "web"] }, action: "stop", dryRun: false, acknowledgeImpact: true });
  });

  it("does not run a plan with a step that cannot run", async () => {
    const { groups } = setup();
    await screen.findByRole("link", { name: "workstation" });
    await startBatch();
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
    expect(await within(dialog).findByText(s.bulk.cannotRun("web", "service is busy"))).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: s.bulk.confirm("啟動") }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens the confirmation of a row action on the detail page through the action address", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.click(within(row("api")).getByRole("button", { name: s.resources.rowActions("api") }));
    const menu = within(screen.getByRole("menu"));
    expect(menu.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["開啟", "部署…", "重啟…", "停止…", "備份…"]);
    await userEvent.click(menu.getByRole("menuitem", { name: "部署…" }));
    expect(await screen.findByText("detail page")).toBeTruthy();
    expect(where()).toBe("/resources/api/overview?action=deploy");
  });

  it("offers only the details in the menu of a resource LCM does not control", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.click(within(row("metube")).getByRole("button", { name: s.resources.rowActions("metube") }));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["開啟"]);
  });

  it("lists archives read only, linked by immutable ID", async () => {
    const { archives } = setup();
    await screen.findByRole("link", { name: "web" });
    await userEvent.click((await openFilter()).getByRole("checkbox", { name: s.resources.archived }));
    const link = await screen.findByRole("link", { name: "old-web" });
    expect(link.getAttribute("href")).toBe("/resources/%40old-1");
    expect(archives).toHaveLength(1);
    expect(where()).toBe("/resources?archived=1");
  });

  it("opens the wizard from the primary button", async () => {
    setup();
    await screen.findByRole("link", { name: "web" });
    await userEvent.click(screen.getByRole("button", { name: /新增資源/ }));
    expect(within(await screen.findByRole("dialog")).getByText("要加入哪一種資源？")).toBeTruthy();
    expect(where()).toBe("/resources?create=1");
  });

  it("imports a YAML document from the header menu, from a skeleton of the chosen type", async () => {
    setup();
    await screen.findByRole("link", { name: "web" });
    await userEvent.click(screen.getByRole("button", { name: `${s.common.moreActions} ▾` }));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: s.resources.importYaml }));
    expect(where()).toBe("/resources?create=yaml");
    const dialog = screen.getByRole("dialog");
    await userEvent.selectOptions(within(dialog).getByLabelText("類型"), "router");
    expect(within(dialog).getByText("A router")).toBeTruthy();
    expect((within(dialog).getByLabelText("Adapter") as HTMLSelectElement).value).toBe("xiaomi");
    await userEvent.click(within(dialog).getByRole("button", { name: "下一步" }));
    expect(within(dialog).getByText(/connection 名稱/)).toBeTruthy();
  });

  it("opens the wizard from the old create address", async () => {
    setup("/resources?create=1");
    expect(within(await screen.findByRole("dialog")).getByText("要加入哪一種資源？")).toBeTruthy();
  });

  it("switches to the graph view in the same page and back", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    await userEvent.click(within(screen.getByRole("group", { name: s.resources.view.label })).getByRole("button", { name: s.resources.view.graph }));
    expect(where()).toBe("/resources?view=graph");
    expect(await screen.findByText(/箭頭由宣告者指向目標/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: s.resources.filterType })).toBeNull();
    // The summary counts the list, so the graph does not show it.
    expect(screen.queryByText(/^\d+ 個資源/)).toBeNull();
    await userEvent.click(within(screen.getByRole("group", { name: s.resources.view.label })).getByRole("button", { name: s.resources.view.list }));
    expect(await screen.findByRole("link", { name: "workstation" })).toBeTruthy();
    expect(screen.getByText(/個資源/)).toBeTruthy();
    expect(where()).toBe("/resources");
  });

  it("keeps the old graph address working", async () => {
    setup("/resources?view=topology&q=web");
    expect(await screen.findByText(/箭頭由宣告者指向目標/)).toBeTruthy();
    expect(where()).toBe("/resources?view=graph&q=web");
  });

  it("focuses the search box on the slash key unless a field has the focus", async () => {
    setup();
    await screen.findByRole("link", { name: "workstation" });
    const search = screen.getByLabelText(s.resources.search);
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: "/" });
    expect((search as HTMLInputElement).value).toBe("");
  });
});
