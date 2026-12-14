import { describe, expect, it } from "vitest";
import type { NodeType } from "../api/types";
import { en } from "../i18n/en";
import { zhTW } from "../i18n/zh-TW";
import fixture from "./node-types.fixture.json";
import { describedPropPaths, localizeNodeType } from "./node-docs";

// node-types.fixture.json is the response of GET /node-types from a built
// server (`lcm serve`, any admin token). Regenerate it when a node spec changes
// and add the missing dictionary entries the test below names.
const types = (fixture as { items: NodeType[] }).items;

describe.each([
  ["zh-TW", zhTW.s.nodeDocs],
  ["en", en.s.nodeDocs],
])("node documentation in %s", (_name, docs) => {
  it("covers every node type the server returns", () => {
    expect(types.filter((t) => !docs[t.type]).map((t) => t.type)).toEqual([]);
  });

  it("covers every described prop of every node type", () => {
    const missing = types.flatMap((t) => describedPropPaths(t.props).filter((p) => !docs[t.type]?.props[p]).map((p) => `${t.type}: ${p}`));
    expect(missing).toEqual([]);
  });

  it("has no entry for a type or prop the server no longer describes", () => {
    const known = new Map(types.map((t) => [t.type, new Set(describedPropPaths(t.props))]));
    const stale = Object.entries(docs).flatMap(([type, doc]) => (known.has(type) ? Object.keys(doc.props).filter((p) => !known.get(type)?.has(p)).map((p) => `${type}: ${p}`) : [type]));
    expect(stale).toEqual([]);
  });
});

describe("localizeNodeType", () => {
  const notify = types.find((t) => t.type === "notify") as NodeType;
  const probe = types.find((t) => t.type === "wait.until") as NodeType;

  it("replaces the description and prop help, keeping the schema", () => {
    const out = localizeNodeType(notify, zhTW.s.nodeDocs);
    expect(out.description).toBe(zhTW.s.nodeDocs["notify"]?.description);
    expect(out.description).not.toBe(notify.description);
    expect(out.props.map((p) => p.name)).toEqual(notify.props.map((p) => p.name));
    expect(out.props.find((p) => p.name === "urlSecret")?.description).toBe(zhTW.s.nodeDocs["notify"]?.props["urlSecret"]);
    expect(out.props.find((p) => p.name === "target")?.enum).toEqual(notify.props.find((p) => p.name === "target")?.enum);
    const stages = out.props.find((p) => p.name === "stages");
    expect(stages?.items?.props?.find((p) => p.name === "label")?.description).toBe(zhTW.s.nodeDocs["notify"]?.props["stages[].label"]);
  });

  it("reaches nested object props", () => {
    const out = localizeNodeType(probe, zhTW.s.nodeDocs);
    expect(out.props.find((p) => p.name === "probe")?.props?.find((p) => p.name === "url")?.description).toBe(zhTW.s.nodeDocs["wait.until"]?.props["probe.url"]);
  });

  it("keeps the server text for a type or prop the dictionary lacks", () => {
    expect(localizeNodeType(notify, {})).toBe(notify);
    const partial = localizeNodeType(notify, { notify: { description: "x", props: {} } });
    expect(partial.description).toBe("x");
    expect(partial.props).toEqual(notify.props);
  });
});
