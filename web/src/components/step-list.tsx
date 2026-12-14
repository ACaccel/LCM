import type { ReactNode } from "react";
import { s } from "../strings";

export type StepState = "done" | "running" | "pending" | "failed" | "skipped";

export interface Step {
  label: ReactNode;
  /** Without a state the steps are a plan: numbered, nothing has run. */
  state?: StepState;
  /** Right-aligned: the time a step took, or a short note. */
  detail?: ReactNode;
}

const GLYPH: Record<StepState, string> = { done: "✓", running: "●", pending: "○", failed: "✕", skipped: "–" };

/**
 * The steps of an operation: the plan before it runs (numbered), then the
 * progress of each step (done, running, pending, failed, skipped), in the
 * confirmation dialog and in the drawers of deployments and runs.
 */
export function StepList({ steps }: { steps: readonly Step[] }) {
  return (
    <ol className="ui-steps">
      {steps.map((st, i) => (
        <li key={i} className={st.state}>
          {st.state ? (
            <span className="ic" role="img" aria-label={s.ui.confirm.stepStates[st.state]}>
              {GLYPH[st.state]}
            </span>
          ) : (
            <span className="no">{i + 1}</span>
          )}
          <span className="grow">{st.label}</span>
          {st.detail && <span className="detail">{st.detail}</span>}
        </li>
      ))}
    </ol>
  );
}
