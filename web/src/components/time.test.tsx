import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { formatDateTime } from "../lib/format";
import { s } from "../strings";
import { Duration, Time } from "./time";

const NOW = Date.parse("2026-12-10T14:05:00");

describe("Time", () => {
  it("shows a relative time within 24 hours and the full time on hover", () => {
    const at = new Date(NOW - 12 * 60_000).toISOString();
    render(<Time at={at} now={NOW} />);
    const node = screen.getByText(s.relative.minutes(12));
    expect(node.tagName).toBe("TIME");
    expect(node.getAttribute("title")).toBe(formatDateTime(at));
    expect(node.getAttribute("datetime")).toBe(at);
  });

  it("shows the date and time for older times", () => {
    render(<Time at={new Date(2026, 10, 3, 8, 7).toISOString()} now={NOW} />);
    expect(screen.getByText("11/03 08:07")).toBeTruthy();
  });

  it("shows a dash without a time", () => {
    render(<Time at={null} />);
    expect(screen.getByText("-")).toBeTruthy();
  });
});

describe("Duration", () => {
  it("writes a finished and a running duration", () => {
    const view = render(<Duration ms={192_000} />);
    expect(screen.getByText(s.ui.duration.minutesSeconds(3, 12))).toBeTruthy();
    view.rerender(<Duration ms={16 * 60_000} ongoing />);
    expect(screen.getByText(s.ui.duration.ongoing(s.ui.duration.minutes(16)))).toBeTruthy();
  });
});
