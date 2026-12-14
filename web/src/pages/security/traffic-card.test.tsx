import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceDetail } from "../../api/types";
import { sec } from "../../strings";
import { MachineTrafficCard, ServiceTrafficCard } from "./traffic-card";
import { host, json, stub, wrap } from "./test-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const detail = (patch: Partial<ResourceDetail>): ResourceDetail =>
  ({
    id: "machine-1", name: "workstation", type: "machine", adapter: "local", connection: "", phase: "managed", labels: {}, version: 1, state: "online", stateSince: null,
    document: { apiVersion: "lcm/v2", kind: "Resource", metadata: { name: "workstation" }, spec: { type: "machine", adapter: "local", config: {} } },
    health: { status: "healthy", reasons: [], reasonMessages: [] }, checks: [], alerts: [], actions: [], operation: null, unresolvedRelations: [],
    createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", updatedBy: { kind: "user", id: "admin" },
    ...patch,
  }) as unknown as ResourceDetail;

const route = { configured: true, state: "applied", current: true, message: "", at: "2026-11-02T01:00:00Z", operationId: "", siteSha256: "", changes: [], dropped: [] };
const service = (withRoute: unknown = route) => detail({ id: "svc-1", name: "demo-site", type: "service", adapter: "systemd", service: { deployedVersion: "", lastDeployment: null, route: withRoute } as never });

const point = { windowStart: "2026-11-02T00:00:00Z", windowEnd: "2026-11-02T00:05:00Z", requests: 100, status429: 0, status5xx: 4, dryRunHits: 3, requestBytes: 1, responseBytes: 1, observedWindows: 5, requestTimeSumMs: 5000, requestTimeMaxMs: 200, averageMs: 50, requestsPerSecond: 0.3, observedSeconds: 300 };
const traffic = (items: unknown[] = [point]) => ({ items, from: "2026-11-02T00:00:00Z", to: "2026-11-03T00:00:00Z", bucketSeconds: 300 });
const agent = (grants: string[]) => ({ resource: "edge-sim", state: "active", server: { version: "x", commit: "" }, versionMatches: true, enrollment: null, credential: { id: "c", createdAt: "2026-11-01T00:00:00Z", lastSeenAt: "2026-11-02T00:00:00Z", revokedAt: null, revokeReason: "", agent: { version: "x", commit: "", platform: "linux", grants, dropped: 0 } } });
const series = (seen: { url: URL }[]) => seen.filter((r) => r.url.pathname.endsWith("/traffic/series"));

describe("service traffic card", () => {
  it("shows the figures and the requests chart of this service, with a link to the traffic and limits tab for it", async () => {
    const seen = stub({ "GET /security/traffic/series": () => json(traffic()) });
    render(wrap(<ServiceTrafficCard detail={service()} />, "/resources/demo-site/overview"));
    expect(await screen.findByText(sec.traffic.cardTitle)).toBeTruthy();
    expect(await screen.findByText(sec.traffic.requests)).toBeTruthy();
    expect(screen.getByText(sec.traffic.errorRate)).toBeTruthy();
    expect(screen.getByText(sec.traffic.average)).toBeTruthy();
    // Over-limit requests show because some happened, even though the host only observes.
    expect(screen.getByText(sec.traffic.dryRun)).toBeTruthy();
    expect(document.querySelector("svg.chart")).toBeTruthy();
    expect(series(seen)[0]?.url.searchParams.get("service")).toBe("demo-site");
    expect(series(seen)[0]?.url.searchParams.get("machineId")).toBeNull();
    expect(screen.getByRole("link", { name: sec.traffic.openArea }).getAttribute("href")).toBe("/security/traffic?service=demo-site");
  });

  it("asks again for the range the reader picks", async () => {
    const seen = stub({ "GET /security/traffic/series": () => json(traffic()) });
    render(wrap(<ServiceTrafficCard detail={service()} />, "/resources/demo-site/overview"));
    await screen.findByText(sec.traffic.requests);
    expect(series(seen)[0]?.url.searchParams.get("bucketSeconds")).toBe("300");
    await userEvent.click(within(screen.getByRole("group", { name: sec.traffic.rangeLabel })).getByRole("button", { name: sec.traffic.ranges["1h"] }));
    await waitFor(() => expect(series(seen).some((r) => r.url.searchParams.get("bucketSeconds") === "60")).toBe(true));
  });

  it("says so when no traffic arrived in the range", async () => {
    stub({ "GET /security/traffic/series": () => json(traffic([])) });
    render(wrap(<ServiceTrafficCard detail={service()} />, "/resources/demo-site/overview"));
    expect(await screen.findByText(sec.traffic.none)).toBeTruthy();
  });

  it("is absent for a service without a route, and asks for no traffic", async () => {
    const seen = stub();
    render(wrap(<ServiceTrafficCard detail={service(null)} />, "/resources/demo-site/overview"));
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/security/host"))).toBe(true));
    expect(screen.queryByText(sec.traffic.cardTitle)).toBeNull();
    expect(series(seen)).toHaveLength(0);
  });

  it("is absent when the security component is not installed", async () => {
    const seen = stub({ "GET /security/host": () => json({ ...host, configured: false }) });
    render(wrap(<ServiceTrafficCard detail={service()} />, "/resources/demo-site/overview"));
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/security/host"))).toBe(true));
    expect(screen.queryByText(sec.traffic.cardTitle)).toBeNull();
    expect(series(seen)).toHaveLength(0);
  });
});

describe("machine traffic card", () => {
  it("shows the traffic of all services behind the local machine's Nginx", async () => {
    const seen = stub({ "GET /security/traffic/series": () => json(traffic()) });
    render(wrap(<MachineTrafficCard detail={detail({})} />, "/resources/workstation/overview"));
    expect(await screen.findByText(sec.traffic.hostTitle)).toBeTruthy();
    expect(await screen.findByText(sec.traffic.requests)).toBeTruthy();
    expect(series(seen)[0]?.url.searchParams.get("machineId")).toBe("machine-1");
    expect(series(seen)[0]?.url.searchParams.get("service")).toBeNull();
    expect(screen.getByRole("link", { name: sec.traffic.openArea }).getAttribute("href")).toBe("/security/traffic?machineId=machine-1");
  });

  it("is absent on a local machine the security component is not installed for", async () => {
    const seen = stub({ "GET /security/host": () => json({ ...host, configured: false }) });
    render(wrap(<MachineTrafficCard detail={detail({})} />, "/resources/workstation/overview"));
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/security/host"))).toBe(true));
    expect(screen.queryByText(sec.traffic.hostTitle)).toBeNull();
    // The helper manages another machine than this one.
    cleanup();
    stub({ "GET /security/host": () => json({ ...host, machineId: "other" }) });
    render(wrap(<MachineTrafficCard detail={detail({})} />, "/resources/workstation/overview"));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(sec.traffic.hostTitle)).toBeNull();
  });

  it("shows the traffic of a remote machine that joined with the security grant", async () => {
    const seen = stub({ "GET /resources/edge-sim/agent": () => json(agent(["monitor", "security"])), "GET /security/traffic/series": () => json(traffic()) });
    render(wrap(<MachineTrafficCard detail={detail({ id: "machine-2", name: "edge-sim", adapter: "agent" })} />, "/resources/edge-sim/overview"));
    expect(await screen.findByText(sec.traffic.hostTitle)).toBeTruthy();
    await waitFor(() => expect(series(seen)[0]?.url.searchParams.get("machineId")).toBe("machine-2"));
    // The local host status is not read for a remote machine.
    expect(seen.some((r) => r.url.pathname.endsWith("/security/host"))).toBe(false);
  });

  it("is absent on a remote machine without the security grant", async () => {
    const seen = stub({ "GET /resources/edge-sim/agent": () => json(agent(["monitor"])) });
    render(wrap(<MachineTrafficCard detail={detail({ id: "machine-2", name: "edge-sim", adapter: "agent" })} />, "/resources/edge-sim/overview"));
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/agent"))).toBe(true));
    expect(screen.queryByText(sec.traffic.hostTitle)).toBeNull();
    expect(series(seen)).toHaveLength(0);
  });
});
