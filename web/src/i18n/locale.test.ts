import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storedLocale, storeLocale } from "./locale";

describe("UI language", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("defaults to English", () => {
    expect(storedLocale()).toBe("en");
    window.localStorage.setItem("lcm.lang", "fr");
    expect(storedLocale()).toBe("en");
  });

  it("remembers Traditional Chinese for this browser", () => {
    expect(storeLocale("zh-TW")).toBe(true);
    expect(storedLocale()).toBe("zh-TW");
  });

  it("falls back when the browser refuses storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(storedLocale()).toBe("en");
    expect(storeLocale("zh-TW")).toBe(false);
  });
});
