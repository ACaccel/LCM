import type { ReactNode } from "react";

export type Tone = "ok" | "warn" | "bad" | "idle";

/** A coloured dot that always comes with its words. */
export function StateLine({ tone, value, help }: { tone: Tone; value: ReactNode; help?: ReactNode }) {
  return (
    <p className="state-summary">
      <span className={`dot d-${tone}`} aria-hidden="true" />
      <b>{value}</b>
      {help && <span className="meta">{help}</span>}
    </p>
  );
}

/** What a line's button does: act, or say in words why it cannot. */
export interface LineControl {
  label?: string;
  refused?: string;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
}

/**
 * One setting or fact per line: its name, its current value and the one
 * button that changes it. A refused action says why in place of the button.
 */
export function Line({ label, value, control }: { label: ReactNode; value: ReactNode; control?: LineControl }) {
  return (
    <div className="line">
      <dt>{label}</dt>
      <dd>
        {value}
        {control?.refused && <span className="meta block">{control.refused}</span>}
      </dd>
      <dd>
        {control?.onClick && (
          <button type="button" className={`btn small${control.danger ? " danger" : ""}`} disabled={control.disabled} onClick={control.onClick}>
            {control.label}
          </button>
        )}
      </dd>
    </div>
  );
}

/** A list of Line rows sharing one column grid. */
export function Lines({ children }: { children: ReactNode }) {
  return <dl className="lines">{children}</dl>;
}

/** A titled card: what it is, how it stands, then its lines. Cards sit in a CardGrid. */
export function Card({ title, about, state, children, actions }: { title: ReactNode; about?: ReactNode; state?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <h3>{title}</h3>
        {actions && <div className="card-actions">{actions}</div>}
      </header>
      {about && <p className="meta">{about}</p>}
      {state}
      {children}
    </section>
  );
}

/** Cards side by side on wide screens, one column on narrow ones. */
export function CardGrid({ children, min = 280 }: { children: ReactNode; min?: number }) {
  return (
    <div className="card-grid" style={{ ["--card-min" as string]: `${min}px` }}>
      {children}
    </div>
  );
}

/**
 * Many short facts as label-over-value cells that flow into as many columns
 * as fit, instead of one long two-column list with empty space on the right.
 */
export function Facts({ items }: { items: readonly { label: ReactNode; value: ReactNode; key?: string }[] }) {
  return (
    <dl className="facts">
      {items.map((item, i) => (
        <div key={item.key ?? i}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
