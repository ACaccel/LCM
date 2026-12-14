import type { ResourceSummary } from "../../api/types";
import { startOfDay } from "../../lib/format";
import { factsOfSummary, resourceState } from "../../lib/resource-status";
import { healthView, stateView } from "../../lib/status";
import type { StatusView } from "../../lib/status";
import { s } from "../../strings";

/** States that already say everything the health could add: a stopped service has no healthy checks to speak of. */
const SELF_EXPLAINING = new Set(["stopped", "failed", "offline", "deploying", "updating", "rolling_back"]);

/**
 * What the status column shows: one view when state and health agree or one
 * of them carries no information, both when they disagree (running but
 * unhealthy).
 */
export function mergedStatus(r: Pick<ResourceSummary, "state" | "health">): StatusView[] {
  // "registered" only says LCM watches the resource (monitor-only services); its health is the news.
  const known = !!r.state && r.state !== "unknown" && !(r.state === "registered" && r.health !== "unknown");
  if (!known) return [healthView(r.health)];
  if (r.health === "healthy" || r.health === "unknown" || SELF_EXPLAINING.has(r.state)) return [stateView(r.state)];
  return [stateView(r.state), healthView(r.health)];
}

/** A managed resource in a red or amber state by the shared status rule; retired resources and operator stops are not problems. */
export function hasProblem(r: Pick<ResourceSummary, "state" | "health" | "phase" | "firingAlerts">): boolean {
  return resourceState(factsOfSummary(r)).problem;
}

/** Services whose adapter LCM only observes: it never deploys or controls them. */
export function monitorOnly(r: Pick<ResourceSummary, "type" | "adapter">): boolean {
  return r.type === "service" && r.adapter === "external";
}

/** "today 13:56" for an instant of today, "11/11 13:56" otherwise. */
export function whenText(iso: string, time: (iso: string) => string): string {
  return Date.parse(iso) >= startOfDay().getTime() ? `${s.resource.today} ${time(iso)}` : time(iso);
}
