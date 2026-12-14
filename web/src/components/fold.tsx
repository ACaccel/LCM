import type { ReactNode } from "react";
import { s } from "../strings";

/** A closed disclosure line for technical or rarely needed detail: ids, hashes, original English messages. */
export function Fold({ summary = s.common.technicalDetails, children, open }: { summary?: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="ui-fold" open={open}>
      <summary>{summary}</summary>
      <div className="ui-fold-b">{children}</div>
    </details>
  );
}
