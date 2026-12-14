import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ToastProvider } from "../components/toast";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PolicySummary, RunSummary } from "../api/types";
import { s } from "../strings";
import { AutomationPage } from "./automation";
import { jsonResponse } from "./resource/test-fixtures";

const policy = (name: string, over: Partial<PolicySummary> = {}): PolicySummary => ({
  name,
  labels: {},
  latestVersion: 1,
  deployedVersion: 1,
  deployed: true,
  paused: false,
  deployedAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  triggers: [],
  targets: [],
  lastRun: null,
  notifications: [],
  recentRuns: [],
  relation: null,
  ...over,
});

const daysBack = (n: number, hour = 10) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const run = (id: string, name: string, status: RunSummary["status"], createdAt: string): RunSummary => ({ id, policy: name, version: 1, status, mode: "live", triggerNode: "t", createdAt, startedAt: createdAt, finishedAt: createdAt });

/** Seven days, today last, with the given counts on the days counted back from today. */
const week = (counts: Record<number, [number, number]>): PolicySummary["recentRuns"] =>
  Array.from({ length: 7 }, (_, i) => {
    const [succeeded, failed] = counts[6 - i] ?? [0, 0];
    return { day: `2026-12-${String(i + 1).padStart(2, "0")}`, succeeded, failed };
  });

const failedAt = daysBack(3);
const okAt = daysBack(0, 0);
const policies = [
  policy("konata-key-check", { deployed: false, deployedVersion: null, latestVersion: 2 }),
  policy("pleiades-backup", { triggers: [{ id: "t", type: "trigger.cron", props: { schedule: "30 3 * * *" } }], lastRun: { id: "r-ok", status: "succeeded", mode: "live", createdAt: okAt }, notifications: [{ node: "tell", kind: "discord", destination: "ops-hook" }], recentRuns: week({ 0: [1, 0], 1: [1, 0] }) }),
  policy("health-alert", { triggers: [{ id: "t", type: "trigger.signal", props: { kinds: ["health.changed"] } }] }),
  policy("lcm-auto-deploy", { triggers: [{ id: "t", type: "trigger.git", props: { branch: "main" } }], lastRun: { id: "r-bad", status: "failed", mode: "live", createdAt: failedAt }, recentRuns: week({ 3: [0, 1] }) }),
];
const runs = [run("r-ok", "pleiades-backup", "succeeded", okAt), run("r-ok2", "pleiades-backup", "succeeded", daysBack(1)), run("r-bad", "lcm-auto-deploy", "failed", failedAt)];

function mount(entry = "/automation/policies") {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    urls.push(url);
    if (url.pathname === "/api/v1/policies") return jsonResponse({ items: policies, nextCursor: null });
    if (url.pathname === "/api/v1/runs") return jsonResponse({ items: runs, nextCursor: null });
    return jsonResponse({ items: [], nextCursor: null });
  });
  const router = createMemoryRouter([{ path: "/automation/:tab?", element: <AutomationPage /> }], { initialEntries: [entry] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { router, urls };
}

const rowNames = () => [...document.querySelectorAll("tbody tr .name")].map((e) => e.textContent);
const rowOf = (name: string) => screen.getByRole("link", { name }).closest("tr") as HTMLElement;

afterEach(() => vi.unstubAllGlobals());

describe("automation policies", () => {
  it("lists a row per policy: failing first, running ones next, paused and not enabled ones last", async () => {
    mount();
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    expect(rowNames()).toEqual(["lcm-auto-deploy", "pleiades-backup", "health-alert", "konata-key-check"]);
  });

  it("says in plain words what starts a policy, how its last run went and the status", async () => {
    mount();
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    const bad = rowOf("lcm-auto-deploy");
    expect(bad.textContent).toContain(s.ui.status.warn);
    expect(bad.textContent).toContain(s.policies.reason.failed);
    expect(bad.textContent).toContain(s.automation.trigger.git("main"));
    expect(bad.textContent).not.toContain("trigger.git");
    expect(within(bad).getByRole("link", { name: new RegExp(s.ui.status.failed) }).getAttribute("href")).toBe("/automation/runs?run=r-bad");
    const backup = rowOf("pleiades-backup");
    expect(backup.textContent).toContain(s.automation.trigger.daily("03:30"));
    expect(backup.textContent).toContain(s.ui.status.succeeded);
    const health = rowOf("health-alert");
    expect(health.textContent).toContain(s.policies.neverRun);
    const draft = rowOf("konata-key-check");
    expect(draft.textContent).toContain(s.policies.status.draft);
    expect(draft.textContent).toContain(s.policies.reason.draft);
  });

  it("names where notifications go on the row without showing an address", async () => {
    mount();
    await screen.findByRole("link", { name: "pleiades-backup" });
    expect(rowOf("pleiades-backup").textContent).toContain(s.policies.reason.notifies(s.automation.notify["discord"]!));
  });

  it("draws seven bars per policy from the server's counts, marking the days with a success or a failure", async () => {
    mount();
    await screen.findByRole("link", { name: "pleiades-backup" });
    const bars = (name: string) => [...within(rowOf(name)).getByRole("img", { name: s.automation.week.label }).querySelectorAll("i")].map((i) => i.className);
    expect(bars("pleiades-backup")).toEqual(["none", "none", "none", "none", "none", "ok", "ok"]);
    expect(bars("lcm-auto-deploy")).toEqual(["none", "none", "none", "bad", "none", "none", "none"]);
  });

  it("asks the server for the days in the browser's time zone", async () => {
    const urls = mount().urls;
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    expect(urls.some((u) => u.pathname === "/api/v1/policies" && u.searchParams.get("tz") === Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(true);
  });

  it("opens with the state of the section in one sentence", async () => {
    mount();
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    const head = document.querySelector(".ui-sum")!;
    expect(head.textContent).toContain(s.automation.status.policies(4));
    expect(head.textContent).toContain(s.automation.status.failing(1));
    expect(head.textContent).toContain(s.automation.status.weekRuns(3));
  });

  it("filters by chip and by search text, and keeps both in the URL", async () => {
    const router = mount().router;
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${s.policies.chips.problems}`) }));
    expect(rowNames()).toEqual(["lcm-auto-deploy"]);
    await waitFor(() => expect(router.state.location.search).toBe("?filter=problems"));
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${s.policies.chips.notifies}`) }));
    expect(rowNames()).toEqual(["pleiades-backup"]);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${s.policies.chips.all}`) }));
    await userEvent.type(screen.getByRole("searchbox", { name: s.policies.search }), "alert");
    expect(rowNames()).toEqual(["health-alert"]);
    await waitFor(() => expect(router.state.location.search).toBe("?q=alert"));
    await userEvent.clear(screen.getByRole("searchbox", { name: s.policies.search }));
    await userEvent.type(screen.getByRole("searchbox", { name: s.policies.search }), "zzz");
    expect(await screen.findByText(s.policies.empty.noMatch)).toBeTruthy();
  });

  it("offers a template and a new policy from the head, and asks for the name first", async () => {
    mount();
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    expect(screen.getByRole("button", { name: s.templates.fromTemplate })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.policies.createAction }));
    expect(within(screen.getByRole("dialog")).getByLabelText(s.policies.newName)).toBeTruthy();
  });

  it("sends the row menu to the editor, the filtered runs, and a manual run only for a deployed policy", async () => {
    const router = mount().router;
    await screen.findByRole("link", { name: "konata-key-check" });
    await userEvent.click(within(rowOf("konata-key-check")).getByRole("button", { name: s.policies.row.label("konata-key-check") }));
    expect((screen.getByRole("menuitem", { name: new RegExp(s.policies.row.run) }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(within(rowOf("lcm-auto-deploy")).getByRole("button", { name: s.policies.row.label("lcm-auto-deploy") }));
    await userEvent.click(screen.getByRole("menuitem", { name: s.policies.row.runs }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/automation/runs"));
    expect(router.state.location.search).toBe("?policy=lcm-auto-deploy&range=30d");
  });

  it("sends an unknown tab to the policies", async () => {
    const router = mount("/automation/nowhere").router;
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    expect(router.state.location.pathname).toBe("/automation/policies");
  });
});
