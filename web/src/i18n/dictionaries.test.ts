import { describe, expect, it } from "vitest";
import { en } from "./en";
import { zhTW } from "./zh-TW";

const CJK = /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/;

/** Every key path of a dictionary value; functions and arrays count as leaves with their kind or length. */
function shape(value: unknown, path = ""): string[] {
  if (typeof value === "function") return [`${path}()`];
  if (Array.isArray(value)) return [`${path}[${value.length}]`, ...value.flatMap((v, i) => shape(v, `${path}[${i}]`))];
  if (value && typeof value === "object") return Object.keys(value).flatMap((k) => shape((value as Record<string, unknown>)[k], `${path}.${k}`));
  return [`${path}:${typeof value}`];
}

/**
 * A placeholder argument for any dictionary function: it reads as 1 where a
 * number is expected and as "x" for every named parameter.
 */
const placeholder: unknown = new Proxy({}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => 1 : typeof key === "string" ? "x" : undefined) });

/**
 * Every string a dictionary holds, including what its functions return for
 * placeholder arguments; a function the placeholder cannot satisfy (one that
 * walks an array, for example) is skipped.
 */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function") {
    try {
      const out: unknown = (value as (...args: unknown[]) => unknown)(placeholder, placeholder, placeholder);
      return typeof out === "string" ? [out] : [];
    } catch {
      return [];
    }
  }
  if (value && typeof value === "object") return Object.values(value).flatMap(texts);
  return [];
}

describe("UI dictionaries", () => {
  it("give English the same keys, records and functions as Traditional Chinese", () => {
    expect(shape(en)).toEqual(shape(zhTW));
  });

  it("translate every server message code in both languages", () => {
    expect(Object.keys(en.msg).sort()).toEqual(Object.keys(zhTW.msg).sort());
  });

  it("keep Chinese text out of the English dictionary", () => {
    expect(texts(en).filter((t) => CJK.test(t))).toEqual([]);
  });
});
