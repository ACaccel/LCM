import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { NodeType } from "../../api/types";
import { s } from "../../strings";
import { NodePicker } from "./node-picker";

const type = (name: string, description?: string): NodeType => ({ type: name, category: name.split(".")[0] ?? "", ...(description ? { description } : {}), effect: "none", ports: ["out"], props: [] });
const TYPES = [type("flow.wait", "Waits for a duration"), type("flow.poll"), type("future.node", "Does something new")];

describe("node picker", () => {
  it("stays collapsed until asked for, then lists every type with its description", async () => {
    render(<NodePicker types={TYPES} onAdd={() => undefined} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "＋ 新增節點" }));
    expect(screen.getAllByRole("option")).toHaveLength(3);
    // A documented type shows the console language; a type the dictionary lacks keeps the server text.
    expect(screen.getByText(s.nodeDocs["flow.wait"]?.description ?? "")).toBeTruthy();
    expect(screen.queryByText("Waits for a duration")).toBeNull();
    expect(screen.getByText("Does something new")).toBeTruthy();
  });

  it("filters as you type and adds the clicked type", async () => {
    const added: string[] = [];
    render(<NodePicker types={TYPES} onAdd={(t) => added.push(t)} />);
    await userEvent.click(screen.getByRole("button", { name: "＋ 新增節點" }));
    await userEvent.type(screen.getByRole("combobox"), "future");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await userEvent.click(screen.getByRole("option", { name: /future\.node/ }));
    expect(added).toEqual(["future.node"]);
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("picks with the arrow keys and Enter, and closes with Escape", async () => {
    const added: string[] = [];
    render(<NodePicker types={TYPES} onAdd={(t) => added.push(t)} />);
    await userEvent.click(screen.getByRole("button", { name: "＋ 新增節點" }));
    const box = screen.getByRole("combobox");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    // Types are ordered by category then name: flow.poll, flow.wait, future.node.
    expect(added).toEqual(["flow.wait"]);
    await userEvent.click(screen.getByRole("button", { name: "＋ 新增節點" }));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(added).toHaveLength(1);
  });

  it("says when nothing matches", async () => {
    render(<NodePicker types={TYPES} onAdd={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "＋ 新增節點" }));
    await userEvent.type(screen.getByRole("combobox"), "zzz");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("沒有符合的節點類型")).toBeTruthy();
  });
});
