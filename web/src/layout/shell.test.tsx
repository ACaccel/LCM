import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/toast";
import { jsonResponse } from "../pages/resource/test-fixtures";
import { s } from "../strings";
import { Shell } from "./shell";

// The live event stream is not under test: a source that never opens keeps it quiet.
class IdleSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  vi.stubGlobal("EventSource", IdleSource);
  vi.stubGlobal("fetch", async () => jsonResponse({ items: [], nextCursor: null }));
});
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const router = createMemoryRouter([{ path: "*", element: <Shell actor={{ kind: "user", id: "1", name: "admin" }}>page</Shell> }]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("shell command palette", () => {
  it("opens with Ctrl K and Cmd K from anywhere and closes with Escape", async () => {
    setup();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: s.palette.title })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "K", metaKey: true });
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("opens from the search hint in the navigation footer", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: new RegExp(s.palette.hintLabel) }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});
