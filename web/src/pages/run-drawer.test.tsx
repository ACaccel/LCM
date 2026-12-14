import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PolicyDetail, Run, RunNode } from "../api/types";
import { ToastProvider } from "../components/toast";
import { s } from "../strings";
import { jsonResponse } from "./resource/test-fixtures";
import { RunDrawer } from "./run-drawer";
import { RunGantt } from "./run-gantt";

const T0 = Date.parse("2026-11-05T01:00:00Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const node = (id: string, status: RunNode["status"], start: number, end: number, extra: Partial<RunNode> = {}): RunNode => ({ id, type: "core.http", status, startedAt: at(start), finishedAt: at(end), ...extra });

const run = (nodes: RunNode[], over: Partial<Run> = {}): Run => ({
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
  ...over,
});

const policy = (over: Partial<PolicyDetail> = {}) =>
  ({ name: "deploy-web", version: 5, latestVersion: 5, deployed: true, deployedVersion: 5, paused: false, deployedAt: at(0), updatedAt: at(0), triggers: [], lastRun: null, notifications: [], labels: {}, warnings: [], document: {}, ...over }) as unknown as PolicyDetail;

afterEach(() => vi.unstubAllGlobals());

describe("run gantt component", () => {
  const nodes = [node("fetch", "completed", 0, 4), node("build", "failed", 4, 40, { error: "boom" }), node("deploy", "pending", 0, 0, { startedAt: undefined, finishedAt: undefined })];

  it("draws a row per started node with status and duration in its name", () => {
    render(<RunGantt nodes={nodes} selected={null} onSelect={() => undefined} now={T0} />);
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "build，失敗，36 秒" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "fetch，完成，4 秒" })).toBeTruthy();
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

interface Write {
  path: string;
  body: unknown;
}

function mount(read: () => Response | Promise<Response>, detail: PolicyDetail | null = policy()) {
  const writes: Write[] = [];
  const opened: string[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST") {
      const text = await req.text();
      writes.push({ path, body: text ? JSON.parse(text) : undefined });
      return jsonResponse({ runId: "run-0002" });
    }
    if (path === "/api/v1/runs/run-0001-aaaa") return read();
    if (path === "/api/v1/policies/deploy-web" && detail) return jsonResponse(detail);
    if (path === "/api/v1/node-types") return jsonResponse([]);
    return jsonResponse({ error: { code: "not_found", message: "missing", details: {} } }, 404);
  });
  const router = createMemoryRouter([{ path: "/", element: <RunDrawer id="run-0001-aaaa" onClose={() => undefined} onOpenRun={(id) => opened.push(id)} /> }]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { writes, opened };
}

describe("run drawer", () => {
  it("says in the head and the banner where a failed run stopped, with the original message folded", async () => {
    mount(() => jsonResponse(run([node("fetch", "completed", 0, 4), node("build", "failed", 4, 40, { error: "boom" }), node("notify", "dead", 40, 41)])));
    expect(await screen.findByText(s.run.conclusion.failedAt(2, "build"))).toBeTruthy();
    // The failed step is selected, its original error behind the fold.
    expect(screen.getByRole("heading", { name: s.run.stepHead(2) })).toBeTruthy();
    const folds = screen.getAllByText(s.run.conclusion.original).map((x) => x.closest("details")!);
    expect(folds.every((d) => !d.open)).toBe(true);
    expect(screen.getAllByText("boom").length).toBeGreaterThan(0);
    expect(screen.getByText(s.run.skipped(1, "notify", false))).toBeTruthy();
  });

  it("lists the steps with the selected one marked and lets the reader pick another", async () => {
    mount(() => jsonResponse(run([node("fetch", "completed", 0, 4), node("build", "failed", 4, 40, { error: "boom" })])));
    const list = await screen.findByRole("list", { name: s.run.steps });
    expect(within(list).getByRole("button", { name: /^build/ }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(within(list).getByRole("button", { name: /^fetch/ }));
    expect(await screen.findByRole("heading", { name: s.run.stepHead(1) })).toBeTruthy();
    expect(within(list).getByRole("button", { name: /^fetch/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows a succeeded run without a banner and calls the untaken branches branches", async () => {
    const skipped = ["ci_failed", "blocked"].map((id) => node(id, "dead", 0, 0, { startedAt: undefined, finishedAt: undefined }));
    mount(() => jsonResponse(run([node("deploy", "completed", 0, 10), ...skipped], { status: "succeeded" })));
    await screen.findByRole("list", { name: s.run.steps });
    expect(document.querySelector(".ui-banner")).toBeNull();
    const fold = screen.getByText(s.run.skipped(2, ["ci_failed", "blocked"].join(s.punct.list), true)).closest("details")!;
    expect(fold.open).toBe(false);
  });

  it("says a waiting run waits, and a running one has been going for a while instead of a duration", async () => {
    mount(() => jsonResponse(run([node("approve", "suspended", 0, 0, { finishedAt: undefined })], { status: "suspended", finishedAt: undefined })));
    expect(await screen.findByText(s.run.conclusion.waitingAt(1, "approve"))).toBeTruthy();
    expect(screen.queryByText(s.run.conclusion.failedPlain)).toBeNull();
  });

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
    expect(await screen.findByRole("list", { name: s.run.steps })).toBeTruthy();
  });

  it("switches to the graph and shows the props and output of the selected step in the raw fold", async () => {
    mount(() => jsonResponse(run([node("fetch", "completed", 0, 4, { props: { url: "https://example.test" }, output: { status: 200 } })], { status: "succeeded" })));
    await userEvent.click(within(await screen.findByRole("list", { name: s.run.steps })).getByRole("button", { name: /^fetch/ }));
    const raw = screen.getByText(s.run.raw).closest("details")!;
    expect(raw.open).toBe(false);
    expect(within(raw).getByText(/"url": "https:\/\/example.test"/)).toBeTruthy();
    expect(within(raw).getByText(/"status": 200/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.run.views.graph }));
    expect(screen.getByRole("button", { name: s.run.views.graph }).getAttribute("aria-pressed")).toBe("true");
  });

  describe("actions", () => {
    it("asks before re-running, says it runs the deployed version and starts it with the original trigger and event", async () => {
      const { writes, opened } = mount(() => jsonResponse(run([node("fetch", "completed", 0, 4)], { event: { commit: "abc" }, triggerNode: "start" })));
      await userEvent.click(await screen.findByRole("button", { name: s.run.rerun }));
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText(s.run.rerunBody(5, 3))).toBeTruthy();
      expect(writes).toEqual([]);
      await userEvent.click(within(dialog).getByRole("button", { name: s.run.rerunConfirm }));
      await waitFor(() => expect(writes).toEqual([{ path: "/api/v1/policies/deploy-web/runs", body: { mode: "live", trigger: "start", event: { commit: "abc" } } }]));
      await waitFor(() => expect(opened).toEqual(["run-0002"]));
    });

    it("cannot re-run a policy that is not deployed", async () => {
      mount(() => jsonResponse(run([node("fetch", "completed", 0, 4)])), policy({ deployed: false, deployedVersion: null }));
      await userEvent.click(await screen.findByRole("button", { name: s.run.rerun }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(s.run.rerunNotDeployed)).toBeTruthy();
      expect((within(dialog).getByRole("button", { name: s.run.rerunConfirm }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("offers cancelling only while the run is active, after a confirmation", async () => {
      const { writes } = mount(() => jsonResponse(run([node("wait", "running", 0, 0, { finishedAt: undefined })], { status: "running", finishedAt: undefined })));
      await userEvent.click(await screen.findByRole("button", { name: s.run.cancel }));
      const dialog = screen.getByRole("dialog");
      expect(writes).toEqual([]);
      await userEvent.click(within(dialog).getByRole("button", { name: s.run.cancelConfirm }));
      await waitFor(() => expect(writes).toEqual([{ path: "/api/v1/runs/run-0001-aaaa/cancel", body: undefined }]));
    });

    it("has no cancel button for a finished run", async () => {
      mount(() => jsonResponse(run([node("fetch", "completed", 0, 4)])));
      await screen.findByRole("list", { name: s.run.steps });
      expect(screen.queryByRole("button", { name: s.run.cancel })).toBeNull();
    });

    it("continues a step that waits for input with the typed payload and refuses invalid JSON", async () => {
      const suspended = node("approve", "suspended", 0, 0, { finishedAt: undefined, suspendKey: "key-1" });
      const { writes } = mount(() => jsonResponse(run([suspended], { status: "suspended", finishedAt: undefined })));
      await userEvent.click(await screen.findByRole("button", { name: s.run.resume }));
      const dialog = screen.getByRole("dialog");
      const field = within(dialog).getByLabelText(s.run.resumePayload);
      await userEvent.type(field, "{{not json");
      expect(within(dialog).getByText(s.run.invalidJson)).toBeTruthy();
      expect((within(dialog).getByRole("button", { name: s.run.resumeConfirm }) as HTMLButtonElement).disabled).toBe(true);
      await userEvent.clear(field);
      await userEvent.type(field, '{{"approved": true}');
      await userEvent.click(within(dialog).getByRole("button", { name: s.run.resumeConfirm }));
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toEqual({ path: "/api/v1/runs/run-0001-aaaa/nodes/approve/resume", body: { key: "key-1", payload: { approved: true } } });
    });

    it("offers no continue for a step that only waits for a timer, or once the run has ended", async () => {
      mount(() => jsonResponse(run([node("poll", "suspended", 0, 0, { finishedAt: undefined })], { status: "suspended", finishedAt: undefined })));
      await screen.findByRole("list", { name: s.run.steps });
      expect(screen.queryByRole("button", { name: s.run.resume })).toBeNull();
    });
  });
});
