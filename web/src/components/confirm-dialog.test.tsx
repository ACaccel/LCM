import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s } from "../strings";
import { ConfirmDialog } from "./confirm-dialog";
import { StatusBadge } from "./status-badge";

afterEach(cleanup);

function backdrop(): Element {
  const node = screen.getByRole("dialog").parentElement;
  if (!node) throw new Error("no backdrop");
  return node;
}

const confirmButton = (name: string | RegExp = s.common.confirm) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("ConfirmDialog without a tier", () => {
  it("confirms and cancels through its two buttons, with Cancel focused first", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(<ConfirmDialog title="Remove" body="Remove the thing?" confirmLabel="Remove it" onConfirm={onConfirm} onClose={onClose} />);
    expect(screen.getByText("Remove the thing?")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: s.common.cancel }));
    await user.click(screen.getByRole("button", { name: "Remove it" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: s.common.cancel }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("disables confirming while busy or not yet allowed, and keeps the backdrop inert while busy", () => {
    const onClose = vi.fn();
    const view = render(<ConfirmDialog title="T" body="b" busy onConfirm={() => undefined} onClose={onClose} />);
    expect(confirmButton().disabled).toBe(true);
    fireEvent.mouseDown(backdrop());
    expect(onClose).not.toHaveBeenCalled();
    view.rerender(<ConfirmDialog title="T" body="b" disabled onConfirm={() => undefined} onClose={onClose} />);
    expect(confirmButton().disabled).toBe(true);
    view.rerender(<ConfirmDialog title="T" body="b" onConfirm={() => undefined} onClose={onClose} />);
    expect(confirmButton().disabled).toBe(false);
  });

  it("shows the failure of the confirmed step and styles dangerous confirmations", () => {
    render(<ConfirmDialog title="T" body="b" danger error={new Error("Server said no")} onConfirm={() => undefined} onClose={() => undefined} />);
    expect(screen.getByRole("alert").textContent).toContain("Server said no");
    expect(confirmButton().className).toContain("danger");
  });

  it("shows no tier label and no confirmation fields", () => {
    render(<ConfirmDialog title="T" body="b" onConfirm={() => undefined} onClose={() => undefined} />);
    expect(screen.queryByLabelText(s.ui.confirm.reason)).toBeNull();
    expect(screen.queryByText(s.ui.confirm.tiers.preview)).toBeNull();
  });
});

describe("ConfirmDialog structure", () => {
  it("shows the tier label, the steps and the impact, and counts the impact on the button", () => {
    render(
      <ConfirmDialog
        title="部署 notes-api"
        tier="preview"
        steps={["取得原始碼", "建置並安裝"]}
        impact={{ count: 1, content: "demo-site 依賴 notes-api", tone: "warn" }}
        confirmLabel="確認部署"
        onConfirm={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText(s.ui.confirm.tiers.preview)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "部署 notes-api" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: s.ui.confirm.steps })).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1取得原始碼", "2建置並安裝"]);
    expect(screen.getByText("demo-site 依賴 notes-api")).toBeTruthy();
    expect(confirmButton("確認部署（影響 1 個資源）").disabled).toBe(false);
    expect(confirmButton(/確認部署/).className).toContain("primary");
  });

  it("omits the impact section and the count when nothing is affected", () => {
    render(<ConfirmDialog title="T" tier="preview" impact={{ count: 0 }} confirmLabel="確認部署" onConfirm={() => undefined} onClose={() => undefined} />);
    expect(screen.queryByRole("heading", { name: s.ui.confirm.impact })).toBeNull();
    expect(confirmButton("確認部署")).toBeTruthy();
  });

  it("renders the diff slot of the diff tier", () => {
    render(<ConfirmDialog title="T" tier="diff" diff={<p>the diff</p>} onConfirm={() => undefined} onClose={() => undefined} />);
    expect(screen.getByText(s.ui.confirm.tiers.diff)).toBeTruthy();
    expect(screen.getByText("the diff")).toBeTruthy();
    expect(screen.queryByLabelText(s.ui.confirm.reason)).toBeNull();
  });
});

describe("ConfirmDialog tiers", () => {
  it("preview needs nothing but the button", async () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog title="T" tier="preview" onConfirm={onConfirm} onClose={() => undefined} />);
    expect(screen.queryByLabelText(s.ui.confirm.reason)).toBeNull();
    await userEvent.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledWith({ reason: "" });
  });

  it("reason keeps the button disabled until a reason is written and passes it on trimmed", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<ConfirmDialog title="T" tier="reason" reasonMax={20} onConfirm={onConfirm} onClose={() => undefined} />);
    const field = screen.getByLabelText(s.ui.confirm.reason) as HTMLTextAreaElement;
    expect(field.maxLength).toBe(20);
    expect(screen.getByText(s.ui.confirm.reasonHint(20))).toBeTruthy();
    expect(confirmButton().disabled).toBe(true);
    await user.type(field, "   ");
    expect(confirmButton().disabled).toBe(true);
    await user.type(field, " replace disk ");
    expect(confirmButton().disabled).toBe(false);
    expect(confirmButton().className).toContain("primary");
    await user.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledWith({ reason: "replace disk" });
  });

  it("typed also needs the target's name, and its button is red", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<ConfirmDialog title="重新開機 workstation" tier="typed" typedName="workstation" confirmLabel="確認重新開機" onConfirm={onConfirm} onClose={() => undefined} />);
    expect(screen.getByText(s.ui.confirm.tiers.typed)).toBeTruthy();
    expect(confirmButton("確認重新開機").className).toContain("danger");
    await user.type(screen.getByLabelText(s.ui.confirm.reason), "kernel update");
    expect(confirmButton("確認重新開機").disabled).toBe(true);
    await user.type(screen.getByLabelText(s.ui.confirm.typeLabel("workstation")), "workstatio");
    expect(confirmButton("確認重新開機").disabled).toBe(true);
    await user.type(screen.getByLabelText(s.ui.confirm.typeLabel("workstation")), "n");
    expect(confirmButton("確認重新開機").disabled).toBe(false);
    await user.click(confirmButton("確認重新開機"));
    expect(onConfirm).toHaveBeenCalledWith({ reason: "kernel update" });
  });

  it("stays disabled while the caller says an input is invalid, or busy", async () => {
    const view = render(<ConfirmDialog title="T" tier="preview" disabled onConfirm={() => undefined} onClose={() => undefined} />);
    expect(confirmButton().disabled).toBe(true);
    view.rerender(<ConfirmDialog title="T" tier="preview" busy onConfirm={() => undefined} onClose={() => undefined} />);
    expect(confirmButton().disabled).toBe(true);
  });
});

describe("ConfirmDialog closing", () => {
  it("ignores Escape and the backdrop while input is typed, and closes on them when clean", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ConfirmDialog title="T" tier="reason" onConfirm={() => undefined} onClose={onClose} />);
    await user.type(screen.getByLabelText(s.ui.confirm.reason), "x");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.mouseDown(backdrop());
    expect(onClose).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText(s.ui.confirm.reason));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores Escape and the backdrop while the request runs", () => {
    const onClose = vi.fn();
    render(<ConfirmDialog title="T" tier="preview" busy onConfirm={() => undefined} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.mouseDown(backdrop());
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("ConfirmDialog progress view", () => {
  const progress = {
    status: <StatusBadge state="info" pill />,
    note: "已開始 25 秒",
    steps: [
      { label: "取得原始碼", state: "done" as const, detail: "3 秒" },
      { label: "建置並安裝", state: "running" as const },
      { label: "重新啟動", state: "pending" as const },
    ],
    output: <pre>compiling notes-api</pre>,
  };

  it("replaces the form with the steps, the live output and a background button", async () => {
    const onClose = vi.fn();
    render(<ConfirmDialog title="部署 notes-api" tier="reason" progress={progress} onConfirm={() => undefined} onClose={onClose} />);
    expect(screen.queryByLabelText(s.ui.confirm.reason)).toBeNull();
    expect(screen.queryByRole("button", { name: s.common.confirm })).toBeNull();
    expect(screen.getByText(s.ui.status.info)).toBeTruthy();
    expect(screen.getByText("已開始 25 秒")).toBeTruthy();
    expect(screen.getByRole("img", { name: s.ui.confirm.stepStates.done })).toBeTruthy();
    expect(screen.getByRole("img", { name: s.ui.confirm.stepStates.running })).toBeTruthy();
    expect(screen.getByRole("img", { name: s.ui.confirm.stepStates.pending })).toBeTruthy();
    expect(screen.getByText("compiling notes-api")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.ui.confirm.background }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("offers Done once the operation ended", () => {
    render(<ConfirmDialog title="T" progress={{ ...progress, finished: true }} onConfirm={() => undefined} onClose={() => undefined} />);
    expect(screen.queryByRole("button", { name: s.ui.confirm.background })).toBeNull();
    expect(screen.getByRole("button", { name: s.ui.confirm.done })).toBeTruthy();
  });
});
