import { describe, expect, it } from "vitest";
import type { MachineSnapshot, ResourceDetail, RouterSnapshot } from "../api/types";
import { s } from "../strings";
import { groupByType, machineMetrics, matchesQuery, monitorOnly, observationOf, routerMetrics, serviceMetrics } from "./resource-list";

const row = (name: string, type: "service" | "machine" | "router", over: Record<string, unknown> = {}) => ({ name, type, phase: "managed" as const, state: "running", health: "healthy" as const, firingAlerts: 0, ...over });
const sep = s.resources.metric.sep;

describe("matchesQuery", () => {
  it("matches a name or a label as key=value, ignoring case", () => {
    const r = { name: "Web-API", labels: { tier: "front" } };
    expect(matchesQuery(r, "")).toBe(true);
    expect(matchesQuery(r, " web ")).toBe(true);
    expect(matchesQuery(r, "TIER=front")).toBe(true);
    expect(matchesQuery(r, "back")).toBe(false);
  });
});

describe("monitorOnly", () => {
  it("is true only for a service whose adapter just observes", () => {
    expect(monitorOnly({ type: "service", adapter: "external" })).toBe(true);
    expect(monitorOnly({ type: "service", adapter: "systemd" })).toBe(false);
    expect(monitorOnly({ type: "machine", adapter: "external" })).toBe(false);
  });
});

describe("groupByType", () => {
  it("keeps the given order, puts problems first and then names, and leaves empty types out", () => {
    const groups = groupByType([row("b", "service"), row("a", "service"), row("z", "service", { health: "down" }), row("r", "router")], ["machine", "service", "router"]);
    expect(groups.map((g) => g.type)).toEqual(["service", "router"]);
    expect(groups[0]?.rows.map((r) => r.name)).toEqual(["z", "a", "b"]);
  });
});

describe("metrics", () => {
  const snapshot = (over: Partial<MachineSnapshot> = {}) => ({ cpuPercent: 12.4, memoryTotal: 1000, memoryAvailable: 400, filesystems: [{ total: 100, available: 30 }, { total: 100, available: 80 }], ...over }) as MachineSnapshot;

  it("reads CPU, memory and the fullest disk off a machine snapshot", () => {
    expect(machineMetrics(snapshot())).toBe(["CPU 12%", "記憶體 60%", "磁碟 70%"].join(sep));
    expect(machineMetrics(null)).toBe("");
  });

  it("reads clients, download rate and temperature off a healthy router snapshot only", () => {
    const ok = { outcome: "ok", clients: 7, wan: { downBytesPerSec: 1_250_000 }, temperatureC: 48.6 } as RouterSnapshot;
    expect(routerMetrics(ok)).toBe(["用戶端 7", "下載 10.0 Mbps", "溫度 49°C"].join(sep));
    expect(routerMetrics({ ...ok, outcome: "unreachable" } as RouterSnapshot)).toBe("");
  });

  it("reads the version and availability of a service, either of which may be missing", () => {
    expect(serviceMetrics("cb3347b5a9f0d1e2", 0.9987)).toBe(["版本 cb3347b", "24 小時可用率 99.9%"].join(sep));
    expect(serviceMetrics("", 1)).toBe("24 小時可用率 100%");
    expect(serviceMetrics("", null)).toBe("");
  });

  it("takes the observation of a machine or router detail with the time it was made", () => {
    const machine = { type: "machine", machine: { status: { snapshot: { ...snapshot(), observedAt: "2026-11-01T00:00:00Z" } } } } as unknown as ResourceDetail;
    expect(observationOf(machine)).toEqual({ metrics: machineMetrics(snapshot()), at: "2026-11-01T00:00:00Z" });
    expect(observationOf({ type: "service" } as ResourceDetail)).toBeNull();
    expect(observationOf(undefined)).toBeNull();
  });
});
