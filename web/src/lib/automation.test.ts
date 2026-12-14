import { describe, expect, it } from "vitest";
import type { PolicySummary, RunNode, RunSummary } from "../api/types";
import { s } from "../strings";
import { activeRunCounts, byAttention, firstWaitingNode, notificationText, policyStanding, policyTargets, splitSteps, stepState, triggerText, triggeredBy, triggersText, whenLabel } from "./automation";

describe("trigger text", () => {
  it("says in plain words what starts a policy", () => {
    expect(triggerText({ type: "trigger.git", props: { repo: "x", branch: "main" } })).toBe(s.automation.trigger.git("main"));
    expect(triggerText({ type: "trigger.cron", props: { schedule: "30 3 * * *" } })).toBe(s.automation.trigger.daily("03:30"));
    expect(triggerText({ type: "trigger.cron", props: { schedule: "0 3 * * 1" } })).toBe(s.automation.trigger.weekly("一", "03:00"));
    expect(triggerText({ type: "trigger.cron", props: { schedule: "0 3 */2 * *" } })).toBe(s.automation.trigger.cron("0 3 */2 * *"));
    expect(triggerText({ type: "trigger.signal", props: { kinds: ["health.changed"] } })).toBe(s.automation.trigger.signals.health(s.automation.trigger.subject.any));
    expect(triggerText({ type: "trigger.signal", props: { kinds: ["health.changed"], statuses: ["down"], resources: ["web"] } })).toBe(s.automation.trigger.signals.healthWorse("web"));
    expect(triggerText({ type: "trigger.webhook", props: { name: "x" } })).toBe(s.automation.trigger.webhook);
    expect(triggerText({ type: "trigger.manual", props: {} })).toBe(s.automation.trigger.manual);
    expect(triggerText({ type: "trigger.other", props: {} })).toBe("trigger.other");
  });

  it("joins distinct triggers and falls back to manual", () => {
    const git = { type: "trigger.git", props: {} };
    expect(triggersText([git, git])).toBe(s.automation.trigger.git("main"));
    expect(triggersText([])).toBe(s.automation.trigger.manual);
  });

  it("names the starter of a run, with the commit of a Git push", () => {
    expect(triggeredBy("trigger.git", { commit: "cb3347be512f6eca" })).toBe(s.automation.triggeredBy.gitCommit("cb3347b"));
    expect(triggeredBy("trigger.git", null)).toBe(s.automation.triggeredBy.git);
    expect(triggeredBy("trigger.manual", {})).toBe(s.automation.triggeredBy.manual);
    expect(triggeredBy(undefined, {})).toBe("");
  });
});

describe("when label", () => {
  const now = new Date(2026, 11, 9, 15, 0);
  const at = (day: number, hour = 10) => new Date(2026, 11, day, hour).toISOString();

  it("names today by the word, other days by their date", () => {
    expect(whenLabel(at(9), now)).toBe(`${s.resource.today} 10:00`);
    expect(whenLabel(at(8), now)).not.toContain(s.resource.today);
  });
});

describe("policy order", () => {
  const policy = (name: string, over: Partial<PolicySummary> = {}): PolicySummary => ({
    name,
    labels: {},
    latestVersion: 1,
    deployedVersion: 1,
    deployed: true,
    paused: false,
    deployedAt: null,
    updatedAt: "2026-12-01T00:00:00Z",
    triggers: [],
    targets: [],
    lastRun: null,
    notifications: [],
    recentRuns: [],
    relation: null,
    ...over,
  });
  const last = (status: RunSummary["status"], createdAt: string) => ({ id: "r", status, mode: "live" as const, createdAt });

  it("puts a failed last run first, then the recent ones, then paused and not deployed", () => {
    const list = [
      policy("draft", { deployed: false, deployedVersion: null }),
      policy("paused", { paused: true }),
      policy("old", { lastRun: last("succeeded", "2026-12-01T00:00:00Z") }),
      policy("fresh", { lastRun: last("succeeded", "2026-12-08T00:00:00Z") }),
      policy("broken", { lastRun: last("interrupted", "2026-12-02T00:00:00Z") }),
    ];
    expect([...list].sort(byAttention).map((p) => p.name)).toEqual(["broken", "fresh", "old", "paused", "draft"]);
  });

  it("stands a failed run over a paused policy only while the policy is running", () => {
    expect(policyStanding(policy("a", { lastRun: last("failed", "2026-12-08T00:00:00Z") }))).toBe("failed");
    expect(policyStanding(policy("a", { paused: true, lastRun: last("failed", "2026-12-08T00:00:00Z") }))).toBe("paused");
    expect(policyStanding(policy("a", { deployed: false }))).toBe("draft");
  });

  it("lists acted resources first and falls back to the ones a signal trigger watches", () => {
    expect(policyTargets(policy("a", { targets: [{ node: "x", type: "lifecycle.restart", resource: "web" }, { node: "y", type: "lifecycle.stop", resource: "web" }] }))).toEqual({ names: ["web"], dynamic: false });
    expect(policyTargets(policy("a", { targets: [{ node: "x", type: "lifecycle.restart", resource: null }] }))).toEqual({ names: [], dynamic: true });
    expect(policyTargets(policy("a", { triggers: [{ id: "t", type: "trigger.signal", props: { resources: ["db"] } }] })).names).toEqual(["db"]);
  });

  it("names where notifications go without repeating a destination", () => {
    const list = [
      { node: "a", kind: "discord", destination: "ops-hook" },
      { node: "b", kind: "discord", destination: "ops-hook" },
      { node: "c", kind: "konata", destination: "" },
    ];
    expect(notificationText(list)).toBe([s.editor.summary.notifyItem("Discord", "ops-hook"), s.editor.summary.notifyItem("Konata", "")].join(s.punct.list));
  });
});

describe("step split", () => {
  const node = (id: string, status: RunNode["status"]): RunNode => ({ id, type: "core.http", status });

  it("sets the nodes of branches the run did not take apart", () => {
    const { steps, skipped } = splitSteps([node("a", "completed"), node("ci_failed", "dead"), node("b", "failed"), node("blocked", "dead")]);
    expect(steps.map((n) => n.id)).toEqual(["a", "b"]);
    expect(skipped.map((n) => n.id)).toEqual(["ci_failed", "blocked"]);
  });
});

describe("waiting step", () => {
  const node = (id: string, status: RunNode["status"], suspendKey?: string): RunNode => ({ id, type: "flow.wait", status, ...(suspendKey ? { suspendKey } : {}) });

  it("offers continuing only a step that waits for input", () => {
    expect(firstWaitingNode([node("poll", "suspended"), node("ask", "suspended", "k")])?.id).toBe("ask");
    expect(firstWaitingNode([node("poll", "suspended")])).toBeUndefined();
  });

  it("shows a waiting step as not started and a retrying one as running", () => {
    expect(stepState("suspended")).toBe("pending");
    expect(stepState("retrying")).toBe("running");
  });
});

describe("activeRunCounts", () => {
  it("counts executing runs as running and every other open run as waiting", () => {
    expect(activeRunCounts(3, [{ status: "running" }, { status: "suspended" }, { status: "queued" }])).toEqual({ running: 1, waiting: 2 });
  });

  it("counts open runs beyond the loaded page as waiting and never goes negative", () => {
    expect(activeRunCounts(60, [{ status: "running" }])).toEqual({ running: 1, waiting: 59 });
    expect(activeRunCounts(0, [{ status: "running" }])).toEqual({ running: 1, waiting: 0 });
  });
});
