import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MachineMaintenance, ResourceDetail } from "../../api/types";
import { ToastProvider } from "../../components/toast";
import { ResourceBanners } from "./banners";
import type { BannerHandlers } from "./banners";
import { pageState } from "./header";
import { freshMachine, jsonResponse, maintenanceFixture, operationFixture, resourceFixture } from "./test-fixtures";

const handlers = (): BannerHandlers => ({ onAction: vi.fn(), onResolve: vi.fn(), onMaintenance: vi.fn(), onIdentity: vi.fn(), openTab: vi.fn() });

function mount(detail: ResourceDetail, over: { maintenance?: MachineMaintenance | null; tab?: string; grants?: unknown[]; handlers?: BannerHandlers } = {}) {
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/grants")) return jsonResponse({ host: { readable: true }, items: over.grants ?? [], commands: over.grants?.length ? [{ id: "c", items: ["monitor"], line: "sudo lcm host allow web" }] : [] });
    return jsonResponse({ items: [], nextCursor: null });
  });
  const h = over.handlers ?? handlers();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter>
          <ResourceBanners detail={detail} state={pageState(detail, !!over.maintenance)} power={null} maintenance={over.maintenance ?? null} tab={over.tab ?? "overview"} handlers={h} />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return h;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("resource banners", () => {
  it("says an archive is read only", async () => {
    mount(resourceFixture({ phase: "unmanaged", id: "old-1", actions: [] }));
    expect(await screen.findByText("這是已解除納管的封存紀錄，只能檢視。")).toBeTruthy();
  });

  it("shows a maintenance with its reason and offers ending it", async () => {
    const h = mount(freshMachine(), { maintenance: maintenanceFixture });
    expect(await screen.findByText(/Scheduled maintenance/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "結束維護…" }));
    expect(h.onMaintenance).toHaveBeenCalledWith(true);
  });

  it("offers accepting the device identity when it changed", async () => {
    const machine = freshMachine();
    machine.machine!.status!.identity = "changed";
    const h = mount(machine);
    expect(await screen.findByText("這台機器的裝置身分與登記的不同，觀測已暫停")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "接受目前身分…" }));
    expect(h.onIdentity).toHaveBeenCalled();
  });

  it("names an unconfirmed operation with the way to query or end it", async () => {
    const machine = { ...freshMachine(), operation: operationFixture };
    const h = mount(machine);
    expect(await screen.findByText("結果未確認")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "手動結束…" }));
    expect(h.onResolve).toHaveBeenCalledWith("operation-1", 3);
  });

  it("shows the grants the host has not given yet and where their command is", async () => {
    const h = mount(resourceFixture(), { grants: [{ key: "monitor", state: "waiting", via: "none" }] });
    expect(await screen.findByText("等待授權")).toBeTruthy();
    expect(screen.getByRole("button", { name: "複製指令" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "開啟設定" }));
    expect(h.openTab).toHaveBeenCalledWith("config");
  });

  it("does not offer the settings link on the settings tab", async () => {
    mount(resourceFixture(), { tab: "config", grants: [{ key: "monitor", state: "waiting", via: "none" }] });
    await screen.findByText("等待授權");
    expect(screen.queryByRole("button", { name: "開啟設定" })).toBeNull();
  });
});
