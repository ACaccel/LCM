import type { ReactNode } from "react";
import { NavLink } from "react-router";
import { PageHead } from "../components/ui";

/**
 * A top-level section whose tabs each show one view, such as automation
 * (policies, runs) or history (activity, audit, alerts). The section owns the
 * heading, the actions beside it and the tab strip; the tab content below is
 * plain content without a heading of its own.
 */
export function SectionPage<T extends string>({
  title,
  base,
  tabs,
  active,
  actions,
  search = "",
  children,
}: {
  title: string;
  base: string;
  tabs: readonly { id: T; label: string }[];
  active: T;
  /** Buttons or controls shown beside the heading. */
  actions?: ReactNode;
  /** Query string every tab link carries, such as a time range the tabs share. */
  search?: string;
  children: ReactNode;
}) {
  return (
    <div className="page">
      <PageHead title={title}>{actions}</PageHead>
      <nav className="tabs" aria-label={title}>
        {tabs.map((t) => (
          <NavLink key={t.id} to={`${base}/${t.id}${search}`} aria-current={active === t.id ? "page" : undefined} className={active === t.id ? "active" : undefined}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      {children}
    </div>
  );
}
