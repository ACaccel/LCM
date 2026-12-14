import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FilterChips, Segmented } from "./filter-chips";

describe("FilterChips", () => {
  it("marks the selected chip, shows counts and reports changes", () => {
    const onChange = vi.fn();
    render(
      <FilterChips
        label="type"
        chips={[
          { value: "all", label: "全部", count: 9 },
          { value: "service", label: "服務", count: 8 },
        ]}
        value="all"
        onChange={onChange}
      />,
    );
    const all = screen.getByRole("button", { name: /全部/ });
    expect(all.getAttribute("aria-pressed")).toBe("true");
    expect(all.textContent).toBe("全部9");
    fireEvent.click(screen.getByRole("button", { name: /服務/ }));
    expect(onChange).toHaveBeenCalledWith("service");
  });
});

describe("Segmented", () => {
  it("shows the selected option and reports a change", () => {
    const onChange = vi.fn();
    render(
      <Segmented
        label="range"
        options={[
          { value: "24h", label: "24 小時" },
          { value: "7d", label: "7 天" },
        ]}
        value="24h"
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("button", { name: "24 小時" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "7 天" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "7 天" }));
    expect(onChange).toHaveBeenCalledWith("7d");
  });
});
