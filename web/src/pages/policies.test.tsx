import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PolicySummary, RunSummary } from "../api/types";
import { whenLabel } from "../lib/automation";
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
  managedBy: null,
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

const failedAt = daysBack(3);
const okAt = daysBack(0, 0);
const policies = [
  policy("konata-key-check", { deployed: false, deployedVersion: null, latestVersion: 2 }),
  policy("pleiades-backup", { triggers: [{ id: "t", type: "trigger.cron", props: { schedule: "30 3 * * *" } }], lastRun: { id: "r-ok", status: "succeeded", mode: "live", createdAt: okAt } }),
  policy("health-alert", { triggers: [{ id: "t", type: "trigger.signal", props: { kinds: ["health.changed"] } }] }),
  policy("lcm-auto-deploy", { triggers: [{ id: "t", type: "trigger.git", props: {} }], lastRun: { id: "r-bad", status: "failed", mode: "live", createdAt: failedAt } }),
];
const runs = [run("r-ok", "pleiades-backup", "succeeded", okAt), run("r-ok2", "pleiades-backup", "succeeded", daysBack(1)), run("r-bad", "lcm-auto-deploy", "failed", failedAt)];

function mount(entry = "/automation/policies") {
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/v1/policies") return jsonResponse({ items: policies, nextCursor: null });
    if (url.pathname === "/api/v1/runs") return jsonResponse({ items: runs, nextCursor: null });
    return jsonResponse({ items: [], nextCursor: null });
  });
  const router = createMemoryRouter([{ path: "/automation/:tab?", element: <AutomationPage /> }], { initialEntries: [entry] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const names = () => [...document.querySelectorAll(".card .card-head h3")].map((h) => h.textContent);
const cardOf = (name: string) => screen.getByRole("link", { name }).closest(".card") as HTMLElement;

afterEach(() => vi.unstubAllGlobals());

describe("automation policies", () => {
  it("lists a card per policy: failing first, running ones next, not enabled ones last", async () => {
    mount();
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    expect(names()).toEqual(["lcm-auto-deploy", "pleiades-backup", "health-alert", "konata-key-check"]);
  });

  it("says in plain words what starts a policy and how its last run went", async () => {
    mount();
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    const bad = cardOf("lcm-auto-deploy");
    expect(bad.textContent).toContain(s.policies.states.failed);
    expect(bad.textContent).toContain(s.automation.trigger.git);
    expect(bad.textContent).toContain(whenLabel(failedAt));
    expect(bad.textContent).not.toContain("trigger.git");
    const backup = cardOf("pleiades-backup");
    expect(backup.textContent).toContain(s.policies.states.lastRun(s.runStatus.succeeded));
    expect(backup.textContent).toContain(s.automation.trigger.daily("03:30"));
    expect(backup.textContent).toContain(s.automation.weekRuns(2));
    const health = cardOf("health-alert");
    expect(health.textContent).toContain(s.policies.states.enabled);
    expect(health.textContent).toContain(s.automation.trigger.signals.health);
    expect(health.textContent).toContain(s.automation.neverRun);
  });

  it("links a failing policy to its failed run and says so for one that is not enabled", async () => {
    mount();
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    const bad = cardOf("lcm-auto-deploy");
    expect(within(bad).getByRole("link", { name: s.automation.viewFailure }).getAttribute("href")).toBe("/automation/runs/r-bad");
    const draft = cardOf("konata-key-check");
    expect(draft.textContent).toContain(s.policies.states.draft);
    expect(draft.textContent).toContain(s.policies.facts.draftVersion(2));
    expect(within(draft).queryByRole("img")).toBeNull();
    expect(within(draft).queryByRole("link", { name: s.automation.viewFailure })).toBeNull();
  });

  it("draws seven squares per policy, marking the days with a success or a failure", async () => {
    mount();
    await screen.findByRole("link", { name: "pleiades-backup" });
    const backup = cardOf("pleiades-backup");
    const cells = [...within(backup).getByRole("img", { name: s.automation.week.label }).querySelectorAll("i")];
    expect(cells.map((c) => c.className)).toEqual(["none", "none", "none", "none", "none", "ok", "ok"]);
    const bad = cardOf("lcm-auto-deploy");
    expect([...bad.querySelectorAll(".week i")].map((c) => c.className)).toEqual(["none", "none", "none", "bad", "none", "none", "none"]);
  });

  it("opens the current state in one sentence", async () => {
    mount();
    const line = await screen.findByRole("status");
    expect(line.textContent).toContain(s.automation.status.failing(1));
    expect(line.textContent).toContain(s.automation.status.weekRuns(3));
  });

  it("offers a template and a new policy from the head, and asks for the name first", async () => {
    mount();
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    expect(screen.getByRole("button", { name: s.templates.fromTemplate })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.automation.create }));
    expect(within(screen.getByRole("dialog")).getByLabelText(s.policies.newName)).toBeTruthy();
  });

  it("sends an unknown tab to the policies", async () => {
    const router = mount("/automation/nowhere");
    await screen.findByRole("link", { name: "lcm-auto-deploy" });
    expect(router.state.location.pathname).toBe("/automation/policies");
  });
});
