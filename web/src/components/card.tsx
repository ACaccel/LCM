import type { ReactNode } from "react";

/**
 * A block of a page: a title with an optional note, a slot on the right
 * (a link such as "all resources →" or a control), a body and an optional
 * closed line at the bottom for technical detail. `flush` removes the body
 * padding for tables and lists that run edge to edge.
 */
export function Card({
  title,
  note,
  right,
  flush,
  fold,
  children,
}: {
  title?: ReactNode;
  note?: ReactNode;
  right?: ReactNode;
  flush?: boolean;
  /** A closed disclosure line at the bottom of the card. */
  fold?: { summary: ReactNode; content: ReactNode };
  children?: ReactNode;
}) {
  return (
    <section className="ui-card">
      {(title || right) && (
        <header className="ui-card-h">
          <h2>
            {title}
            {note && <span className="note">{note}</span>}
          </h2>
          {right && <div className="ui-card-right">{right}</div>}
        </header>
      )}
      {children !== undefined && children !== null && <div className={`ui-card-b${flush ? " flush" : ""}`}>{children}</div>}
      {fold && (
        <details className="ui-card-fold">
          <summary>{fold.summary}</summary>
          <div className="ui-card-fold-b">{fold.content}</div>
        </details>
      )}
    </section>
  );
}
