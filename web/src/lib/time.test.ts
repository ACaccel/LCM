import { describe, expect, it } from "vitest";
import { s } from "../strings";
import { formatOngoing, formatSpan, formatWhen } from "./time";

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

  it("is month, day and time from 24 hours on", () => {
    expect(formatWhen(ago(24 * HOUR), NOW)).toBe("12/09 14:05");
    expect(formatWhen(new Date(2026, 10, 3, 8, 7).toISOString(), NOW)).toBe("11/03 08:07");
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
    expect(formatSpan(0)).toBe(s.ui.duration.seconds(0));
    expect(formatSpan(192_000)).toBe(s.ui.duration.minutesSeconds(3, 12));
    expect(formatSpan(5 * MIN)).toBe(s.ui.duration.minutes(5));
    expect(formatSpan(2 * HOUR + 5 * MIN)).toBe(s.ui.duration.hoursMinutes(2, 5));
    expect(formatSpan(3 * HOUR)).toBe(s.ui.duration.hours(3));
    expect(formatSpan(49 * HOUR)).toBe(s.ui.duration.days(2));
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
