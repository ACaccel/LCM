import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useRef } from "react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { resourcesQuery, timelineQuery } from "../api/queries";
import type { TimelineEntry } from "../api/types";
import { Drawer, useDrawerParam } from "../components/drawer";
import { EmptyState } from "../components/empty-state";
import { FilterChips } from "../components/filter-chips";
import { Fold } from "../components/fold";
import type { TimeRange } from "../components/range-switch";
import { StatusBadge } from "../components/status-badge";
import { TimelineEvents } from "../components/timeline-list";
import { ErrorBox, Spinner } from "../components/ui";
import { foldTimeline, groupStoriesByDay, runIdOf } from "../lib/fold";
import type { FoldedGroup } from "../lib/fold";
import { formatAbsolute, formatClock, formatFull } from "../lib/time";
import { translate } from "../lib/messages";
import { dayLabel, flattenTimeline } from "../lib/timeline";
import { s } from "../strings";
import { AlertsView } from "./alerts";

/**
 * The quick categories and the entry kinds each one shows. Deploys include
 * the lifecycle changes so a deploy can fold with its steps; kinds that fit
 * no category (routes, jobs) appear under All. External alerts are not
 * timeline entries but their own list, so that chip switches the view.
 */
const CATEGORIES = {
  all: [],
  deploys: ["deployment", "lifecycle.changed"],
  backups: ["backup"],
  health: ["health.changed", "check.changed"],
  config: ["config.changed"],
} as const;
type Category = keyof typeof CATEGORIES;
type Chip = Category | "alerts" | "custom";

/** The URL value that names an entry: its id, or its time and kind while a live entry has no id yet. */
export function entryParam(e: TimelineEntry): string {
  return e.id > 0 ? String(e.id) : `t${Date.parse(e.time)}-${e.kind}-${e.resource}`;
}

/** How many extra pages are fetched to reach an entry that a link names. */
const SEEK_PAGES = 20;

function storyKind(g: FoldedGroup): string {
  if (g.key.startsWith("deploy:")) return "deployment";
  if (g.key.startsWith("backup:")) return "backup";
  if (g.key.startsWith("health:")) return "health.changed";
  return g.entries[0]?.kind ?? "";
}

/** The result of a story in the shared words: an outcome for what LCM did, a state for health. */
function Result({ group }: { group: FoldedGroup }) {
  const kind = storyKind(group);
  if (group.tone === "ok" && kind === "health.changed") return <StatusBadge state="ok" />;
  if (kind === "health.changed" || kind === "check.changed") {
    if (group.tone === "bad") return <StatusBadge state="bad" />;
    if (group.tone === "warn") return <StatusBadge state="warn" />;
    return null;
  }
  const acted = kind === "deployment" || kind === "backup" || kind === "action" || kind === "job";
  if (!acted) return null;
  if (group.tone === "bad") return <StatusBadge outcome="failed" />;
  if (group.tone === "warn") return <StatusBadge tone="warn" label={s.history.partial} />;
  return <StatusBadge outcome="succeeded" />;
}

/** One story or entry of the activity list: the entries behind it, the run, and the original server text folded. */
function ActivityDrawer({ group, onClose, onPrevious, onNext }: { group: FoldedGroup; onClose: () => void; onPrevious?: () => void; onNext?: () => void }) {
  const newest = group.entries[0]!;
  const kind = storyKind(group);
  const resources = [...new Set(group.entries.map((e) => e.resource).filter(Boolean))];
  const runId = group.runId ?? runIdOf(newest);
  const originals = group.entries.filter((e) => e.summary && e.summary !== translate(e.summaryMessage));
  return (
    <Drawer
      title={group.title}
      status={<Result group={group} />}
      subtitle={[formatAbsolute(newest.time), s.timeline.kindNames[kind] ?? kind].join(" · ")}
      onClose={onClose}
      onPrevious={onPrevious}
      onNext={onNext}
      footer={
        resources.length === 1 ? (
          <Link className="btn" to={`/resources/${encodeURIComponent(resources[0]!)}/records`}>
            {s.history.activity.openRecords}
          </Link>
        ) : undefined
      }
    >
      <dl className="hist-facts">
        {resources.length > 0 && (
          <>
            <dt>{s.timeline.resource}</dt>
            <dd>
              {resources.map((r, i) => (
                <Fragment key={r}>
                  {i > 0 && s.punct.list}
                  <Link to={`/resources/${encodeURIComponent(r)}`}>{r}</Link>
                </Fragment>
              ))}
            </dd>
          </>
        )}
        <dt>{s.history.activity.kind}</dt>
        <dd>{s.timeline.kindNames[kind] ?? kind}</dd>
        {runId && (
          <>
            <dt>{s.history.activity.run}</dt>
            <dd>
              <Link to={`/automation/runs?run=${encodeURIComponent(runId)}`}>{s.timeline.viewRun}</Link>
            </dd>
          </>
        )}
      </dl>
      <section className="ui-sect">
        <h3>{s.history.activity.events(group.entries.length)}</h3>
        <TimelineEvents entries={group.entries} showResource />
      </section>
      {originals.length > 0 && (
        <Fold summary={s.history.activity.original}>
          <ul className="plain-list">
            {originals.map((e) => (
              <li key={entryParam(e)} className="small">
                {e.resource ? `${e.resource}${s.punct.colon}${e.summary}` : e.summary}
              </li>
            ))}
          </ul>
        </Fold>
      )}
      <Fold summary={s.common.technicalDetails}>
        <pre className="ui-log">{JSON.stringify(group.entries.map((e) => ({ id: e.id, kind: e.kind, ref: e.ref, data: e.data })), null, 2)}</pre>
      </Fold>
    </Drawer>
  );
}

function Row({ group, selected, onOpen }: { group: FoldedGroup; selected: boolean; onOpen: () => void }) {
  const kind = storyKind(group);
  const many = group.entries.length > 1;
  const click = (e: MouseEvent | KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("a")) return;
    onOpen();
  };
  return (
    <li className={selected ? "hist-li sel" : "hist-li"} onClick={click}>
      <time className="hist-t" dateTime={group.time} title={formatFull(group.time)}>
        {formatClock(group.time)}
      </time>
      <span className="ui-tag">{s.timeline.kindNames[kind] ?? kind}</span>
      <div className="hist-what">
        <button type="button" className="hist-open" onClick={onOpen}>
          {group.title}
        </button>
        {many && <div className="sub">{s.history.activity.events(group.entries.length)}</div>}
      </div>
      <Result group={group} />
    </li>
  );
}

/**
 * What happened to the resources in the shared time range, folded so one
 * story is one row (a deploy with its steps, a health episode, a day's
 * backups) and grouped by day; a row opens a drawer (`entry`). The filters
 * are in the URL: `type` for the category (`alerts` shows the external alerts
 * instead), `resource`, and `kind` (once per kind) as older links have it.
 * A sentinel below the list loads the next page when it scrolls into view,
 * and a button does the same without IntersectionObserver.
 */
export function ActivityTab({ range }: { range: TimeRange }) {
  const [params, setParams] = useSearchParams();
  const legacyKinds = params.getAll("kind");
  // Older links reach the alerts as the only kind `alert`.
  const legacyAlerts = legacyKinds.length === 1 && legacyKinds[0] === "alert";
  const rawType = params.get("type") ?? "";
  const chip: Chip = legacyAlerts || rawType === "alerts" ? "alerts" : legacyKinds.length > 0 ? "custom" : rawType in CATEGORIES ? (rawType as Category) : "all";
  const kinds = chip === "alerts" ? [] : legacyKinds.length > 0 ? legacyKinds : [...CATEGORIES[chip === "custom" ? "all" : chip]];
  const resource = params.get("resource") ?? "";
  const resources = useQuery(resourcesQuery());
  const drawer = useDrawerParam("entry");
  const q = useInfiniteQuery({ ...timelineQuery({ resource: resource || undefined, kinds, from: range.from, to: range.to }), enabled: chip !== "alerts" });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const sentinel = useRef<HTMLDivElement>(null);
  const days = useMemo(() => groupStoriesByDay(foldTimeline(flattenTimeline(q.data?.pages ?? []))), [q.data]);
  const flat = useMemo(() => days.flatMap((d) => d.groups), [days]);
  const pages = q.data?.pages.length ?? 0;

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const openIndex = drawer.value === null ? -1 : flat.findIndex((g) => g.entries.some((e) => entryParam(e) === drawer.value));
  const shown = openIndex >= 0 ? flat[openIndex] : undefined;
  // A link may name an entry beyond the first page: load further pages until it appears.
  const seeking = drawer.open && !shown && chip !== "alerts" && !drawer.value?.startsWith("alert:");
  useEffect(() => {
    if (seeking && hasNextPage && !isFetchingNextPage && pages < SEEK_PAGES) void fetchNextPage();
  }, [seeking, hasNextPage, isFetchingNextPage, pages, fetchNextPage]);

  function update(change: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params);
    change(next);
    setParams(next, { replace: true });
  }
  const step = (delta: number) => {
    const next = flat[openIndex + delta];
    return openIndex >= 0 && next ? () => drawer.show(entryParam(next.entries[0]!)) : undefined;
  };

  const now = new Date();
  const chips: { value: Chip; label: string }[] = [...(Object.keys(CATEGORIES) as Category[]), "alerts" as const].map((c) => ({ value: c, label: s.history.chips[c]! }));
  const trailing: ReactNode = (
    <select aria-label={s.timeline.resource} value={resource} onChange={(e) => update((next) => (e.target.value ? next.set("resource", e.target.value) : next.delete("resource")))}>
      <option value="">{s.timeline.allResources}</option>
      {resource && !(resources.data ?? []).some((x) => x.name === resource) && <option value={resource}>{resource}</option>}
      {(resources.data ?? []).map((x) => (
        <option key={x.name} value={x.name}>
          {x.name}
        </option>
      ))}
    </select>
  );

  return (
    <>
      <FilterChips<Chip>
        label={s.timeline.kinds}
        chips={chips}
        value={chip}
        onChange={(v) =>
          update((next) => {
            next.delete("kind");
            next.delete("entry");
            if (v === "all" || v === "custom") next.delete("type");
            else next.set("type", v);
          })
        }
        trailing={trailing}
      />
      {chip === "alerts" ? (
        <AlertsView range={range} resource={resource} />
      ) : (
        <>
          {q.isPending && <Spinner />}
          <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
          {q.data && !hasNextPage && days.length === 0 && <EmptyState title={s.timeline.empty} />}
          {days.map((d) => {
            const label = dayLabel(d.day, d.groups[0]!.time, now);
            return (
              <section key={d.day} className="hist-day" aria-label={label}>
                <h3 className="hist-day-h">
                  <time dateTime={d.day}>{label}</time>
                </h3>
                <ul className="hist-list">
                  {d.groups.map((g) => (
                    <Row key={g.key} group={g} selected={shown === g} onOpen={() => drawer.show(entryParam(g.entries[0]!))} />
                  ))}
                </ul>
              </section>
            );
          })}
          <div ref={sentinel} />
          {hasNextPage && (
            <p className="hist-more">
              <button type="button" className="btn" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                {isFetchingNextPage ? s.common.loading : s.common.more}
              </button>
            </p>
          )}
          {drawer.open && shown && <ActivityDrawer group={shown} onClose={drawer.close} onPrevious={step(-1)} onNext={step(1)} />}
          {drawer.open && !shown && !q.isPending && !hasNextPage && !isFetchingNextPage && (
            <Drawer title={s.history.activity.notFoundTitle} onClose={drawer.close}>
              <p className="muted">{s.history.activity.notFound}</p>
            </Drawer>
          )}
        </>
      )}
    </>
  );
}
