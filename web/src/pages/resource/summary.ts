import type { PolicySummary, ResourceSummary } from "../../api/types";
import { startOfDay } from "../../lib/format";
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

/** A managed resource that is unhealthy, failed or offline; retired resources and operator stops are not problems. */
export function hasProblem(r: Pick<ResourceSummary, "state" | "health" | "phase">): boolean {
  if (r.phase !== "managed") return false;
  return r.health === "down" || r.health === "degraded" || r.state === "failed" || r.state === "offline";
}

/** Services whose adapter LCM only observes: it never deploys or controls them. */
export function monitorOnly(r: Pick<ResourceSummary, "type" | "adapter">): boolean {
  return r.type === "service" && r.adapter === "external";
}

/** "today 13:56" for an instant of today, "11/11 13:56" otherwise. */
export function whenText(iso: string, time: (iso: string) => string): string {
  return Date.parse(iso) >= startOfDay().getTime() ? `${s.resource.today} ${time(iso)}` : time(iso);
}

const CRON_DAILY = /^(\d{1,2}) (\d{1,2}) \* \* \*$/;

function cronText(schedule: string): string {
  const m = CRON_DAILY.exec(schedule.trim());
  if (!m) return s.resource.related.cron(schedule);
  return s.resource.related.daily(`${m[2]!.padStart(2, "0")}:${m[1]!.padStart(2, "0")}`);
}

/** A trigger in plain words, such as "on Git push" for trigger.git. */
export function triggerText(t: PolicySummary["triggers"][number]): string {
  switch (t.type) {
    case "trigger.git":
      return s.resource.related.onGit;
    case "trigger.cron":
      return typeof t.props["schedule"] === "string" ? cronText(t.props["schedule"]) : s.resource.related.onSchedule;
    case "trigger.webhook":
      return s.resource.related.onWebhook;
    case "trigger.signal":
      return s.resource.related.onSignal;
    default:
      return t.type;
  }
}
