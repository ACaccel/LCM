import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { freshMachine, jsonResponse } from "../test-fixtures";
import { MachineOverview } from "./monitoring";

function wrap(children: ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

/** Answers history requests with the given newest-first points and records them. */
function stubHistory(items: unknown[] = []) {
  const reads: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/history")) return jsonResponse({ items: [], nextCursor: null, maintenance: null });
    reads.push(url);
    return jsonResponse({ items, nextCursor: null });
  });
  return reads;
}

afterEach(() => vi.unstubAllGlobals());

describe("machine overview", () => {
  it("shows cached healthy data as stale, with unknown optional coverage and journal permission limitations", () => {
    stubHistory();
    const machine = freshMachine();
    machine.machine!.status!.snapshot!.observedAt = "2000-01-01T00:00:00Z";
    render(wrap(<MachineOverview resource={machine} selector="workstation" base="/resources/workstation" />));
    expect(screen.getByText(/過期或無法連線不代表已關機/)).toBeTruthy();
    const card = screen.getByRole("heading", { name: /觀測來源/ }).closest("section")!;
    const psi = within(card).getByText("PSI cpu").closest(".rd-li")!;
    expect(within(psi as HTMLElement).getByText("(選填)")).toBeTruthy();
    expect(within(card).getAllByText("journal permission denied").length).toBeGreaterThan(0);
  });

  it("shows CPU, memory and disk usage as bars marked with the configured limit", () => {
    stubHistory();
    const machine = freshMachine();
    machine.document.spec.config = { ...machine.document.spec.config, thresholds: { diskPercent: 80 } };
    render(wrap(<MachineOverview resource={machine} selector="workstation" base="/resources/workstation" />));
    const stat = (label: RegExp) => screen.getAllByText(label).map((el) => el.closest(".ui-stat") as HTMLElement).find(Boolean)!;
    expect(stat(/^磁碟/).textContent).toContain("門檻 80%");
    expect(stat(/^CPU/).textContent).toContain("門檻 90%");
    expect(stat(/^磁碟/).querySelector(".bar b")).toBeTruthy();
    // The rest of the snapshot, such as inodes, is behind a disclosure.
    const more = screen.getByText("更多觀測細節").closest("details")!;
    expect(more.open).toBe(false);
    expect(within(more).getByRole("meter", { name: /^inode/ })).toBeTruthy();
  });

  it("keeps the trend in its own card with a range switch", () => {
    stubHistory();
    render(wrap(<MachineOverview resource={freshMachine()} selector="workstation" base="/resources/workstation" />));
    const card = screen.getByRole("heading", { name: /CPU 與記憶體/ }).closest("section")!;
    expect(within(card).getByRole("button", { name: "24 小時" })).toBeTruthy();
  });

  it("lists only the sources that are not available, with their reason, and folds the rest into a count", () => {
    stubHistory();
    render(wrap(<MachineOverview resource={freshMachine()} selector="workstation" base="/resources/workstation" />));
    // The fixture answers cpu, memory, one filesystem and one unit; identity, the pressure source and the journal did not.
    const card = screen.getByRole("heading", { name: /觀測來源/ }).closest("section")!;
    expect(within(card).getByText(/4 \/ 7 可用/)).toBeTruthy();
    const problems = Array.from(card.querySelectorAll(".rd-li .what")).map((el) => el.firstChild?.textContent);
    expect(problems).toHaveLength(3);
    expect(problems).toContain("PSI cpu");
    expect(problems).not.toContain("CPU");
    // A source with no reason shows no placeholder such as "none".
    expect(within(card).queryByText("無")).toBeNull();
    const available = within(card).getByText("4 個可用的來源").closest("details")!;
    expect(available.open).toBe(false);
    expect(within(available).getByText(/CPU/)).toBeTruthy();
  });

  it("plots the trend of the range that is picked, asking the server for that range", async () => {
    const point = (id: number, at: string, cpu: number) => ({
      id,
      resourceId: "machine-1",
      type: "machine",
      observedAt: at,
      data: { ...freshMachine().machine!.status!.snapshot!, id, observedAt: at, cpuPercent: cpu },
    });
    const reads = stubHistory([point(2, "2026-11-01T00:01:00Z", 30), point(1, "2026-11-01T00:00:00Z", 10)]);
    render(wrap(<MachineOverview resource={freshMachine()} selector="workstation" base="/resources/workstation" />));
    expect(await screen.findByRole("group", { name: /CPU 與記憶體使用率趨勢，CPU 使用率 30%/ })).toBeTruthy();
    await waitFor(() => expect(reads).toHaveLength(1));
    const day = reads[0]!.searchParams;
    expect(day.get("resolution")).toBe("minute");
    expect(day.get("step")).toBe("8m");
    expect(Date.now() - Date.parse(day.get("from")!)).toBeGreaterThan(86_400_000 - 60_000);
    expect(Date.now() - Date.parse(day.get("from")!)).toBeLessThan(86_400_000 + 60_000);

    await userEvent.click(screen.getByRole("button", { name: "7 天" }));
    await waitFor(() => expect(reads).toHaveLength(2));
    const week = reads[1]!.searchParams;
    expect(week.get("step")).toBe("56m");
    expect(Date.now() - Date.parse(week.get("from")!)).toBeGreaterThan(7 * 86_400_000 - 60_000);
    expect(screen.getByRole("button", { name: "7 天" }).getAttribute("aria-pressed")).toBe("true");
  });
});
