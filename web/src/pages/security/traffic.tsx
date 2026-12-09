import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { trafficSeriesQuery } from "../../api/security";
import type { Category, TrafficPoint, TrafficSeries } from "../../api/security";
import { ChipFilter } from "../../components/chip-filter";
import { Async, Empty, Field } from "../../components/ui";
import { formatBytes, formatDuration } from "../../lib/format";
import { s, sec, secLabels } from "../../strings";
import { MachineSelect, Metric, categories, number, pickOption, showTime } from "./shared";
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
  return { ...total, averageMs: total.requests > 0 ? total.requestTimeSumMs / total.requests : null };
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
        moreActive={Boolean(machineId || category || service)}
        more={
          <div className="stack">
            <MachineSelect />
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
      <p className="meta">{sec.gaps}</p>
      <Async q={q}>{(data) => <TrafficDisplay data={data} />}</Async>
    </div>
  );
}

type Totals = ReturnType<typeof trafficTotals>;
type FieldKey = "requests" | "status429" | "status5xx" | "dryRunHits" | "averageMs" | "requestTimeMaxMs" | "requestBytes" | "responseBytes";

const ms = (v: number | null) => (v == null ? "-" : formatDuration(v));
const bytes = (v: number | null) => (v == null ? "-" : formatBytes(v));

/** Every counter in the order it is shown, with how its value reads: counts as numbers, times and sizes in units. */
const FIELDS: readonly { key: FieldKey; label: string; show: (v: number | null) => string }[] = [
  { key: "requests", label: sec.requests, show: number },
  { key: "status429", label: sec.status429, show: number },
  { key: "status5xx", label: sec.status5xx, show: number },
  { key: "dryRunHits", label: sec.dryRun, show: number },
  { key: "averageMs", label: sec.average, show: ms },
  { key: "requestTimeMaxMs", label: sec.maximum, show: ms },
  { key: "requestBytes", label: sec.requestBytes, show: bytes },
  { key: "responseBytes", label: sec.responseBytes, show: bytes },
];

/** The share of a bucket that had data, as a whole percentage. */
export function coverage(observedSeconds: number, bucketSeconds: number): string {
  if (bucketSeconds <= 0) return "-";
  return `${Math.round(Math.min(1, observedSeconds / bucketSeconds) * 100)}%`;
}

export function TrafficDisplay({ data }: { data: TrafficSeries }) {
  if (!data.items.length) return <Empty>{sec.noTraffic}</Empty>;
  const total: Totals = trafficTotals(data.items);
  // The table reads from the latest period down; the charts keep time order.
  const newest = [...data.items].reverse();
  return (
    <div className="stack">
      <p className="meta">
        {showTime(data.from)}{s.punct.range}{showTime(data.to)}
      </p>
      <div className="security-metrics">
        {FIELDS.map((f) => (
          <Metric key={f.key} label={f.label} value={f.show(total[f.key])} />
        ))}
      </div>
      <TrafficCharts data={data} />
      <details>
        <summary>{sec.chartTable}</summary>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{sec.period}</th>
                {FIELDS.map((f) => (
                  <th key={f.key} className="num">
                    {f.label}
                  </th>
                ))}
                <th className="num">{sec.rate}</th>
                <th className="num">{sec.coverage}</th>
              </tr>
            </thead>
            <tbody>
              {newest.map((item) => (
                <tr key={item.windowStart}>
                  <td>{showTime(item.windowStart)}</td>
                  {FIELDS.map((f) => (
                    <td className="num" key={f.key}>
                      {f.show(f.key === "averageMs" && item.requests === 0 ? null : item[f.key])}
                    </td>
                  ))}
                  <td className="num">{number(item.requestsPerSecond)}</td>
                  <td className="num">{coverage(item.observedSeconds, data.bucketSeconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="meta">{sec.rateHelp}</p>
      </details>
    </div>
  );
}
