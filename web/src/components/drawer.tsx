import { useCallback, useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { s } from "../strings";

/**
 * A record that opens in a drawer is addressed by a search parameter, so a
 * reload or a shared link reopens it: `?run=<id>`, `?incident=<id>`. The hook
 * returns the value, whether the drawer is open, and how to open another
 * record or close it. Other parameters are kept; changes replace the history
 * entry, so Back leaves the page instead of stepping through records.
 */
export function useDrawerParam(name: string): { value: string | null; open: boolean; show: (value: string) => void; close: () => void } {
  const [params, setParams] = useSearchParams();
  const value = params.get(name) || null;
  const show = useCallback(
    (next: string) => {
      setParams(
        (prev) => {
          const out = new URLSearchParams(prev);
          out.set(name, next);
          return out;
        },
        { replace: true },
      );
    },
    [name, setParams],
  );
  const close = useCallback(() => {
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        out.delete(name);
        return out;
      },
      { replace: true },
    );
  }, [name, setParams]);
  return { value, open: value !== null, show, close };
}

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * The right-side panel that shows one record while the list stays visible and
 * usable. Render it only while a record is open (`useDrawerParam().open`).
 * Esc and the close button close it; when the page passes `onPrevious` and
 * `onNext`, ↑ and ↓ step through the records. The body scrolls, the footer
 * holds the record's actions.
 */
export function Drawer({
  title,
  status,
  subtitle,
  onClose,
  onPrevious,
  onNext,
  footer,
  children,
}: {
  title: ReactNode;
  /** A `StatusBadge` with `pill`. */
  status?: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  const handlers = useRef({ onClose, onPrevious, onNext });
  useEffect(() => {
    handlers.current = { onClose, onPrevious, onNext };
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      // A modal dialog over the drawer takes its own Escape.
      if (document.querySelector('[aria-modal="true"]')) return;
      if (e.key === "Escape") {
        handlers.current.onClose();
      } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !typing(e.target)) {
        const go = e.key === "ArrowUp" ? handlers.current.onPrevious : handlers.current.onNext;
        if (go) {
          e.preventDefault();
          go();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const steps = onPrevious !== undefined || onNext !== undefined;
  return (
    <aside className="ui-drawer" role="complementary" aria-labelledby={titleId}>
      <header className="ui-drawer-h">
        <div className="ui-drawer-title">
          <h2 id={titleId}>{title}</h2>
          {status}
          <button type="button" className="ui-x" aria-label={s.ui.drawer.close} onClick={onClose}>
            ✕
          </button>
        </div>
        {subtitle && <div className="ui-drawer-sub">{subtitle}</div>}
      </header>
      <div className="ui-drawer-b">{children}</div>
      {(footer || steps) && (
        <footer className="ui-drawer-f">
          {steps && <span className="hint">{s.ui.drawer.navHint}</span>}
          <div className="acts">{footer}</div>
        </footer>
      )}
    </aside>
  );
}
