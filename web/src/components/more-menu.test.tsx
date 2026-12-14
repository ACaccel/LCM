import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MoreMenu } from "./more-menu";

describe("MoreMenu", () => {
  it("lists destructive items last and shows the reason of a disabled one under its label", () => {
    const stop = vi.fn();
    render(
      <MoreMenu
        items={[
          { key: "retire", label: "退役…", onSelect: vi.fn(), danger: true },
          { key: "stop", label: "停止", onSelect: stop },
          { key: "start", label: "啟動", onSelect: vi.fn(), disabledReason: "已在執行" },
        ]}
      />,
    );
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /更多/ }));
    const items = screen.getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["停止", "啟動已在執行", "退役…"]);
    expect((items[1] as HTMLButtonElement).disabled).toBe(true);
    expect(within(items[1]!).getByText("已在執行")).toBeTruthy();
    expect(items[2]!.className).toContain("danger");
    fireEvent.click(items[0]!);
    expect(stop).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does not run a disabled item", () => {
    const start = vi.fn();
    render(<MoreMenu items={[{ key: "start", label: "啟動", onSelect: start, disabledReason: "已在執行" }]} />);
    fireEvent.click(screen.getByRole("button", { name: /更多/ }));
    fireEvent.click(screen.getByRole("menuitem"));
    expect(start).not.toHaveBeenCalled();
  });

  it("groups items under headings in the order they are named, destructive ones last within a group", () => {
    render(
      <MoreMenu
        items={[
          { key: "reboot", label: "重新開機…", onSelect: vi.fn(), danger: true, group: "電源" },
          { key: "observe", label: "立即觀測", onSelect: vi.fn(), group: "操作" },
          { key: "poweroff", label: "正常關機…", onSelect: vi.fn(), group: "電源" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /更多/ }));
    expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["電源", "操作"]);
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["正常關機…", "重新開機…", "立即觀測"]);
  });

  it("closes on Escape", () => {
    render(<MoreMenu items={[{ key: "a", label: "A", onSelect: vi.fn() }]} />);
    fireEvent.click(screen.getByRole("button", { name: /更多/ }));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
