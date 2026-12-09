import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { ServiceInstance } from "../../api/types";
import { InstancesPanel } from "./overview";
import { resourceFixture } from "./test-fixtures";

const instance = (over: Partial<ServiceInstance>): ServiceInstance => ({
  name: "alpha",
  port: 4100,
  state: "active",
  enabled: true,
  stopped: false,
  subState: "running",
  pid: 42,
  observedAt: "2026-11-11T08:00:00Z",
  health: "healthy",
  checks: ["alpha-relay"],
  actions: [
    { name: "start", available: true, reason: "" },
    { name: "stop", available: true, reason: "" },
    { name: "restart", available: true, reason: "" },
  ],
  ...over,
});

describe("InstancesPanel", () => {
  it("shows each instance as one row with its port and the actions it allows in a menu", async () => {
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <InstancesPanel
            detail={resourceFixture({ name: "bots" })}
            instances={[
              instance({ actions: [{ name: "start", available: true, reason: "" }, { name: "stop", available: false, reason: "lastInstance" }, { name: "restart", available: true, reason: "" }] }),
              instance({ name: "log-archive", port: null, state: "inactive", enabled: false, stopped: true, health: "unknown", checks: [] }),
              instance({ name: "gamma", port: 4001, state: "inactive", enabled: false, health: "down", observedAt: null }),
            ]}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const rows = screen.getAllByRole("listitem");
    const alpha = within(rows[0]!);
    expect(alpha.getByText("alpha")).toBeTruthy();
    expect(alpha.getByText(":4100")).toBeTruthy();
    // The menu holds start, stop and restart; an action that cannot run says why.
    await userEvent.click(alpha.getByRole("button", { name: "實例 alpha 的動作" }));
    const stop = within(screen.getByRole("menu")).getByRole("menuitem", { name: /^停止/ }) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    expect(stop.textContent).toContain("最後一個執行中的實例");
    expect((within(screen.getByRole("menu")).getByRole("menuitem", { name: "重啟" }) as HTMLButtonElement).disabled).toBe(false);
    const archive = within(rows[1]!);
    expect(archive.getByText("已停用（由操作者停止）")).toBeTruthy();
    expect(archive.getByText("未執行")).toBeTruthy();
    // An instance without a unit yet was not stopped by an operator.
    expect(within(rows[2]!).queryByText("已停用（由操作者停止）")).toBeNull();
  });

  it("opens the action dialog of the instance chosen in its menu", async () => {
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <InstancesPanel detail={resourceFixture({ name: "bots" })} instances={[instance({})]} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "實例 alpha 的動作" }));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "重啟" }));
    expect(within(screen.getByRole("dialog")).getByText(/alpha/)).toBeTruthy();
  });
});
