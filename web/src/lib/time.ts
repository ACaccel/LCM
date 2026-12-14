/**
 * The one place that writes times and lengths of time for people.
 *
 * Points in time
 * - `formatWhen`: what a reader scans in lists and summaries. Relative within
 *   24 hours ("12 minutes ago"), absolute from then on.
 * - `formatAbsolute`: when a fixed moment is wanted. `MM/DD HH:mm` within the
 *   current year, `YYYY/MM/DD HH:mm` for any other year. Always local time,
 *   24-hour clock, no seconds.
 * - `formatClock`: `HH:mm`, only for rows that sit under a heading that already
 *   names the day.
 * - `formatFull`: with seconds; only for hover titles, never for text.
 *
 * Lengths of time
 * - `formatSpan` is the style of every text: "850 ms", "48 s", "3 min 12 s",
 *   "2 h 5 min", "1 day 3 h". A time that is still running reads
 *   `formatOngoing`.
 * - `formatAxisDuration` is the compact style ("1m16s") and belongs on chart
 *   axes and nowhere else.
 */
import { intlLocale } from "../i18n/locale";
import { s } from "../strings";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const pad = (n: number) => String(n).padStart(2, "0");

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

const dayFmt = new Intl.DateTimeFormat(intlLocale, { year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" });

/** A calendar date with its weekday, such as 2026/11/05 (Thu), in the UI language. */
export function formatDay(iso: string): string {
  const d = parse(iso);
  return d ? dayFmt.format(d) : "-";
}

/** The value of a datetime-local input for an instant, in local time; "" when not a valid instant. */
export function toLocalInput(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? new Date(d.getTime() - d.getTimezoneOffset() * MINUTE).toISOString().slice(0, 16) : "";
}

/** Local midnight of the day containing `now`. */
export function startOfDay(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** `MM/DD HH:mm` within the year of `now`, `YYYY/MM/DD HH:mm` for another year; "-" without a valid time. */
export function formatAbsolute(iso: string | null | undefined, now: Date = new Date()): string {
  const d = parse(iso);
  if (!d) return "-";
  const day = `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.getFullYear() === now.getFullYear() ? `${day} ${clock}` : `${d.getFullYear()}/${day} ${clock}`;
}

/** `HH:mm`, for rows listed under a heading that names the day. */
export function formatClock(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : "-";
}

/** Full local date and time with seconds, for hover titles. */
export function formatFull(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : "-";
}

/** "3 minutes ago" style age of an instant; times in the future count as just now. */
export function formatAgo(iso: string | null | undefined, now: number = Date.now()): string {
  const at = parse(iso);
  if (!at) return "-";
  const age = Math.max(0, now - at.getTime());
  if (age < MINUTE) return s.relative.now;
  if (age < HOUR) return s.relative.minutes(Math.floor(age / MINUTE));
  if (age < DAY) return s.relative.hours(Math.floor(age / HOUR));
  return s.relative.days(Math.floor(age / DAY));
}

/**
 * When something happened: relative within the last 24 hours ("12 minutes
 * ago"), absolute (`formatAbsolute`) for anything older. A time in the future
 * (clock skew) reads as just now.
 */
export function formatWhen(iso: string | null | undefined, now: number = Date.now()): string {
  const at = parse(iso);
  if (!at) return "-";
  if (now - at.getTime() < DAY) return formatAgo(iso, now);
  return formatAbsolute(iso, new Date(now));
}

/** Elapsed time between two instants, or until `now` when still open. */
export function spanMs(from: string | null | undefined, to: string | null | undefined, now: number = Date.now()): number | undefined {
  if (!from) return undefined;
  const a = Date.parse(from);
  const b = to ? Date.parse(to) : now;
  return Number.isNaN(a) || Number.isNaN(b) ? undefined : Math.max(0, b - a);
}

/** A finished duration: "850 ms", "48 s", "3 min 12 s", "2 h 5 min", "1 day 3 h"; "-" without a valid value. */
export function formatSpan(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "-";
  const d = s.ui.duration;
  if (ms < 1000) return d.milliseconds(Math.round(ms));
  const total = Math.round(ms / 1000);
  if (total < 60) return d.seconds(total);
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return total % 60 === 0 ? d.minutes(minutes) : d.minutesSeconds(minutes, total % 60);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? d.hours(hours) : d.hoursMinutes(hours, minutes % 60);
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? d.days(days) : d.daysHours(days, hours % 24);
}

/** The duration of something still running: "running for 16 min". */
export function formatOngoing(ms: number | null | undefined): string {
  const span = formatSpan(ms);
  return span === "-" ? span : s.ui.duration.ongoing(span);
}

/** Compact duration such as 850ms, 22s, 1m16s or 2h05m, for chart axes only. */
export function formatAxisDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const sec = total % 60;
  if (m < 60) return sec ? `${m}m${pad(sec)}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h${pad(m % 60)}m`;
}
