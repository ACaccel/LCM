import { createContext, useContext } from "react";
import type { ReactNode } from "react";

const Expandable = createContext(false);

/**
 * A compact list for records that are read across: one row per record with
 * the same few columns, and an optional inline expansion under the row. The
 * column titles are visual only; every cell carries its own words. On a
 * narrow screen the cells wrap onto a few short lines instead of scrolling.
 * `fit` keeps the list as wide as its columns instead of the whole page, for
 * short rows whose last cell holds the row's actions.
 */
export function LogList({
  label,
  columns,
  heads,
  expandable = false,
  fit = false,
  children,
}: {
  label: string;
  columns: string;
  heads: readonly string[];
  expandable?: boolean;
  fit?: boolean;
  children: ReactNode;
}) {
  return (
    <ul
      className={`log-list${fit ? " fit" : ""}`}
      aria-label={label}
      style={{
        ["--log-cols" as string]: expandable ? `${columns} 1.4em` : columns,
      }}
    >
      <li className="log-head" aria-hidden="true">
        <div className="log-row">
          {heads.map((h, i) => (
            <span key={i}>{h}</span>
          ))}
          {expandable && <span className="log-filler" />}
        </div>
      </li>
      <Expandable.Provider value={expandable}>{children}</Expandable.Provider>
    </ul>
  );
}

/**
 * One record. Without `expand` it is a plain row; with it the row is the
 * summary of a disclosure that shows `expand` in place.
 */
export function LogRow({ cells, expand }: { cells: readonly ReactNode[]; expand?: ReactNode }) {
  const expandable = useContext(Expandable);
  const body = cells.map((c, i) => (
    <span key={i} className="log-cell">
      {c}
    </span>
  ));
  if (!expand) {
    return (
      <li>
        <div className="log-row">
          {body}
          {expandable && <span className="log-filler" />}
        </div>
      </li>
    );
  }
  return (
    <li>
      <details className="log-item">
        <summary className="log-row">
          {body}
          <span className="log-chevron" aria-hidden="true" />
        </summary>
        <div className="log-expand">{expand}</div>
      </details>
    </li>
  );
}
