import { describe, expect, it } from "vitest";
import { formatAgo } from "./relative";

const now = Date.parse("2026-12-09T12:00:00Z");

describe("formatAgo", () => {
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
