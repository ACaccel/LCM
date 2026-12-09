import { useState } from "react";
import type { ReactNode } from "react";

/**
 * A collapsed section whose content mounts only once it is opened, so its
 * queries and charts cost nothing until someone asks for them.
 */
export function LazySection({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="disclosure" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{summary}</summary>
      <div className="disclosure-body">{open && children}</div>
    </details>
  );
}
