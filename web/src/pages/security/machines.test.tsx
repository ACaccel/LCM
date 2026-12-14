import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useSearchParams } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Incident, IncidentGroup } from "../../api/security";
import { sec } from "../../strings";
import { SecurityHost } from "./controls";
import { SecurityIncidents } from "./incidents";
import { SecurityTraffic } from "./traffic";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const machine = (id: string, name: string, adapter: string) => ({ id, name, type: "machine", adapter, phase: "managed" });
const incident = (machineId: string): Incident =>
  ({
    seq: 1, id: `incident-${machineId}`, machineId, service: "", source: "collector", fingerprint: "backlog:audit", state: "resolved", severity: "warning", summary: "backlog",
    openedAt: "2026-11-02T01:00:00Z", observedAt: "2026-11-02T01:01:00Z", updatedAt: "2026-11-02T01:01:00Z", occurrences: 1, revision: 1, delivery: "sent", lastError: "",
    handling: { version: 0, acknowledged: false, note: "", silenceUntil: null, updatedAt: null, updatedBy: "" }, tier: "sustained", endedAt: null,
    title: { code: "security.collector.backlog", params: { input: "audit" }, message: "Collector fell behind reading audit" }, detail: { code: "", params: {}, message: "" },
  }) as Incident;
const group = (machineId: string): IncidentGroup => ({ source: "collector", fingerprint: "backlog:audit", service: "", tier: "sustained", count: 2, recent: 2, firing: 0, title: incident(machineId).title, latest: incident(machineId) });

const attention = (id: string, machineId: string) => ({
  id: `security:${id}`, kind: "security", ref: id, subject: "", severity: "critical", count: 1, since: "2026-11-02T01:00:00Z", machineId,
  title: { code: "", params: {}, message: "sudo rules changed" }, detail: { code: "", params: {}, message: "" },
});

function serve(machines: ReturnType<typeof machine>[]) {
  const seen: URL[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    const url = new URL(request.url);
    seen.push(url);
    switch (url.pathname) {
      case "/api/v1/resources":
        return json({ items: machines, nextCursor: null });
      case "/api/v1/security/incident-groups": {
        const only = url.searchParams.get("machineId");
        return json({ items: [group("m1"), group("m2")].filter((g) => !only || g.latest.machineId === only) });
      }
      case "/api/v1/attention":
        return json({ items: [attention("a", "m1"), attention("b", "m2")], generatedAt: "2026-11-05T00:00:00Z", truncated: false });
      case "/api/v1/security/traffic/series":
        return json({ items: [], bucketSeconds: 300 });
      case "/api/v1/security/host":
        return json({ configured: true, available: false, reason: "", machineId: "m1", capabilities: [], aide: { targets: null, result: null, lastRunAt: null, nextRunAt: null, baselineCreatedAt: null, baselineDigest: null, schedule: null, profiles: [], reportSummary: null }, audit: { enabled: null, lost: null, backlog: null, rulesLoaded: null, profiles: [] }, nginx: { mode: null, dryRunOnly: null, r11Approved: null, limits: [] }, collector: { observedAt: null, lastDelivery: null, queued: null, dropped: null, deliveryError: null, health: {} } });
      default:
        return json({ items: [], nextCursor: null, generatedAt: "2026-11-05T00:00:00Z", truncated: false });
    }
  });
  return seen;
}

function Incidents() {
  const [params] = useSearchParams();
  return <SecurityIncidents machineId={params.get("machineId") ?? ""} />;
}
function Traffic() {
  const [params] = useSearchParams();
  return <SecurityTraffic machineId={params.get("machineId") ?? ""} />;
}
function wrap(node: React.ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <MemoryRouter initialEntries={["/security/incidents"]}>{node}</MemoryRouter>
    </QueryClientProvider>
  );
}

const two = [machine("m1", "workstation", "local"), machine("m2", "edge", "agent")];

describe("machine selector of the security tabs", () => {
  it("is absent with one machine and adds no machine tag to the rows", async () => {
    serve([two[0]!]);
    render(wrap(<Incidents />));
    await waitFor(() => expect(document.querySelectorAll(".record-list > li")).toHaveLength(2));
    expect(screen.queryByRole("combobox", { name: sec.machine })).toBeNull();
    expect(document.querySelector(".record-list")?.textContent).not.toContain("workstation");
  });

  it("filters the incidents by machine and names the machine on each row when there are several", async () => {
    const seen = serve(two);
    render(wrap(<Incidents />));
    await waitFor(() => expect(document.querySelectorAll(".record-list > li")).toHaveLength(2));
    const rows = Array.from(document.querySelectorAll(".record-list > li"));
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("workstation"), expect.stringContaining("edge")]);

    const select = screen.getByRole("combobox", { name: sec.machine });
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual([sec.allMachines, "workstation", "edge"]);
    await userEvent.selectOptions(select, "m2");
    await waitFor(() => expect(document.querySelectorAll(".record-list > li")).toHaveLength(1));
    expect(document.querySelector(".record-list")?.textContent).toContain("edge");
    expect(seen.some((u) => u.pathname.endsWith("incident-groups") && u.searchParams.get("machineId") === "m2")).toBe(true);

    // Opening the row lists only that machine's incidents.
    await userEvent.click(within(document.querySelector(".record-list") as HTMLElement).getByText(/收集器讀取 audit 延遲/));
    await waitFor(() => expect(seen.some((u) => u.pathname === "/api/v1/security/incidents" && u.searchParams.get("machineId") === "m2")).toBe(true));
  });

  it("names the machine of each item that needs handling only when there are several", async () => {
    serve(two);
    render(wrap(<Incidents />));
    await waitFor(() => expect(document.querySelectorAll(".attention-item .where")).toHaveLength(2));
    expect(Array.from(document.querySelectorAll(".attention-item .where")).map((e) => e.textContent)).toEqual(["workstation", "edge"]);
    cleanup();
    serve([two[0]!]);
    render(wrap(<Incidents />));
    await waitFor(() => expect(document.querySelectorAll(".attention-item")).toHaveLength(2));
    expect(document.querySelectorAll(".attention-item .where")).toHaveLength(0);
  });

  it("filters the traffic by machine", async () => {
    const seen = serve(two);
    render(wrap(<Traffic />));
    const select = await screen.findByRole("combobox", { name: sec.machine });
    await userEvent.selectOptions(select, "m1");
    await waitFor(() => expect(seen.some((u) => u.pathname.endsWith("traffic/series") && u.searchParams.get("machineId") === "m1")).toBe(true));
  });

  it("has no selector in the traffic tab with one machine", async () => {
    const seen = serve([two[0]!]);
    render(wrap(<Traffic />));
    await waitFor(() => expect(seen.some((u) => u.pathname.endsWith("traffic/series"))).toBe(true));
    expect(screen.queryByRole("combobox", { name: sec.machine })).toBeNull();
  });
});

describe("host protection tab", () => {
  it("says which machine it describes only when there are several", async () => {
    serve(two);
    render(wrap(<SecurityHost />));
    expect(await screen.findByText(/workstation（LCM 所在的主機）/)).toBeTruthy();
    cleanup();
    serve([two[0]!]);
    render(wrap(<SecurityHost />));
    await waitFor(() => expect(document.querySelector(".card")).toBeTruthy());
    expect(screen.queryByText(/LCM 所在的主機）的主機防護/)).toBeNull();
  });
});
