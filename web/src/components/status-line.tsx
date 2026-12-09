import type { Tone } from "../lib/status";

/**
 * The one-sentence state at the top of a page: a colored dot, the headline
 * and a few short facts. It replaces walls of number cards.
 */
export function StatusLine({ tone, headline, facts = [] }: { tone: Tone; headline: string; facts?: readonly string[] }) {
  return (
    <p className="status-line" role="status">
      <span className={`dot d-${tone === "neutral" ? "info" : tone}`} aria-hidden="true" />
      <b>{headline}</b>
      {facts.map((f) => (
        <span key={f} className="fact">
          {f}
        </span>
      ))}
    </p>
  );
}
