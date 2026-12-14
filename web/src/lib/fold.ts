import type { Health, RunSummary, TimelineEntry } from "../api/types";
import { s } from "../strings";
import { shortVersion } from "./format";
import { formatSpan } from "./time";
import { translate } from "./messages";
import { timelineDot, type TimelineDot } from "./status";
import { localDay, timelineField } from "./timeline";

/** Timeline entries that tell one story, summarized in one line. */
export interface FoldedGroup {
  key: string;
  /** The newest entry's time. */
  time: string;
  tone: TimelineDot;
  title: string;
  /** Newest first. */
  entries: TimelineEntry[];
  /** The policy run behind a single deployment, when there is one. */
  runId?: string;
}

/**
 * The run that caused a deployment, backup or job entry. The entry's `ref` is
 * the run id, or the deployment id when no run was involved.
 */
export function runIdOf(e: TimelineEntry): string | undefined {
  if (e.kind !== "deployment" && e.kind !== "backup" && e.kind !== "job" && e.kind !== "action") return undefined;
  if (!e.ref) return undefined;
  const deployment = timelineField(e.data ?? {}, "deploymentId");
  return deployment !== undefined && String(deployment) === e.ref ? undefined : e.ref;
}

const HEALTHS: ReadonlySet<string> = new Set<Health>(["healthy", "degraded", "down", "unknown"]);

function healthOf(e: TimelineEntry, key: "health" | "previous"): Health | undefined {
  const v = e.summaryMessage.params[key] ?? timelineField(e.data ?? {}, key);
  return typeof v === "string" && HEALTHS.has(v) ? (v as Health) : undefined;
}

function healthTone(h: Health | undefined): TimelineDot {
  return h === "healthy" ? "ok" : h === "down" ? "bad" : "warn";
}

function outcome(e: TimelineEntry): string {
  return String(timelineField(e.data ?? {}, "outcome") ?? "");
}

/**
 * Which story an entry belongs to; undefined keeps it on its own line. A
 * story never spans local days, so a list over several days folds each day's
 * backups and deployments apart.
 */
function storyOf(e: TimelineEntry): string | undefined {
  const action = timelineField(e.data ?? {}, "action");
  const day = localDay(e.time);
  if (e.kind === "deployment" || (e.kind === "lifecycle.changed" && action === "deploy")) return `deploy:${e.resource}|${day}`;
  if (e.kind === "backup") return `${outcome(e) === "succeeded" ? "backup:ok" : "backup:failed"}|${day}`;
  if (e.kind === "health.changed" || e.kind === "check.changed") return `health:${e.resource}|${day}`;
  return undefined;
}

function deployGroup(resource: string, entries: TimelineEntry[]): Pick<FoldedGroup, "title" | "tone" | "runId"> {
  const deploys = entries.filter((e) => e.kind === "deployment");
  const newest = deploys[0];
  if (!newest) return { title: s.timeline.fold.deploySteps(resource), tone: "act" };
  if (deploys.length === 1) {
    const data = newest.data ?? {};
    const version = timelineField(data, "version");
    const ms = timelineField(data, "durationMs");
    const ok = outcome(newest) === "succeeded";
    const parts = [
      ok ? s.deployments.outcomes.succeeded : s.deployments.outcomes.failed,
      ...(typeof ms === "number" ? [formatSpan(ms)] : []),
    ];
    return {
      title: s.timeline.fold.deployedOne(resource, typeof version === "string" && version ? shortVersion(version) : "", parts.join(" · ")),
      tone: ok ? "ok" : "bad",
      runId: runIdOf(newest),
    };
  }
  const failed = deploys.filter((e) => outcome(e) !== "succeeded").length;
  const tone: TimelineDot = outcome(newest) !== "succeeded" ? "bad" : failed > 0 ? "warn" : "ok";
  return { title: s.timeline.fold.deployedMany(resource, deploys.length, failed), tone };
}

function backupGroup(entries: TimelineEntry[], ok: boolean): Pick<FoldedGroup, "title" | "tone"> {
  const names = [...new Set(entries.map((e) => e.resource))].join(s.punct.list);
  return ok ? { title: s.timeline.fold.backups(names), tone: "ok" } : { title: s.timeline.fold.backupsFailed(names), tone: "bad" };
}

/** Health changes of one resource; undefined when only checks changed. */
function healthGroup(resource: string, entries: TimelineEntry[]): Pick<FoldedGroup, "title" | "tone"> | undefined {
  const changes = entries.filter((e) => e.kind === "health.changed");
  const newest = changes[0];
  const oldest = changes.at(-1);
  if (!newest || !oldest) return undefined;
  const now = healthOf(newest, "health");
  const nowLabel = now ? s.health[now] : "";
  const tone = healthTone(now);
  if (changes.length === 1) return { title: s.timeline.fold.now(resource, nowLabel), tone };
  const worst = healthOf(oldest, "health");
  if (changes.length === 2 && now === "healthy" && healthOf(oldest, "previous") === "healthy" && worst && worst !== "healthy") {
    const ms = Date.parse(newest.time) - Date.parse(oldest.time);
    return { title: s.timeline.fold.recovered(resource, s.health[worst], formatSpan(ms)), tone: "warn" };
  }
  return { title: s.timeline.fold.flapping(resource, changes.length, nowLabel), tone: now === "healthy" ? "warn" : tone };
}

function single(e: TimelineEntry): FoldedGroup {
  const text = translate(e.summaryMessage);
  return {
    key: `${e.kind}:${e.resource}:${e.time}:${e.ref}`,
    time: e.time,
    tone: timelineDot(e),
    title: e.resource ? `${e.resource}${s.punct.colon}${text}` : text,
    entries: [e],
  };
}

/**
 * Folds a newest-first list into stories: the deployments of a resource
 * (with their lifecycle changes), successful and failed backups, and the
 * health changes of a resource (with their check changes). Everything else
 * stays one entry per line. Stories are ordered by their newest entry.
 */
export function foldTimeline(entries: readonly TimelineEntry[]): FoldedGroup[] {
  const stories = new Map<string, TimelineEntry[]>();
  const out: FoldedGroup[] = [];
  const order: (string | FoldedGroup)[] = [];
  for (const e of entries) {
    const story = storyOf(e);
    if (!story) {
      order.push(single(e));
      continue;
    }
    const list = stories.get(story);
    if (list) list.push(e);
    else {
      stories.set(story, [e]);
      order.push(story);
    }
  }
  for (const item of order) {
    if (typeof item !== "string") {
      out.push(item);
      continue;
    }
    const list = stories.get(item) ?? [];
    const first = list[0];
    if (!first) continue;
    const [kind, rest = ""] = item.slice(0, item.lastIndexOf("|")).split(/:(.*)/s);
    const summary =
      kind === "deploy" ? deployGroup(rest, list) : kind === "backup" ? backupGroup(list, rest === "ok") : healthGroup(rest, list);
    if (!summary) {
      out.push(...list.map(single));
      continue;
    }
    out.push({ key: item, time: first.time, entries: list, ...summary });
  }
  return out.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

/** Splits newest-first stories into runs of the same local day of their newest entry, keeping the order. */
export function groupStoriesByDay(groups: readonly FoldedGroup[]): { day: string; groups: FoldedGroup[] }[] {
  const out: { day: string; groups: FoldedGroup[] }[] = [];
  for (const g of groups) {
    const day = localDay(g.time);
    const last = out.at(-1);
    if (last && last.day === day) last.groups.push(g);
    else out.push({ day, groups: [g] });
  }
  return out;
}

/** Several runs of one policy that read as one line. */
export interface RunGroup {
  key: string;
  policy: string;
  /** Newest first. A group of several holds successful runs only. */
  runs: RunSummary[];
}

/**
 * Folds a newest-first run list: consecutive successful runs of the same
 * policy (and mode) become one group at the position of the newest, and a
 * run of any other outcome ends the streak and stays on its own line, so a
 * failure is never hidden in a count.
 */
export function foldRuns(runs: readonly RunSummary[]): RunGroup[] {
  const out: RunGroup[] = [];
  const open = new Map<string, RunGroup>();
  for (const r of runs) {
    const streak = `${r.policy}\u0000${r.mode}`;
    if (r.status !== "succeeded") {
      open.delete(streak);
      out.push({ key: r.id, policy: r.policy, runs: [r] });
      continue;
    }
    const group = open.get(streak);
    if (group) {
      group.runs.push(r);
      continue;
    }
    const created: RunGroup = { key: r.id, policy: r.policy, runs: [r] };
    open.set(streak, created);
    out.push(created);
  }
  return out;
}
