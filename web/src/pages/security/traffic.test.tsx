import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrafficPoint, TrafficSeries } from "../../api/security";
import { sec } from "../../strings";
import { OutcomeCard, PeriodFold, SecurityTraffic, TrafficStats, coverage, percent, trafficTotals } from "./traffic";
import { json, stub, wrap } from "./test-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const START = Date.parse("2026-11-02T00:00:00Z");
const point = (minute: number, patch: Partial<TrafficPoint> = {}): TrafficPoint => ({
  windowStart: new Date(START + minute * 300_000).toISOString(),
  windowEnd: new Date(START + (minute + 1) * 300_000).toISOString(),
  requests: 100,
  status429: 0,
  status5xx: 0,
  dryRunHits: 0,
  requestBytes: 1000,
  responseBytes: 2000,
  observedWindows: 5,
  requestTimeSumMs: 5000,
  requestTimeMaxMs: 200,
  averageMs: 50,
  requestsPerSecond: 0.33,
  observedSeconds: 300,
  ...patch,
});
const series = (items: TrafficPoint[]): TrafficSeries => ({ items, from: new Date(START).toISOString(), to: new Date(START + 3_600_000).toISOString(), bucketSeconds: 300 });

describe("traffic numbers", () => {
  it("weights the average response time by requests and measures the server error share", () => {
    const total = trafficTotals([point(0, { requests: 100, requestTimeSumMs: 1000, status5xx: 1 }), point(1, { requests: 300, requestTimeSumMs: 9000, status5xx: 3 })]);
    expect(total.requests).toBe(400);
    expect(total.averageMs).toBe(25);
    expect(total.errorShare).toBe(0.01);
  });
  it("reads no requests as unknown instead of a clean zero", () => {
    const total = trafficTotals([point(0, { requests: 0, requestTimeSumMs: 0 })]);
    expect(total.averageMs).toBeNull();
    expect(total.errorShare).toBeNull();
    expect(percent(null)).toBe("-");
  });
  it("never rounds a share above zero down to a clean zero", () => {
    expect(percent(0)).toBe("0%");
    expect(percent(0.00001)).toBe("<0.01%");
    expect(percent(0.004)).toBe("0.4%");
  });
  it("reports how much of a period had data", () => {
    expect(coverage(150, 300)).toBe("50%");
    expect(coverage(400, 300)).toBe("100%");
  });
});

describe("traffic stats", () => {
  const labels = () => Array.from(document.querySelectorAll(".grid.g4 > *")).map((n) => n.textContent ?? "");
  const has = (word: string) => labels().some((text) => text.includes(word));
  it("keeps to requests, the server error rate and the average time while nothing special happened", () => {
    render(<TrafficStats data={series([point(0)])} limits="unknown" />);
    expect(has(sec.traffic.requests)).toBe(true);
    expect(has(sec.traffic.errorRate)).toBe(true);
    expect(has(sec.traffic.average)).toBe(true);
    expect(has(sec.traffic.status429)).toBe(false);
    expect(has(sec.traffic.dryRun)).toBe(false);
  });
  it("shows 429s once they happened or limits are enforced, and over-limit requests once they happened or limits only observe", () => {
    render(<TrafficStats data={series([point(0, { status429: 2 })])} limits="unknown" />);
    expect(has(sec.traffic.status429)).toBe(true);
    cleanup();
    render(<TrafficStats data={series([point(0)])} limits="enforced" />);
    expect(has(sec.traffic.status429)).toBe(true);
    expect(has(sec.traffic.dryRun)).toBe(false);
    cleanup();
    render(<TrafficStats data={series([point(0)])} limits="observing" />);
    expect(has(sec.traffic.dryRun)).toBe(true);
    expect(has(sec.traffic.status429)).toBe(false);
    cleanup();
    render(<TrafficStats data={series([point(0, { dryRunHits: 4 })])} limits="unknown" />);
    expect(has(sec.traffic.dryRun)).toBe(true);
  });
});

describe("outcome card and period table", () => {
  it("counts normal requests without the limited and the failed ones", () => {
    render(<OutcomeCard data={series([point(0, { requests: 100, status429: 10, status5xx: 5 })])} limits="enforced" />);
    const rows = Array.from(document.querySelectorAll(".sec-outcome li")).map((li) => li.textContent);
    expect(rows).toContain(`${sec.traffic.outcomeNormal}85`);
    expect(rows).toContain(`${sec.traffic.outcome5xx}5`);
    expect(rows).toContain(`${sec.traffic.outcome429}10`);
  });
  it("lists the periods newest first, hides all-zero columns and marks only partial coverage", () => {
    render(<PeriodFold data={series([point(0, { observedSeconds: 150 }), point(1, { status5xx: 2 })])} />);
    const table = document.querySelector("table") as HTMLTableElement;
    const heads = Array.from(table.querySelectorAll("th")).map((th) => th.textContent);
    expect(heads).toContain(sec.traffic.status5xx);
    expect(heads).not.toContain(sec.traffic.status429);
    const rows = table.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    // The newest period is first; only the older one (half observed) names its coverage.
    expect(rows[1]?.textContent).toContain("50%");
    expect(rows[0]?.textContent).not.toContain(sec.traffic.coverage);
  });
});

describe("traffic tab", () => {
  const serve = (items: TrafficPoint[]) =>
    stub({
      "GET /security/traffic/series": () => json(series(items)),
      "GET /security/traffic/services": () => json({ items: [{ service: "website", requests: 1000, status5xx: 20, dryRunHits: 0, status429: 0, averageMs: 80 }, { service: "", requests: 5, status5xx: 0, dryRunHits: 0, status429: 0, averageMs: 10 }] }),
    });

  it("shows the per-service table linking to each service's security tab, and none while a service is filtered", async () => {
    serve([point(0)]);
    render(wrap(<SecurityTraffic machineId="" />, "/security/traffic"));
    const link = await screen.findByRole("link", { name: sec.traffic.openService("website") });
    expect(link.getAttribute("href")).toBe("/resources/website");
    expect(screen.getByText(sec.traffic.unassignedService)).toBeTruthy();
    cleanup();
    serve([point(0)]);
    render(wrap(<SecurityTraffic machineId="" />, "/security/traffic?service=website"));
    await screen.findAllByText(sec.traffic.requests);
    await waitFor(() => expect(screen.queryByText(sec.traffic.perService)).toBeNull());
  });

  it("asks for the chosen window and says so when no data arrived", async () => {
    const seen = serve([]);
    render(wrap(<SecurityTraffic machineId="" />, "/security/traffic?window=7d&category=api"));
    expect(await screen.findByText(sec.traffic.none)).toBeTruthy();
    const call = seen.find((r) => r.url.pathname.endsWith("/traffic/series"));
    expect(call?.url.searchParams.get("bucketSeconds")).toBe("900");
    expect(call?.url.searchParams.get("category")).toBe("api");
  });

  it("changes the window from the range switch", async () => {
    const seen = serve([point(0)]);
    render(wrap(<SecurityTraffic machineId="" />, "/security/traffic"));
    await screen.findAllByText(sec.traffic.requests);
    await userEvent.click(within(screen.getByRole("group", { name: sec.traffic.rangeLabel })).getByRole("button", { name: sec.traffic.ranges["1h"] }));
    await waitFor(() => expect(seen.some((r) => r.url.searchParams.get("bucketSeconds") === "60")).toBe(true));
  });
});
