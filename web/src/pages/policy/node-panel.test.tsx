import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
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

describe("notify destination", () => {
  const notify = types.find((t) => t.type === "notify") as NodeType;
  const base = (props: string) => `apiVersion: lcm/v2\nkind: Policy\nmetadata: { name: p }\nspec:\n  nodes:\n    - id: n1\n      type: notify\n      props:\n${props}\n`;

  function choose(props: Record<string, unknown>, yaml: string, value: string) {
    let result = "";
    render(<NodePanel node={{ id: "n1", type: "notify", index: 0, props }} schema={notify} issues={[]} allIds={["n1"]} apply={(edit) => (result = edit(yaml))} onRename={noop} onDelete={noop} />);
    fireEvent.change(screen.getByLabelText(s.editor.notifyDestination.label), { target: { value } });
    return (parse(result) as { spec: { nodes: { props: Record<string, unknown> }[] } }).spec.nodes[0]?.props;
  }

  it("offers the channels, a webhook and none, and shows the one the props write", () => {
    panel(notify, "notify");
    const select = screen.getByLabelText(s.editor.notifyDestination.label) as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["system", "webhook", "none"]);
    expect(select.value).toBe("none");
  });

  it("sets target system and drops the address", () => {
    const props = choose({ target: "discord", urlSecret: "ops", message: "hi" }, base("        target: discord\n        urlSecret: ops\n        message: hi"), "system");
    expect(props).toEqual({ target: "system", message: "hi" });
  });

  it("chooses none as an optional step without an address", () => {
    const props = choose({ target: "system", message: "hi" }, base("        target: system\n        message: hi"), "none");
    expect(props).toEqual({ target: "discord", optional: true, message: "hi" });
  });

  it("chooses a webhook target to be completed with a secret", () => {
    const props = choose({ target: "system", message: "hi" }, base("        target: system\n        message: hi"), "webhook");
    expect(props).toEqual({ target: "discord", message: "hi" });
  });

  it("leaves a destination that an expression decides to the form", () => {
    render(<NodePanel node={{ id: "n1", type: "notify", index: 0, props: { target: "{{ params.t }}", message: "hi" } }} schema={notify} issues={[]} allIds={["n1"]} apply={noop} onRename={noop} onDelete={noop} />);
    expect(screen.queryByLabelText(s.editor.notifyDestination.label)).toBeNull();
  });
});
