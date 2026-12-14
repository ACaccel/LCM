import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { runsQuery } from "../api/queries";
import type { RunNode, RunSummary, Trigger } from "../api/types";
import { intlLocale } from "../i18n/locale";
import { s } from "../strings";
import { formatTime, shortVersion, startOfDay } from "./format";

/** Run pages loaded for the week overview at most: 6 x 50 runs. */
const RECENT_PAGES = 6;

/** Local midnight `days` days before the day containing `now`. */
export function daysAgo(days: number, now: Date = new Date()): Date {
  const d = startOfDay(now);
  d.setDate(d.getDate() - days);
  return d;
}

/** "today 13:51" for today, "11/14 14:41" for other days. */
export function whenLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const time = formatTime(iso, now);
  return startOfDay(d).getTime() === startOfDay(now).getTime() ? `${s.resource.today} ${time}` : time;
}

function cronText(schedule: string): string {
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(schedule.trim());
  if (daily) return s.automation.trigger.daily(`${daily[2]!.padStart(2, "0")}:${daily[1]!.padStart(2, "0")}`);
  const weekly = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/.exec(schedule.trim());
  if (weekly) {
    // 2023-01-01 was a Sunday, so day 0 is Sunday as in cron.
    const day = new Intl.DateTimeFormat(intlLocale, { weekday: "long" }).format(new Date(2023, 0, 1 + Number(weekly[3])));
    return s.automation.trigger.weekly(day, `${weekly[2]!.padStart(2, "0")}:${weekly[1]!.padStart(2, "0")}`);
  }
  return s.automation.trigger.cron(schedule.trim());
}

const SIGNAL_KINDS: Record<string, string> = {
  "health.changed": s.automation.trigger.signals.health,
  "check.changed": s.automation.trigger.signals.check,
  "lifecycle.changed": s.automation.trigger.signals.lifecycle,
  alert: s.automation.trigger.signals.alert,
};

/** What starts a policy, in plain words. */
export function triggerText(t: Pick<Trigger, "type" | "props">): string {
  switch (t.type) {
    case "trigger.git":
      return s.automation.trigger.git;
    case "trigger.cron":
      return typeof t.props["schedule"] === "string" ? cronText(t.props["schedule"]) : s.automation.trigger.cron("");
    case "trigger.signal": {
      const kinds = Array.isArray(t.props["kinds"]) ? t.props["kinds"].filter((k): k is string => typeof k === "string") : [];
      const named = [...new Set(kinds.map((k) => SIGNAL_KINDS[k]).filter((x): x is string => !!x))];
      return named.length > 0 ? named.join(s.punct.list) : s.automation.trigger.signals.any;
    }
    case "trigger.webhook":
      return s.automation.trigger.webhook;
    case "trigger.manual":
      return s.automation.trigger.manual;
    default:
      return t.type;
  }
}

/** All triggers of a policy as one phrase; a policy without triggers is started by hand. */
export function triggersText(triggers: readonly Pick<Trigger, "type" | "props">[]): string {
  const texts = [...new Set(triggers.map(triggerText))];
  return texts.length > 0 ? texts.join(s.punct.list) : s.automation.trigger.manual;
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

export interface DayCell {
  /** Local day, YYYY-MM-DD. */
  day: string;
  succeeded: number;
  failed: number;
}

const FAILED: ReadonlySet<string> = new Set(["failed", "interrupted"]);

export function isFailedRun(status: RunSummary["status"]): boolean {
  return FAILED.has(status);
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The last 7 local days, oldest first, with the outcome counts of the runs created on each. */
export function weekCells(runs: readonly RunSummary[], now: Date = new Date()): DayCell[] {
  const cells = Array.from({ length: 7 }, (_, i): DayCell => ({ day: dayKey(daysAgo(6 - i, now)), succeeded: 0, failed: 0 }));
  const byDay = new Map(cells.map((c) => [c.day, c]));
  for (const r of runs) {
    const cell = byDay.get(dayKey(new Date(r.createdAt)));
    if (!cell) continue;
    if (r.status === "succeeded") cell.succeeded += 1;
    else if (isFailedRun(r.status)) cell.failed += 1;
  }
  return cells;
}

/**
 * The newest runs, enough of them to cover the last `days` days (or the
 * page cap), loaded page by page. `complete` is false when the cap was
 * reached before the window was covered.
 */
export function useRecentRuns(days = 7) {
  const q = useInfiniteQuery(runsQuery({}));
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const pageCount = q.data?.pages.length ?? 0;
  const runs = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const since = daysAgo(days - 1).getTime();
  const oldest = runs.at(-1);
  const covered = !!oldest && Date.parse(oldest.createdAt) < since;
  const capped = pageCount >= RECENT_PAGES;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !covered && !capped) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, covered, capped, fetchNextPage]);
  const windowRuns = useMemo(() => runs.filter((r) => Date.parse(r.createdAt) >= since), [runs, since]);
  return {
    runs: windowRuns,
    isPending: q.isPending,
    error: q.error,
    refetch: () => void q.refetch(),
    complete: !hasNextPage || covered,
  };
}

/**
 * Splits a run's nodes into the steps that took part and the ones on
 * branches the run never took (status `dead`), which are shown apart.
 */
export function splitSteps(nodes: readonly RunNode[]): { steps: RunNode[]; skipped: RunNode[] } {
  return { steps: nodes.filter((n) => n.status !== "dead"), skipped: nodes.filter((n) => n.status === "dead") };
}
