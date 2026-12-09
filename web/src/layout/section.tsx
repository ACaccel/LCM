import type { ReactNode } from "react";
import { NavLink } from "react-router";
import { EmbeddedPage, PageHead } from "../components/ui";

/**
 * A top-level section whose tabs each show one page, such as automation
 * (policies, runs) or history (timeline, audit, alerts). The section owns the
 * heading; the embedded page keeps its actions and filters.
 */
export function SectionPage<T extends string>({
  title,
  base,
  tabs,
  active,
  children,
}: {
  title: string;
  base: string;
  tabs: readonly { id: T; label: string }[];
  active: T;
  children: ReactNode;
}) {
  return (
    <div className="page">
      <PageHead title={title} />
      <nav className="tabs" aria-label={title}>
        {tabs.map((t) => (
          <NavLink key={t.id} to={`${base}/${t.id}`} aria-current={active === t.id ? "page" : undefined} className={active === t.id ? "active" : undefined}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      <EmbeddedPage.Provider value={true}>{children}</EmbeddedPage.Provider>
    </div>
  );
}
