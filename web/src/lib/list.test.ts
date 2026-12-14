import { describe, expect, it } from "vitest";
import { nameMatches } from "./list";

describe("list helpers", () => {
  it("matches names ignoring case and surrounding spaces", () => {
    expect(nameMatches("Web-API", " web ")).toBe(true);
    expect(nameMatches("db", "web")).toBe(false);
    expect(nameMatches("db", "")).toBe(true);
  });
});
