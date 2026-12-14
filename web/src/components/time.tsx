import { formatDateTime } from "../lib/format";
import { formatOngoing, formatSpan, formatWhen } from "../lib/time";

/**
 * A point in time: relative within 24 hours, `MM/DD HH:mm` otherwise, the
 * full local time on hover. Pass `now` (from `useNow`/`useTick`) to keep a
 * relative time current.
 */
export function Time({ at, now }: { at: string | null | undefined; now?: number }) {
  if (!at) return <span className="muted">-</span>;
  return (
    <time dateTime={at} title={formatDateTime(at)}>
      {formatWhen(at, now)}
    </time>
  );
}

/** A length of time: "48 s"; with `ongoing`, "running for 16 min". */
export function Duration({ ms, ongoing }: { ms: number | null | undefined; ongoing?: boolean }) {
  return <span>{ongoing ? formatOngoing(ms) : formatSpan(ms)}</span>;
}
