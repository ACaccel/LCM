import { describe, expect, it } from "vitest";
import { s } from "../strings";
import { formatAbsolute, formatAgo, formatAxisDuration, formatClock, formatFull, formatOngoing, formatSpan, formatWhen } from "./time";

const NOW = Date.parse("2026-12-10T14:05:00");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

describe("formatWhen", () => {
  it("is relative within 24 hours", () => {
    expect(formatWhen(ago(10_000), NOW)).toBe(s.relative.now);
    expect(formatWhen(ago(12 * MIN), NOW)).toBe(s.relative.minutes(12));
    expect(formatWhen(ago(5 * HOUR), NOW)).toBe(s.relative.hours(5));
    expect(formatWhen(ago(23 * HOUR + 59 * MIN), NOW)).toBe(s.relative.hours(23));
  });

  it("is month, day and time from 24 hours on, with the year when it is not this one", () => {
    expect(formatWhen(ago(24 * HOUR), NOW)).toBe("12/09 14:05");
    expect(formatWhen(new Date(2026, 10, 3, 8, 7).toISOString(), NOW)).toBe("11/03 08:07");
    expect(formatWhen(new Date(2025, 10, 3, 8, 7).toISOString(), NOW)).toBe("2025/11/03 08:07");
  });

  it("reads a time in the future as just now, and a missing or invalid time as a dash", () => {
    expect(formatWhen(new Date(NOW + 5 * MIN).toISOString(), NOW)).toBe(s.relative.now);
    expect(formatWhen(null, NOW)).toBe("-");
    expect(formatWhen("not a time", NOW)).toBe("-");
  });
});

describe("formatSpan", () => {
  it("writes seconds, minutes with seconds, hours and days", () => {
    expect(formatSpan(48_000)).toBe(s.ui.duration.seconds(48));
    expect(formatSpan(0)).toBe(s.ui.duration.milliseconds(0));
    expect(formatSpan(850)).toBe(s.ui.duration.milliseconds(850));
    expect(formatSpan(192_000)).toBe(s.ui.duration.minutesSeconds(3, 12));
    expect(formatSpan(5 * MIN)).toBe(s.ui.duration.minutes(5));
    expect(formatSpan(2 * HOUR + 5 * MIN)).toBe(s.ui.duration.hoursMinutes(2, 5));
    expect(formatSpan(3 * HOUR)).toBe(s.ui.duration.hours(3));
    expect(formatSpan(48 * HOUR)).toBe(s.ui.duration.days(2));
    expect(formatSpan(49 * HOUR)).toBe(s.ui.duration.daysHours(2, 1));
    expect(formatSpan(269 * HOUR + 13 * MIN)).toBe(s.ui.duration.daysHours(11, 5));
  });

  it("is a dash without a valid length", () => {
    expect(formatSpan(null)).toBe("-");
    expect(formatSpan(undefined)).toBe("-");
    expect(formatSpan(-1)).toBe("-");
    expect(formatSpan(Number.NaN)).toBe("-");
  });

  it("matches the wording of the design in Chinese", () => {
    expect(s.ui.duration.seconds(48)).toMatch(/48/);
    expect(formatOngoing(16 * MIN)).toBe(s.ui.duration.ongoing(s.ui.duration.minutes(16)));
    expect(formatOngoing(null)).toBe("-");
  });
});

describe("absolute times", () => {
  const at = new Date(2026, 11, 12, 11, 46, 15).toISOString();

  it("drop the year within this year and keep it for another, never showing seconds", () => {
    expect(formatAbsolute(at, new Date(NOW))).toBe("12/12 11:46");
    expect(formatAbsolute(at, new Date(2027, 0, 5))).toBe("2026/12/12 11:46");
    expect(formatAbsolute(null)).toBe("-");
    expect(formatAbsolute("nope")).toBe("-");
  });

  it("have a clock-only form for rows under a day heading and a full form for hover titles", () => {
    expect(formatClock(at)).toBe("11:46");
    expect(formatFull(at)).toBe("2026/12/12 11:46:15");
    expect(formatClock(null)).toBe("-");
    expect(formatFull("nope")).toBe("-");
  });
});

describe("formatAgo", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");

  it("picks the largest whole unit", () => {
    expect(formatAgo("2026-12-09T11:59:40Z", now)).toBe("剛剛");
    expect(formatAgo("2026-12-09T11:57:00Z", now)).toBe("3 分鐘前");
    expect(formatAgo("2026-12-09T09:00:00Z", now)).toBe("3 小時前");
    expect(formatAgo("2026-12-06T12:00:00Z", now)).toBe("3 天前");
  });

  it("treats the future and bad input safely", () => {
    expect(formatAgo("2026-12-09T12:05:00Z", now)).toBe("剛剛");
    expect(formatAgo(null, now)).toBe("-");
    expect(formatAgo("nope", now)).toBe("-");
  });
});

describe("formatAxisDuration", () => {
  it("is the compact style for chart axes", () => {
    expect(formatAxisDuration(850)).toBe("850ms");
    expect(formatAxisDuration(22_000)).toBe("22s");
    expect(formatAxisDuration(76_000)).toBe("1m16s");
    expect(formatAxisDuration(2 * HOUR + 5 * MIN)).toBe("2h05m");
    expect(formatAxisDuration(null)).toBe("-");
  });
});

describe("absolute times", () => {
  const at = new Date(2026, 11, 12, 11, 46, 15).toISOString();

  it("drop the year within this year and keep it for another, never showing seconds", () => {
    expect(formatAbsolute(at, new Date(NOW))).toBe("12/12 11:46");
    expect(formatAbsolute(at, new Date(2027, 0, 5))).toBe("2026/12/12 11:46");
    expect(formatAbsolute(null)).toBe("-");
    expect(formatAbsolute("nope")).toBe("-");
  });

  it("have a clock-only form for rows under a day heading and a full form for hover titles", () => {
    expect(formatClock(at)).toBe("11:46");
    expect(formatFull(at)).toBe("2026/12/12 11:46:15");
    expect(formatClock(null)).toBe("-");
    expect(formatFull("nope")).toBe("-");
  });
});

describe("formatAgo", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");

  it("picks the largest whole unit", () => {
    expect(formatAgo("2026-12-09T11:59:40Z", now)).toBe("剛剛");
    expect(formatAgo("2026-12-09T11:57:00Z", now)).toBe("3 分鐘前");
    expect(formatAgo("2026-12-09T09:00:00Z", now)).toBe("3 小時前");
    expect(formatAgo("2026-12-06T12:00:00Z", now)).toBe("3 天前");
  });

  it("treats the future and bad input safely", () => {
    expect(formatAgo("2026-12-09T12:05:00Z", now)).toBe("剛剛");
    expect(formatAgo(null, now)).toBe("-");
    expect(formatAgo("nope", now)).toBe("-");
  });
});

describe("formatAxisDuration", () => {
  it("is the compact style for chart axes", () => {
    expect(formatAxisDuration(850)).toBe("850ms");
    expect(formatAxisDuration(22_000)).toBe("22s");
    expect(formatAxisDuration(76_000)).toBe("1m16s");
    expect(formatAxisDuration(2 * HOUR + 5 * MIN)).toBe("2h05m");
    expect(formatAxisDuration(null)).toBe("-");
  });
});
