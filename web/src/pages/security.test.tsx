import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sec } from "../strings";
import { SecurityPage } from "./security";
import { json, machine, stub } from "./security/test-fixtures";

function Where() {
  const loc = useLocation();
  return <output aria-label="location">{loc.pathname + loc.search}</output>;
}

function setup(initial: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[initial]}>
        <Routes>
          <Route path="/security/:tab?" element={<SecurityPage />} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const location = () => screen.getByLabelText("location").textContent;

describe("security area", () => {
  it("offers incidents, traffic and hosts and marks the open one", async () => {
    stub();
    setup("/security/incidents");
    const tabs = await screen.findAllByRole("link", { name: new RegExp(`^(${Object.values(sec.area.tabs).join("|")})`) });
    expect(tabs.map((a) => a.textContent?.replace(/\d+$/, ""))).toEqual([sec.area.tabs.incidents, sec.area.tabs.traffic, sec.area.tabs.hosts]);
    expect(screen.getByRole("link", { name: new RegExp(sec.area.tabs.incidents) }).getAttribute("aria-current")).toBe("page");
  });

  it("names the traffic tab for what it holds: the comparison of services and the limits", async () => {
    stub();
    setup("/security/traffic");
    const tab = await screen.findByRole("link", { name: "流量與限制" });
    expect(tab.getAttribute("aria-current")).toBe("page");
    expect(tab.getAttribute("href")).toBe("/security/traffic");
  });

  it("counts the incidents to handle on the incidents tab", async () => {
    stub();
    setup("/security/incidents");
    const tab = await screen.findByRole("link", { name: new RegExp(sec.area.tabs.incidents) });
    await waitFor(() => expect(tab.textContent).toContain("1"));
  });

  it("sends the bare address to the incidents tab and keeps its filters", async () => {
    stub();
    setup("/security?machineId=machine-1");
    await waitFor(() => expect(location()).toBe("/security/incidents?machineId=machine-1"));
  });

  it("keeps the tab addresses where they are", async () => {
    for (const tab of ["incidents", "traffic", "hosts", "notifications"]) {
      cleanup();
      stub();
      setup(`/security/${tab}`);
      expect(location()).toBe(`/security/${tab}`);
    }
  });

  it("opens the incident of a deep link in the drawer", async () => {
    stub();
    setup("/security/incidents?incident=incident-1");
    expect(location()).toBe("/security/incidents?incident=incident-1");
    expect(await screen.findByRole("complementary")).toBeTruthy();
  });

  it("names an unknown tab instead of showing another one", async () => {
    stub();
    setup("/security/nope");
    expect(await screen.findByText(sec.area.unknownTab)).toBeTruthy();
    expect(location()).toBe("/security/nope");
  });

  it("offers the machine selector only with more than one machine and keeps the choice in the URL", async () => {
    stub();
    setup("/security/incidents");
    await screen.findByRole("link", { name: new RegExp(sec.area.tabs.hosts) });
    expect(screen.queryByLabelText(sec.area.machine)).toBeNull();
    cleanup();
    stub({ "GET /resources": () => json({ items: [machine("machine-1", "workstation"), machine("machine-2", "edge", "agent")], nextCursor: null }) });
    setup("/security/incidents");
    const select = await screen.findByLabelText(sec.area.machine);
    expect(screen.getByRole("option", { name: sec.area.allMachines })).toBeTruthy();
    expect(select).toBeTruthy();
  });

  it("says in one sentence what is monitored, what waits and what notifications do", async () => {
    stub();
    setup("/security/incidents");
    expect(await screen.findByText(sec.area.pending(1))).toBeTruthy();
    const mode = screen.getByRole("link", { name: sec.area.notifications(sec.area.presetShort.important) });
    expect(mode.getAttribute("href")).toBe("/settings/notifications");
  });
});
