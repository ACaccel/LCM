import type { ReactNode } from "react";
import { Link } from "react-router";
import { s } from "../strings";

export interface Crumb {
  label: ReactNode;
  to?: string;
}

/**
 * The top of every page: breadcrumb, title with a type tag and a status
 * pill, the one-sentence state of the page and the page's actions on the
 * right. The summary is a node so that it can color the part that matters.
 */
export function PageHeader({
  title,
  crumbs,
  tag,
  status,
  summary,
  actions,
}: {
  title: ReactNode;
  crumbs?: readonly Crumb[];
  /** The type of the object, such as "Machine · local". */
  tag?: ReactNode;
  /** A `StatusBadge` with `pill`. */
  status?: ReactNode;
  summary?: ReactNode;
  /** Buttons and the More menu; the primary action comes last. */
  actions?: ReactNode;
}) {
  return (
    <header className="ui-ph">
      <div className="ui-ph-main">
        {crumbs && crumbs.length > 0 && (
          <nav className="ui-crumb" aria-label={s.ui.breadcrumb}>
            {crumbs.map((c, i) => (
              <span key={i}>
                {i > 0 && <span aria-hidden="true"> {s.punct.slash} </span>}
                {c.to ? <Link to={c.to}>{c.label}</Link> : c.label}
              </span>
            ))}
          </nav>
        )}
        <h1>
          {title}
          {tag && <span className="ui-tag">{tag}</span>}
          {status}
        </h1>
        {summary && <p className="ui-sum">{summary}</p>}
      </div>
      {actions && <div className="ui-acts">{actions}</div>}
    </header>
  );
}
