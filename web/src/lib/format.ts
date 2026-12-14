/** Uptime ratio 0..1 as a percentage; "-" without data. */
export function formatUptime(ratio: number | null | undefined, count: number): string {
  if (!count || ratio == null) return "-";
  const pct = ratio * 100;
  return `${pct >= 99.995 ? "100" : pct.toFixed(pct >= 99 ? 2 : 1)}%`;
}

/** Commits are shortened to 7 characters; other versions are shown as they are. */
export function shortVersion(v: string | null | undefined): string {
  if (!v) return "-";
  return /^[0-9a-f]{12,64}$/i.test(v) ? v.slice(0, 7) : v;
}

const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

/** Binary byte size such as 512 B, 1.5 MiB; "-" without a value. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "-";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${BYTE_UNITS[unit]}`;
}
