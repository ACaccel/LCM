import type { ReactNode } from "react";
import type { ObjectState, RecordOutcome } from "../lib/state";
import { s } from "../strings";

export type { ObjectState, RecordOutcome };

export type StatusTone = ObjectState | "done";

const OUTCOME_TONE: Record<RecordOutcome, StatusTone> = {
  succeeded: "ok",
  failed: "bad",
  waiting: "warn",
  running: "info",
  cancelled: "off",
  ended: "done",
};

type Source =
  | { state: ObjectState; outcome?: never; tone?: never }
  | { outcome: RecordOutcome; state?: never; tone?: never }
  /** Free text with a tone, for a state that has its own word (authorized, observe only). */
  | { tone: StatusTone; label: ReactNode; state?: never; outcome?: never };

export type StatusBadgeProps = Source & {
  /** Overrides the default word of a state or outcome, such as "maintenance" for `off`. */
  label?: ReactNode;
  /** A tinted capsule, for headers and drawers. */
  pill?: boolean;
  title?: string;
};

/**
 * A status is always a dot and a word, never a color alone. Use `state` for
 * an object, `outcome` for a record; `tone` plus `label` only for a status
 * with its own wording. The status of a resource comes from `resourceState`.
 */
export function StatusBadge({ label, pill, title, ...source }: StatusBadgeProps) {
  const tone: StatusTone = source.state ?? (source.outcome ? OUTCOME_TONE[source.outcome] : source.tone);
  const word = label ?? (source.state ? s.ui.status[source.state] : source.outcome ? s.ui.status[source.outcome] : null);
  return (
    <span className={`status ${tone}${pill ? " status-pill" : ""}`} title={title}>
      {word}
    </span>
  );
}

/**
 * The health word of a component (a protection, an installed helper file): a different kind of label from the
 * five states of an object, so it has no dot. It is plain text; only a problem, a warning and a working
 * component take a colour, every other word stays neutral.
 */
export function HealthWord({ tone, label, title }: { tone: StatusTone; label: ReactNode; title?: string }) {
  return (
    <span className={`health-word ${tone}`} title={title}>
      {label}
    </span>
  );
}
