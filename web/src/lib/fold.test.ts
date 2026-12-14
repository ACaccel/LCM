import { describe, expect, it } from "vitest";
import type { TimelineEntry } from "../api/types";
import { s } from "../strings";
import type { RunSummary } from "../api/types";
import { foldRuns, foldTimeline, groupStoriesByDay, runIdOf } from "./fold";

let n = 0;
function entry(resource: string, time: string, kind: string, params: Record<string, string>, data: Record<string, unknown> = {}): TimelineEntry {
  n += 1;
  return {
    id: n,
    resource,
    time,
    kind,
    ref: `ref-${n}`,
    summary: kind,
    summaryMessage: { code: `timeline.${kind}`, params, message: kind },
    data: { ...params, ...data },
  };
}

const health = (resource: string, time: string, previous: string, now: string) => entry(resource, time, "health.changed", { previous, health: now });
const check = (resource: string, time: string) => entry(resource, time, "check.changed", { check: "http", previous: "up", status: "down" });

describe("timeline folding", () => {
  it("folds a resource's deployments with their lifecycle changes and names the current version", () => {
    const groups = foldTimeline([
      entry("pleiades", "2026-12-09T05:56:53Z", "deployment", { action: "deploy", outcome: "succeeded", version: "cb3347be512f" }),
      entry("pleiades", "2026-12-09T05:56:50Z", "lifecycle.changed", { action: "deploy", previous: "updating", state: "running" }),
      entry("pleiades", "2026-12-09T05:55:00Z", "lifecycle.changed", { action: "deploy", previous: "running", state: "updating" }),
      entry("pleiades", "2026-12-09T05:27:40Z", "deployment", { action: "deploy", outcome: "failed", version: "a26eb5dfb3ff" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe(s.timeline.fold.deployedMany("pleiades", 2, 1));
    expect(groups[0]?.entries).toHaveLength(4);
    expect(groups[0]?.tone).toBe("warn");
  });

  it("folds backups by outcome across resources", () => {
    const groups = foldTimeline([
      entry("card", "2026-12-09T04:15:00Z", "backup", { action: "backup", outcome: "succeeded" }),
      entry("pleiades", "2026-12-09T04:10:00Z", "backup", { action: "backup", outcome: "succeeded" }),
      entry("site", "2026-12-09T04:05:00Z", "backup", { action: "backup", outcome: "failed" }),
    ]);
    expect(groups.map((g) => g.title)).toEqual([
      s.timeline.fold.backups(["card", "pleiades"].join(s.punct.list)),
      s.timeline.fold.backupsFailed("site"),
    ]);
    expect(groups[1]?.tone).toBe("bad");
  });

  it("tells a short outage that recovered in one line, with its check changes inside", () => {
    const groups = foldTimeline([
      health("site", "2026-12-09T08:35:00Z", "down", "healthy"),
      check("site", "2026-12-09T08:35:00Z"),
      health("site", "2026-12-09T08:34:00Z", "healthy", "down"),
      check("site", "2026-12-09T08:34:00Z"),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe(s.timeline.fold.recovered("site", s.health.down, s.ui.duration.minutes(1)));
    expect(groups[0]?.entries).toHaveLength(4);
  });

  it("reports flapping and the current health", () => {
    const groups = foldTimeline([
      health("site", "2026-12-09T08:40:00Z", "healthy", "degraded"),
      health("site", "2026-12-09T08:35:00Z", "down", "healthy"),
      health("site", "2026-12-09T08:34:00Z", "healthy", "down"),
    ]);
    expect(groups[0]?.title).toBe(s.timeline.fold.flapping("site", 3, s.health.degraded));
    expect(groups[0]?.tone).toBe("warn");
  });

  it("keeps lone check changes and other entries on their own lines, newest first", () => {
    const groups = foldTimeline([
      entry("site", "2026-12-09T09:00:00Z", "config.changed", { actor: "admin", version: "3" }),
      check("site", "2026-12-09T08:00:00Z"),
      entry("db", "2026-12-09T07:00:00Z", "deployment", { action: "deploy", outcome: "succeeded", version: "" }),
    ]);
    expect(groups.map((g) => g.entries[0]?.kind)).toEqual(["config.changed", "check.changed", "deployment"]);
    expect(groups[2]?.title).toBe(s.timeline.fold.deployedOne("db", "", s.deployments.outcomes.succeeded));
  });
});

describe("deploy stories", () => {
  it("is one line with version, result and duration, linking its run", () => {
    const groups = foldTimeline([
      { ...entry("pleiades", "2026-12-09T05:56:53Z", "deployment", { action: "deploy", outcome: "succeeded", version: "cb3347be512f" }, { durationMs: 78000 }), ref: "run-1" },
      entry("pleiades", "2026-12-09T05:56:50Z", "lifecycle.changed", { action: "deploy", previous: "updating", state: "running" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe(s.timeline.fold.deployedOne("pleiades", "cb3347b", `${s.deployments.outcomes.succeeded} · ${s.ui.duration.minutesSeconds(1, 18)}`));
    expect(groups[0]?.runId).toBe("run-1");
    expect(groups[0]?.tone).toBe("ok");
  });

  it("says all succeeded when several deploys did", () => {
    const groups = foldTimeline([
      entry("pleiades", "2026-12-09T05:56:53Z", "deployment", { action: "deploy", outcome: "succeeded", version: "b" }),
      entry("pleiades", "2026-12-09T04:00:00Z", "deployment", { action: "deploy", outcome: "succeeded", version: "a" }),
      entry("pleiades", "2026-12-09T03:00:00Z", "deployment", { action: "deploy", outcome: "succeeded", version: "z" }),
    ]);
    expect(groups[0]?.title).toBe(s.timeline.fold.deployedMany("pleiades", 3, 0));
    expect(groups[0]?.runId).toBeUndefined();
  });

  it("does not take a deployment id for a run id", () => {
    const fromHost = { ...entry("web", "2026-12-09T05:00:00Z", "deployment", { action: "deploy", outcome: "succeeded" }, { deploymentId: 7 }), ref: "7" };
    expect(runIdOf(fromHost)).toBeUndefined();
    expect(runIdOf({ ...fromHost, ref: "run-9" })).toBe("run-9");
    expect(runIdOf({ ...fromHost, kind: "alert", ref: "sig-1" })).toBeUndefined();
  });

  it("folds each day's backups apart", () => {
    const groups = foldTimeline([
      entry("card", "2026-12-09T04:15:00", "backup", { action: "backup", outcome: "succeeded" }),
      entry("card", "2026-12-08T04:15:00", "backup", { action: "backup", outcome: "succeeded" }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groupStoriesByDay(groups).map((d) => d.groups.length)).toEqual([1, 1]);
  });
});

describe("run folding", () => {
  let id = 0;
  const run = (policy: string, status: RunSummary["status"], at: string): RunSummary => ({ id: `r${++id}`, policy, version: 1, status, mode: "live", triggerNode: "t", createdAt: at });

  it("folds consecutive successes of a policy and keeps every failure on its own line", () => {
    const groups = foldRuns([
      run("deploy", "succeeded", "2026-12-09T05:00:00Z"),
      run("backup", "succeeded", "2026-12-09T04:30:00Z"),
      run("deploy", "succeeded", "2026-12-09T04:00:00Z"),
      run("deploy", "failed", "2026-12-09T03:00:00Z"),
      run("deploy", "succeeded", "2026-12-09T02:00:00Z"),
      run("deploy", "succeeded", "2026-12-09T01:00:00Z"),
    ]);
    expect(groups.map((g) => [g.policy, g.runs.length])).toEqual([
      ["deploy", 2],
      ["backup", 1],
      ["deploy", 1],
      ["deploy", 2],
    ]);
    expect(groups[2]?.runs[0]?.status).toBe("failed");
  });

  it("does not fold dry runs into live ones", () => {
    const dry = { ...run("deploy", "succeeded", "2026-12-09T05:00:00Z"), mode: "dry" as const };
    expect(foldRuns([dry, run("deploy", "succeeded", "2026-12-09T04:00:00Z")])).toHaveLength(2);
  });
});
