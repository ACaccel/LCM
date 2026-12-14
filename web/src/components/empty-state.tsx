import type { ReactNode } from "react";

/** Nothing to show yet: one sentence about what would be here, optionally a hint, and the one action that creates it. */
export function EmptyState({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="ui-empty">
      <p className="ui-empty-title">{title}</p>
      {hint && <p className="ui-empty-hint">{hint}</p>}
      {children && <div className="ui-empty-acts">{children}</div>}
    </div>
  );
}
