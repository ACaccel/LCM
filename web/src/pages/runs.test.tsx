import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PolicySummary, RunSummary } from "../api/types";
import { ToastProvider } from "../components/toast";
import { s } from "../strings";
import { jsonResponse } from "./resource/test-fixtures";
import { RunsTab } from "./runs";

/** Today at `hour`, so rows fall in the default "today" range whatever day the test runs. */
const todayAt = (hour: number, back = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - back);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

const failed: RunSummary = {
  id: "run-0001-aaaa",
  policy: "deploy-web",
  version: 3,
  status: "failed",
  mode: "live",
  triggerNode: "start",
  error: "health check timed out after 5m",
  createdAt: todayAt(1),
  startedAt: todayAt(1),
  finishedAt: new Date(Date.parse(todayAt(1)) + 5 * 60_000).toISOString(),
};
const ok = (id: string, over: Partial<RunSummary> = {}): RunSummary => ({ ...failed, id, status: "succeeded", error: "", ...over });

const policy: PolicySummary = {
  name: "deploy-web",
  labels: {},
  latestVersion: 3,
  deployedVersion: 3,
  deployed: true,
  paused: false,
  deployedAt: null,
  updatedAt: "2026-11-01T00:00:00Z",
  triggers: [{ id: "start", type: "trigger.git", props: {} }],
  targets: [],
  notifications: [],
  recentRuns: [],
  lastRun: null,
  relation: null,
};

afterEach(() => vi.unstubAllGlobals());

function mount(runs: (url: URL) => Response | Promise<Response>, entry = "/runs", policies: PolicySummary[] = [policy]) {
  const reads: URLSearchParams[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/v1/locks") return jsonResponse({ items: [], nextCursor: null });
    if (url.pathname.startsWith("/api/v1/runs/")) return jsonResponse({ error: { code: "not_found", message: "missing", details: {} } }, 404);
    reads.push(url.searchParams);
    return runs(url);
  });
  const router = createMemoryRouter([{ path: "/runs", element: <RunsTab policies={policies} /> }], { initialEntries: [entry] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { router, reads };
}
const page = (items: RunSummary[], nextCursor: string | null = null) => jsonResponse({ items, nextCursor });
const openFilter = () => userEvent.click(screen.getByText(`${s.common.filter} ▾`));
const rowOf = (name: string | RegExp) => screen.getByRole("button", { name }).closest("tr")!;

describe("run list filters", () => {
  it("reads the filters from the URL, writes changes back and keeps the chip in step", async () => {
    const { router, reads } = mount(() => page([failed]), "/runs?policy=deploy-web&status=failed&status=interrupted");
    expect(await screen.findByRole("button", { name: s.runs.rowLabel("deploy-web") })).toBeTruthy();
    expect(reads[0]?.get("policy")).toBe("deploy-web");
    expect(reads[0]?.getAll("status")).toEqual(["failed", "interrupted"]);
    expect(screen.getByRole("button", { name: new RegExp(`^${s.runs.chips.failed}`) }).getAttribute("aria-pressed")).toBe("true");
    await openFilter();
    expect((screen.getByLabelText(s.runs.filterPolicy) as HTMLSelectElement).value).toBe("deploy-web");
    expect((screen.getByRole("checkbox", { name: s.runStatus.failed }) as HTMLInputElement).checked).toBe(true);

    await userEvent.click(screen.getByRole("checkbox", { name: s.runStatus.running }));
    await waitFor(() => expect(router.state.location.search).toContain("status=running"));
    expect(router.state.location.search).toContain("policy=deploy-web");

    await userEvent.selectOptions(screen.getByLabelText(s.runs.filterPolicy), "");
    await waitFor(() => expect(router.state.location.search).not.toContain("policy="));
  });

  it("has quick chips for failed, running and waiting runs, and one to clear them", async () => {
    const { router } = mount(() => page([failed]));
    await screen.findByRole("button", { name: s.runs.rowLabel("deploy-web") });
    const chip = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });
    expect(chip(s.runs.chips.all).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(chip(s.runs.chips.failed));
    await waitFor(() => expect(router.state.location.search).toBe("?status=failed&status=interrupted"));
    await userEvent.click(chip(s.runs.chips.running));
    await waitFor(() => expect(router.state.location.search).toBe("?status=running"));
    await userEvent.click(chip(s.runs.chips.waiting));
    await waitFor(() => expect(router.state.location.search).toBe("?status=queued&status=suspended"));
    await userEvent.click(chip(s.runs.chips.all));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("keeps a policy from the URL selectable although it is not deployed any more", async () => {
    mount(() => page([]), "/runs?policy=retired-policy");
    await openFilter();
    expect((screen.getByLabelText(s.runs.filterPolicy) as HTMLSelectElement).value).toBe("retired-policy");
  });

  it("answers a resource through the policies that concern it, and clears it again", async () => {
    const { router, reads } = mount(
      (url) => {
        if (url.pathname === "/api/v1/policies") return jsonResponse({ items: [{ ...policy, relation: { kind: "acts", types: ["lifecycle.deploy"] } }, { ...policy, name: "other", relation: null }], nextCursor: null });
        return page([failed, ok("run-0002-bbbb", { policy: "other" })]);
      },
      "/runs?resource=web",
    );
    expect(await screen.findByRole("button", { name: s.runs.rowLabel("deploy-web") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: s.runs.rowLabel("other") })).toBeNull();
    expect(reads.some((r) => r.get("resource") === "web")).toBe(true);
    expect(screen.getByText(s.runs.forResource("web"))).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.runs.clearResource }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByRole("button", { name: s.runs.rowLabel("other") })).toBeTruthy();
  });

  it("limits the list to a time range, loading older pages until the range is covered", async () => {
    const cursors: (string | null)[] = [];
    const { router } = mount(
      (url) => {
        if (url.pathname !== "/api/v1/runs") return page([]);
        cursors.push(url.searchParams.get("cursor"));
        return url.searchParams.get("cursor") ? page([ok("old", { createdAt: todayAt(12, 20) })]) : page([ok("new", { createdAt: todayAt(0) })], "c1");
      },
      "/runs?range=7d",
    );
    await waitFor(() => expect(cursors).toContain("c1"));
    await waitFor(() => expect(screen.getAllByRole("button", { name: s.runs.rowLabel("deploy-web") })).toHaveLength(1));
    expect(router.state.location.search).toBe("?range=7d");
    await openFilter();
    expect((screen.getByRole("combobox", { name: s.runs.filterRange }) as HTMLSelectElement).value).toBe("7d");
  });
});

describe("run list rows", () => {
  it("shows a spinner while loading and the empty note when no run matches", async () => {
    mount(() => page([]));
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    expect(await screen.findByText(s.runs.emptyNone)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("reports a failed read and loads again on retry", async () => {
    let failing = true;
    mount(() => (failing ? jsonResponse({ error: { code: "unavailable", message: "Runs unavailable", details: {} } }, 503) : page([failed])));
    expect((await screen.findByRole("alert")).textContent).toContain("Runs unavailable");
    failing = false;
    await userEvent.click(screen.getByRole("button", { name: s.common.retry }));
    expect(await screen.findByRole("button", { name: s.runs.rowLabel("deploy-web") })).toBeTruthy();
  });

  it("folds consecutive successes of a policy into one row with a count and keeps each failure apart", async () => {
    mount(() =>
      page([
        ok("s3", { createdAt: todayAt(5) }),
        ok("s2", { createdAt: todayAt(4) }),
        ok("s1", { createdAt: todayAt(3) }),
        { ...failed, id: "f1", createdAt: todayAt(2) },
        ok("s0", { createdAt: todayAt(1) }),
      ]),
    );
    await screen.findByText(s.runs.streak(3));
    const body = document.querySelectorAll("tbody tr");
    // One folded row, the failure and the older success.
    expect(body).toHaveLength(3);
    expect(body[0]!.textContent).toContain(s.runs.streak(3));
    expect(body[1]!.textContent).toContain(s.runStatus.failed);

    await userEvent.click(within(body[0] as HTMLElement).getByRole("button", { name: s.runs.expand("deploy-web") }));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(6);
    expect(document.querySelectorAll("tr.au-child")).toHaveLength(3);
  });

  it("names the trigger in plain words, marks dry runs and says how long a running run has been going", async () => {
    const running: RunSummary = { ...failed, id: "live", status: "running", error: "", createdAt: todayAt(3), startedAt: new Date(Date.now() - 125_000).toISOString(), finishedAt: undefined };
    mount(() => page([running, { ...failed, id: "dry-1", mode: "dry", createdAt: todayAt(2) }, ok("done", { createdAt: todayAt(0) })]));
    await screen.findByText(s.runs.dry);
    const rows = [...document.querySelectorAll<HTMLElement>("tbody tr")];
    expect(rows[0]!.textContent).toContain(s.automation.trigger.git("main"));
    expect(rows[0]!.textContent).toContain("已持續");
    expect(rows[1]!.textContent).toContain(s.runs.dry);
    // A finished run shows its duration.
    expect(rows[2]!.textContent).toContain("5");
    expect(rows[2]!.textContent).not.toContain("已持續");
  });

  it("opens a run in the drawer through ?run= and keeps the other filters", async () => {
    const { router } = mount(() => page([failed]), "/runs?policy=deploy-web");
    await userEvent.click(await screen.findByRole("button", { name: s.runs.rowLabel("deploy-web") }));
    await waitFor(() => expect(router.state.location.search).toBe("?policy=deploy-web&run=run-0001-aaaa"));
    expect(await screen.findByRole("complementary")).toBeTruthy();
    expect(rowOf(s.runs.rowLabel("deploy-web")).className).toContain("sel");
  });

  it("pages with the cursor and keeps the loaded rows", async () => {
    const cursors: (string | null)[] = [];
    mount((url) => {
      if (url.searchParams.has("status")) return page([]);
      cursors.push(url.searchParams.get("cursor"));
      return url.searchParams.get("cursor") ? page([{ ...failed, id: "f2", policy: "backup-db", createdAt: todayAt(0) }]) : page([failed], "c1");
    });
    await waitFor(() => expect(screen.getAllByRole("button", { name: /deploy-web|backup-db/ })).toHaveLength(2));
    expect(cursors).toEqual([null, "c1"]);
  });
});
