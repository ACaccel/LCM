import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { attentionQuery, overviewQuery, policiesQuery, runsQuery, timelineQuery } from "../api/queries";
import { securityStatusQuery } from "../api/security";
import type { Overview } from "../api/types";
import { Card } from "../components/card";
import { EmptyState } from "../components/empty-state";
import { MoreMenu } from "../components/more-menu";
import { PageHeader } from "../components/page-header";
import { Stat } from "../components/stat";
import { StatusBadge } from "../components/status-badge";
import { Duration, Time } from "../components/time";
import { Async, ErrorBox, Spinner, Tag } from "../components/ui";
import { useTick } from "../hooks";
import { activeRunCounts } from "../lib/automation";
import { dismiss, dismissedIds } from "../lib/dismissed";
import { foldTimeline } from "../lib/fold";
import { formatAbsolute, formatClock, startOfDay } from "../lib/time";
import { hostFlagOf, useHostDrift } from "../lib/host-components";
import type { HomeArea, HomeItem } from "../lib/home";
import { attentionHref, buildItems, factsOfOverview, resourceCounts } from "../lib/home";
import { resourceState, withHostFlag } from "../lib/resource-status";
import type { HostFlag } from "../lib/resource-status";
import { flattenTimeline } from "../lib/timeline";
import { navCounts } from "../layout/nav-counts";
import { s, sec, secLabels } from "../strings";

const t = s.overview;

export { attentionHref };

/** Today's timeline loads page by page up to this many pages. */
const TODAY_PAGES = 6;
/** Rows of needs-attention shown before "show the rest". */
const FIRST_ITEMS = 8;
/** Stories of today's activity listed on the page. */
const TODAY_STORIES = 8;
/** A security monitor that has not polled for this long is not updating. */
const SECURITY_STALE_MS = 300_000;

const AREA_TAG: Record<HomeArea, string> = {
  resource: t.attention.kinds["resource"] ?? "",
  security: t.attention.kinds["security"] ?? "",
  automation: t.attention.kinds["run"] ?? "",
  alert: t.attention.kinds["alert"] ?? "",
  backup: t.attention.kinds["backup"] ?? "",
};

const ACTION_LABEL = { view: t.attention.view, handle: t.attention.handle, viewRun: t.attention.viewRun } as const;

/** Keeps each " · " detail of a story (result, duration) in one piece; only the first part may wrap inside. */
function TitleSegments({ title }: { title: string }) {
  const [head, ...rest] = title.split(" · ");
  return (
    <>
      {head}
      {rest.map((part, i) => (
        <Fragment key={i}>
          {" "}
          <span className="nowrap">{`· ${part}`}</span>
        </Fragment>
      ))}
    </>
  );
}

function ItemRow({ item, now, onDismiss }: { item: HomeItem; now: number; onDismiss: (item: HomeItem) => void }) {
  const since = item.since ? Date.parse(item.since) : NaN;
  return (
    <li className={`home-item ${item.state}`}>
      {/* An incident is pending, with its severity as colour; the five status words belong to resources. */}
      {item.area === "security" ? <StatusBadge tone={item.state} label={sec.incidents.status.pending} /> : <StatusBadge state={item.state} />}
      <div className="what">
        <b>{item.title}</b>
        {item.reason && <div className="sub">{item.reason}</div>}
      </div>
      <Tag>{AREA_TAG[item.area]}</Tag>
      {/* Which monitoring layer reported a security item. */}
      {item.source?.source && <Tag>{secLabels.source[item.source.source]}</Tag>}
      <span className="when muted small">
        {!item.since ? null : item.area === "resource" ? <Duration ms={Number.isFinite(since) ? now - since : null} ongoing /> : <Time at={item.since} />}
      </span>
      <Link className="btn small" to={item.href}>
        {ACTION_LABEL[item.action]}
      </Link>
      {item.dismissible ? (
        <MoreMenu compact label={t.attention.rowMenu(item.title)} items={[{ key: "dismiss", label: t.attention.dismiss, onSelect: () => onDismiss(item) }]} />
      ) : (
        <span className="home-item-gap" aria-hidden="true" />
      )}
    </li>
  );
}

function Attention({ items, truncated, onDismiss }: { items: readonly HomeItem[]; truncated: boolean; onDismiss: (item: HomeItem) => void }) {
  const [all, setAll] = useState(false);
  const now = useTick(30_000);
  const shown = all ? items : items.slice(0, FIRST_ITEMS);
  const hidden = items.length - shown.length;
  return (
    <Card title={t.attention.title} note={t.attention.note} flush>
      {items.length === 0 ? (
        <p className="home-empty">{t.attention.empty}</p>
      ) : (
        <ul className="home-items" aria-label={t.attention.title}>
          {shown.map((item) => (
            <ItemRow key={item.id} item={item} now={now} onDismiss={onDismiss} />
          ))}
        </ul>
      )}
      {(hidden > 0 || (all && items.length > FIRST_ITEMS)) && (
        <button type="button" className="btn link home-more" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? t.attention.less : t.attention.more(hidden)}
        </button>
      )}
      {truncated && <p className="meta home-note">{t.attention.truncated}</p>}
    </Card>
  );
}

function ResourceStatus({ data, host }: { data: Overview; host: HostFlag | undefined }) {
  const rows = data.resources.map((r) => ({ r, st: withHostFlag(resourceState(factsOfOverview(r)), r.name, host) }));
  const problems = rows.filter((x) => x.st.problem);
  const fine = rows.filter((x) => x.st.state === "ok" && !x.st.problem);
  const rest = rows.filter((x) => !x.st.problem && x.st.state !== "ok");
  const reasons = new Map(data.attention.map((a) => [a.name, a.reasons]));
  return (
    <Card title={t.resources.title} right={<Link to="/resources">{t.resources.all} →</Link>}>
      {problems.length > 0 && (
        <div className="home-tiles">
          {problems.map(({ r, st }) => (
            <Link key={r.name} to={`/resources/${encodeURIComponent(r.name)}`} className={`home-tile ${st.state === "ok" ? "warn" : st.state}`}>
              <div className="n">
                <span className="name" title={r.name}>
                  {r.name}
                </span>
                <StatusBadge state={st.state} label={st.label} />
              </div>
              <div className="m">
                {s.resourceType[r.type]}
                {s.resources.metric.sep}
                {r.uptime !== null && !reasons.has(r.name) && st.state !== "ok" ? t.resources.uptime(`${(Math.round(r.uptime * 1000) / 10).toString()}%`) : st.reason}
              </div>
            </Link>
          ))}
        </div>
      )}
      {fine.length > 0 && (
        <>
          <div className="home-group small muted">{t.resources.healthy(fine.length)}</div>
          <div className="home-chips">
            {fine.map(({ r }) => (
              <Link key={r.name} to={`/resources/${encodeURIComponent(r.name)}`} className="home-chip">
                <span className="hdot ok" aria-hidden="true" />
                {r.name}
              </Link>
            ))}
          </div>
        </>
      )}
      {rest.length > 0 && (
        <>
          <div className="home-group small muted">{t.resources.others(rest.length)}</div>
          <div className="home-chips">
            {rest.map(({ r, st }) => (
              <Link key={r.name} to={`/resources/${encodeURIComponent(r.name)}`} className="home-chip">
                <span className={`hdot ${st.state}`} aria-hidden="true" />
                {r.name}
                <span className="muted"> {st.label ?? s.ui.status[st.state]}</span>
              </Link>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

function Today({ from }: { from: string }) {
  const q = useInfiniteQuery(timelineQuery({ from }));
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const pages = q.data?.pages.length ?? 0;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && pages < TODAY_PAGES) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, pages, fetchNextPage]);
  const groups = useMemo(() => foldTimeline(flattenTimeline(q.data?.pages ?? [])).slice(0, TODAY_STORIES), [q.data]);
  return (
    <Card title={t.today.title} right={<Link to="/history/activity">{t.today.all} →</Link>} flush>
      {q.isPending ? (
        <div className="home-pad">
          <Spinner />
        </div>
      ) : q.isError ? (
        <div className="home-pad">
          <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
        </div>
      ) : groups.length === 0 ? (
        <p className="home-empty">{t.today.empty}</p>
      ) : (
        <ul className="home-today">
          {groups.map((g) => (
            <li key={g.key}>
              <time dateTime={g.time}>{formatClock(g.time)}</time>
              <span className={`hdot ${g.tone}`} aria-hidden="true" />
              <span className="what">
                <TitleSegments title={g.title} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The three area cards: the big number is each area's open count, the same one the navigation shows. */
function Summary({ overview }: { overview: Overview }) {
  const attention = useQuery(attentionQuery());
  const policies = useQuery(policiesQuery());
  const security = useQuery(securityStatusQuery());
  const active = useInfiniteQuery({ ...runsQuery({ status: ["queued", "running", "suspended"] }), enabled: overview.activeRuns > 0 });
  const now = useTick(60_000);
  // Host files behind this build make the local machine a problem, as in the navigation and the list.
  const drift = useHostDrift();
  const counts = resourceCounts(overview.resources, hostFlagOf(drift));
  const nav = navCounts({ policies: policies.data, attention: attention.data });
  const problems = counts.problems;

  // The runs page's words: a run that is executing is running, one that is queued or suspended is waiting.
  const { running, waiting } = activeRunCounts(overview.activeRuns, active.data?.pages[0]?.items ?? []);
  const byType = overview.types
    .filter((x) => x.total - x.retired > 0)
    .map((x) => t.cards.resources.type(s.resourceType[x.type], x.total - x.retired))
    .join(s.resources.metric.sep);
  const status = security.data;
  const securityDetail = !status
    ? undefined
    : !status.enabled
      ? t.cards.security.off
      : status.lastError
        ? t.cards.security.error
        : !status.lastPollAt || now - Date.parse(status.lastPollAt) > SECURITY_STALE_MS
          ? t.cards.security.stale
          : t.cards.security.ok;

  const open = (n: number | undefined, tone: "bad" | "warn" | undefined) => ({ value: n ?? "—", tone: n === undefined ? undefined : n > 0 ? (tone ?? "warn") : ("ok" as const) });
  const resources = open(problems, counts.bad > 0 ? "bad" : "warn");
  const automation = open(policies.data ? (nav.automation?.count ?? 0) : undefined, "warn");
  const securityOpen = open(attention.data ? (nav.security?.count ?? 0) : undefined, nav.security?.tone);
  return (
    <div className="grid g3 home-stats">
      <Stat label={t.cards.resources.title} value={resources.value} unit={t.cards.resources.unit(problems)} tone={resources.tone} detail={t.cards.resources.detail(counts.total, byType)} to="/resources" />
      <Stat
        label={t.cards.automation.title}
        value={automation.value}
        unit={t.cards.automation.unit(nav.automation?.count ?? 0)}
        tone={automation.tone}
        detail={policies.data ? (policies.data.length === 0 ? t.cards.automation.none : t.cards.automation.detail(policies.data.length, running, waiting)) : undefined}
        to="/automation"
      />
      <Stat label={t.cards.security.title} value={securityOpen.value} unit={t.cards.security.unit(nav.security?.count ?? 0)} tone={securityOpen.tone} detail={securityDetail} to="/security" />
    </div>
  );
}

function HomeBody({ overview, items, onDismiss }: { overview: Overview; items: readonly HomeItem[]; onDismiss: (item: HomeItem) => void }) {
  const attention = useQuery(attentionQuery());
  const drift = useHostDrift();
  if (overview.resources.length === 0 && overview.types.every((x) => x.total === 0) && items.length === 0 && attention.isSuccess) {
    return (
      <EmptyState title={t.noResources}>
        <Link className="btn primary" to="/resources?create=1">
          {t.createFirst}
        </Link>
      </EmptyState>
    );
  }
  return (
    <>
      <Summary overview={overview} />
      {attention.isPending ? (
        <Spinner />
      ) : attention.isError ? (
        <ErrorBox error={attention.error} onRetry={() => void attention.refetch()} />
      ) : (
        <Attention items={items} truncated={attention.data.truncated} onDismiss={onDismiss} />
      )}
      <div className="grid g-main">
        <ResourceStatus data={overview} host={hostFlagOf(drift)} />
        <Today from={startOfDay().toISOString()} />
      </div>
    </>
  );
}

export function HomePage() {
  // One request covers the resources whatever their number; the event stream
  // refreshes it and the attention list.
  const day = startOfDay();
  const overview = useQuery(overviewQuery(day));
  const attention = useQuery(attentionQuery());
  const [hidden, setHidden] = useState(dismissedIds);
  const onDismiss = (item: HomeItem) => {
    // Hidden for this page even when the browser refuses to remember it.
    dismiss(item.id);
    setHidden((prev) => new Set(prev).add(item.id));
  };
  const data = overview.data;
  const drift = useHostDrift();
  const items = useMemo(() => (data ? buildItems(data, attention.data?.items ?? [], hidden, drift) : []), [data, attention.data, hidden, drift]);
  const counts = data ? resourceCounts(data.resources, hostFlagOf(drift)) : null;
  const summary = counts && (
    <span role="status">
      {items.length > 0 ? <b className={`home-hot ${items.some((i) => i.state === "bad") ? "bad" : "warn"}`}>{t.head.open(items.length)}</b> : <b className="home-hot ok">{t.head.allClear}</b>}
      {s.resources.metric.sep}
      {t.head.resources(counts.total, counts.ok)}
    </span>
  );
  return (
    <div className="page home">
      <PageHeader title={t.title} summary={summary} actions={data && <span className="muted small">{t.updated(formatAbsolute(data.generatedAt))}</span>} />
      <Async q={overview}>{(o) => <HomeBody overview={o} items={items} onDismiss={onDismiss} />}</Async>
    </div>
  );
}
