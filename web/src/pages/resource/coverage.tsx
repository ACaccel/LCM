import { Pill } from "../../components/ui";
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

function CoverageTable({ rows, source }: { rows: readonly CoverageRow[]; source: string }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{source}</th>
            <th>{s.common.status}</th>
            <th>{s.machine.reason}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                {r.label}
                {r.optional && <span className="meta"> ({s.common.optional})</span>}
              </td>
              <td>
                <Pill view={r.view} />
              </td>
              <td>{r.reason || s.common.none}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * One line saying how many data sources answered; the table behind it lists
 * the ones that did not first. `note` explains how the sources are judged and
 * shows as a tooltip.
 */
export function CoverageSummary({ rows, source, note }: { rows: readonly CoverageRow[]; source: string; note?: string }) {
  const ordered = [...rows.filter((r) => !r.available), ...rows.filter((r) => r.available)];
  const ok = rows.length - rows.filter((r) => !r.available).length;
  return (
    <details className="coverage-line">
      <summary title={note}>
        <b>{s.machine.coverageSummary(ok, rows.length)}</b>
      </summary>
      {rows.length > 0 && <CoverageTable rows={ordered} source={source} />}
    </details>
  );
}
