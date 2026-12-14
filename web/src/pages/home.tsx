import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { attentionQuery, overviewQuery, qk, timelineQuery } from "../api/queries";
import { incidentQuery, saveHandling, sk } from "../api/security";
import type { AttentionItem, Overview } from "../api/types";
import { AttentionList } from "../components/attention-list";
import { HealthPill } from "../components/badges";
import { Dialog } from "../components/dialog";
import { GroupedList } from "../components/grouped-list";
import { StatusLine } from "../components/status-line";
import { Async, Empty, ErrorBox, Field, PageHead, Spinner } from "../components/ui";
import { dismiss, dismissedIds } from "../lib/dismissed";
import { foldTimeline } from "../lib/fold";
import { formatTime, startOfDay } from "../lib/format";
import { translate, translateAll } from "../lib/messages";
import { flattenTimeline } from "../lib/timeline";
import { s } from "../strings";
import { useMachineNames } from "./security/shared";

const t = s.overview;

/** Today's timeline loads page by page up to this many pages. */
const TODAY_PAGES = 6;

/** Where an attention item is handled. */
export function attentionHref(item: AttentionItem): string {
  switch (item.kind) {
    case "security":
      return `/security/incidents?incident=${encodeURIComponent(item.ref)}`;
    case "run":
      return `/automation/runs/${encodeURIComponent(item.ref)}`;
    case "alert":
      return item.subject ? `/resources/${encodeURIComponent(item.subject)}` : "/history/alerts";
    case "conflict":
      return "/settings/ownership";
    case "sync":
      return "/settings/sources";
  }
}

/** Items that only go away with time can be hidden in this browser. */
const DISMISSIBLE: ReadonlySet<AttentionItem["kind"]> = new Set(["run", "alert"]);

function AcknowledgeDialog({ item, onClose }: { item: AttentionItem; onClose: () => void }) {
  const incident = useQuery(incidentQuery(item.ref));
  const [reason, setReason] = useState("");
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (version: number) => saveHandling(item.ref, version, { action: "acknowledge", reason: reason.trim() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.attention() });
      void qc.invalidateQueries({ queryKey: sk.all });
      onClose();
    },
  });
  const version = incident.data?.incident.handling.version;
  return (
    <Dialog
      title={t.attention.ackTitle}
      onClose={onClose}
      dirty={reason.trim() !== ""}
      pending={save.isPending}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={version === undefined || reason.trim() === "" || save.isPending}
            onClick={() => version !== undefined && save.mutate(version)}
          >
            {t.attention.acknowledge}
          </button>
        </>
      }
    >
      <div className="stack">
        <p>
          <b>{translate(item.title)}</b>
          {item.detail.message && <span className="meta block">{translate(item.detail)}</span>}
        </p>
        <p className="meta">{t.attention.ackHelp}</p>
        <Field label={t.attention.ackReason} htmlFor="ack-reason">
          <textarea id="ack-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus />
        </Field>
        {incident.isError && <ErrorBox error={incident.error} onRetry={() => void incident.refetch()} />}
        <ErrorBox error={save.error} />
      </div>
    </Dialog>
  );
}

function NeedsAttention({
  items,
  truncated,
  onDismiss,
}: {
  items: readonly AttentionItem[];
  truncated: boolean;
  onDismiss: (item: AttentionItem) => void;
}) {
  const [acknowledging, setAcknowledging] = useState<AttentionItem | null>(null);
  const machines = useMachineNames();
  return (
    <section aria-labelledby="home-attention">
      <h3 id="home-attention">
        {t.attention.title} {items.length > 0 && <span className="count">{items.length}</span>}
      </h3>
      {items.length === 0 ? (
        <p className="banner ok">{t.attention.empty}</p>
      ) : (
        <AttentionList
          items={items}
          href={attentionHref}
          where={(item) => (machines.several && item.machineId ? machines.name(item.machineId) : undefined)}
          actions={(item) =>
            item.kind === "security" ? (
              <button type="button" className="btn small" onClick={() => setAcknowledging(item)}>
                {t.attention.acknowledge}
              </button>
            ) : DISMISSIBLE.has(item.kind) ? (
              <button
                type="button"
                className="btn small link"
                title={t.attention.dismissHelp}
                onClick={() => onDismiss(item)}
              >
                {t.attention.dismiss}
              </button>
            ) : null
          }
        />
      )}
      {truncated && <p className="meta">{t.attention.truncated}</p>}
      {acknowledging && <AcknowledgeDialog item={acknowledging} onClose={() => setAcknowledging(null)} />}
    </section>
  );
}

function Resources({ data }: { data: Overview }) {
  const unhealthy = new Set(data.attention.map((a) => a.name));
  const quiet = data.resources.filter((r) => !unhealthy.has(r.name));
  const total = data.resources.length;
  return (
    <section aria-labelledby="home-resources">
      <div className="row between">
        <h3 id="home-resources">
          {t.resources.title} <span className="count">{total}</span>
        </h3>
        <Link to="/resources">{t.resources.all} →</Link>
      </div>
      {data.attention.length > 0 && (
        <div className="cards" aria-label={t.resources.unhealthyFirst}>
          {data.attention.map((a) => (
            <Link key={a.name} to={`/resources/${encodeURIComponent(a.name)}`} className="svc-card attention">
              <div className="top">
                <span className="name" title={a.name}>
                  {a.name}
                </span>
                <HealthPill health={a.health} />
              </div>
              {a.reasons.length > 0 && <div className="meta">{translateAll(a.reasons)}</div>}
              {a.since && (
                <div className="meta">
                  {s.resource.since} {formatTime(a.since)}
                </div>
              )}
            </Link>
          ))}
        </div>
      )}
      {quiet.length > 0 && (
        <ul className="resource-chips">
          {quiet.map((r) => (
            <li key={r.name}>
              <Link to={`/resources/${encodeURIComponent(r.name)}`} title={s.health[r.health]}>
                <span className={`dot d-${r.health === "healthy" ? "ok" : r.health === "down" ? "bad" : "warn"}`} aria-hidden="true" />
                {r.name}
                {r.type !== "service" && <span className="meta"> {s.resourceType[r.type]}</span>}
                {r.health !== "healthy" && <span className="meta"> {s.health[r.health]}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Today({ from }: { from: string }) {
  const q = useInfiniteQuery(timelineQuery({ from }));
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const pages = q.data?.pages.length ?? 0;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && pages < TODAY_PAGES) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, pages, fetchNextPage]);
  const groups = useMemo(() => foldTimeline(flattenTimeline(q.data?.pages ?? [])), [q.data]);
  return (
    <section aria-labelledby="home-today">
      <div className="row between">
        <h3 id="home-today">{t.today.title}</h3>
        <Link to="/history/timeline">{t.today.all} →</Link>
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      ) : groups.length === 0 ? (
        <p className="meta">{t.today.empty}</p>
      ) : (
        <GroupedList groups={groups} />
      )}
    </section>
  );
}

function statusOf(overview: Overview, attention: number): { tone: "ok" | "warn" | "bad"; headline: string; facts: string[] } {
  const bad = overview.attention.length;
  const facts = [t.status.resources(overview.resources.length, bad), t.status.deploys(overview.deploys.count)];
  if (overview.activeRuns > 0) facts.push(t.status.running(overview.activeRuns));
  const down = overview.attention.some((a) => a.health === "down");
  if (attention === 0 && bad === 0) return { tone: "ok", headline: t.status.allClear, facts };
  return { tone: down ? "bad" : "warn", headline: attention > 0 ? t.status.needs(attention) : t.status.resources(overview.resources.length, bad), facts };
}

function HomeBody({ overview }: { overview: Overview }) {
  const attention = useQuery(attentionQuery());
  const [dismissed, setDismissed] = useState(dismissedIds);
  function onDismiss(item: AttentionItem) {
    // Hidden for this page even when the browser refuses to remember it.
    dismiss(item.id);
    setDismissed((prev) => new Set(prev).add(item.id));
  }
  const items = (attention.data?.items ?? []).filter((i) => !dismissed.has(i.id));
  const status = statusOf(overview, items.length);
  if (overview.resources.length === 0 && overview.types.every((x) => x.total === 0) && items.length === 0) {
    return (
      <Empty>
        {t.noResources} <Link to="/resources?create=1">{t.createFirst}</Link>
      </Empty>
    );
  }
  return (
    <>
      <StatusLine tone={status.tone} headline={status.headline} facts={status.facts} />
      {attention.isPending ? (
        <Spinner />
      ) : attention.isError ? (
        <ErrorBox error={attention.error} onRetry={() => void attention.refetch()} />
      ) : (
        <NeedsAttention items={items} truncated={attention.data.truncated} onDismiss={onDismiss} />
      )}
      <Resources data={overview} />
    </>
  );
}

export function HomePage() {
  // One request covers the resources whatever their number; the event stream
  // refreshes it and the attention list.
  const day = startOfDay();
  const overview = useQuery(overviewQuery(day));
  return (
    <div className="page home">
      <PageHead
        title={t.title}
        meta={overview.data && <span className="meta">{t.updated(formatTime(overview.data.generatedAt))}</span>}
      />
      <Async q={overview}>{(data) => <HomeBody overview={data} />}</Async>
      <Today from={day.toISOString()} />
    </div>
  );
}
