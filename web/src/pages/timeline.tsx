import { useQuery, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import { resourcesQuery, timelineQuery } from "../api/queries";
import { ChipFilter } from "../components/chip-filter";
import { GroupedList } from "../components/grouped-list";
import type { TimeRange } from "../components/range-switch";
import { dayLabel } from "../components/timeline-panel";
import { Empty, ErrorBox, Spinner } from "../components/ui";
import { foldTimeline, groupStoriesByDay } from "../lib/fold";
import { flattenTimeline } from "../lib/timeline";
import { s } from "../strings";

/**
 * The quick categories and the entry kinds each one shows. Deploys include
 * the lifecycle changes so a deploy can fold with its steps; kinds that fit
 * no category (routes, jobs) appear under All.
 */
const CATEGORIES = {
  all: [],
  deploys: ["deployment", "lifecycle.changed"],
  backups: ["backup"],
  health: ["health.changed", "check.changed", "alert"],
  config: ["config.changed", "config.conflict", "config.invalid"],
} as const;
type Category = keyof typeof CATEGORIES;
type Chip = Category | "custom";

/**
 * What happened to the resources in the shared time range, folded so one
 * story is one row (a deploy with its steps, a health episode, a day's
 * backups) and grouped by day. The filters are in the URL: `type` for the
 * category, `resource`, and `kind` (once per kind) as older links have it.
 * A sentinel below the list loads the next page when it scrolls into view,
 * and a button does the same without IntersectionObserver.
 */
export function ActivityTab({ range }: { range: TimeRange }) {
  const [params, setParams] = useSearchParams();
  const legacyKinds = params.getAll("kind");
  const rawType = params.get("type") ?? "";
  const chip: Chip = legacyKinds.length > 0 ? "custom" : rawType in CATEGORIES ? (rawType as Category) : "all";
  const kinds = legacyKinds.length > 0 ? legacyKinds : [...CATEGORIES[chip === "custom" ? "all" : chip]];
  const resource = params.get("resource") ?? "";
  const resources = useQuery(resourcesQuery());
  const q = useInfiniteQuery(timelineQuery({ resource: resource || undefined, kinds, from: range.from, to: range.to }));
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const sentinel = useRef<HTMLDivElement>(null);
  const days = useMemo(() => groupStoriesByDay(foldTimeline(flattenTimeline(q.data?.pages ?? []))), [q.data]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  function update(change: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params);
    change(next);
    setParams(next, { replace: true });
  }

  const now = new Date();
  return (
    <>
      <p className="meta">{s.timeline.about}</p>
      <ChipFilter<Chip>
        label={s.timeline.kinds}
        chips={(Object.keys(CATEGORIES) as Category[]).map((c) => ({ value: c, label: s.timeline.chips[c] ?? c }))}
        value={chip}
        onChange={(v) =>
          update((next) => {
            next.delete("kind");
            if (v === "all" || v === "custom") next.delete("type");
            else next.set("type", v);
          })
        }
        trailing={
          <select aria-label={s.timeline.resource} value={resource} onChange={(e) => update((next) => (e.target.value ? next.set("resource", e.target.value) : next.delete("resource")))}>
            <option value="">{s.timeline.allResources}</option>
            {resource && !(resources.data ?? []).some((x) => x.name === resource) && <option value={resource}>{resource}</option>}
            {(resources.data ?? []).map((x) => (
              <option key={x.name} value={x.name}>
                {x.name}
              </option>
            ))}
          </select>
        }
      />
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && !hasNextPage && days.length === 0 && <Empty>{s.timeline.empty}</Empty>}
      {days.map((d) => {
        const label = dayLabel(d.day, d.groups[0]!.time, now);
        return (
          <section key={d.day} aria-label={label}>
            <h3 className="day-sep">
              <time dateTime={d.day}>{label}</time>
            </h3>
            <GroupedList groups={d.groups} />
          </section>
        );
      })}
      <div ref={sentinel} />
      {hasNextPage && (
        <p>
          <button type="button" className="btn" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? s.common.loading : s.common.more}
          </button>
        </p>
      )}
    </>
  );
}
