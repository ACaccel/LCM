import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { s } from "../strings";

export interface MenuItem {
  key: string;
  label: string;
  onSelect: () => void;
  /** When set, the item is shown disabled with this explanation. */
  disabledReason?: string;
  /** Destructive items are listed last, in red, after a separator. */
  danger?: boolean;
}

/**
 * The "More" button of a page or row: secondary actions in a menu, with
 * destructive ones last. Primary actions stay outside as plain buttons.
 */
export function ActionMenu({ items, label = s.common.moreActions, compact }: { items: readonly MenuItem[]; label?: string; compact?: boolean }) {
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
  const normal = items.filter((i) => !i.danger);
  const danger = items.filter((i) => i.danger);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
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
      {i.disabledReason && <span className="meta">{i.disabledReason}</span>}
    </button>
  );

  return (
    <div className="action-menu" ref={root} onKeyDown={onKeyDown}>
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
        <div className="menu" role="menu" id={menuId}>
          {normal.map(entry)}
          {normal.length > 0 && danger.length > 0 && <hr />}
          {danger.map(entry)}
        </div>
      )}
    </div>
  );
}
