import type { ReactNode } from "react";
import { Link } from "react-router";

/**
 * One number with its unit and the basis to read it against. `bar` draws a
 * 0–100 meter with an optional threshold mark; `to` makes the whole tile a
 * link and shows an arrow. `tone` colors the number (a count of open items:
 * red or amber above zero, green at zero).
 */
export function Stat({
  label,
  value,
  unit,
  detail,
  bar,
  tone,
  to,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  detail?: ReactNode;
  bar?: { value: number; threshold?: number };
  tone?: "ok" | "warn" | "bad";
  to?: string;
}) {
  const over = bar !== undefined && bar.threshold !== undefined && bar.value >= bar.threshold;
  const body = (
    <>
      <div className="k">{label}</div>
      <div className={`v${tone ? ` ${tone}` : ""}`}>
        {value}
        {unit && <small>{unit}</small>}
      </div>
      {bar && (
        <div className="bar" aria-hidden="true">
          <i className={over ? "warn" : undefined} style={{ width: `${Math.max(0, Math.min(100, bar.value))}%` }} />
          {bar.threshold !== undefined && <b style={{ left: `${Math.max(0, Math.min(100, bar.threshold))}%` }} />}
        </div>
      )}
      {detail && <div className="d">{detail}</div>}
    </>
  );
  return to ? (
    <Link to={to} className="ui-stat link">
      {body}
    </Link>
  ) : (
    <div className="ui-stat">{body}</div>
  );
}
