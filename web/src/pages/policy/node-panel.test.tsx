import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { NodeType } from "../../api/types";
import fixture from "../../lib/node-types.fixture.json";
import { s } from "../../strings";
import { NodePanel } from "./node-panel";

const types = (fixture as { items: NodeType[] }).items;
const noop = () => undefined;

function panel(schema: NodeType | undefined, type: string) {
  render(<NodePanel node={{ id: "n1", type, index: 0, props: {} }} schema={schema} issues={[]} allIds={["n1"]} apply={noop} onRename={noop} onDelete={noop} />);
}

describe("node panel", () => {
  it("shows the node description and prop help in the console language", () => {
    const notify = types.find((t) => t.type === "notify") as NodeType;
    panel(notify, "notify");
    expect(screen.getByText(s.nodeDocs["notify"]?.description ?? "")).toBeTruthy();
    expect(screen.getByText(s.nodeDocs["notify"]?.props["urlSecret"] ?? "")).toBeTruthy();
    expect(screen.queryByText(notify.description ?? "")).toBeNull();
    // The type identifier is not translated.
    expect(screen.getByText("notify", { selector: "code" })).toBeTruthy();
  });

  it("falls back to the server text for a node the dictionary does not know", () => {
    const future: NodeType = { type: "future.node", category: "flow", description: "Does something new", effect: "none", ports: ["out"], props: [{ name: "mode", type: "string", description: "How to do it" }] };
    panel(future, "future.node");
    expect(screen.getByText("Does something new")).toBeTruthy();
    expect(screen.getByText("How to do it")).toBeTruthy();
  });
});
