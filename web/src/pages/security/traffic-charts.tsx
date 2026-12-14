import type { TrafficPoint, TrafficSeries } from "../../api/security";
import { Card } from "../../components/card";
import { BarSeries, ChartFrame, ChartKey, MIN_LATENCY_RANGE_MS, TimeSeriesChart, TipRow, fmtBytes, fmtCount, fmtMs } from "../../components/chart";
import { formatAbsolute } from "../../lib/time";
import { s, sec } from "../../strings";

const NORMAL = "var(--chart-1)";
const THROTTLED = "var(--chart-3)";
const SERVER_ERROR = "var(--chart-6)";

/** Requests of a bucket split by outcome; a 429 or 5xx is not counted twice as normal. */
export function requestSplit(p: Pick<TrafficPoint, "requests" | "status429" | "status5xx">): { normal: number; status429: number; status5xx: number } {
  return { normal: Math.max(0, p.requests - p.status429 - p.status5xx), status429: p.status429, status5xx: p.status5xx };
}

const rangeText = (from: number, to: number) => `${formatAbsolute(new Date(from).toISOString())} – ${formatAbsolute(new Date(to).toISOString())}`;

type Items = {
  items: TrafficPoint[];
  from: number;
  to: number;
  bucketMs: number;
  times: number[];
};

function prepare(data: TrafficSeries): Items {
  const items = [...data.items].filter((p) => Number.isFinite(Date.parse(p.windowStart))).sort((a, b) => Date.parse(a.windowStart) - Date.parse(b.windowStart));
  const bucketMs = data.bucketSeconds * 1000;
  // Samples sit at the middle of their bucket so bars centre on it.
  return { items, from: Date.parse(data.from), to: Date.parse(data.to), bucketMs, times: items.map((p) => Date.parse(p.windowStart) + bucketMs / 2) };
}

/**
 * Requests of each period stacked by outcome. An outcome that never happened
 * has no bar, tooltip row or key entry. `bare` leaves out the card, for a chart
 * that sits inside another card.
 */
export function RequestsChart({ data, bare }: { data: TrafficSeries; bare?: boolean }) {
  const { items, from, to, bucketMs, times } = prepare(data);
  const t = sec.traffic;
  const splits = items.map(requestSplit);
  const maxRequests = Math.max(1, ...items.map((p) => p.requests));
  const showThrottled = splits.some((x) => x.status429 > 0);
  const showServerError = splits.some((x) => x.status5xx > 0);
  const last = items.at(-1);
  const bucketRange = (p: TrafficPoint) => `${formatAbsolute(p.windowStart)} – ${formatAbsolute(new Date(Date.parse(p.windowStart) + bucketMs).toISOString())}`;
  const chart = (
    <>
      <ChartFrame
        from={from}
        to={to}
        yMax={maxRequests * 1.05}
        format={fmtCount}
        times={times}
        label={s.chart.label(t.chartRequests, `${t.requests} ${last ? fmtCount(last.requests) : s.chart.noValue}`, rangeText(from, to))}
        tip={(i) => {
          const p = items[i];
          const sp = splits[i];
          if (!p || !sp) return null;
          return (
            <>
              <div className="sub">{bucketRange(p)}</div>
              <TipRow color={NORMAL} name={s.chart.traffic.normal} value={fmtCount(sp.normal)} />
              {showThrottled && <TipRow color={THROTTLED} name={t.status429} value={fmtCount(sp.status429)} />}
              {showServerError && <TipRow color={SERVER_ERROR} name={t.status5xx} value={fmtCount(sp.status5xx)} />}
            </>
          );
        }}
      >
        <BarSeries
          times={times}
          stacked
          barMs={bucketMs}
          series={[
            { name: s.chart.traffic.normal, color: NORMAL, values: splits.map((x) => x.normal) },
            ...(showThrottled ? [{ name: t.status429, color: THROTTLED, values: splits.map((x) => x.status429) }] : []),
            ...(showServerError ? [{ name: t.status5xx, color: SERVER_ERROR, values: splits.map((x) => x.status5xx) }] : []),
          ]}
        />
      </ChartFrame>
      <ChartKey
        items={[
          { name: s.chart.traffic.normal, color: NORMAL, swatch: true },
          ...(showThrottled ? [{ name: t.status429, color: THROTTLED, swatch: true }] : []),
          ...(showServerError ? [{ name: t.status5xx, color: SERVER_ERROR, swatch: true }] : []),
        ]}
      />
    </>
  );
  return bare ? chart : <Card title={t.chartRequests}>{chart}</Card>;
}

/** The average and the longest response time per period; a bucket without requests has no response time. */
export function TimeChart({ data }: { data: TrafficSeries }) {
  const { items, from, to, bucketMs, times } = prepare(data);
  const timing = (pick: (p: TrafficPoint) => number) => items.map((p, i) => ({ t: times[i] ?? 0, v: p.requests > 0 ? pick(p) : null }));
  return (
    <Card title={sec.traffic.chartTime}>
      <TimeSeriesChart
        name={sec.traffic.chartTime}
        from={from}
        to={to}
        format={fmtMs}
        minMax={MIN_LATENCY_RANGE_MS}
        gapMs={bucketMs * 1.5}
        series={[
          { name: sec.traffic.average, color: "var(--chart-1)", points: timing((p) => p.requestTimeSumMs / p.requests) },
          { name: sec.traffic.maximum, color: "var(--chart-2)", dashed: true, points: timing((p) => p.requestTimeMaxMs) },
        ]}
      />
    </Card>
  );
}

/** The data received and sent per period. */
export function BytesChart({ data }: { data: TrafficSeries }) {
  const { items, from, to, bucketMs, times } = prepare(data);
  const bytes = (key: "requestBytes" | "responseBytes") => items.map((p, i) => ({ t: times[i] ?? 0, v: p[key] }));
  return (
    <Card title={sec.traffic.chartBytes}>
      <TimeSeriesChart
        name={sec.traffic.chartBytes}
        from={from}
        to={to}
        format={fmtBytes}
        binary
        gapMs={bucketMs * 1.5}
        series={[
          { name: sec.traffic.requestBytes, color: "var(--chart-1)", points: bytes("requestBytes") },
          { name: sec.traffic.responseBytes, color: "var(--chart-2)", dashed: true, points: bytes("responseBytes") },
        ]}
      />
    </Card>
  );
}

/**
 * The three charts of the area: requests stacked by outcome, response time,
 * and data volume. Buckets without observations stay empty; they are not zero
 * traffic.
 */
export function TrafficCharts({ data }: { data: TrafficSeries }) {
  return (
    <div className="stack">
      <RequestsChart data={data} />
      <div className="grid g2">
        <TimeChart data={data} />
        <BytesChart data={data} />
      </div>
    </div>
  );
}
