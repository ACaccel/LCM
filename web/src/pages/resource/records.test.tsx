import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "../../api/types";
import { ToastProvider } from "../../components/toast";
import { RecordsTab } from "./records";
import { freshMachine, jsonResponse, resourceFixture } from "./test-fixtures";

const entry = (over: Partial<TimelineEntry>): TimelineEntry => ({
  id: 1,
  resource: "web",
  time: new Date().toISOString(),
  kind: "deployment",
  summary: "",
  summaryMessage: { code: "", params: {}, message: "" },
  data: {},
  ref: "",
  ...over,
});

const deployment = {
  id: 12,
  resource: "web",
  action: "deploy",
  version: "abcdef0123456789",
  previousVersion: "1234567890abcdef",
  startedAt: new Date().toISOString(),
  finishedAt: new Date().toISOString(),
  outcome: "succeeded",
  actor: { kind: "user", id: "u", name: "admin" },
  runId: "",
  error: "",
  logExcerpt: "build ok\nrestarted",
};

const entries: TimelineEntry[] = [
  entry({ id: 2, kind: "deployment", ref: "12", summaryMessage: { code: "", params: {}, message: "Deployed abcdef0" }, data: { deploymentId: 12, outcome: "succeeded", actor: "admin" } }),
  entry({ id: 1, kind: "health.changed", ref: "h1", time: new Date(Date.now() - 60_000).toISOString(), summaryMessage: { code: "", params: {}, message: "web went down" }, data: { health: "down" } }),
];

function Where() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}
const where = () => document.querySelector("output")?.textContent;

function setup(entry0: string, onRollback = vi.fn(), type: "service" | "machine" = "service") {
  const timelineReads: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/timeline")) {
      timelineReads.push(url);
      return jsonResponse({ items: entries, nextCursor: null });
    }
    if (url.pathname.endsWith("/deployments")) return jsonResponse({ items: [deployment], nextCursor: null });
    return jsonResponse({ items: [], nextCursor: null });
  });
  const base = resourceFixture({ name: "web" });
  const detail =
    type === "service"
      ? {
          ...base,
          document: { ...base.document, spec: { ...base.document.spec, config: { unit: "web.service", source: { url: "https://example.invalid/web.git" } } } },
          actions: [...base.actions, { ...base.actions[1]!, name: "rollback" as const }],
          service: { deployedVersion: "1234567890abcdef", lastDeployment: null, route: null },
        }
      : freshMachine();
  const router = createMemoryRouter(
    [
      {
        path: "/resources/:name/records",
        element: (
          <>
            <Where />
            <RecordsTab detail={detail} selector={detail.name} onRollback={onRollback} onRestore={vi.fn()} />
          </>
        ),
      },
    ],
    { initialEntries: [entry0] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { timelineReads, onRollback };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("records tab", () => {
  it("lists the records of the range and opens one in the drawer through the address", async () => {
    setup("/resources/web/records");
    const row = (await screen.findByText("Deployed abcdef0")).closest("button")!;
    expect(screen.getByText("web went down")).toBeTruthy();
    await userEvent.click(row);
    expect(where()).toBe("/resources/web/records?record=deployment%3A12");
    const drawer = await screen.findByRole("complementary");
    expect(await within(drawer).findByText("回復到這個版本…")).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: "在稽核日誌查看" }).getAttribute("href")).toBe("/history/audit?target=web");
  });

  it("opens the record named in the address, steps through the list with the arrow keys and closes with Escape", async () => {
    setup("/resources/web/records?record=deployment%3A12");
    await screen.findByRole("complementary");
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(where()).toBe("/resources/web/records?record=health.changed%3Ah1"));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(where()).toBe("/resources/web/records"));
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("hands the version of a deployment record to the rollback", async () => {
    const { onRollback } = setup("/resources/web/records?record=deployment%3A12");
    await userEvent.click(await screen.findByRole("button", { name: "回復到這個版本…" }));
    expect(onRollback).toHaveBeenCalledWith("abcdef0123456789");
    await waitFor(() => expect(where()).toBe("/resources/web/records"));
  });

  it("filters by kind in the address and asks the server only for those kinds", async () => {
    const { timelineReads } = setup("/resources/web/records");
    await screen.findByText("Deployed abcdef0");
    await userEvent.click(screen.getByRole("button", { name: "健康" }));
    expect(where()).toBe("/resources/web/records?kind=health");
    await waitFor(() => expect(timelineReads.at(-1)?.searchParams.get("kinds")).toContain("health.changed"));
    expect(screen.getByRole("button", { name: "健康" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("offers deployment and backup chips for a service only", async () => {
    setup("/resources/web/records");
    expect(await screen.findByRole("button", { name: "部署" })).toBeTruthy();
    cleanup();
    setup("/resources/workstation/records", vi.fn(), "machine");
    await screen.findByRole("button", { name: "健康" });
    expect(screen.queryByRole("button", { name: "部署" })).toBeNull();
  });
});
