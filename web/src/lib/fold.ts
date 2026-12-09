import type { Health, TimelineEntry } from "../api/types";
import { s } from "../strings";
import { formatDuration, shortVersion } from "./format";
import { translate } from "./messages";
import { timelineDot, type TimelineDot } from "./status";
import { timelineField } from "./timeline";

/** Timeline entries that tell one story, summarized in one line. */
export interface FoldedGroup {
  key: string;
  /** The newest entry's time. */
  time: string;
  tone: TimelineDot;
  title: string;
  /** Newest first. */
  entries: TimelineEntry[];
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

/** Which story an entry belongs to; undefined keeps it on its own line. */
function storyOf(e: TimelineEntry): string | undefined {
  const action = timelineField(e.data ?? {}, "action");
  if (e.kind === "deployment" || (e.kind === "lifecycle.changed" && action === "deploy")) return `deploy:${e.resource}`;
  if (e.kind === "backup") return outcome(e) === "succeeded" ? "backup:ok" : "backup:failed";
  if (e.kind === "health.changed" || e.kind === "check.changed") return `health:${e.resource}`;
  return undefined;
}

function deployGroup(resource: string, entries: TimelineEntry[]): Pick<FoldedGroup, "title" | "tone"> {
  const deploys = entries.filter((e) => e.kind === "deployment");
  const ok = deploys.filter((e) => outcome(e) === "succeeded");
  const failed = deploys.length - ok.length;
  let title = s.timeline.fold.deploys(resource, ok.length, failed);
  const version = ok[0] ? timelineField(ok[0].data ?? {}, "version") : undefined;
  if (typeof version === "string" && version) title += s.punct.comma + s.timeline.fold.version(shortVersion(version));
  const newest = deploys[0];
  const tone: TimelineDot = !newest ? "act" : outcome(newest) !== "succeeded" ? "bad" : failed > 0 ? "warn" : "ok";
  return { title, tone };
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
    return { title: s.timeline.fold.recovered(resource, s.health[worst], formatDuration(ms)), tone: "warn" };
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
    const [kind, rest = ""] = item.split(/:(.*)/s);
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
