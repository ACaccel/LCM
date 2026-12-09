import { describe, expect, it } from "vitest";

const CJK = /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/;

// Every source module except the dictionaries and tests, as text.
const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!./zh-TW.ts", "!./locale.ts", "!../**/*.test.{ts,tsx}", "!../**/test-*.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
});

describe("UI text", () => {
  it("lives only in the dictionaries, so both languages cover it", () => {
    const offenders = Object.entries(sources).flatMap(([file, text]) =>
      text
        .split("\n")
        .map((line, i) => ({ file, line: i + 1, text: line.trim() }))
        .filter((l) => CJK.test(l.text)),
    );
    expect(offenders).toEqual([]);
  });

  it("finds the source modules", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });
});
