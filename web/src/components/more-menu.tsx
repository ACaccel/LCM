import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { s } from "../strings";

export interface MenuItem {
  key: string;
  label: string;
  onSelect: () => void;
  /** When set, the item is shown disabled with this reason under its label. */
  disabledReason?: string;
  /** Destructive items are red and come last in their group. */
  danger?: boolean;
  /** Heading of the group the item belongs to. Groups appear in the order they are first named. */
  group?: string;
}

interface Group {
  heading: string | undefined;
  items: MenuItem[];
}

/** Items in menu order: ungrouped items first, then each group; destructive items last within a group. */
function groupItems(items: readonly MenuItem[]): Group[] {
  const groups: Group[] = [];
  for (const item of items) {
    let g = groups.find((x) => x.heading === item.group);
    if (!g) {
      g = { heading: item.group, items: [] };
      groups.push(g);
    }
    g.items.push(item);
  }
  groups.sort((a, b) => Number(a.heading !== undefined) - Number(b.heading !== undefined));
  for (const g of groups) g.items = [...g.items.filter((i) => !i.danger), ...g.items.filter((i) => i.danger)];
  return groups;
}

/**
 * The "More" button of a page or a row. Secondary and rare actions live here,
 * grouped under headings; a disabled item says why under its label; the
 * destructive ones are red and last. Primary actions stay outside as buttons.
 */
export function MoreMenu({ items, label = s.common.moreActions, compact }: { items: readonly MenuItem[]; label?: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (items.length === 0) return null;
  const groups = groupItems(items);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (all.length === 0) return;
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowDown" ? (at + 1) % all.length : (at - 1 + all.length) % all.length;
    all[next]?.focus();
  };

  const entry = (i: MenuItem) => (
    <button
      key={i.key}
      type="button"
      role="menuitem"
      className={i.danger ? "danger" : undefined}
      disabled={i.disabledReason !== undefined}
      onClick={() => {
        setOpen(false);
        i.onSelect();
      }}
    >
      <span>{i.label}</span>
      {i.disabledReason && <span className="why">{i.disabledReason}</span>}
    </button>
  );

  return (
    <div className="ui-menu" ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        className={compact ? "btn small link" : "btn"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={compact ? label : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {compact ? "⋯" : `${label} ▾`}
      </button>
      {open && (
        <div className="ui-menu-pop" role="menu" id={menuId}>
          {groups.map((g, n) => (
            <div key={g.heading ?? "_"} role="group" aria-label={g.heading} className="ui-menu-group">
              {n > 0 && <hr />}
              {g.heading && <div className="gl">{g.heading}</div>}
              {g.items.map(entry)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
