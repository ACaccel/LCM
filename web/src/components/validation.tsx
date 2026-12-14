import type { Issue } from "../api/types";
import { s } from "../strings";
import { Banner } from "./banner";

/** Server verdict of a validation call: issues, warnings and the all-clear. */
export function ValidationReport({ valid, issues, warnings }: { valid: boolean; issues: readonly Issue[]; warnings: readonly Issue[] }) {
  return (
    <div className="stack" aria-live="polite">
      <Banner tone={valid ? "ok" : "bad"}>
        {valid ? s.common.valid : s.common.invalid}
        {issues.length > 0 && <IssueList issues={issues} />}
      </Banner>
      {warnings.length > 0 && (
        <Banner tone="warn">
          {s.common.warnings}
          <IssueList issues={warnings} />
        </Banner>
      )}
    </div>
  );
}

export function IssueList({ issues }: { issues: readonly Issue[] }) {
  return (
    <ul>
      {issues.map((i, n) => (
        <li key={`${i.path}-${n}`}>
          {i.path && <code>{i.path}</code>}
          {i.path ? ": " : ""}
          {i.message}
        </li>
      ))}
    </ul>
  );
}
