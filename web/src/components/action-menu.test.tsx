import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActionMenu } from "./action-menu";
import { ChipFilter } from "./chip-filter";

describe("ActionMenu", () => {
  it("lists destructive items last and explains disabled ones", () => {
    const stop = vi.fn();
    render(
      <ActionMenu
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
    fireEvent.click(items[0]!);
    expect(stop).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on Escape", () => {
    render(<ActionMenu items={[{ key: "a", label: "A", onSelect: vi.fn() }]} />);
    fireEvent.click(screen.getByRole("button", { name: /更多/ }));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("ChipFilter", () => {
  it("marks the selected chip and reports changes", () => {
    const onChange = vi.fn();
    render(
      <ChipFilter
        label="type"
        chips={[
          { value: "all", label: "全部", count: 9 },
          { value: "service", label: "服務", count: 8 },
        ]}
        value="all"
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("button", { name: /全部/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /服務/ }));
    expect(onChange).toHaveBeenCalledWith("service");
  });
});
