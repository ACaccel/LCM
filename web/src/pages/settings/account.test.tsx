import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../components/toast";
import { storedLocale } from "../../i18n/locale";
import { s } from "../../strings";
import { jsonResponse } from "../resource/test-fixtures";
import { AccountPanel, LanguageSetting } from "./account";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.localStorage.setItem("lcm.lang", "zh-TW");
});

describe("account panel", () => {
  it("has the signed-in account, the display language, the password change with its recovery command, and no theme row", async () => {
    vi.stubGlobal("fetch", async (req: Request) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/auth/sessions")) return jsonResponse({ items: [] });
      if (path.endsWith("/self-backups")) return jsonResponse({ enabled: false, dir: "", dataDir: "", policies: [], items: [] });
      return jsonResponse({ actor: { kind: "user", id: "1", name: "admin" } });
    });
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <AccountPanel />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("admin")).toBeTruthy();
    expect(screen.getByText(s.settings.accountPanel.signedInLabel)).toBeTruthy();
    expect(screen.getByText(s.settings.accountPanel.languageTitle)).toBeTruthy();
    expect(screen.getByRole("button", { name: s.settings.accountPanel.changePassword })).toBeTruthy();
    expect(screen.getByText(s.settings.accountPanel.recoveryTitle)).toBeTruthy();
    expect(screen.getByText(s.settings.accountPanel.passwordCommand)).toBeTruthy();
    expect(await screen.findByText(s.settings.sessions.title)).toBeTruthy();
    expect(await screen.findByText(s.settings.selfBackup.title)).toBeTruthy();
    expect(screen.queryByText(/theme|主題/i)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: s.settings.accountPanel.copyCommand }));
    expect(write).toHaveBeenCalledWith(s.settings.accountPanel.passwordCommand);
    expect(await screen.findByText(s.common.copied)).toBeTruthy();
  });
});

describe("display language", () => {
  it("stores the choice for this browser and reloads", async () => {
    const reload = vi.fn();
    render(<LanguageSetting reload={reload} />);
    await userEvent.click(screen.getByRole("button", { name: s.settings.accountPanel.change }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: s.settings.accountPanel.languageTitle }), "en");
    await userEvent.click(screen.getByRole("button", { name: s.common.save }));
    expect(storedLocale()).toBe("en");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("says so instead of reloading when the browser refuses storage", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const reload = vi.fn();
    render(<LanguageSetting reload={reload} />);
    await userEvent.click(screen.getByRole("button", { name: s.settings.accountPanel.change }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: s.settings.accountPanel.languageTitle }), "en");
    await userEvent.click(screen.getByRole("button", { name: s.common.save }));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(s.settings.accountPanel.languageStorageError)).toBeTruthy();
  });
});
