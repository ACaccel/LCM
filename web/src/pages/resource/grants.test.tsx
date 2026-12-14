import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceGrants } from "../../api/types";
import { ToastProvider } from "../../components/toast";
import { GrantsCard, GrantsView } from "./grants";
import { jsonResponse, resourceFixture } from "./test-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const grants: ResourceGrants = {
  host: { readable: true },
  items: [
    { key: "monitor", state: "notRequired", via: "none" },
    { key: "run", state: "granted", via: "hostAllow", revoke: { kind: "command", command: "sudo bin/lcm host allow blog --port 8080" } },
    { key: "route", state: "waiting", via: "hostAllow", command: "allow", detail: { code: "onboard.component.disabled", params: { component: "ingress" }, message: "ingress is not enabled" } },
  ],
  commands: [{ id: "allow", line: "sudo bin/lcm host allow blog --port 8080 --route /blog/", items: ["route"], changes: ["route"], existing: true }],
};

function renderWithClient(ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
}

describe("GrantsView", () => {
  it("states each item in words and shows the command that opens the waiting ones", () => {
    renderWithClient(<GrantsView grants={grants} />);
    expect(screen.getByText("已授權")).toBeTruthy();
    expect(screen.getByText("等待授權")).toBeTruthy();
    expect(screen.getByText("主機設定尚未啟用 ingress")).toBeTruthy();
    expect(screen.getByText("sudo bin/lcm host allow blog --port 8080 --route /blog/")).toBeTruthy();
    expect(screen.getByText(/這會取代主機設定中這筆既有的項目/)).toBeTruthy();
    expect(screen.getByText("會新增：route", { exact: false })).toBeTruthy();
  });

  it("tells how to take a grant back", async () => {
    renderWithClient(<GrantsView grants={grants} />);
    await userEvent.click(screen.getByText("收回授權"));
    expect(screen.getByText("sudo bin/lcm host allow blog --port 8080")).toBeTruthy();
  });

  it("says why the host cannot be read", () => {
    renderWithClient(
      <GrantsView grants={{ host: { readable: false, reason: { code: "onboard.host.unreadable", params: { reason: "permission denied" }, message: "x" } }, items: [{ key: "run", state: "unknown", via: "hostAllow" }], commands: [] }} />,
    );
    expect(screen.getByText("無法讀取主機設定：permission denied")).toBeTruthy();
    expect(screen.getByText("無法確認")).toBeTruthy();
  });

  it("leads a router through the connections file without a password field", () => {
    renderWithClient(
      <GrantsView
        grants={{
          host: { readable: true },
          items: [],
          commands: [],
          connection: { name: "gw", state: "missing", snippet: "connections:\n  gw: {}", secretCommand: "sudo install -m 600 /dev/stdin /etc/lcm/secrets/gw", restartCommand: "sudo systemctl restart lcm" },
        }}
      />,
    );
    const section = screen.getByRole("heading", { name: "路由器連線" }).closest("section") as HTMLElement;
    expect(within(section).getByText("連線檔缺少這個連線")).toBeTruthy();
    expect(within(section).getByText(/sudo systemctl restart lcm/)).toBeTruthy();
    expect(section.querySelector("input")).toBeNull();
  });
});

describe("GrantsCard", () => {
  it("reads the grants of a managed resource", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse(grants));
    renderWithClient(<GrantsCard detail={resourceFixture()} selector="web" />);
    expect((await screen.findAllByText("等待授權")).length).toBeGreaterThan(0);
    expect(screen.getByText("sudo bin/lcm host allow blog --port 8080 --route /blog/")).toBeTruthy();
  });

  it("stays out of the way of a retired resource", () => {
    vi.stubGlobal("fetch", async () => jsonResponse(grants));
    const { container } = renderWithClient(<GrantsCard detail={{ ...resourceFixture(), phase: "retired" }} selector="web" />);
    expect(container.textContent).toBe("");
  });
});
