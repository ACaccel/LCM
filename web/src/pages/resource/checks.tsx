import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { seriesQuery, summaryQuery } from "../../api/queries";
import type { CheckStatus } from "../../api/types";
import { RANGE_MS, RangeSwitch } from "../../components/chart";
import type { RangeKey } from "../../components/chart";
import { ChartLegend, LatencyChart, STRIP_CELLS } from "../../components/charts";
import { Card, CardGrid, Facts, StateLine } from "../../components/layout-blocks";
import type { Tone } from "../../components/layout-blocks";
import { ErrorBox, Spinner, Tag } from "../../components/ui";
import { formatDateTime, formatDuration, formatTime, formatUptime } from "../../lib/format";
import { latencyStats, overallUptime } from "../../lib/series";
import { checkView } from "../../lib/status";
import { s } from "../../strings";

const WINDOWS = ["24h", "7d", "30d"] as const;

function toneOf(c: CheckStatus): Tone {
  const tone = checkView(c).tone;
  return tone === "ok" ? "ok" : tone === "bad" ? "bad" : "idle";
}

/** One check: its result in words, when it last ran, the failure message, uptime per window and the latency chart of the chosen range. */
function CheckCard({ resource, check, range }: { resource: string; check: CheckStatus; range: RangeKey }) {
  const summaries = useQueries({ queries: WINDOWS.map((w) => summaryQuery(resource, w)) });
  const q = useQuery(seriesQuery(resource, check.name, RANGE_MS[range], range === "24h" ? 96 : 120));
  const view = checkView(check);
  const facts = [
    { key: "last", label: s.checks.lastResult, value: <span title={formatDateTime(check.lastResult)}>{formatTime(check.lastResult)}</span> },
    ...(check.status === "up" && !check.stale ? [{ key: "latency", label: s.checks.latency, value: formatDuration(check.lastLatencyMs) }] : []),
    ...(check.consecutiveFailures > 0 ? [{ key: "failures", label: s.checks.failures, value: String(check.consecutiveFailures) }] : []),
    ...WINDOWS.flatMap((w, i) => {
      const st = summaries[i]?.data?.checks[check.name];
      return st && st.count > 0 ? [{ key: w, label: `${s.checks.uptime} ${s.checks.window[w]}`, value: formatUptime(st.uptime, st.count) }] : [];
    }),
  ];
  const from = q.data ? Date.parse(q.data.from) : 0;
  const to = q.data ? Date.parse(q.data.to) : 0;
  const lat = q.data ? latencyStats(q.data.points) : null;
  return (
    <Card
      title={check.name}
      actions={
        <>
          <Tag>{check.type}</Tag>
          {!check.critical && <Tag>{s.checks.nonCritical}</Tag>}
        </>
      }
      state={<StateLine tone={toneOf(check)} value={view.label} help={check.message} />}
    >
      <div className="card-body">
        <Facts items={facts} />
        {q.isPending ? (
          <Spinner />
        ) : q.isError ? (
          <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <div className="check-chart">
            {lat && q.data.points.length > 0 && (
              <p className="meta">
                {s.checks.avg} {formatDuration(lat.avg)} · {s.checks.max} {formatDuration(lat.max)} · {s.checks.uptime} {formatUptime(overallUptime(q.data.points), q.data.points.reduce((n, p) => n + p.count, 0))}
              </p>
            )}
            <LatencyChart name={check.name} points={q.data.points} from={from} to={to} stepMs={q.data.stepMs} />
            <ChartLegend bucketMs={(to - from) / STRIP_CELLS} />
          </div>
        )}
      </div>
    </Card>
  );
}

/**
 * The checks of a resource, each open as a card: result word, last run,
 * message, uptime and latency chart. The range switch applies to every chart.
 */
export function ChecksTab({ resource, checks }: { resource: string; checks: readonly CheckStatus[] }) {
  const [range, setRange] = useState<RangeKey>("24h");
  if (checks.length === 0) return null;
  return (
    <div className="stack">
      <div className="row">
        <span className="meta">{s.checks.latency}</span>
        <RangeSwitch value={range} onChange={setRange} />
      </div>
      <CardGrid min={340}>
        {checks.map((c) => (
          <CheckCard key={`${c.name}-${range}`} resource={resource} check={c} range={range} />
        ))}
      </CardGrid>
    </div>
  );
}
