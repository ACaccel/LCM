import { s } from "../strings";
import { formatAgo } from "./relative";
import { formatTime } from "./format";

const DAY = 24 * 60 * 60 * 1000;

/**
 * When something happened: relative within the last 24 hours ("12 minutes
 * ago"), `MM/DD HH:mm` for anything older. A time in the future (clock skew)
 * reads as just now.
 */
export function formatWhen(iso: string | null | undefined, now: number = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return "-";
  if (now - at < DAY) return formatAgo(iso, now);
  return formatTime(iso, new Date(now));
}

/** A finished duration: "48 s", "3 min 12 s", "2 h 5 min"; "-" without a valid value. */
export function formatSpan(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "-";
  const total = Math.round(ms / 1000);
  const d = s.ui.duration;
  if (total < 60) return d.seconds(total);
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return total % 60 === 0 ? d.minutes(minutes) : d.minutesSeconds(minutes, total % 60);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? d.hours(hours) : d.hoursMinutes(hours, minutes % 60);
  return d.days(Math.floor(hours / 24));
}

/** The duration of something still running: "running for 16 min". */
export function formatOngoing(ms: number | null | undefined): string {
  const span = formatSpan(ms);
  return span === "-" ? span : s.ui.duration.ongoing(span);
}
