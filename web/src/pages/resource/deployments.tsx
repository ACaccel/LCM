import type { Deployment } from "../../api/types";
import { BarSeries, CategoryAxis, ChartFrame, ChartKey, TipRow, fmtMs } from "../../components/chart";
import { Card } from "../../components/card";
import { shortVersion } from "../../lib/format";
import { formatAbsolute, spanMs } from "../../lib/time";
import { s } from "../../strings";

const OUTCOME_COLOR: Record<Deployment["outcome"], string> = { succeeded: "var(--ok)", failed: "var(--bad)", interrupted: "var(--bad)", running: "var(--info)" };
const MAX_BARS = 30;

/** The deployments to chart: the latest ones, oldest first. */
export function chartedDeployments(items: readonly Deployment[]): Deployment[] {
  return [...items].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)).slice(-MAX_BARS);
}

/** Duration of each deployment as a bar, coloured by outcome, oldest on the left. */
export function DeploymentChart({ items }: { items: readonly Deployment[] }) {
  const shown = chartedDeployments(items);
  const durations = shown.map((d) => spanMs(d.startedAt, d.finishedAt) ?? 0);
  if (shown.length === 0) return null;
  const latest = shown[shown.length - 1];
  return (
    <div className="deploy-chart">
      <ChartFrame
        from={-0.5}
        to={shown.length - 0.5}
        yMax={Math.max(1, ...durations) * 1.05}
        format={fmtMs}
        timeAxis={false}
        times={shown.map((_, i) => i)}
        height={150}
        label={s.chart.label(s.chart.deploy.title, latest ? `${shortVersion(latest.version)} ${fmtMs(durations[durations.length - 1] ?? 0)}` : s.chart.noValue, s.chart.deploy.count(shown.length))}
        tip={(i) => {
          const d = shown[i];
          if (!d) return null;
          return (
            <>
              <div><strong>{shortVersion(d.version)}</strong> {formatAbsolute(d.startedAt)}</div>
              <TipRow color={OUTCOME_COLOR[d.outcome]} name={s.deployments.outcomes[d.outcome]} value={fmtMs(durations[i] ?? 0)} />
            </>
          );
        }}
      >
        <CategoryAxis labels={shown.map((d) => formatAbsolute(d.startedAt))} />
        <BarSeries times={shown.map((_, i) => i)} barMs={1} series={[{ name: s.common.duration, color: (i) => OUTCOME_COLOR[shown[i]?.outcome ?? "running"], values: durations }]} />
      </ChartFrame>
      <ChartKey items={(["succeeded", "failed", "running"] as const).map((o) => ({ name: s.deployments.outcomes[o], color: OUTCOME_COLOR[o], swatch: true }))} />
    </div>
  );
}


/**
 * The deployments of a service as a small summary above the records: how
 * many of the finished ones succeeded and how long each took, newest on the
 * right.
 */
export function DeploymentSummary({ items }: { items: readonly Deployment[] }) {
  const done = items.filter((d) => d.outcome !== "running");
  const ok = done.filter((d) => d.outcome === "succeeded").length;
  return (
    <Card title={s.deployments.title} right={done.length > 0 ? <span className="muted small">{s.deployments.successRate} {Math.round((ok / done.length) * 100)}% ({ok}/{done.length})</span> : undefined}>
      <DeploymentChart items={items} />
    </Card>
  );
}
