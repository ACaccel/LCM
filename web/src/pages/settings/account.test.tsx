import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { storedLocale } from "../../i18n/locale";
import { LanguageSetting } from "./account";

describe("display language", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("stores the choice for this browser and reloads", async () => {
    const reload = vi.fn();
    render(<LanguageSetting reload={reload} />);
    await userEvent.click(screen.getByRole("button", { name: "變更" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "介面語言" }), "en");
    await userEvent.click(screen.getByRole("button", { name: "儲存" }));
    expect(storedLocale()).toBe("en");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("says so instead of reloading when the browser refuses storage", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const reload = vi.fn();
    render(<LanguageSetting reload={reload} />);
    await userEvent.click(screen.getByRole("button", { name: "變更" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "介面語言" }), "en");
    await userEvent.click(screen.getByRole("button", { name: "儲存" }));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText("這個瀏覽器不允許儲存設定，無法切換語言。")).toBeTruthy();
  });
});
