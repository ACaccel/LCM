import { describe, expect, it } from "vitest";
import type { RunNode, RunSummary } from "../api/types";
import { s } from "../strings";
import { splitSteps, triggerText, triggeredBy, triggersText, weekCells, whenLabel } from "./automation";

const run = (status: RunSummary["status"], createdAt: string): RunSummary => ({ id: createdAt + status, policy: "p", version: 1, status, mode: "live", triggerNode: "t", createdAt });

describe("trigger text", () => {
  it("says in plain words what starts a policy", () => {
    expect(triggerText({ type: "trigger.git", props: { repo: "x", branch: "main" } })).toBe(s.automation.trigger.git);
    expect(triggerText({ type: "trigger.cron", props: { schedule: "30 3 * * *" } })).toBe(s.automation.trigger.daily("03:30"));
    expect(triggerText({ type: "trigger.cron", props: { schedule: "0 3 * * 1" } })).toBe(s.automation.trigger.weekly("星期一", "03:00"));
    expect(triggerText({ type: "trigger.cron", props: { schedule: "0 3 */2 * *" } })).toBe(s.automation.trigger.cron("0 3 */2 * *"));
    expect(triggerText({ type: "trigger.signal", props: { kinds: ["health.changed"] } })).toBe(s.automation.trigger.signals.health);
    expect(triggerText({ type: "trigger.signal", props: {} })).toBe(s.automation.trigger.signals.any);
    expect(triggerText({ type: "trigger.webhook", props: { name: "x" } })).toBe(s.automation.trigger.webhook);
    expect(triggerText({ type: "trigger.manual", props: {} })).toBe(s.automation.trigger.manual);
    expect(triggerText({ type: "trigger.other", props: {} })).toBe("trigger.other");
  });

  it("joins distinct triggers and falls back to manual", () => {
    const git = { type: "trigger.git", props: {} };
    expect(triggersText([git, git])).toBe(s.automation.trigger.git);
    expect(triggersText([])).toBe(s.automation.trigger.manual);
  });

  it("names the starter of a run, with the commit of a Git push", () => {
    expect(triggeredBy("trigger.git", { commit: "cb3347be512f6eca" })).toBe(s.automation.triggeredBy.gitCommit("cb3347b"));
    expect(triggeredBy("trigger.git", null)).toBe(s.automation.triggeredBy.git);
    expect(triggeredBy("trigger.manual", {})).toBe(s.automation.triggeredBy.manual);
    expect(triggeredBy(undefined, {})).toBe("");
  });
});

describe("week strip", () => {
  const now = new Date(2026, 11, 9, 15, 0);
  const at = (day: number, hour = 10) => new Date(2026, 11, day, hour).toISOString();

  it("covers the last seven local days, oldest first, with the outcomes of each", () => {
    const cells = weekCells([run("succeeded", at(9)), run("succeeded", at(9, 12)), run("failed", at(7)), run("interrupted", at(7, 11)), run("cancelled", at(8)), run("succeeded", at(1))], now);
    expect(cells.map((c) => c.day)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
    expect(cells[6]).toMatchObject({ succeeded: 2, failed: 0 });
    expect(cells[4]).toMatchObject({ succeeded: 0, failed: 2 });
    // A cancelled run is neither, and a run outside the week is not counted.
    expect(cells[5]).toMatchObject({ succeeded: 0, failed: 0 });
    expect(cells.reduce((n, c) => n + c.succeeded + c.failed, 0)).toBe(4);
  });

  it("names today by the word, other days by their date", () => {
    expect(whenLabel(at(9), now)).toBe(`${s.timeline.today} 10:00`);
    expect(whenLabel(at(8), now)).not.toContain(s.timeline.today);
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
