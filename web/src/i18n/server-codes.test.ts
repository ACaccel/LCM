import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "./en";
import { zhTW } from "./zh-TW";

// The server's Go sources, outside tests. Vitest runs from web/.
const root = resolve(process.cwd(), "../internal");
const goFiles = (readdirSync(root, { recursive: true }) as string[])
  .filter((f) => f.endsWith(".go") && !f.endsWith("_test.go"))
  .map((f) => ({ file: f, text: readFileSync(join(root, f), "utf8") }));

const CODE = String.raw`"([a-z]+\.(?:[A-Za-z0-9]+\.)*[A-Za-z0-9]+)"`;
// The forms that give a message its code: message.New and Message literals,
// the local constructors (m, target) and code variables of the catalog, and
// the reason-to-code table of resources.
const forms = [
  new RegExp(String.raw`message\.New\(\s*${CODE}`, "g"),
  new RegExp(String.raw`\bCode:\s*${CODE}`, "g"),
  new RegExp(String.raw`\b(?:m|target)\(\s*${CODE}`, "g"),
  new RegExp(String.raw`\bcode\s*:?=\s*${CODE}`, "g"),
  new RegExp(String.raw`^\s*Reason\w+:\s*${CODE}`, "gm"),
];

function serverCodes(): Set<string> {
  const codes = new Set<string>();
  for (const { text } of goFiles) {
    for (const form of forms) {
      for (const [, code] of text.matchAll(form)) if (code) codes.add(code);
    }
  }
  // Collector incidents name their kind in the code
  // ("security.collector." + kind), one per collectorKinds entry.
  const tier = goFiles.find((f) => f.file === join("security", "tier.go"));
  const kinds = tier?.text.match(/collectorKinds = map\[string\]string\{([\s\S]*?)\n\}/)?.[1] ?? "";
  for (const [, kind] of kinds.matchAll(/^\s*"(\w+)":/gm)) if (kind) codes.add(`security.collector.${kind}`);
  return codes;
}

describe("server message codes", () => {
  const codes = serverCodes();

  it("are found in the server sources", () => {
    expect(codes.size).toBeGreaterThan(100);
    expect(codes).toContain("timeline.phase");
    expect(codes).toContain("health.stale");
    expect(codes).toContain("security.collector.backlog");
  });

  it("are translated in both languages", () => {
    const missing = (dict: Record<string, unknown>) => [...codes].filter((c) => !(c in dict)).sort();
    expect(missing(en.msg)).toEqual([]);
    expect(missing(zhTW.msg)).toEqual([]);
  });
});
