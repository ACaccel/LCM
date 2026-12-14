import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/toast";
import { s } from "../strings";
import { SettingsPage } from "./settings";
import { jsonResponse } from "./resource/test-fixtures";

afterEach(() => vi.unstubAllGlobals());

function open(path: string) {
  vi.stubGlobal("fetch", async () => jsonResponse({ items: [], nextCursor: null, actor: { kind: "user", id: "1", name: "admin" } }));
  const router = createMemoryRouter([{ path: "/settings/:tab?", element: <SettingsPage /> }], { initialEntries: [path] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return router;
}

describe("settings page", () => {
  it("has the account, API and notifications tabs and /settings opens the account tab", async () => {
    const router = open("/settings");
    expect(await screen.findByRole("heading", { name: s.settings.title })).toBeTruthy();
    const tabs = within(screen.getByRole("navigation", { name: s.settings.title })).getAllByRole("link").map((t) => t.textContent);
    expect(tabs).toEqual([s.settings.tabs.account, s.settings.tabs.api, s.settings.tabs.notifications]);
    expect(router.state.location.pathname).toBe("/settings/account");
  });

  it("shows the tokens with the inbound endpoints on the API tab", async () => {
    open("/settings/api");
    expect(await screen.findByText(s.settings.tokens.title)).toBeTruthy();
    expect(await screen.findByRole("table", { name: s.settings.endpoints.title })).toBeTruthy();
  });
});
