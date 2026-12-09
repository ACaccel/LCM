import type { ReactNode } from "react";
import { Disclosure } from "../../components/disclosure";
import { s } from "../../strings";

/** The "what is this tab" sentence, collapsed so the page starts with state and rows. */
export function About({ children }: { children: ReactNode }) {
  return <Disclosure summary={s.settings.about}>{children}</Disclosure>;
}

/** One bordered list; every item is one `ItemRow`. */
export function ItemList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="item-list" aria-label={label}>
      {children}
    </ul>
  );
}

/**
 * One item of a settings list: its name and badges, a line of meta facts,
 * the actions, and the raw details (IDs, hashes, paths) collapsed.
 */
export function ItemRow({
  title,
  badges,
  meta,
  actions,
  details,
}: {
  title: ReactNode;
  badges?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  details?: ReactNode;
}) {
  return (
    <li className="item-row">
      <div className="main">
        <div className="title">
          {title}
          {badges}
        </div>
        {meta && <div className="meta">{meta}</div>}
      </div>
      {actions && <div className="actions">{actions}</div>}
      {details && <div className="details">
          <Disclosure>{details}</Disclosure>
        </div>}
    </li>
  );
}
