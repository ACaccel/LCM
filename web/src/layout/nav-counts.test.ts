import { describe, expect, it } from "vitest";
import type { Attention, PolicySummary, ResourceSummary } from "../api/types";
import { navCounts } from "./nav-counts";

const resource = (over: Partial<ResourceSummary>): ResourceSummary => ({ phase: "managed", state: "running", health: "healthy", firingAlerts: 0, ...over }) as ResourceSummary;
const policy = (status: string | null): PolicySummary => ({ lastRun: status ? { status } : null }) as unknown as PolicySummary;
const item = (kind: string, severity: "critical" | "warning") => ({ kind, severity }) as unknown as Attention["items"][number];

describe("navCounts", () => {
  it("counts resources with problems by the shared rule, red when one is failing and amber otherwise", () => {
    const list = [resource({ health: "down" }), resource({ health: "degraded" }), resource({ firingAlerts: 1 }), resource({}), resource({ phase: "retired", health: "down" })];
    expect(navCounts({ resources: list }).resources).toEqual({ count: 3, tone: "bad" });
    expect(navCounts({ resources: [resource({ health: "degraded" })] }).resources).toEqual({ count: 1, tone: "warn" });
  });

  it("shows no number when nothing needs attention", () => {
    expect(navCounts({ resources: [resource({})], policies: [policy("succeeded"), policy(null)], attention: { generatedAt: "", truncated: false, items: [] } })).toEqual({
      resources: undefined,
      automation: undefined,
      security: undefined,
    });
  });

  it("counts host components that are behind this build once on resources, amber unless a resource is failing", () => {
    expect(navCounts({ resources: [resource({})], host: { behind: true } }).resources).toEqual({ count: 1, tone: "warn" });
    expect(navCounts({ resources: [resource({ health: "down" })], host: { behind: true } }).resources).toEqual({ count: 2, tone: "bad" });
    expect(navCounts({ resources: [resource({})], host: { behind: false } }).resources).toBeUndefined();
  });

  it("counts the local machine once when it is a problem already or has the host finding", () => {
    const machine = resource({ name: "workstation", health: "degraded" });
    expect(navCounts({ resources: [machine], host: { behind: true, machine: "workstation" } }).resources).toEqual({ count: 1, tone: "warn" });
    expect(navCounts({ resources: [resource({ name: "workstation" }), resource({ name: "web", health: "down" })], host: { behind: true, machine: "workstation" } }).resources).toEqual({ count: 2, tone: "bad" });
  });

  it("counts the policies whose last run failed, in amber", () => {
    expect(navCounts({ policies: [policy("failed"), policy("interrupted"), policy("succeeded")] }).automation).toEqual({ count: 2, tone: "warn" });
  });

  it("counts security items from the attention list, red when any is critical", () => {
    const attention: Attention = {
      generatedAt: "",
      truncated: false,
      items: [item("security", "warning"), item("security", "critical"), item("run", "critical"), item("alert", "critical")],
    };
    const counts = navCounts({ attention });
    expect(counts.security).toEqual({ count: 2, tone: "bad" });
  });

  it("leaves a section out while its data is not loaded", () => {
    expect(navCounts({})).toEqual({});
  });
});
