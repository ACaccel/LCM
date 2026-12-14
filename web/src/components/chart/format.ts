import { formatBytes } from "../../lib/format";
import { formatAxisDuration } from "../../lib/time";

/** Axis and tooltip formatters for the units charts show. */
const trim = (v: number) => String(Number(v.toFixed(1)));

export const fmtPercent = (v: number) => `${trim(v)}%`;
/** The smallest top of a latency axis; its ticks are whole milliseconds, which needs a range of this size. */
export const MIN_LATENCY_RANGE_MS = 10;
export const fmtMs = (v: number) => formatAxisDuration(v);
export const fmtBytes = (v: number) => formatBytes(v);
export const fmtRate = (v: number) => `${formatBytes(v)}/s`;
export const fmtCount = (v: number) => (v >= 10_000 ? `${trim(v / 1000)}k` : trim(v));
export const fmtCelsius = (v: number) => `${trim(v)} °C`;
