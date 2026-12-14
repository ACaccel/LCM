import { StateLine } from "../../components/layout-blocks";
import { Pill, Tag } from "../../components/ui";
import type { StatusView } from "../../lib/status";
import { s } from "../../strings";

export interface CoverageRow {
  key: string;
  label: string;
  optional?: boolean;
  view: StatusView;
  available: boolean;
  reason: string;
}

/**
 * How many data sources answered. The ones that did not are listed with their
 * state and reason; the ones that did are one expandable line, because they
 * need no decision. `note` explains how the sources are judged and shows as a
 * tooltip.
 */
export function CoverageSummary({ rows, note }: { rows: readonly CoverageRow[]; note?: string }) {
  const problems = rows.filter((r) => !r.available);
  const ok = rows.filter((r) => r.available);
  const summary = s.machine.coverageSummary(ok.length, rows.length);
  return (
    <div className="stack">
      <span title={note}>
        <StateLine tone={problems.length === 0 ? "ok" : "warn"} value={summary} />
      </span>
      {problems.length > 0 && (
        <ul className="plain-list coverage-problems">
          {problems.map((r) => (
            <li key={r.key}>
              <Pill view={r.view} />
              <b>{r.label}</b>
              {r.optional && <span className="meta">({s.common.optional})</span>}
              {r.reason && <span className="meta">{r.reason}</span>}
            </li>
          ))}
        </ul>
      )}
      {ok.length > 0 && problems.length > 0 && (
        <details className="coverage-line">
          <summary>{s.machine.availableSources(ok.length)}</summary>
          <div className="row tight">
            {ok.map((r) => (
              <Tag key={r.key}>{r.label}</Tag>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
