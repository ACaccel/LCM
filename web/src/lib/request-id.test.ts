import { afterEach, describe, expect, it, vi } from "vitest";
import { newRequestId } from "./request-id";

describe("newRequestId", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns a 32-hex id that differs per call when randomUUID is unavailable", () => {
    const fill = crypto.getRandomValues.bind(crypto);
    vi.stubGlobal("crypto", { getRandomValues: fill });
    const a = newRequestId();
    const b = newRequestId();
    expect(a).toMatch(/^[a-f0-9]{32}$/);
    expect(a).not.toBe(b);
  });

  it("uses randomUUID when it is available", () => {
    vi.stubGlobal("crypto", { randomUUID: () => "uuid-1" });
    expect(newRequestId()).toBe("uuid-1");
  });
});
