import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Run, RunNode } from "../api/types";
import { ToastProvider } from "../components/toast";
import { s } from "../strings";
import { whenLabel } from "../lib/automation";
import { RunDetailPage } from "./run-detail";
import { RunGantt } from "./run-gantt";
import { jsonResponse } from "./resource/test-fixtures";

const T0 = Date.parse("2026-11-05T01:00:00Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const node = (id: string, status: RunNode["status"], start: number, end: number, extra: Partial<RunNode> = {}): RunNode => ({ id, type: "core.http", status, startedAt: at(start), finishedAt: at(end), ...extra });

const run = (nodes: RunNode[]): Run => ({
  id: "run-0001-aaaa",
  policy: "deploy-web",
  version: 3,
  status: "failed",
  mode: "live",
  triggerNode: "start",
  createdAt: at(0),
  startedAt: at(0),
  finishedAt: at(60),
  event: {},
  nodes,
});

afterEach(() => vi.unstubAllGlobals());

const GRAPH = "?view=graph";

function renderPage(r: Run, query = "") {
  vi.stubGlobal("fetch", async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (path === `/api/v1/runs/${r.id}`) return jsonResponse(r);
    if (path === "/api/v1/node-types") return jsonResponse({ items: [] });
    return jsonResponse({ error: { code: "not_found", message: "missing" } }, 404);
  });
  const router = createMemoryRouter([{ path: "/runs/:id", element: <RunDetailPage /> }], { initialEntries: [`/runs/${r.id}${query}`] });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("run gantt component", () => {
  const nodes = [node("fetch", "completed", 0, 4), node("build", "failed", 4, 40, { error: "boom" }), node("deploy", "pending", 0, 0, { startedAt: undefined, finishedAt: undefined })];

  it("draws a row per started node with status and duration in its name", () => {
    render(<RunGantt nodes={nodes} selected={null} onSelect={() => undefined} now={T0} />);
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "build，失敗，36s" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fetch，完成，4s" })).toBeTruthy();
  });

  it("marks the selected node and reports clicks", () => {
    const picks: string[] = [];
    render(<RunGantt nodes={nodes} selected="build" onSelect={(id) => picks.push(id)} now={T0} />);
    expect(screen.getByRole("button", { name: /^build/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /^fetch/ }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /^fetch/ }));
    expect(picks).toEqual(["fetch"]);
  });

  it("explains an empty run", () => {
    render(<RunGantt nodes={[node("a", "pending", 0, 0, { startedAt: undefined, finishedAt: undefined })]} selected={null} onSelect={() => undefined} now={T0} />);
    expect(screen.getByText("還沒有節點開始執行。")).toBeTruthy();
  });
});

describe("run detail page", () => {
  it("opens on the first failed node and lets the user pick another", async () => {
    renderPage(run([node("fetch", "completed", 0, 4), node("build", "failed", 4, 40, { error: "boom" }), node("notify", "dead", 40, 41)]), GRAPH);
    expect(await screen.findByRole("heading", { name: "build" })).toBeTruthy();
    expect(screen.getByText("boom")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^build/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /^fetch/ }));
    expect(await screen.findByRole("heading", { name: "fetch" })).toBeTruthy();
  });

  it("asks to pick a node when nothing failed", async () => {
    renderPage({ ...run([node("fetch", "completed", 0, 4)]), status: "succeeded" }, GRAPH);
    expect(await screen.findByText("點選節點以查看詳細資料。")).toBeTruthy();
  });

  it("lays out with a class instead of an inline grid", async () => {
    const { container } = renderPage(run([node("fetch", "completed", 0, 4)]), GRAPH);
    await screen.findByText("點選節點以查看詳細資料。");
    const grid = container.querySelector(".run-grid") as HTMLElement;
    expect(grid).toBeTruthy();
    expect(grid.getAttribute("style")).toBeNull();
  });
});

describe("run detail page states and actions", () => {
  interface Write {
    path: string;
    body: unknown;
  }

  function mount(read: () => Response | Promise<Response>, query = "") {
    const writes: Write[] = [];
    vi.stubGlobal("fetch", async (req: Request) => {
      const path = new URL(req.url).pathname;
      if (req.method === "POST") {
        const text = await req.text();
        writes.push({ path, body: text ? JSON.parse(text) : undefined });
        return jsonResponse({});
      }
      if (path === "/api/v1/runs/run-0001-aaaa") return read();
      if (path === "/api/v1/node-types") return jsonResponse({ items: [] });
      return jsonResponse({ error: { code: "not_found", message: "missing", details: {} } }, 404);
    });
    const router = createMemoryRouter([{ path: "/runs/:id", element: <RunDetailPage /> }], { initialEntries: [`/runs/run-0001-aaaa${query}`] });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    return writes;
  }

  it("shows a spinner while loading and says so when the run does not exist", async () => {
    mount(() => jsonResponse({ error: { code: "not_found", message: "no such run", details: {} } }, 404));
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    expect((await screen.findByRole("alert")).textContent).toContain(s.run.notFound);
  });

  it("reports a failed read and shows the run after a retry", async () => {
    let failing = true;
    mount(() => (failing ? jsonResponse({ error: { code: "unavailable", message: "Run unavailable", details: {} } }, 503) : jsonResponse(run([node("fetch", "completed", 0, 4)]))));
    expect((await screen.findByRole("alert")).textContent).toContain("Run unavailable");
    failing = false;
    await userEvent.click(screen.getByRole("button", { name: s.common.retry }));
    expect(await screen.findByText("fetch")).toBeTruthy();
  });

  it("shows the run's own error and the policy version it ran", async () => {
    mount(() => jsonResponse({ ...run([node("fetch", "completed", 0, 4)]), error: "node build exhausted its retries" }));
    expect((await screen.findByText("node build exhausted its retries")).closest("[role=alert]")).toBeTruthy();
    expect(screen.getByRole("link", { name: "deploy-web" }).getAttribute("href")).toBe("/automation/policies/deploy-web");
    // The version is a technical detail, folded away.
    const details = screen.getByText(s.common.technicalDetails).closest("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getByText(s.run.policyVersion).nextElementSibling?.textContent).toBe("3");
  });

  it("offers cancelling only while the run is active, after a confirmation", async () => {
    const writes = mount(() => jsonResponse({ ...run([node("wait", "running", 0, 0, { finishedAt: undefined })]), status: "running", finishedAt: undefined }));
    await userEvent.click(await screen.findByRole("button", { name: s.run.cancel }));
    const dialog = screen.getByRole("dialog");
    expect(writes).toEqual([]);
    await userEvent.click(within(dialog).getByRole("button", { name: s.run.cancel }));
    await waitFor(() => expect(writes).toEqual([{ path: "/api/v1/runs/run-0001-aaaa/cancel", body: undefined }]));
  });

  it("has no cancel button for a finished run", async () => {
    mount(() => jsonResponse(run([node("fetch", "completed", 0, 4)])));
    await screen.findByText("fetch");
    expect(screen.queryByRole("button", { name: s.run.cancel })).toBeNull();
  });

  it("shows the props and output of the selected node", async () => {
    mount(() => jsonResponse(run([node("fetch", "completed", 0, 4, { props: { url: "https://example.test" }, output: { status: 200 }, attempts: 2, port: "out" })])), GRAPH);
    await screen.findByText(s.run.selectNode);
    fireEvent.click(screen.getByRole("button", { name: /^fetch/ }));
    expect(await screen.findByRole("heading", { name: "fetch" })).toBeTruthy();
    expect(screen.getByText(/"url": "https:\/\/example.test"/)).toBeTruthy();
    expect(screen.getByText(/"status": 200/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: s.run.props })).toBeTruthy();
    expect(screen.getByRole("heading", { name: s.run.output })).toBeTruthy();
  });

  it("resumes a suspended node with the typed payload and rejects invalid JSON first", async () => {
    const suspended = node("approve", "suspended", 0, 0, { finishedAt: undefined, suspendKey: "key-1" });
    const writes = mount(() => jsonResponse({ ...run([suspended]), status: "suspended", finishedAt: undefined }), GRAPH);
    await screen.findByText(s.run.selectNode);
    fireEvent.click(screen.getByRole("button", { name: /^approve/ }));
    await userEvent.click(await screen.findByRole("button", { name: s.run.resume }));
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(s.run.resumePayload), "{{not json");
    await userEvent.click(within(dialog).getByRole("button", { name: s.run.resume }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(s.common.invalidJson);
    expect(writes).toEqual([]);
    await userEvent.clear(within(dialog).getByLabelText(s.run.resumePayload));
    await userEvent.type(within(dialog).getByLabelText(s.run.resumePayload), '{{"approved": true}');
    await userEvent.click(within(dialog).getByRole("button", { name: s.run.resume }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({ path: "/api/v1/runs/run-0001-aaaa/nodes/approve/resume", body: { key: "key-1", payload: { approved: true } } });
  });

  it("offers no resume for a suspended node once the run has ended", async () => {
    const suspended = node("approve", "suspended", 0, 0, { suspendKey: "key-1" });
    mount(() => jsonResponse({ ...run([suspended]), status: "cancelled" }), GRAPH);
    await screen.findByText(s.run.selectNode);
    fireEvent.click(screen.getByRole("button", { name: /^approve/ }));
    await screen.findByRole("heading", { name: "approve" });
    expect(screen.queryByRole("button", { name: s.run.resume })).toBeNull();
  });

  describe("steps", () => {
  const succeeded = (nodes: RunNode[], over: Partial<Run> = {}): Run => ({
    ...run(nodes),
    status: "succeeded",
    event: { repo: "r", branch: "main", commit: "cb3347be512f6eca" },
    nodes: [{ id: "on_push", type: "trigger.git", status: "completed" }, ...nodes],
    triggerNode: "on_push",
    ...over,
  });
  const deployFlow = [
    node("wait_ci", "completed", 0, 292),
    node("deploy", "completed", 292, 370),
    node("ci_failed", "dead", 0, 0, { startedAt: undefined, finishedAt: undefined }),
    node("blocked", "dead", 0, 0, { startedAt: undefined, finishedAt: undefined }),
    node("backup_failed", "dead", 0, 0, { startedAt: undefined, finishedAt: undefined }),
  ];

  it("opens on a step list, with the state, duration and trigger in one sentence", async () => {
    mount(() => jsonResponse(succeeded(deployFlow, { finishedAt: at(379) })));
    await screen.findByText("deploy");
    const line = document.querySelector(".status-line")!;
    expect(line.textContent).toContain(s.run.headline.succeeded);
    expect(line.textContent).toContain(whenLabel(at(0)));
    expect(line.textContent).toContain(s.run.took("6m19s"));
    expect(line.textContent).toContain(s.run.triggeredBy(s.automation.triggeredBy.gitCommit("cb3347b")));
    const rows = screen.getAllByRole("listitem").filter((li) => li.classList.contains("step-row"));
    expect(rows.map((r) => r.querySelector("b")?.textContent)).toEqual(["on_push", "wait_ci", "deploy"]);
    expect(rows[1]!.textContent).toContain("4m52s");
    // The graph and its side pane are for the other view.
    expect(screen.queryByText(s.run.selectNode)).toBeNull();
  });

  it("collapses nodes of branches the run did not take into one grey line, not red terminated rows", async () => {
    mount(() => jsonResponse(succeeded(deployFlow)));
    const summary = await screen.findByText(s.run.skipped(3, ["ci_failed", "blocked", "backup_failed"].join(s.punct.list), true));
    expect(document.querySelector(".step-ic.bad")).toBeNull();
    expect(document.querySelector(".pill.bad")).toBeNull();
    const skipped = summary.closest("details")!;
    expect(skipped.open).toBe(false);
    expect(within(skipped).getAllByText(s.nodeStatus.dead)).toHaveLength(3);
    expect(s.nodeStatus.dead).not.toBe("終止");
  });

  it("still shows the failed node of a failed run, open, in red", async () => {
    mount(() => jsonResponse(run([node("fetch", "completed", 0, 4), node("build", "failed", 4, 40, { error: "boom" }), node("notify", "dead", 40, 41)])));
    const row = (await screen.findByText("build")).closest("li")!;
    expect(row.classList.contains("bad")).toBe(true);
    expect((row.querySelector("details") as HTMLDetailsElement).open).toBe(true);
    expect(within(row).getByText("boom")).toBeTruthy();
    expect(document.querySelectorAll(".step-ic.bad")).toHaveLength(1);
    expect(screen.getByText(s.run.skipped(1, "notify", false))).toBeTruthy();
  });

  it("keeps the raw trigger event in the technical details, folded", async () => {
    mount(() => jsonResponse(succeeded(deployFlow)));
    await screen.findByText("deploy");
    const details = screen.getByText(s.common.technicalDetails).closest("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getByText(/"commit": "cb3347be512f6eca"/)).toBeTruthy();
  });

  it("switches to the graph view and back, keeping the choice in the URL", async () => {
    const router = createMemoryRouter([{ path: "/runs/:id", element: <RunDetailPage /> }], { initialEntries: ["/runs/run-0001-aaaa"] });
    vi.stubGlobal("fetch", async (req: Request) => {
      const path = new URL(req.url).pathname;
      if (path === "/api/v1/runs/run-0001-aaaa") return jsonResponse(succeeded(deployFlow));
      return jsonResponse({ items: [] });
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("button", { name: s.run.views.steps })).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: s.run.views.graph }));
    await waitFor(() => expect(router.state.location.search).toBe("?view=graph"));
    expect(await screen.findByText(s.run.selectNode)).toBeTruthy();
    expect(screen.getByRole("group", { name: s.chart.gantt.title })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.run.views.steps }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByText("wait_ci")).toBeTruthy();
  });

  it("resumes a waiting step from the list", async () => {
    const suspended = node("approve", "suspended", 0, 0, { finishedAt: undefined, suspendKey: "key-1" });
    const writes = mount(() => jsonResponse({ ...run([suspended]), status: "suspended", finishedAt: undefined }));
    await userEvent.click(await screen.findByRole("button", { name: s.run.resume }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: s.run.resume }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({ path: "/api/v1/runs/run-0001-aaaa/nodes/approve/resume", body: { key: "key-1" } });
  });
});
});
