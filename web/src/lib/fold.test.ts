import { describe, expect, it } from "vitest";
import type { TimelineEntry } from "../api/types";
import { s } from "../strings";
import { foldTimeline } from "./fold";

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
    expect(groups[0]?.title).toBe(`${s.timeline.fold.deploys("pleiades", 1, 1)}${s.punct.comma}${s.timeline.fold.version("cb3347b")}`);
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
    expect(groups[0]?.title).toBe(s.timeline.fold.recovered("site", s.health.down, "1m"));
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
    expect(groups[2]?.title).toBe(s.timeline.fold.deploys("db", 1, 0));
  });
});
