import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s } from "../../strings";
import { jsonResponse } from "../resource/test-fixtures";
import { ResourceConnectionCard, UnusedConnections } from "./connections";

afterEach(() => vi.unstubAllGlobals());

const connections = {
  items: [
    { name: "home-router", type: "xiaomi", allowActions: ["reboot"], allowResources: ["gateway"], resources: ["gateway"] },
    { name: "spare", type: "xiaomi", allowActions: [], allowResources: ["backup-router"], resources: [] },
  ],
  nextCursor: null,
};

function show(node: React.ReactNode) {
  vi.stubGlobal("fetch", async () => jsonResponse(connections));
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("connections", () => {
  it("lists only the host connections no resource uses, read only, under the settings page", async () => {
    show(<UnusedConnections />);
    expect(await screen.findByText("spare")).toBeTruthy();
    expect(screen.queryByText("home-router")).toBeNull();
    expect(screen.getByText(s.settings.connections.unusedTitle)).toBeTruthy();
    expect(screen.getByText("不允許寫入")).toBeTruthy();
    expect(screen.getByText("backup-router")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows nothing when every connection is used", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ items: [connections.items[0]], nextCursor: null }));
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <UnusedConnections />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });

  it("shows the connection of a router with its type, allowed actions and resources and where it is changed", async () => {
    show(<ResourceConnectionCard name="home-router" />);
    expect(await screen.findByText("home-router")).toBeTruthy();
    expect(screen.getByText(s.settings.connections.types["xiaomi"]!)).toBeTruthy();
    expect(screen.getByText(s.actionName["reboot"]!)).toBeTruthy();
    expect(screen.getByText("gateway")).toBeTruthy();
    expect(screen.getByText(s.settings.connections.hostOnlyNote)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says so when the connections file has no connection of that name", async () => {
    show(<ResourceConnectionCard name="gone" />);
    expect(await screen.findByText(s.settings.connections.notFound)).toBeTruthy();
  });
});
