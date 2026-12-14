import type { MachineSnapshot, ResourceDetail, ResourceSummary, ResourceTypeName, RouterSnapshot } from "../api/types";
import { s } from "../strings";
import { shortVersion } from "./format";
import { usedPercent } from "./machine";
import { factsOfSummary, resourceState } from "./resource-status";
import type { ResourceState } from "./resource-status";

/** Services whose adapter LCM only observes: it never deploys or controls them. */
export function monitorOnly(r: Pick<ResourceSummary, "type" | "adapter">): boolean {
  return r.type === "service" && r.adapter === "external";
}

/** Whether a resource matches the search box: its name, or a label as `key` or `key=value`. */
export function matchesQuery(r: Pick<ResourceSummary, "name" | "labels">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  if (r.name.toLowerCase().includes(q)) return true;
  return Object.entries(r.labels).some(([k, v]) => `${k}=${v}`.toLowerCase().includes(q));
}

/** Problems first: red before amber before everything else. */
function severityRank(state: ResourceState): number {
  return state.problem ? (state.state === "bad" ? 0 : 1) : 2;
}

export interface TypeGroup<T> {
  type: ResourceTypeName;
  rows: T[];
}

/**
 * Rows grouped by resource type in the given order (unknown types follow),
 * problem rows first within a group and then by name. Types without rows are
 * left out.
 */
export function groupByType<T extends Pick<ResourceSummary, "type" | "name" | "phase" | "state" | "health" | "firingAlerts">>(
  rows: readonly T[],
  order: readonly ResourceTypeName[],
): TypeGroup<T>[] {
  const types = [...order, ...rows.map((r) => r.type).filter((t) => !order.includes(t))];
  const out: TypeGroup<T>[] = [];
  for (const type of new Set(types)) {
    const mine = rows.filter((r) => r.type === type);
    if (mine.length === 0) continue;
    const keyed = mine.map((r) => ({ r, rank: severityRank(resourceState(factsOfSummary(r))) }));
    keyed.sort((a, b) => a.rank - b.rank || a.r.name.localeCompare(b.r.name));
    out.push({ type, rows: keyed.map((k) => k.r) });
  }
  return out;
}

const pct = (v: number) => `${Math.round(v)}%`;

/** The fullest filesystem, which is the one that fills first. */
function diskPercent(snapshot: MachineSnapshot): number | null {
  let worst: number | null = null;
  for (const fs of snapshot.filesystems ?? []) {
    const used = usedPercent(fs.total, fs.available);
    if (used !== null && (worst === null || used > worst)) worst = used;
  }
  return worst;
}

/** CPU, memory and disk of a machine's latest observation; empty when it has none. */
export function machineMetrics(snapshot: MachineSnapshot | null | undefined): string {
  if (!snapshot) return "";
  const m = s.resources.metric;
  const parts: string[] = [];
  if (snapshot.cpuPercent !== null) parts.push(m.cpu(pct(snapshot.cpuPercent)));
  const mem = usedPercent(snapshot.memoryTotal, snapshot.memoryAvailable);
  if (mem !== null) parts.push(m.memory(pct(mem)));
  const disk = diskPercent(snapshot);
  if (disk !== null) parts.push(m.disk(pct(disk)));
  return parts.join(m.sep);
}

const mbps = (bytesPerSec: number) => ((bytesPerSec * 8) / 1_000_000).toFixed(1);

/** Clients, download rate and temperature of a router's latest observation, whichever it reported. */
export function routerMetrics(snapshot: RouterSnapshot | null | undefined): string {
  if (!snapshot || snapshot.outcome !== "ok") return "";
  const m = s.resources.metric;
  const parts: string[] = [];
  if (snapshot.clients !== null) parts.push(m.clients(snapshot.clients));
  if (snapshot.wan.downBytesPerSec !== null) parts.push(m.download(mbps(snapshot.wan.downBytesPerSec)));
  if (snapshot.temperatureC !== null) parts.push(m.temperature(Math.round(snapshot.temperatureC)));
  return parts.join(m.sep);
}

/** The latest observation of a machine or router, with the key figures read off it. */
export interface Observation {
  metrics: string;
  /** When the resource last reported or was observed. */
  at: string | null;
}

/** What a machine or router detail knows about its latest observation; null for other types. */
export function observationOf(d: Pick<ResourceDetail, "type" | "machine" | "router"> | undefined): Observation | null {
  if (!d) return null;
  if (d.type === "machine") {
    const snapshot = d.machine?.status?.snapshot;
    return { metrics: machineMetrics(snapshot), at: snapshot?.observedAt ?? null };
  }
  if (d.type === "router") {
    const snapshot = d.router?.status?.snapshot;
    return { metrics: routerMetrics(snapshot), at: snapshot?.observedAt ?? null };
  }
  return null;
}

/** "Version 4f2a91c · 24-hour availability 92.1%" for a service; either part may be missing. */
export function serviceMetrics(version: string, uptime: number | null | undefined): string {
  const m = s.resources.metric;
  const parts: string[] = [];
  if (version) parts.push(m.version(shortVersion(version)));
  if (uptime !== null && uptime !== undefined) parts.push(m.uptime(`${(Math.round(uptime * 1000) / 10).toString()}%`));
  return parts.join(m.sep);
}
