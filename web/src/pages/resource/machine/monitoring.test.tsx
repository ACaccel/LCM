import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { freshMachine, jsonResponse } from "../test-fixtures";
import { MachineOverview } from "./monitoring";

function wrap(children: ReactNode) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

/** Answers history requests with the given newest-first points and records them. */
function stubHistory(items: unknown[] = []) {
  const reads: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    expect(url.pathname).toBe("/api/v1/resources/workstation/history");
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
    render(wrap(<MachineOverview resource={machine} selector="workstation" />));
    expect(screen.getByText(/過期或無法連線不代表已關機/)).toBeTruthy();
    expect(screen.queryByText("健康", { exact: true })).toBeNull();
    const psi = screen.getAllByRole("listitem").find((row) => row.textContent?.includes("PSI"))!;
    expect(within(psi).getByText("(選填)")).toBeTruthy();
    expect(screen.getAllByText("journal permission denied").length).toBeGreaterThan(0);
    // The note on the first CPU sample is a tooltip, not a paragraph.
    expect(screen.queryByText(/CPU 首樣本/)).toBeNull();
    expect(screen.getByText("資源使用").title).toContain("CPU 首樣本");
  });

  it("shows CPU, memory and disk usage as bars marked with the configured limit", () => {
    stubHistory();
    const machine = freshMachine();
    machine.document.spec.config = { ...machine.document.spec.config, thresholds: { diskPercent: 80 } };
    render(wrap(<MachineOverview resource={machine} selector="workstation" />));
    const disk = screen.getByRole("meter", { name: /^磁碟/ });
    expect(disk.getAttribute("aria-valuetext")).toContain("閾值 80%");
    // Memory keeps the default limit of 90%.
    expect(screen.getByRole("meter", { name: "記憶體使用率" }).getAttribute("aria-valuetext")).toContain("閾值 90%");
    // The rest of the snapshot, such as inodes, is behind a disclosure.
    const more = screen.getByText("更多觀測細節").closest("details")!;
    expect(more.open).toBe(false);
    expect(within(more).getByRole("meter", { name: /^inode/ })).toBeTruthy();
  });

  it("keeps the trend and the further details in one observation card", () => {
    stubHistory();
    render(wrap(<MachineOverview resource={freshMachine()} selector="workstation" />));
    const card = screen.getByRole("heading", { name: "觀測結果" }).closest("section")!;
    expect(within(card).getByRole("button", { name: "24 小時" })).toBeTruthy();
    expect(within(card).getByText("更多觀測細節").closest("details")).toBeTruthy();
    // Usage and condition share one card instead of two.
    expect(screen.queryByRole("heading", { name: "運作狀況" })).toBeNull();
  });

  it("lists only the sources that are not available, with their reason, and folds the rest into a count", () => {
    stubHistory();
    render(wrap(<MachineOverview resource={freshMachine()} selector="workstation" />));
    // The fixture answers cpu, memory, filesystems and units out of nine sources.
    expect(screen.getByText("4/9 個觀測來源可用")).toBeTruthy();
    expect(screen.queryAllByRole("row")).toHaveLength(0);
    const card = screen.getByRole("heading", { name: "觀測來源" }).closest("section")!;
    const problems = within(card).getAllByRole("listitem").map((li) => li.querySelector("b")?.textContent);
    expect(problems).toHaveLength(5);
    expect(problems).toContain("PSI");
    expect(problems).not.toContain("CPU");
    // A source with no reason shows no placeholder such as "none".
    expect(within(card).queryByText("無")).toBeNull();
    const available = within(card).getByText("4 個可用來源").closest("details")!;
    expect(available.open).toBe(false);
    expect(within(available).getByText("CPU")).toBeTruthy();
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
    render(wrap(<MachineOverview resource={freshMachine()} selector="workstation" />));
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
