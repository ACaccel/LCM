import type { ReactNode } from "react";
import { Link } from "react-router";

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  /** Open items on the tab, shown as a badge: red unless `tone` is "warn". */
  count?: number;
  tone?: "bad" | "warn";
}

/**
 * Tabs that are routes: each is a link to `<base>/<id>`, so a reload or a
 * shared link keeps the tab. `active` is passed in because pages fall back
 * to a default tab for an unknown one. `search` carries a shared query
 * string (a time range) to every tab.
 */
export function Tabs<T extends string>({
  tabs,
  active,
  base,
  search = "",
  label,
}: {
  tabs: readonly TabItem<T>[];
  active: T;
  base: string;
  search?: string;
  label: string;
}) {
  return (
    <nav className="tabs" aria-label={label}>
      {tabs.map((t) => (
        <Link key={t.id} to={`${base}/${t.id}${search}`} aria-current={active === t.id ? "page" : undefined} className={active === t.id ? "active" : undefined}>
          {t.label}
          {t.count !== undefined && t.count > 0 && <span className={`count${t.tone === "warn" ? " warn" : ""}`}>{t.count}</span>}
        </Link>
      ))}
    </nav>
  );
}
