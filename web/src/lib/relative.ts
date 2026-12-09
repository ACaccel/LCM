import { s } from "../strings";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "3 minutes ago" style age of an instant; times in the future count as just now. */
export function formatAgo(iso: string | null | undefined, now: number = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return "-";
  const age = Math.max(0, now - at);
  if (age < MINUTE) return s.relative.now;
  if (age < HOUR) return s.relative.minutes(Math.floor(age / MINUTE));
  if (age < DAY) return s.relative.hours(Math.floor(age / HOUR));
  return s.relative.days(Math.floor(age / DAY));
}
