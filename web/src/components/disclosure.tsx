import type { ReactNode } from "react";
import { s } from "../strings";

/** Technical or rarely needed details, collapsed until asked for. */
export function Disclosure({ summary = s.common.technicalDetails, children, open }: { summary?: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="disclosure" open={open}>
      <summary>{summary}</summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}
