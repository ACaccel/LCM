import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PolicySummary, RunSummary } from "../api/types";
import { s } from "../strings";
import { RunList } from "./runs";
import { jsonResponse } from "./resource/test-fixtures";

const failed: RunSummary = {
  id: "run-0001-aaaa",
  policy: "deploy-web",
  version: 3,
  status: "failed",
  mode: "live",
  triggerNode: "start",
  error: "health check timed out after 5m",
  createdAt: "2026-11-05T01:00:00Z",
  startedAt: "2026-11-05T01:00:00Z",
  finishedAt: "2026-11-05T01:05:00Z",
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
  lastRun: null,
  managedBy: null,
  relation: null,
};

afterEach(() => vi.unstubAllGlobals());

function mount(runs: (url: URL) => Response | Promise<Response>, entry = "/runs", policies: PolicySummary[] = [policy]) {
  const reads: URLSearchParams[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    reads.push(new URL(req.url).searchParams);
    return runs(new URL(req.url));
  });
  const router = createMemoryRouter([{ path: "/runs", element: <RunList policies={policies} /> }], { initialEntries: [entry] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, reads };
}
const page = (items: RunSummary[], nextCursor: string | null = null) => jsonResponse({ items, nextCursor });
const openFilter = () => userEvent.click(screen.getByText(`${s.common.filter} ▾`));

describe("run list filters", () => {
  it("reads the filters from the URL, writes changes back and shows the error", async () => {
    const { router, reads } = mount(() => page([failed]), "/runs?policy=deploy-web&status=failed");
    expect(await screen.findByText(failed.error!)).toBeTruthy();
    expect(reads[0]?.get("policy")).toBe("deploy-web");
    expect(reads[0]?.getAll("status")).toEqual(["failed"]);
    expect(screen.getByRole("button", { name: s.runs.chips.failed }).getAttribute("aria-pressed")).toBe("true");
    await openFilter();
    expect((screen.getByLabelText(s.runs.filterPolicy) as HTMLSelectElement).value).toBe("deploy-web");
    expect((screen.getByRole("checkbox", { name: s.runStatus.failed }) as HTMLInputElement).checked).toBe(true);

    await userEvent.click(screen.getByRole("checkbox", { name: s.runStatus.running }));
    await waitFor(() => expect(router.state.location.search).toBe("?policy=deploy-web&status=running&status=failed"));
    await waitFor(() => expect(reads.at(-1)?.getAll("status")).toEqual(["running", "failed"]));

    await userEvent.selectOptions(screen.getByLabelText(s.runs.filterPolicy), "");
    await waitFor(() => expect(router.state.location.search).toBe("?status=running&status=failed"));
  });

  it("has quick chips for failed and running runs, and one to clear them", async () => {
    const { router, reads } = mount(() => page([failed]));
    await screen.findByText(failed.error!);
    expect(screen.getByRole("button", { name: s.runs.chips.all }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: s.runs.chips.failed }));
    await waitFor(() => expect(router.state.location.search).toBe("?status=failed&status=interrupted"));
    await waitFor(() => expect(reads.at(-1)?.getAll("status")).toEqual(["failed", "interrupted"]));
    await userEvent.click(screen.getByRole("button", { name: s.runs.chips.running }));
    await waitFor(() => expect(router.state.location.search).toBe("?status=queued&status=running&status=suspended"));
    await userEvent.click(screen.getByRole("button", { name: s.runs.chips.all }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("keeps a policy from the URL selectable although it is not deployed any more", async () => {
    mount(() => page([]), "/runs?policy=retired-policy");
    await openFilter();
    expect((screen.getByLabelText(s.runs.filterPolicy) as HTMLSelectElement).value).toBe("retired-policy");
  });

  it("limits the list to a time range, loading older pages until the range is covered", async () => {
    const day = (back: number) => {
      const d = new Date();
      d.setDate(d.getDate() - back);
      d.setHours(12, 0, 0, 0);
      return d.toISOString();
    };
    const cursors: (string | null)[] = [];
    const { router } = mount(
      (url) => {
        cursors.push(url.searchParams.get("cursor"));
        return url.searchParams.get("cursor") ? page([ok("old", { createdAt: day(20) })]) : page([ok("new", { createdAt: day(0) })], "c1");
      },
      "/runs?range=7d",
    );
    await waitFor(() => expect(cursors).toEqual([null, "c1"]));
    await waitFor(() => expect(screen.getAllByRole("link", { name: "deploy-web" })).toHaveLength(1));
    expect(router.state.location.search).toBe("?range=7d");
    await openFilter();
    expect((screen.getByLabelText(s.runs.filterRange) as HTMLSelectElement).value).toBe("7d");
  });
});

describe("run list rows", () => {
  it("shows a spinner while loading and the empty note when no run matches", async () => {
    mount(() => page([]));
    expect(screen.getByRole("status")).toBeTruthy();
    expect(await screen.findByText(s.runs.empty)).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("reports a failed read and loads again on retry", async () => {
    let failing = true;
    mount(() => (failing ? jsonResponse({ error: { code: "unavailable", message: "Runs unavailable", details: {} } }, 503) : page([failed])));
    expect((await screen.findByRole("alert")).textContent).toContain("Runs unavailable");
    failing = false;
    await userEvent.click(screen.getByRole("button", { name: s.common.retry }));
    expect(await screen.findByText(failed.error!)).toBeTruthy();
  });

  it("folds consecutive successes of a policy into one row with a count and keeps each failure apart", async () => {
    mount(() =>
      page([
        ok("s3", { createdAt: "2026-11-05T05:00:00Z" }),
        ok("s2", { createdAt: "2026-11-05T04:00:00Z" }),
        ok("s1", { createdAt: "2026-11-05T03:00:00Z" }),
        { ...failed, id: "f1", createdAt: "2026-11-05T02:00:00Z" },
        ok("s0", { createdAt: "2026-11-05T01:00:00Z" }),
      ]),
    );
    await screen.findByText(failed.error!);
    const rows = screen.getAllByRole("listitem").filter((li) => li.classList.contains("run-row"));
    expect(rows).toHaveLength(3);
    const folded = rows[0]!;
    expect(folded.textContent).toContain(s.runs.succeededTimes(3));
    expect(rows[1]!.textContent).toContain(s.runStatus.failed);
    expect(within(rows[1]!).getByRole("link", { name: "deploy-web" }).getAttribute("href")).toBe("/automation/runs/f1");

    await userEvent.click(within(folded).getByText(s.runs.succeededTimes(3)));
    const links = within(folded).getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/automation/runs/s3", "/automation/runs/s2", "/automation/runs/s1"]);
  });

  it("links each run, names its trigger in plain words and marks dry runs", async () => {
    mount(() => page([failed, ok("dry-1", { mode: "dry", createdAt: "2026-11-05T02:00:00Z" })]));
    await screen.findByText(failed.error!);
    const live = screen.getAllByRole("link", { name: "deploy-web" }).map((a) => a.closest("li")!);
    expect(live[0]!.textContent).toContain(s.automation.trigger.git);
    expect(live[0]!.textContent).not.toContain(s.runMode["dry"]!);
    expect(live[1]!.textContent).toContain(s.runMode["dry"]!);
  });

  it("pages with the cursor and keeps the loaded rows", async () => {
    const cursors: (string | null)[] = [];
    mount((url) => {
      cursors.push(url.searchParams.get("cursor"));
      return url.searchParams.get("cursor") ? page([{ ...failed, id: "f2", policy: "backup-db", createdAt: "2026-11-04T01:00:00Z" }]) : page([failed], "c1");
    });
    await userEvent.click(await screen.findByRole("button", { name: s.common.more }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: /deploy-web|backup-db/ })).toHaveLength(2));
    expect(cursors).toEqual([null, "c1"]);
    expect(screen.queryByRole("button", { name: s.common.more })).toBeNull();
  });
});
