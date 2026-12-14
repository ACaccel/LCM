import { useState } from "react";
import type { ReactNode } from "react";
import { s } from "../strings";
import { Dialog } from "./dialog";
import { StepList } from "./step-list";
import type { Step } from "./step-list";
import { ErrorBox } from "./ui";

/**
 * How much confirmation an action needs, from its risk:
 * `preview` shows what will happen and asks for the button; `diff` adds a
 * diff of what changes; `reason` also needs a written reason; `typed` needs a
 * reason and the target's name typed.
 */
export type ConfirmTier = "preview" | "diff" | "reason" | "typed";

/** The default length limit of a reason, the server's own. */
export const REASON_MAX = 1000;

export interface ConfirmProgress {
  /** A `StatusBadge` with `pill`, shown beside the title. */
  status?: ReactNode;
  /** One line under the title, such as "Started 25 s ago". */
  note?: ReactNode;
  steps: readonly Step[];
  /** The live output of the operation, a `<pre className="ui-log">`. */
  output?: ReactNode;
  /** The operation ended: the footer offers "Done" instead of "Continue in background". */
  finished?: boolean;
}

export interface ConfirmDialogProps {
  /** "Verb + target", such as "Deploy notes-api". */
  title: string;
  /** Shows the tier label above the title and the fields the tier needs. Without a tier the dialog only asks for the button. */
  tier?: ConfirmTier;
  /** The input slot: a version field, or a plain sentence of what will happen. */
  body?: ReactNode;
  /** The execution steps, in order, as the server's plan states them. */
  steps?: readonly ReactNode[];
  /**
   * What else is affected. `count` is the number of resources and appears on
   * the confirm button; `content` names them.
   */
  impact?: { count: number; content?: ReactNode; tone?: "warn" | "bad" };
  /** The diff of the `diff` tier. */
  diff?: ReactNode;
  /** The confirm button's words ("Confirm deployment"). The impact count is added to it. */
  confirmLabel?: string;
  /** The confirm button is red. Always on for the `typed` tier. */
  danger?: boolean;
  /** The target's name the operator must type, for the `typed` tier. */
  typedName?: string;
  reasonMax?: number;
  reasonPlaceholder?: string;
  busy?: boolean;
  /** Keeps the confirm button disabled until something else is valid, such as a version field. */
  disabled?: boolean;
  error?: unknown;
  /** After confirming, the dialog turns into this progress view. */
  progress?: ConfirmProgress;
  onConfirm: (values: { reason: string }) => void;
  onClose: () => void;
}

/**
 * The one confirmation dialog of the console, for every action that changes
 * something: what will be done, what it affects, then the fields the risk
 * asks for. Escape and the backdrop stay inert while input is typed or a
 * request runs. Once the page passes `progress`, the same dialog shows the
 * steps and output instead.
 */
export function ConfirmDialog({
  title,
  tier,
  body,
  steps,
  impact,
  diff,
  confirmLabel = s.common.confirm,
  danger,
  typedName,
  reasonMax = REASON_MAX,
  reasonPlaceholder,
  busy,
  disabled,
  error,
  progress,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const needsReason = tier === "reason" || tier === "typed";
  const needsName = tier === "typed" && typedName !== undefined;
  const reasonValue = reason.trim();
  const valid = (!needsReason || (reasonValue !== "" && reasonValue.length <= reasonMax)) && (!needsName || typed === typedName);
  const red = danger ?? tier === "typed";
  const label = impact && impact.count > 0 ? s.ui.confirm.withImpact(confirmLabel, impact.count) : confirmLabel;

  if (progress) {
    return (
      <Dialog
        title={title}
        titleExtra={progress.status}
        onClose={onClose}
        footer={
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            {progress.finished ? s.ui.confirm.done : s.ui.confirm.background}
          </button>
        }
      >
        <div className="ui-confirm">
          {progress.note && <p className="muted">{progress.note}</p>}
          {!progress.finished && <p className="muted small">{s.ui.confirm.backgroundNote}</p>}
          <section className="ui-sect">
            <h3>{s.ui.confirm.progressSteps}</h3>
            <StepList steps={progress.steps} />
          </section>
          {progress.output && (
            <section className="ui-sect">
              <h3>{s.ui.confirm.output}</h3>
              {progress.output}
            </section>
          )}
          <ErrorBox error={error} />
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={title}
      eyebrow={tier ? s.ui.confirm.tiers[tier] : undefined}
      onClose={onClose}
      pending={busy}
      dirty={reason !== "" || typed !== ""}
      lockEscape
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            {s.common.cancel}
          </button>
          <button type="button" className={`btn ${red ? "danger solid" : "primary"}`} disabled={busy || disabled || !valid} onClick={() => onConfirm({ reason: reasonValue })}>
            {label}
          </button>
        </>
      }
    >
      <div className="ui-confirm">
        {body !== undefined && <div className="ui-confirm-body">{body}</div>}
        {steps && steps.length > 0 && (
          <section className="ui-sect">
            <h3>{s.ui.confirm.steps}</h3>
            <StepList steps={steps.map((label) => ({ label }))} />
          </section>
        )}
        {impact && (impact.count > 0 || impact.content) && (
          <section className="ui-sect">
            <h3>{s.ui.confirm.impact}</h3>
            <div className={`ui-impact${impact.tone ? ` ${impact.tone}` : ""}`}>{impact.content}</div>
          </section>
        )}
        {diff && <section className="ui-sect">{diff}</section>}
        {needsReason && (
          <div className="field">
            <label htmlFor="confirm-reason">{s.ui.confirm.reason}</label>
            <textarea id="confirm-reason" rows={3} maxLength={reasonMax} placeholder={reasonPlaceholder} value={reason} onChange={(e) => setReason(e.target.value)} />
            <span className="hint">{s.ui.confirm.reasonHint(reasonMax)}</span>
          </div>
        )}
        {needsName && (
          <div className="field">
            <label htmlFor="confirm-typed">{s.ui.confirm.typeLabel(typedName)}</label>
            <input id="confirm-typed" type="text" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
        )}
        <ErrorBox error={error} />
      </div>
    </Dialog>
  );
}
