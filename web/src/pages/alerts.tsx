import { useInfiniteQuery } from "@tanstack/react-query";
import { Fragment, useMemo } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { alertListQuery } from "../api/queries";
import type { Alert } from "../api/types";
import { Card } from "../components/card";
import { Drawer, useDrawerParam } from "../components/drawer";
import { EmptyState } from "../components/empty-state";
import { Fold } from "../components/fold";
import type { TimeRange } from "../components/range-switch";
import { StatusBadge } from "../components/status-badge";
import { Time } from "../components/time";
import { ErrorBox, Spinner, Tag } from "../components/ui";
import { formatDateTime } from "../lib/format";
import { dayLabel, localDay } from "../lib/timeline";
import { s, sec } from "../strings";

/** The URL value that names an alert: its source and fingerprint. */
export function alertParam(a: Alert): string {
  return `alert:${a.source}/${a.fingerprint}`;
}

function matches(a: Alert, text: string): boolean {
  const needle = text.trim().toLowerCase();
  if (!needle) return true;
  const labels = Object.entries(a.labels ?? {}).map(([k, v]) => `${k}=${v}`);
  return [a.name, a.resource ?? "", a.source, a.message ?? "", ...labels].some((x) => x.toLowerCase().includes(needle));
}

/** A firing alert is always current, whatever the range; a resolved one belongs to the range when it was resolved inside it. */
function inRange(a: Alert, range: TimeRange): boolean {
  if (!a.resolvedAt) return true;
  const at = Date.parse(a.resolvedAt);
  return (!range.from || at >= Date.parse(range.from)) && (!range.to || at < Date.parse(range.to));
}

const SEVERITY_STATE = { critical: "bad", warning: "warn", info: "info" } as const;

/** Firing shows the alert's severity as its state; a resolved alert is an ended record. */
function AlertStatus({ alert }: { alert: Alert }) {
  if (alert.resolvedAt) return <StatusBadge outcome="ended" label={s.alerts.resolved} />;
  return <StatusBadge state={SEVERITY_STATE[alert.severity]} label={`${s.alerts.firing} · ${sec.severityLabels[alert.severity]}`} />;
}

function AlertDrawer({ alert, onClose, onPrevious, onNext }: { alert: Alert; onClose: () => void; onPrevious?: () => void; onNext?: () => void }) {
  const labels = Object.entries(alert.labels ?? {});
  return (
    <Drawer
      title={alert.name}
      status={<AlertStatus alert={alert} />}
      subtitle={[formatDateTime(alert.startedAt), alert.source].join(" · ")}
      onClose={onClose}
      onPrevious={onPrevious}
      onNext={onNext}
      footer={
        alert.resource ? (
          <Link className="btn" to={`/resources/${encodeURIComponent(alert.resource)}`}>
            {s.alerts.drawer.openResource}
          </Link>
        ) : undefined
      }
    >
      <dl className="hist-facts">
        <dt>{s.alerts.drawer.severity}</dt>
        <dd>{sec.severityLabels[alert.severity]}</dd>
        <dt>{s.alerts.drawer.source}</dt>
        <dd>{alert.source}</dd>
        <dt>{s.timeline.resource}</dt>
        <dd>{alert.resource ? <Link to={`/resources/${encodeURIComponent(alert.resource)}`}>{alert.resource}</Link> : <span className="muted">{s.alerts.unmapped}</span>}</dd>
        <dt>{s.alerts.drawer.started}</dt>
        <dd>{formatDateTime(alert.startedAt)}</dd>
        <dt>{s.alerts.drawer.updated}</dt>
        <dd>{formatDateTime(alert.updatedAt)}</dd>
        {alert.resolvedAt && (
          <>
            <dt>{s.alerts.drawer.resolved}</dt>
            <dd>{formatDateTime(alert.resolvedAt)}</dd>
          </>
        )}
      </dl>
      {alert.message ? (
        <section className="ui-sect">
          <h3>{s.alerts.drawer.message}</h3>
          <p className="hist-message">{alert.message}</p>
        </section>
      ) : null}
      {labels.length > 0 && (
        <section className="ui-sect">
          <h3>{s.alerts.drawer.labels}</h3>
          <div className="hist-tags">
            {labels.map(([k, v]) => (
              <Fragment key={k}>
                <Tag>{`${k}=${v}`}</Tag>{" "}
              </Fragment>
            ))}
          </div>
        </section>
      )}
      <Fold summary={s.common.technicalDetails}>
        <p className="small">
          {s.alerts.drawer.fingerprint} <code>{alert.fingerprint}</code>
        </p>
      </Fold>
    </Drawer>
  );
}

/**
 * The alerts that external systems send, as the "External alerts" view of the
 * activity tab: the firing ones first whatever the range, then the resolved
 * ones of the range grouped by the day they ended. The search is in the URL
 * (`q`); a row opens the drawer (`entry=alert:<source>/<fingerprint>`).
 */
export function AlertsView({ range, resource }: { range: TimeRange; resource: string }) {
  const [params, setParams] = useSearchParams();
  const text = params.get("q") ?? "";
  const q = useInfiniteQuery(alertListQuery({ state: "all", resource: resource || undefined }));
  const drawer = useDrawerParam("entry");
  const all = useMemo(() => (q.data?.pages.flatMap((p) => p.items) ?? []).filter((a) => matches(a, text) && inRange(a, range)), [q.data, text, range]);
  const firing = useMemo(() => all.filter((a) => !a.resolvedAt).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)), [all]);
  const days = useMemo(() => {
    const out: { day: string; items: Alert[] }[] = [];
    for (const a of all.filter((x) => x.resolvedAt).sort((a, b) => Date.parse(b.resolvedAt!) - Date.parse(a.resolvedAt!))) {
      const day = localDay(a.resolvedAt!);
      const last = out.at(-1);
      if (last && last.day === day) last.items.push(a);
      else out.push({ day, items: [a] });
    }
    return out;
  }, [all]);
  const ordered = useMemo(() => [...firing, ...days.flatMap((d) => d.items)], [firing, days]);
  const openIndex = ordered.findIndex((a) => alertParam(a) === drawer.value);
  const shown = openIndex >= 0 ? ordered[openIndex] : undefined;
  const step = (delta: number) => {
    const next = ordered[openIndex + delta];
    return openIndex >= 0 && next ? () => drawer.show(alertParam(next)) : undefined;
  };

  function setText(value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set("q", value);
    else next.delete("q");
    setParams(next, { replace: true });
  }
  function open(a: Alert, e: MouseEvent | KeyboardEvent) {
    if ((e.target as HTMLElement).closest("a, button")) return;
    drawer.show(alertParam(a));
  }

  const row = (a: Alert) => (
    <tr key={alertParam(a)} className={alertParam(a) === drawer.value ? "sel hist-row" : "hist-row"} onClick={(e) => open(a, e)}>
      <td className="small">
        <Time at={a.resolvedAt ?? a.startedAt} />
      </td>
      <td>
        <button type="button" className="hist-open" onClick={() => drawer.show(alertParam(a))}>
          {a.name}
        </button>
        {a.message && <div className="sub hist-clip">{a.message}</div>}
      </td>
      <td>
        {a.resource ? <Link to={`/resources/${encodeURIComponent(a.resource)}`}>{a.resource}</Link> : <span className="muted">{s.alerts.unmapped}</span>} <Tag>{a.source}</Tag>
      </td>
      <td className="right">
        <AlertStatus alert={a} />
      </td>
    </tr>
  );
  const head = (
    <thead>
      <tr>
        <th className="hist-time">{s.alerts.heads.time}</th>
        <th>{s.alerts.heads.alert}</th>
        <th>{s.alerts.heads.resource}</th>
        <th className="right">{s.alerts.heads.state}</th>
      </tr>
    </thead>
  );
  const now = new Date();

  return (
    <>
      <div className="hist-bar">
        <input type="search" className="hist-search" aria-label={s.alerts.search} placeholder={s.alerts.search} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && ordered.length === 0 && !q.hasNextPage && (
        <EmptyState title={s.alerts.empty} hint={s.alerts.emptyHint}>
          <Link className="btn" to="/settings/api#inbound">
            {s.alerts.emptyLink}
          </Link>
        </EmptyState>
      )}
      {ordered.length > 0 && (
        <Card flush>
          <table className="t hist-table" aria-label={s.alerts.title}>
            {head}
            {firing.length > 0 && (
              <tbody>
                <tr className="group">
                  <td colSpan={4}>{s.alerts.firingGroup(firing.length)}</td>
                </tr>
                {firing.map(row)}
              </tbody>
            )}
            {days.map((d) => (
              <tbody key={d.day}>
                <tr className="group">
                  <td colSpan={4}>{dayLabel(d.day, d.items[0]!.resolvedAt!, now)}</td>
                </tr>
                {d.items.map(row)}
              </tbody>
            ))}
          </table>
        </Card>
      )}
      {q.hasNextPage && (
        <p className="hist-more">
          <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? s.common.loading : s.common.more}
          </button>
        </p>
      )}
      {drawer.open && shown && <AlertDrawer alert={shown} onClose={drawer.close} onPrevious={step(-1)} onNext={step(1)} />}
      {drawer.open && !shown && !q.isPending && !q.hasNextPage && drawer.value?.startsWith("alert:") && (
        <Drawer title={s.alerts.drawer.notFoundTitle} onClose={drawer.close}>
          <p className="muted">{s.alerts.drawer.notFound}</p>
        </Drawer>
      )}
    </>
  );
}
