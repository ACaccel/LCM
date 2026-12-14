import type { PolicyNotification, PolicySummary, RunNode, RunStatus, RunSummary, Trigger } from "../api/types";
import type { RecordOutcome } from "../components/status-badge";
import type { ObjectState } from "./state";
import type { StepState } from "../components/step-list";
import { s } from "../strings";
import { shortVersion } from "./format";
import { formatAbsolute, formatClock, startOfDay } from "./time";

/**
 * The runs that are not finished, split the way the runs page does: "running" is a run that is executing,
 * everything else that is open (queued, suspended) is "waiting". `total` is the server's count of open runs, so a
 * run beyond the first page of `runs` still counts, as waiting.
 */
export function activeRunCounts(total: number, runs: readonly Pick<RunSummary, "status">[]): { running: number; waiting: number } {
  const running = runs.filter((r) => r.status === "running").length;
  return { running, waiting: Math.max(0, total - running) };
}

/** Local midnight `days` days before the day containing `now`. */
export function daysAgo(days: number, now: Date = new Date()): Date {
  const d = startOfDay(now);
  d.setDate(d.getDate() - days);
  return d;
}

/** "today 13:51" for today, otherwise the absolute time ("11/14 14:41"). */
export function whenLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return startOfDay(d).getTime() === startOfDay(now).getTime() ? `${s.resource.today} ${formatClock(iso)}` : formatAbsolute(iso, now);
}

const t = () => s.automation.trigger;

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];
}

function cronText(schedule: string): string {
  const expr = schedule.trim();
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(expr);
  if (daily) return t().daily(`${daily[2]!.padStart(2, "0")}:${daily[1]!.padStart(2, "0")}`);
  const weekly = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/.exec(expr);
  if (weekly) return t().weekly(t().weekdays[Number(weekly[3])] ?? weekly[3]!, `${weekly[2]!.padStart(2, "0")}:${weekly[1]!.padStart(2, "0")}`);
  const minutes = /^\*\/(\d{1,2}) \* \* \* \*$/.exec(expr);
  if (minutes) return t().everyMinutes(Number(minutes[1]));
  if (expr === "* * * * *") return t().everyMinutes(1);
  const hours = /^0 \*\/(\d{1,2}) \* \* \*$/.exec(expr);
  if (hours) return t().everyHours(Number(hours[1]));
  if (/^(\d{1,2}|\*) \* \* \* \*$/.test(expr)) return t().hourly;
  return t().cron(expr);
}

/** Who a signal trigger watches, in words: named resources, a type, labels or any resource. */
function signalSubject(props: Record<string, unknown>): string {
  const subject = t().subject;
  const names = strings(props["resources"]);
  if (names.length > 2) return subject.more(names.slice(0, 2).join(s.punct.list), names.length - 2);
  if (names.length > 0) return names.join(s.punct.list);
  const types = strings(props["types"]);
  if (types.length === 1 && subject.types[types[0]!]) return subject.types[types[0]!]!;
  const labels = props["labels"];
  if (typeof labels === "object" && labels !== null && Object.keys(labels).length > 0) {
    return subject.labels(Object.entries(labels as Record<string, unknown>).map(([k, v]) => `${k}=${String(v)}`).join(s.punct.list));
  }
  return subject.any;
}

const within = (statuses: string[], allowed: readonly string[]) => statuses.length > 0 && statuses.every((x) => allowed.includes(x));

function signalText(props: Record<string, unknown>): string {
  const subject = signalSubject(props);
  const statuses = strings(props["statuses"]);
  const g = t().signals;
  const phrases = strings(props["kinds"]).map((kind) => {
    switch (kind) {
      case "health.changed":
        return within(statuses, ["down", "degraded"]) ? g.healthWorse(subject) : g.health(subject);
      case "check.changed":
        return within(statuses, ["down"]) ? g.checkFailed(subject) : g.check(subject);
      case "lifecycle.changed":
        return within(statuses, ["running"]) ? g.lifecycleRunning(subject) : g.lifecycle(subject);
      case "alert":
        return g.alert(subject);
      default:
        return g.any(subject);
    }
  });
  return phrases.length > 0 ? [...new Set(phrases)].join(s.punct.list) : g.any(subject);
}

/** What starts a policy, in plain words. */
export function triggerText(trigger: Pick<Trigger, "type" | "props">): string {
  const props = trigger.props as Record<string, unknown>;
  switch (trigger.type) {
    case "trigger.git":
      return t().git(typeof props["branch"] === "string" && props["branch"] ? props["branch"] : "main");
    case "trigger.cron":
      return typeof props["schedule"] === "string" ? cronText(props["schedule"]) : t().cron("");
    case "trigger.signal":
      return signalText(props);
    case "trigger.webhook":
      return t().webhook;
    case "trigger.manual":
      return t().manual;
    default:
      return trigger.type;
  }
}

/** All triggers of a policy as one phrase; a policy without triggers is started by hand. */
export function triggersText(triggers: readonly Pick<Trigger, "type" | "props">[]): string {
  const texts = [...new Set(triggers.map(triggerText))];
  return texts.length > 0 ? texts.join(s.punct.list) : t().manual;
}

/** Who or what started a run, from the trigger node's type and the trigger event. */
export function triggeredBy(type: string | undefined, event: unknown): string {
  const e = typeof event === "object" && event !== null ? (event as Record<string, unknown>) : {};
  switch (type) {
    case "trigger.git": {
      const commit = typeof e["commit"] === "string" ? shortVersion(e["commit"]) : "";
      return commit ? s.automation.triggeredBy.gitCommit(commit) : s.automation.triggeredBy.git;
    }
    case "trigger.cron":
      return s.automation.triggeredBy.cron;
    case "trigger.signal":
      return s.automation.triggeredBy.signal;
    case "trigger.webhook":
      return s.automation.triggeredBy.webhook;
    case "trigger.manual":
      return s.automation.triggeredBy.manual;
    default:
      return "";
  }
}

const FAILED: ReadonlySet<string> = new Set(["failed", "interrupted"]);

export function isFailedRun(status: RunStatus): boolean {
  return FAILED.has(status);
}

/** The record outcome a run status is shown as: queued and suspended runs both wait. */
export function runOutcome(status: RunStatus): RecordOutcome {
  switch (status) {
    case "succeeded":
      return "succeeded";
    case "failed":
    case "interrupted":
      return "failed";
    case "running":
      return "running";
    case "queued":
    case "suspended":
      return "waiting";
    case "cancelled":
      return "cancelled";
    default:
      return "ended";
  }
}

/** Where a policy stands, from what the list reports: a failed last run warns; paused and not deployed are grey. */
export type PolicyStanding = "failed" | "paused" | "draft" | "ok";

export function policyStanding(p: Pick<PolicySummary, "deployed" | "paused" | "lastRun">): PolicyStanding {
  if (!p.deployed) return "draft";
  if (p.paused) return "paused";
  return p.lastRun && isFailedRun(p.lastRun.status) ? "failed" : "ok";
}

export const STANDING_STATE: Record<PolicyStanding, ObjectState> = { failed: "warn", paused: "off", draft: "off", ok: "ok" };

const STANDING_RANK: Record<PolicyStanding, number> = { failed: 0, ok: 1, paused: 2, draft: 3 };

/** Problems first, then the ones that ran most recently, then A to Z; paused and not enabled policies last. */
export function byAttention(a: PolicySummary, b: PolicySummary): number {
  const r = STANDING_RANK[policyStanding(a)] - STANDING_RANK[policyStanding(b)];
  if (r !== 0) return r;
  const ta = a.lastRun ? Date.parse(a.lastRun.createdAt) : -Infinity;
  const tb = b.lastRun ? Date.parse(b.lastRun.createdAt) : -Infinity;
  return tb - ta || a.name.localeCompare(b.name);
}

/** The resources a policy acts on, as the server resolved them; with none, the ones its signal triggers watch. */
export function policyTargets(p: PolicySummary): { names: string[]; dynamic: boolean } {
  const acted = [...new Set(p.targets.flatMap((x) => (x.resource ? [x.resource] : [])))];
  const dynamic = p.targets.some((x) => x.resource === null);
  if (acted.length > 0 || dynamic) return { names: acted, dynamic };
  const watched = p.triggers.filter((x) => x.type === "trigger.signal").flatMap((x) => strings((x.props as Record<string, unknown>)["resources"]));
  return { names: [...new Set(watched)], dynamic: false };
}

/** Where a policy's notify steps send, one entry per distinct kind and destination. */
export function notificationTargets(list: readonly PolicyNotification[]): { kind: string; destination: string; label: string }[] {
  const seen = new Set<string>();
  const out: { kind: string; destination: string; label: string }[] = [];
  for (const n of list) {
    const key = `${n.kind}\u0000${n.destination}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = s.automation.notify[n.kind] ?? s.automation.notify["other"]!;
    out.push({ kind: n.kind, destination: n.destination, label });
  }
  return out;
}

/** "Discord (ops-hook), Konata" for the head sentence of a policy. */
export function notificationText(list: readonly PolicyNotification[]): string {
  return notificationTargets(list)
    .map((x) => s.editor.summary.notifyItem(x.label, x.destination))
    .join(s.punct.list);
}

/**
 * Splits a run's nodes into the steps that took part and the ones on
 * branches the run never took (status `dead`), which are shown apart.
 */
export function splitSteps(nodes: readonly RunNode[]): { steps: RunNode[]; skipped: RunNode[] } {
  return { steps: nodes.filter((n) => n.status !== "dead"), skipped: nodes.filter((n) => n.status === "dead") };
}

/** The glyph state of a step in the step list. A step that waits is pending. */
export function stepState(status: RunNode["status"]): StepState {
  switch (status) {
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "running":
    case "retrying":
      return "running";
    case "dead":
      return "skipped";
    default:
      return "pending";
  }
}

/** The first node, in run order, that is waiting for input. */
export function firstWaitingNode(nodes: readonly RunNode[]): RunNode | undefined {
  return nodes.find((n) => n.status === "suspended" && !!n.suspendKey);
}
