import type { ReactNode } from "react";
import { s } from "../strings";

export interface Chip<V extends string> {
  value: V;
  label: string;
  count?: number;
}

/**
 * One row of quick filters: mutually exclusive chips plus an optional
 * "Filter" popover holding the advanced conditions.
 */
export function ChipFilter<V extends string>({
  label,
  chips,
  value,
  onChange,
  more,
  moreActive,
  trailing,
}: {
  label: string;
  chips: readonly Chip<V>[];
  value: V;
  onChange: (v: V) => void;
  /** Advanced filters, shown in a popover behind "Filter". */
  more?: ReactNode;
  /** Marks the "Filter" button when an advanced condition is set. */
  moreActive?: boolean;
  trailing?: ReactNode;
}) {
  return (
    <div className="chip-filter">
      <div className="chip-row" role="group" aria-label={label}>
        {chips.map((c) => (
          <button key={c.value} type="button" className="chip" aria-pressed={c.value === value} onClick={() => onChange(c.value)}>
            {c.label}
            {c.count !== undefined && <span className="count">{c.count}</span>}
          </button>
        ))}
      </div>
      {more && (
        <details className="chip-more">
          <summary className={moreActive ? "chip active" : "chip"}>{s.common.filter} ▾</summary>
          <div className="chip-popover">{more}</div>
        </details>
      )}
      {trailing && <div className="chip-trailing">{trailing}</div>}
    </div>
  );
}
