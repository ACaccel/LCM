import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { seriesQuery, summaryQuery } from "../../api/queries";
import type { CheckStatus } from "../../api/types";
import { RANGE_MS } from "../../components/chart";
import type { RangeKey } from "../../components/chart";
import { Card } from "../../components/card";
import { ChartRange } from "../../components/chart-range";
import { ChartLegend, LatencyChart, STRIP_CELLS, UptimeStrip } from "../../components/charts";
import { Segmented } from "../../components/filter-chips";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { ErrorBox, Spinner } from "../../components/ui";
import { formatUptime } from "../../lib/format";
import { formatSpan, formatWhen } from "../../lib/time";
import { translate } from "../../lib/messages";
import { bucketUptime, latencyStats, mergeSeries, overallUptime } from "../../lib/series";
import { checkView } from "../../lib/status";
import { s } from "../../strings";

const typeName = (type: string) => s.rd.checks.types[type] ?? type;

const WINDOW: Record<RangeKey, "24h" | "7d" | "30d"> = { "24h": "24h", "7d": "7d", "30d": "30d" };

/** What a check looks at, in a few words under its name. */
function checkTarget(c: CheckStatus, props: Record<string, unknown> | undefined): string {
  const target = typeof props?.["url"] === "string" ? props["url"] : typeof props?.["address"] === "string" ? props["address"] : "";
  return target ? `${typeName(c.type)}${s.punct.list}${target}` : typeName(c.type);
}

/** An empty body or an empty JSON object is what a heartbeat without a message leaves behind; it says nothing to show. */
const EMPTY_PAYLOAD = /^(\{\s*\}|null|\[\s*\])?$/;

/** What a check last said. A heartbeat that carried no message of its own says when it arrived. */
export function checkResult(c: Pick<CheckStatus, "type" | "status" | "message" | "messageDetail" | "lastResult">): string {
  const text = (translate(c.messageDetail) || c.message).trim();
  if (c.type === "heartbeat" && EMPTY_PAYLOAD.test(text)) return c.lastResult ? s.rd.checks.heartbeatLast(formatWhen(c.lastResult)) : "";
  return text;
}

/**
 * The checks of a service as one card: the combined availability strip of
 * the chosen range, then one row per check with its result, response time,
 * availability over the range and when it last ran.
 */
export function ChecksCard({ resource, checks, props, outputTo }: { resource: string; checks: readonly CheckStatus[]; props: Record<string, Record<string, unknown> | undefined>; outputTo?: string }) {
  const [range, setRange] = useState<RangeKey>("24h");
  const series = useQueries({ queries: checks.map((c) => seriesQuery(resource, c.name, RANGE_MS[range], range === "24h" ? 96 : 120)) });
  const summary = useQuery(summaryQuery(resource, WINDOW[range]));
  const loaded = series.flatMap((q) => (q.data ? [q.data] : []));
  const first = loaded[0];
  const points = mergeSeries(loaded);
  const failing = checks.filter((c) => c.status === "down").length;
  return (
    <Card title={s.rd.checks.title} note={failing > 0 ? s.rd.checks.noteFailing(checks.length, failing) : s.rd.checks.note(checks.length)} right={<ChartRange value={range} onChange={setRange} />} flush>
      {first && checks.length > 0 && (
        <div className="rd-strip">
          <UptimeStrip buckets={bucketUptime(points, Date.parse(first.from), Date.parse(first.to), STRIP_CELLS)} from={Date.parse(first.from)} to={Date.parse(first.to)} />
          <div className="rd-strip-ends muted small">
            <span>{s.chart.ranges[range]}</span>
            <span>{s.rd.checks.now}</span>
          </div>
        </div>
      )}
      <table className="t">
        <thead>
          <tr>
            <th>{s.rd.checks.columns.status}</th>
            <th>{s.rd.checks.columns.check}</th>
            <th>{s.rd.checks.columns.result}</th>
            <th className="right">{s.rd.checks.columns.latency}</th>
            <th className="right">{s.rd.checks.columns.uptime}</th>
            <th className="right">{s.rd.checks.columns.last}</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => {
            const view = checkView(c);
            const stat = summary.data?.checks[c.name];
            return (
              <tr key={c.name} className={c.status === "down" ? "sel" : undefined}>
                <td className="st-col">
                  <StatusBadge state={view.tone === "ok" ? "ok" : view.tone === "bad" ? "bad" : view.tone === "warn" ? "warn" : "off"} label={view.label} />
                </td>
                <td>
                  <div className="name">{c.name}</div>
                  <div className="sub">
                    {checkTarget(c, props[c.name])}
                    {!c.critical && `${s.punct.list}${s.checks.nonCritical}`}
                  </div>
                </td>
                <td>{checkResult(c)}</td>
                <td className="right">{c.status === "up" && !c.stale && c.lastLatencyMs > 0 ? formatSpan(c.lastLatencyMs) : "—"}</td>
                <td className="right">{stat && stat.count > 0 ? formatUptime(stat.uptime, stat.count) : "—"}</td>
                <td className="right small muted">
                  <Time at={c.lastResult} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {failing > 0 && outputTo && (
        <p className="rd-checks-output small">
          <Link to={outputTo}>{s.rd.output.toOutput} →</Link>
        </p>
      )}
    </Card>
  );
}

/** Response time of one check over a range; a service with several checks picks the one to draw. */
export function LatencyCard({ resource, checks }: { resource: string; checks: readonly CheckStatus[] }) {
  const [range, setRange] = useState<RangeKey>("24h");
  const candidates = checks.filter((c) => c.status === "up" || c.lastLatencyMs > 0);
  const list = candidates.length > 0 ? candidates : checks;
  const [picked, setPicked] = useState(list[0]?.name ?? "");
  const check = list.find((c) => c.name === picked) ?? list[0];
  const q = useQuery({ ...seriesQuery(resource, check?.name ?? "", RANGE_MS[range], range === "24h" ? 96 : 120), enabled: !!check });
  if (!check) return null;
  const from = q.data ? Date.parse(q.data.from) : 0;
  const to = q.data ? Date.parse(q.data.to) : 0;
  const stats = q.data ? latencyStats(q.data.points) : undefined;
  return (
    <Card
      title={s.rd.latency.title}
      note={s.rd.latency.note(check.name)}
      right={
        <>
          {list.length > 1 && <Segmented label={s.rd.latency.pick} options={list.map((c) => ({ value: c.name, label: c.name }))} value={check.name} onChange={setPicked} />}
          <ChartRange value={range} onChange={setRange} />
        </>
      }
    >
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="stack">
          {stats && q.data.points.length > 0 && (
            <p className="muted small">
              {s.checks.avg} {formatSpan(stats.avg)}
              {s.punct.list}
              {s.checks.max} {formatSpan(stats.max)}
              {s.punct.list}
              {s.checks.uptime} {formatUptime(overallUptime(q.data.points), q.data.points.reduce((n, p) => n + p.count, 0))}
            </p>
          )}
          <LatencyChart name={check.name} points={q.data.points} from={from} to={to} stepMs={q.data.stepMs} />
          <ChartLegend bucketMs={(to - from) / STRIP_CELLS} />
        </div>
      )}
    </Card>
  );
}
