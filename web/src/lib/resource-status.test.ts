import { describe, expect, it } from "vitest";
import type { ResourceDetail } from "../api/types";
import { s } from "../strings";
import { countProblems, factsOfDetail, factsOfSummary, hostFlagged, resourceState, withHostFlag } from "./resource-status";
import type { ResourceFacts } from "./resource-status";

const facts = (over: Partial<ResourceFacts> = {}): ResourceFacts => ({ phase: "managed", state: "running", health: "healthy", firingAlerts: 0, ...over });

describe("resourceState", () => {
  it("is green for a healthy managed resource, with no reason line", () => {
    expect(resourceState(facts())).toEqual({ state: "ok", label: undefined, reason: "", problem: false });
  });

  it("is red for down health, a failed state or an offline state, with the findings as the reason", () => {
    expect(resourceState(facts({ health: "down", reasons: ["檢查「queue」失敗"] }))).toMatchObject({ state: "bad", reason: "檢查「queue」失敗", problem: true });
    expect(resourceState(facts({ state: "failed", health: "unknown" })).state).toBe("bad");
    expect(resourceState(facts({ state: "offline", health: "unknown" })).state).toBe("bad");
    expect(resourceState(facts({ health: "down" })).reason).toBe(s.ui.reason.down);
  });

  it("is amber for degraded health and for firing alerts, and keeps both counted as problems", () => {
    expect(resourceState(facts({ health: "degraded" }))).toMatchObject({ state: "warn", reason: s.ui.reason.degraded, problem: true });
    expect(resourceState(facts({ firingAlerts: 2 }))).toMatchObject({ state: "warn", reason: s.ui.reason.alerts(2), problem: true });
  });

  it("takes the worse of an unhealthy resource and its alerts", () => {
    expect(resourceState(facts({ health: "down", firingAlerts: 3 })).state).toBe("bad");
    expect(resourceState(facts({ health: "degraded", firingAlerts: 3 })).state).toBe("warn");
  });

  it("is blue while LCM works on it, even when the resource is unhealthy meanwhile", () => {
    expect(resourceState(facts({ state: "deploying", health: "down" }))).toMatchObject({ state: "info", problem: false });
    expect(resourceState(facts({ operation: { unresolved: false }, health: "down" })).state).toBe("info");
  });

  it("is amber when the outcome of an operation is unconfirmed", () => {
    expect(resourceState(facts({ operation: { unresolved: true } }))).toMatchObject({ state: "warn", reason: s.ui.reason.unconfirmed, problem: true });
  });

  it("is grey with its own word in maintenance, and never a problem", () => {
    expect(resourceState(facts({ maintenance: true, health: "down" }))).toMatchObject({ state: "off", label: s.ui.status.maintenance, problem: false });
  });

  it("is grey for a stopped service and for one without data", () => {
    expect(resourceState(facts({ state: "stopped", health: "unknown" }))).toMatchObject({ state: "off", label: s.ui.status.stopped, problem: false });
    expect(resourceState(facts({ state: "", health: "unknown" }))).toMatchObject({ state: "off", reason: s.ui.reason.unknown, problem: false });
  });

  it("gives a retired or unmanaged resource a grey word and no problem, whatever its health or alerts", () => {
    expect(resourceState(facts({ phase: "retired", health: "down", firingAlerts: 3 }))).toMatchObject({ state: "off", label: s.ui.status.retired, problem: false });
    expect(resourceState(facts({ phase: "unmanaged", health: "down" }))).toMatchObject({ state: "off", label: s.ui.status.unmanaged, problem: false });
  });
});

describe("facts adapters", () => {
  it("reads a summary", () => {
    expect(factsOfSummary({ phase: "managed", state: "running", health: "down", firingAlerts: 1 })).toEqual({ phase: "managed", state: "running", health: "down", firingAlerts: 1 });
  });

  it("reads a detail: open alerts, the open operation, translated findings and the given maintenance", () => {
    const detail = {
      phase: "managed",
      state: "running",
      health: { status: "degraded", since: null, reasons: ["x"], reasonMessages: [{ code: "", params: {}, message: "check smtp failed" }] },
      alerts: [{ resolvedAt: null }, { resolvedAt: "2026-01-01T00:00:00Z" }],
      operation: { unresolved: true },
    } as unknown as ResourceDetail;
    expect(factsOfDetail(detail, { maintenance: true })).toEqual({
      phase: "managed",
      state: "running",
      health: "degraded",
      firingAlerts: 1,
      operation: { unresolved: true },
      maintenance: true,
      reasons: ["check smtp failed"],
    });
  });

  it("gives the same state for a summary and a detail of the same facts", () => {
    const detail = { phase: "managed", state: "running", health: { status: "down", since: null, reasons: [], reasonMessages: [] }, alerts: [], operation: null } as unknown as ResourceDetail;
    const summary = { phase: "managed", state: "running", health: "down", firingAlerts: 0 } as const;
    expect(resourceState(factsOfDetail(detail)).state).toBe(resourceState(factsOfSummary(summary)).state);
  });
});

describe("countProblems", () => {
  const items = [
    facts({ health: "down" }),
    facts({ state: "failed", health: "unknown" }),
    facts({ health: "degraded", firingAlerts: 1 }),
    facts({ firingAlerts: 2 }),
    facts(),
    facts({ state: "", health: "unknown" }),
    facts({ state: "deploying", health: "down" }),
    facts({ phase: "retired", health: "down", firingAlerts: 1 }),
    facts({ phase: "unmanaged", health: "down" }),
  ];

  it("counts managed resources only and tells red from amber apart", () => {
    expect(countProblems(items)).toEqual({ total: 7, bad: 2, warn: 2, problems: 4 });
  });

  it("counts a resource with several symptoms once", () => {
    expect(countProblems([facts({ health: "degraded", firingAlerts: 5 })])).toEqual({ total: 1, bad: 0, warn: 1, problems: 1 });
  });

  it("is zero for no resources", () => {
    expect(countProblems([])).toEqual({ total: 0, bad: 0, warn: 0, problems: 0 });
  });
});

describe("host finding", () => {
  const host = { behind: true, machine: "workstation" };

  it("makes the healthy local machine an amber problem without changing its health word", () => {
    const ok = resourceState(facts());
    const flagged = withHostFlag(ok, "workstation", host);
    expect(flagged).toMatchObject({ state: "ok", problem: true });
    expect(flagged.reason).not.toBe("");
    expect(withHostFlag(ok, "web", host)).toBe(ok);
    expect(withHostFlag(ok, "workstation", { ...host, behind: false })).toBe(ok);
  });

  it("keeps the reason of a machine that is a problem already", () => {
    const bad = resourceState(facts({ health: "down" }));
    expect(withHostFlag(bad, "workstation", host)).toBe(bad);
  });

  it("counts the machine once, and counts one extra problem while no machine resource stands for the host", () => {
    expect(hostFlagged("workstation", host)).toBe(true);
    expect(countProblems([{ ...facts(), name: "workstation" }, { ...facts(), name: "web" }], host)).toEqual({ total: 2, bad: 0, warn: 1, problems: 1 });
    expect(countProblems([{ ...facts({ health: "degraded" }), name: "workstation" }], host)).toEqual({ total: 1, bad: 0, warn: 1, problems: 1 });
    expect(countProblems([{ ...facts(), name: "web" }], { behind: true })).toEqual({ total: 1, bad: 0, warn: 1, problems: 1 });
  });
});
