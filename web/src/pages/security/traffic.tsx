import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { hostStatusQuery, trafficSeriesQuery } from "../../api/security";
import type { Category, TrafficPoint, TrafficSeries } from "../../api/security";
import { ChipFilter } from "../../components/chip-filter";
import { Async, Empty, Field } from "../../components/ui";
import { formatDuration } from "../../lib/format";
import { sec, secLabels } from "../../strings";
import { limitMode } from "./controls";
import type { LimitMode } from "./controls";
import { MachineSelect, categories, number, pickOption, showTime } from "./shared";
import { TrafficCharts } from "./traffic-charts";

const WINDOWS = {
  "1h": { ms: 3_600_000, bucket: 60, label: sec.oneHour },
  "24h": { ms: 86_400_000, bucket: 300, label: sec.day },
  "7d": { ms: 604_800_000, bucket: 900, label: sec.week },
} as const;
type WindowKey = keyof typeof WINDOWS;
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

export function SecurityTraffic({ machineId }: { machineId: string }) {
  const [windowKey, setWindowKey] = useState<WindowKey>("24h");
  const [category, setCategory] = useState<Category | undefined>();
  const [service, setService] = useState("");
  const [to, setTo] = useState(minuteNow);
  // The range ends at the current minute and moves on as time passes.
  useEffect(() => {
    const timer = setInterval(() => setTo(minuteNow()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const range = WINDOWS[windowKey];
  const host = useQuery(hostStatusQuery());
  const q = useQuery(
    trafficSeriesQuery(
      {
        machineId: machineId || undefined,
        category,
        service: service || undefined,
        from: new Date(to - range.ms).toISOString(),
        to: new Date(to).toISOString(),
      },
      range.bucket,
    ),
  );
  function pickWindow(value: WindowKey) {
    setWindowKey(value);
    setTo(minuteNow());
  }
  return (
    <div className="stack">
      <ChipFilter
        label={sec.window}
        value={windowKey}
        onChange={pickWindow}
        chips={WINDOW_KEYS.map((value) => ({ value, label: WINDOWS[value].label }))}
        moreActive={Boolean(category || service)}
        trailing={<MachineSelect />}
        more={
          <div className="stack">
            <Field label={sec.category} htmlFor="traffic-category">
              <select id="traffic-category" value={category ?? ""} onChange={(e) => setCategory(pickOption(categories, e.target.value))}>
                <option value="">{sec.all}</option>
                {categories.map((value) => (
                  <option key={value} value={value}>
                    {secLabels.category[value]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={sec.service} htmlFor="traffic-service">
              <input
                id="traffic-service"
                type="search"
                value={service}
                placeholder={sec.all}
                list="traffic-services"
                onChange={(e) => setService(e.target.value)}
              />
              <datalist id="traffic-services">
                <option value="__unassigned__">{sec.unassigned}</option>
              </datalist>
            </Field>
          </div>
        }
      />
      <Async q={q}>{(data) => <TrafficDisplay data={data} limits={limitMode(host.data)} />}</Async>
    </div>
  );
}

type Totals = ReturnType<typeof trafficTotals>;

const ms = (v: number | null) => (v == null ? "-" : formatDuration(v));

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

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat-tile">
      <span className="meta">{label}</span>
      <strong>{value}</strong>
      {hint && <span className="meta">{hint}</span>}
    </div>
  );
}

/**
 * The numbers that support a decision. 429s mean something only while limits
 * are enforced and over-limit requests only while they are observed; either
 * shows regardless once it has happened. The longest response time and the
 * data volumes stay in the charts.
 */
function Summary({ total, limits }: { total: Totals; limits: LimitMode }) {
  const t = sec.ui.traffic;
  return (
    <div className="stat-grid">
      <Stat label={sec.requests} value={number(total.requests)} />
      <Stat label={t.errorRate} value={total.errorShare === null ? "-" : t.errorValue(percent(total.errorShare), number(total.status5xx))} />
      <Stat label={sec.average} value={ms(total.averageMs)} hint={t.responseHint} />
      {(total.status429 > 0 || limits === "enforced") && <Stat label={sec.status429} value={number(total.status429)} />}
      {(total.dryRunHits > 0 || limits === "observing") && <Stat label={sec.dryRun} value={number(total.dryRunHits)} />}
    </div>
  );
}

export function TrafficDisplay({ data, limits = "unknown" }: { data: TrafficSeries; limits?: LimitMode }) {
  if (!data.items.length) return <Empty>{sec.noTraffic}</Empty>;
  const total: Totals = trafficTotals(data.items);
  // The table reads from the latest period down; the charts keep time order.
  const newest = [...data.items].reverse();
  // A column that is zero for the whole range says nothing.
  const optional = [
    { key: "status429", label: sec.status429 },
    { key: "status5xx", label: sec.status5xx },
    { key: "dryRunHits", label: sec.dryRun },
  ] as const;
  const extra = optional.filter((c) => total[c.key] > 0);
  return (
    <div className="stack">
      <Summary total={total} limits={limits} />
      <TrafficCharts data={data} />
      <details>
        <summary>{sec.chartTable}</summary>
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>{sec.period}</th>
                <th className="num">{sec.requests}</th>
                <th className="num" title={sec.rateHelp}>
                  {sec.rate}
                </th>
                {extra.map((c) => (
                  <th key={c.key} className="num">
                    {c.label}
                  </th>
                ))}
                <th className="num">{sec.average}</th>
              </tr>
            </thead>
            <tbody>
              {newest.map((item) => (
                <tr key={item.windowStart}>
                  <td>
                    {showTime(item.windowStart)}
                    {isPartial(item.observedSeconds, data.bucketSeconds) && (
                      <span className="meta block">
                        {sec.coverage} {coverage(item.observedSeconds, data.bucketSeconds)}
                      </span>
                    )}
                  </td>
                  <td className="num">{number(item.requests)}</td>
                  <td className="num">{number(item.requestsPerSecond)}</td>
                  {extra.map((c) => (
                    <td className="num" key={c.key}>
                      {number(item[c.key])}
                    </td>
                  ))}
                  <td className="num">{ms(item.requests === 0 ? null : item.averageMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
