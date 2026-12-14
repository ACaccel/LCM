import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { resourcesQuery } from "../../api/queries";
import { hostStatusQuery, trafficServicesQuery, trafficSeriesQuery } from "../../api/security";
import type { Category, TrafficPoint, TrafficSeries } from "../../api/security";
import { Card } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Segmented } from "../../components/filter-chips";
import { Stat } from "../../components/stat";
import { Time } from "../../components/time";
import { Async, ErrorBox, Spinner } from "../../components/ui";
import { formatDuration } from "../../lib/format";
import { sec } from "../../strings";
import { limitMode } from "./host-state";
import type { LimitMode } from "./host-state";
import { categories, number, pickOption } from "./shared";
import { BytesChart, RequestsChart, TimeChart } from "./traffic-charts";

const WINDOWS = {
  "1h": { ms: 3_600_000, bucket: 60 },
  "24h": { ms: 86_400_000, bucket: 300 },
  "7d": { ms: 604_800_000, bucket: 900 },
} as const;
export type WindowKey = keyof typeof WINDOWS;
const WINDOW_KEYS = Object.keys(WINDOWS) as WindowKey[];

const minuteNow = () => Math.floor(Date.now() / 60_000) * 60_000;

export function trafficTotals(items: readonly TrafficPoint[]) {
  const total = items.reduce(
    (sum, item) => ({
      requests: sum.requests + item.requests,
      status429: sum.status429 + item.status429,
      status5xx: sum.status5xx + item.status5xx,
      dryRunHits: sum.dryRunHits + item.dryRunHits,
      requestTimeSumMs: sum.requestTimeSumMs + item.requestTimeSumMs,
      requestTimeMaxMs: Math.max(sum.requestTimeMaxMs, item.requestTimeMaxMs),
      requestBytes: sum.requestBytes + item.requestBytes,
      responseBytes: sum.responseBytes + item.responseBytes,
    }),
    { requests: 0, status429: 0, status5xx: 0, dryRunHits: 0, requestTimeSumMs: 0, requestTimeMaxMs: 0, requestBytes: 0, responseBytes: 0 },
  );
  return {
    ...total,
    averageMs: total.requests > 0 ? total.requestTimeSumMs / total.requests : null,
    errorShare: total.requests > 0 ? total.status5xx / total.requests : null,
  };
}

export type Totals = ReturnType<typeof trafficTotals>;

/** A share of requests as a percentage; a share above zero never rounds down to a clean "0%". */
export function percent(share: number | null): string {
  if (share === null) return "-";
  if (share > 0 && share < 0.0001) return "<0.01%";
  return `${number(share * 100)}%`;
}

/** The share of a bucket that had data, as a whole percentage. */
export function coverage(observedSeconds: number, bucketSeconds: number): string {
  if (bucketSeconds <= 0) return "-";
  return `${Math.round(Math.min(1, observedSeconds / bucketSeconds) * 100)}%`;
}

const isPartial = (observedSeconds: number, bucketSeconds: number) => bucketSeconds > 0 && Math.round(Math.min(1, observedSeconds / bucketSeconds) * 100) < 100;
const ms = (v: number | null) => (v == null ? "-" : formatDuration(v));

/**
 * The range of a traffic view, kept in the URL so a reload or a shared link
 * keeps it. It ends at the current minute and moves on as time passes.
 */
export function useTrafficWindow(): { key: WindowKey; pick: (key: WindowKey) => void; from: string; to: string; bucket: 60 | 300 | 900 } {
  const [params, setParams] = useSearchParams();
  const key = pickOption(WINDOW_KEYS, params.get("window")) ?? "24h";
  const [to, setTo] = useState(minuteNow);
  useEffect(() => {
    const timer = setInterval(() => setTo(minuteNow()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const range = WINDOWS[key];
  return {
    key,
    pick: (next) => {
      setTo(minuteNow());
      setParams(
        (prev) => {
          const out = new URLSearchParams(prev);
          if (next === "24h") out.delete("window");
          else out.set("window", next);
          return out;
        },
        { replace: true },
      );
    },
    from: new Date(to - range.ms).toISOString(),
    to: new Date(to).toISOString(),
    bucket: range.bucket,
  };
}

/** "1 hour | 24 hours | 7 days". */
export function TrafficRange({ value, onChange }: { value: WindowKey; onChange: (key: WindowKey) => void }) {
  return <Segmented<WindowKey> label={sec.traffic.rangeLabel} options={WINDOW_KEYS.map((key) => ({ value: key, label: sec.traffic.ranges[key] }))} value={value} onChange={onChange} />;
}

/** Whether the host limits or only observes, read from the local host's status. */
export function useLimitMode(): LimitMode {
  const host = useQuery(hostStatusQuery());
  return limitMode(host.data);
}

/**
 * The numbers that support a decision. 429s mean something only while limits
 * are enforced and over-limit requests only while they are observed; either
 * shows regardless once it has happened. The longest response time and the
 * data volumes stay in the charts.
 */
export function TrafficStats({ data, limits }: { data: TrafficSeries; limits: LimitMode }) {
  const t = sec.traffic;
  const total = trafficTotals(data.items);
  const seconds = Math.max(1, (Date.parse(data.to) - Date.parse(data.from)) / 1000);
  return (
    <div className="grid g4">
      <Stat label={t.requests} value={number(total.requests)} detail={t.perSecond(number(total.requests / seconds))} />
      <Stat label={t.errorRate} value={percent(total.errorShare)} detail={total.errorShare === null ? undefined : t.errorDetail(number(total.status5xx))} />
      <Stat label={t.average} value={ms(total.averageMs)} detail={t.averageHint} />
      {(total.dryRunHits > 0 || limits === "observing") && <Stat label={t.dryRun} value={number(total.dryRunHits)} tone={total.dryRunHits > 0 ? "warn" : undefined} detail={limits === "observing" ? t.dryRunHint : undefined} />}
      {(total.status429 > 0 || limits === "enforced") && <Stat label={t.status429} value={number(total.status429)} detail={t.status429Hint} />}
    </div>
  );
}

/** How the requests of the range ended: served, limited, server errors. Over-limit requests are a note, not a part of the sum. */
export function OutcomeCard({ data, limits }: { data: TrafficSeries; limits: LimitMode }) {
  const t = sec.traffic;
  const total = trafficTotals(data.items);
  const normal = Math.max(0, total.requests - total.status429 - total.status5xx);
  const rows: { key: string; tone: "ok" | "warn" | "bad" | "off"; label: string; value: number }[] = [
    { key: "normal", tone: "ok", label: t.outcomeNormal, value: normal },
    { key: "5xx", tone: "bad", label: t.outcome5xx, value: total.status5xx },
    ...(total.status429 > 0 || limits === "enforced" ? [{ key: "429", tone: "off" as const, label: t.outcome429, value: total.status429 }] : []),
    ...(total.dryRunHits > 0 ? [{ key: "dry", tone: "warn" as const, label: t.outcomeDryRun, value: total.dryRunHits }] : []),
  ];
  return (
    <Card title={t.outcome} flush>
      <ul className="sec-outcome">
        {rows.map((row) => (
          <li key={row.key}>
            <span className={`status ${row.tone}`}>{row.label}</span>
            <b>{number(row.value)}</b>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The period table, folded: the numbers behind the charts. A column that is zero for the whole range says nothing. */
export function PeriodFold({ data }: { data: TrafficSeries }) {
  const t = sec.traffic;
  const total = trafficTotals(data.items);
  // The table reads from the latest period down; the charts keep time order.
  const newest = [...data.items].reverse();
  const optional = [
    { key: "status429", label: t.status429 },
    { key: "status5xx", label: t.status5xx },
    { key: "dryRunHits", label: t.dryRun },
  ] as const;
  const extra = optional.filter((c) => total[c.key] > 0);
  return (
    <details className="ui-fold sec-fold-card">
      <summary>{t.periodFold}</summary>
      <div className="ui-fold-b">
        <table className="t">
          <thead>
            <tr>
              <th>{t.period}</th>
              <th className="right">{t.requests}</th>
              <th className="right" title={t.rateHelp}>
                {t.rate}
              </th>
              {extra.map((c) => (
                <th key={c.key} className="right">
                  {c.label}
                </th>
              ))}
              <th className="right">{t.average}</th>
            </tr>
          </thead>
          <tbody>
            {newest.map((item) => (
              <tr key={item.windowStart}>
                <td>
                  <Time at={item.windowStart} />
                  {isPartial(item.observedSeconds, data.bucketSeconds) && (
                    <div className="sub">
                      {t.coverage} {coverage(item.observedSeconds, data.bucketSeconds)}
                    </div>
                  )}
                </td>
                <td className="right">{number(item.requests)}</td>
                <td className="right">{number(item.requestsPerSecond)}</td>
                {extra.map((c) => (
                  <td className="right" key={c.key}>
                    {number(item[c.key])}
                  </td>
                ))}
                <td className="right">{ms(item.requests === 0 ? null : item.averageMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

const unassignedKey = "__unassigned__";

/** Cross-service traffic: the filters, the numbers, the charts, one row per service and the period table. */
export function SecurityTraffic({ machineId }: { machineId: string }) {
  const [params, setParams] = useSearchParams();
  const window = useTrafficWindow();
  const category = pickOption(categories, params.get("category"));
  const service = params.get("service") || "";
  const limits = useLimitMode();
  const services = useQuery(resourcesQuery({ type: "service" }));
  const filter = { machineId: machineId || undefined, category: category as Category | undefined, service: service || undefined, from: window.from, to: window.to };
  const q = useQuery(trafficSeriesQuery(filter, window.bucket));

  function set(name: string, value: string) {
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (value) out.set(name, value);
        else out.delete(name);
        return out;
      },
      { replace: true },
    );
  }

  return (
    <div className="stack">
      <div className="sec-toolbar">
        <TrafficRange value={window.key} onChange={window.pick} />
        <select aria-label={sec.traffic.category} value={category ?? ""} onChange={(e) => set("category", e.target.value)}>
          <option value="">{sec.traffic.allCategories}</option>
          {categories.map((value) => (
            <option key={value} value={value}>
              {sec.traffic.categories[value]}
            </option>
          ))}
        </select>
        <select aria-label={sec.traffic.service} value={service} onChange={(e) => set("service", e.target.value)}>
          <option value="">{sec.traffic.allServices}</option>
          <option value={unassignedKey}>{sec.traffic.unassigned}</option>
          {(services.data ?? []).map((m) => (
            <option key={m.id} value={m.name}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      <Async q={q}>
        {(data) =>
          data.items.length === 0 ? (
            <EmptyState title={sec.traffic.none} />
          ) : (
            <>
              <TrafficStats data={data} limits={limits} />
              <RequestsChart data={data} />
              <div className="grid g2">
                <TimeChart data={data} />
                <BytesChart data={data} />
              </div>
              {!service && <ServiceTable filter={{ machineId: filter.machineId, category: filter.category, from: window.from, to: window.to }} />}
              <PeriodFold data={data} />
            </>
          )
        }
      </Async>
    </div>
  );
}

/** One row per service, busiest first; a row opens the security tab of that service. */
function ServiceTable({ filter }: { filter: { machineId?: string; category?: Category; from: string; to: string } }) {
  const q = useQuery(trafficServicesQuery(filter));
  const t = sec.traffic;
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return null;
  return (
    <Card title={t.perService} flush>
      <table className="t sec-table">
        <thead>
          <tr>
            <th>{t.perServiceHeads.service}</th>
            <th className="right">{t.perServiceHeads.requests}</th>
            <th className="right">{t.perServiceHeads.errors}</th>
            <th className="right">{t.perServiceHeads.average}</th>
            <th className="right">{t.perServiceHeads.overLimit}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((row) => (
            <tr key={row.service || unassignedKey}>
              <td>
                {row.service ? (
                  <Link className="name" to={`/resources/${encodeURIComponent(row.service)}`} aria-label={t.openService(row.service)}>
                    {row.service}
                  </Link>
                ) : (
                  <span className="name muted">{t.unassignedService}</span>
                )}
              </td>
              <td className="right">{number(row.requests)}</td>
              <td className="right">
                {number(row.status5xx)}
                {row.status5xx > 0 && row.requests > 0 && <span className="muted small"> ({percent(row.status5xx / row.requests)})</span>}
              </td>
              <td className="right">{row.requests > 0 ? ms(row.averageMs) : "-"}</td>
              <td className="right">{number(row.dryRunHits)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
