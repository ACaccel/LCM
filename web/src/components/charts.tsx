import type { Bucket } from "../lib/series";
import { bucketUptime } from "../lib/series";
import type { SeriesPoint } from "../api/types";
import { formatUptime } from "../lib/format";
import { formatAbsolute, formatSpan } from "../lib/time";
import { s } from "../strings";
import { ChartFrame, ChartKey, LineSeries, MIN_LATENCY_RANGE_MS, TimeMarks, fmtMs } from "./chart";

function PointTip({ point, stepMs }: { point: SeriesPoint; stepMs: number }) {
  const ok = point.count - point.failures;
  const start = formatAbsolute(point.time);
  const range = stepMs > 0 ? `${start} – ${formatAbsolute(new Date(Date.parse(point.time) + stepMs).toISOString())}` : start;
  return (
    <>
      {ok > 0 ? (
        <div>
          <strong>{formatSpan(point.avgLatencyMs)}</strong> {s.checks.avg}
          <span className="sep">·</span>
          {s.checks.max} {formatSpan(point.maxLatencyMs)}
        </div>
      ) : (
        <div>
          <strong>{s.checks.allFailed}</strong>
        </div>
      )}
      <div className="sub">{range}</div>
      <div className="sub">{s.checks.samples(point.count, point.failures)}</div>
    </>
  );
}

/** Cells of the uptime strip. */
export const STRIP_CELLS = 48;

/**
 * Average latency of one check, scaled to its own values, with failed
 * buckets marked and a strip of per-bucket availability underneath that is
 * aligned with the plot. Hovering, or the arrow keys, show one bucket.
 */
export function LatencyChart({ points, from, to, stepMs, name }: { points: readonly SeriesPoint[]; from: number; to: number; stepMs: number; name?: string }) {
  if (points.length === 0) return <div className="empty">{s.checks.noData}</div>;
  const ok = points.filter((p) => p.count - p.failures > 0);
  // A few milliseconds of range at least, so the axis never repeats the same rounded value ("1ms 1ms").
  const maxV = Math.max(MIN_LATENCY_RANGE_MS, ...ok.map((p) => p.avgLatencyMs));
  const times = points.map((p) => Date.parse(p.time));
  const failed = points.filter((p) => p.failures > 0).map((p) => Date.parse(p.time));
  const latest = ok.at(-1);
  const label = s.chart.label(
    name ? s.checks.latencyChart(name) : s.checks.latency,
    latest ? s.chart.latest(formatSpan(latest.avgLatencyMs)) : s.chart.noValue,
    `${formatAbsolute(new Date(from).toISOString())} – ${formatAbsolute(new Date(to).toISOString())}`,
  );
  return (
    <ChartFrame
      from={from}
      to={to}
      yMax={maxV * 1.05}
      format={fmtMs}
      times={times}
      tip={(i) => {
        const p = points[i];
        return p ? <PointTip point={p} stepMs={stepMs} /> : null;
      }}
      label={label}
      height={150}
      footer={<UptimeStrip buckets={bucketUptime(points as SeriesPoint[], from, to, STRIP_CELLS)} from={from} to={to} />}
    >
      <TimeMarks times={failed} color="var(--bad)" />
      <LineSeries points={points.map((p, i) => ({ t: times[i] ?? 0, v: p.count - p.failures > 0 ? p.avgLatencyMs : null }))} color="var(--chart-1)" gapMs={stepMs > 0 ? stepMs * 1.5 : undefined} />
    </ChartFrame>
  );
}

/** Keys for the marks of LatencyChart and its uptime strip. */
export function ChartLegend({ bucketMs }: { bucketMs: number }) {
  return (
    <>
      <ChartKey
        items={[
          { name: s.checks.legend.latency, color: "var(--chart-1)" },
          { name: s.checks.legend.failed, color: "var(--bad)", dashed: true },
        ]}
      />
      <div className="chart-legend">
        <span>{s.checks.legend.uptime(formatSpan(bucketMs))}</span>
        {(["ok", "warn", "bad", "none"] as const).map((k) => (
          <span key={k}>
            <i className={`key bar strip-${k}`} aria-hidden="true" />
            {s.chart.uptimeLegend[k]}
          </span>
        ))}
      </div>
    </>
  );
}

/** How bad a bucket was: no failures, some, or most checks failing. */
export function stripState(b: Bucket): "ok" | "warn" | "bad" | "none" {
  if (b.ratio === null) return "none";
  if (b.failures === 0) return "ok";
  return b.ratio >= 0.9 ? "warn" : "bad";
}

/**
 * One cell per bucket, coloured by availability. The state is also in each
 * cell's title and in the legend, so colour is not the only carrier.
 */
export function UptimeStrip({ buckets, from, to }: { buckets: readonly Bucket[]; from?: number; to?: number }) {
  const n = buckets.length;
  const title = (i: number, b: Bucket) => {
    const value = b.ratio === null ? s.checks.noData : `${s.checks.uptime} ${formatUptime(b.ratio, 1)}`;
    if (from === undefined || to === undefined) return value;
    const w = (to - from) / Math.max(1, n);
    return `${formatAbsolute(new Date(from + i * w).toISOString())} – ${formatAbsolute(new Date(from + (i + 1) * w).toISOString())}  ${value}`;
  };
  return (
    <div className="uptime-strip" role="img" aria-label={s.chart.uptimeStrip}>
      {buckets.map((b, i) => (
        <i key={i} className={stripState(b)} title={title(i, b)} />
      ))}
    </div>
  );
}
