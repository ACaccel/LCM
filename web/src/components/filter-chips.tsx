import type { ReactNode } from "react";
import { s } from "../strings";

export interface Chip<V extends string> {
  value: V;
  label: string;
  count?: number;
}

/**
 * One row of quick filters: mutually exclusive chips, each with the number of
 * items it would show, plus an optional "Filter" popover for the advanced
 * conditions.
 */
export function FilterChips<V extends string>({
  label,
  chips,
  value,
  onChange,
  more,
  moreActive,
  leading,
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
  /** Before the chips, such as a search box. */
  leading?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div className="ui-chips">
      {leading}
      <div className="ui-chip-row" role="group" aria-label={label}>
        {chips.map((c) => (
          <button key={c.value} type="button" className="ui-chip" aria-pressed={c.value === value} onClick={() => onChange(c.value)}>
            {c.label}
            {c.count !== undefined && <span className="n">{c.count}</span>}
          </button>
        ))}
      </div>
      {more && (
        <details className="ui-chip-more">
          <summary className={moreActive ? "ui-chip active" : "ui-chip"}>{s.common.filter} ▾</summary>
          <div className="ui-chip-popover">{more}</div>
        </details>
      )}
      {trailing && <div className="ui-chip-trailing">{trailing}</div>}
    </div>
  );
}

/** A small mutually exclusive switch, such as a time range "24 h | 7 d | 30 d". */
export function Segmented<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (v: V) => void;
}) {
  return (
    <div className="ui-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} className={o.value === value ? "on" : undefined} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
