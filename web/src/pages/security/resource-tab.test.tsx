import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceDetail } from "../../api/types";
import { sec } from "../../strings";
import { ResourceSecurityTab } from "./resource-tab";
import { attentionItem, host, json, stub, wrap } from "./test-fixtures";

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

const route = (patch: Record<string, unknown> = {}) => ({ configured: true, state: "applied", current: true, message: "", at: "2026-11-02T01:00:00Z", operationId: "", siteSha256: "", changes: [], dropped: [], ...patch });
const service = (name = "demo-site", withRoute: unknown = route()): ResourceDetail =>
  detail({ id: "svc-1", name, type: "service", adapter: "systemd", document: { apiVersion: "lcm/v2", kind: "Resource", metadata: { name }, spec: { type: "service", adapter: "systemd", config: { route: { proxy: [{ path: "/", upstream: "/", category: "api" }], headers: { csp: "default-src 'self'" } } } } } as never, service: { deployedVersion: "", lastDeployment: null, route: withRoute } as never });

const agent = (grants: string[]) => ({ resource: "edge-sim", state: "active", server: { version: "x", commit: "" }, versionMatches: true, enrollment: null, credential: { id: "c", createdAt: "2026-11-01T00:00:00Z", lastSeenAt: "2026-11-02T00:00:00Z", revokedAt: null, revokeReason: "", agent: { version: "x", commit: "", platform: "linux", grants, dropped: 0 } } });

describe("machine security tab", () => {
  it("shows incidents, the collection state, the three protections, the records and the change log for the security host", async () => {
    stub();
    render(wrap(<ResourceSecurityTab resource={detail({})} />, "/resources/workstation/security"));
    expect(await screen.findByText(sec.incidents.pendingMachineTitle)).toBeTruthy();
    expect(await screen.findByText(sec.machine.cards.audit.title)).toBeTruthy();
    expect(screen.getByText(sec.machine.cards.aide.title)).toBeTruthy();
    expect(screen.getByText(sec.machine.cards.nginx.title)).toBeTruthy();
    expect(screen.getByText(sec.machine.collection.none)).toBeTruthy();
    expect(screen.getByText(sec.incidents.recordsTitle)).toBeTruthy();
    expect(screen.getByText(sec.hosts.changeLog)).toBeTruthy();
    expect(screen.getByText(sec.machine.technical)).toBeTruthy();
  });

  it("opens the same incident drawer from its to-handle list", async () => {
    stub();
    render(wrap(<ResourceSecurityTab resource={detail({})} />, "/resources/workstation/security?incident=incident-1"));
    expect(await screen.findByText(sec.drawer.what)).toBeTruthy();
  });

  it("says why the protections are read-only while the helper is unavailable", async () => {
    stub({ "GET /security/host": () => json({ ...host, available: false, reason: "Managed configuration drift requires local review." }) });
    render(wrap(<ResourceSecurityTab resource={detail({})} />, "/resources/workstation/security"));
    expect(await screen.findByText(sec.machine.readOnlyHelper(sec.machine.helperReasons["Managed configuration drift requires local review."]!))).toBeTruthy();
  });

  it("explains how to install the component on a machine that has none", async () => {
    stub({ "GET /security/host": () => json({ ...host, configured: false }) });
    render(wrap(<ResourceSecurityTab resource={detail({})} />, "/resources/workstation/security"));
    expect(await screen.findByText(sec.machine.notInstalled.title)).toBeTruthy();
    expect(screen.getByText(sec.machine.notInstalled.localHint)).toBeTruthy();
  });

  it("shows a remote machine with the security grant read-only, with the reason, but its incidents", async () => {
    stub({ "GET /resources/edge-sim/agent": () => json(agent(["monitor", "security"])) });
    render(wrap(<ResourceSecurityTab resource={detail({ id: "machine-2", name: "edge-sim", adapter: "agent" })} />, "/resources/edge-sim/security"));
    expect(await screen.findByText(sec.machine.remote.title)).toBeTruthy();
    expect(screen.getByText(sec.incidents.recordsTitle)).toBeTruthy();
    expect(screen.queryByText(sec.machine.cards.audit.title)).toBeNull();
    expect(screen.queryByRole("button", { name: sec.machine.buttons.change })).toBeNull();
  });

  it("tells a remote machine without the grant to join with --security", async () => {
    stub({ "GET /resources/edge-sim/agent": () => json(agent(["monitor"])) });
    render(wrap(<ResourceSecurityTab resource={detail({ id: "machine-2", name: "edge-sim", adapter: "agent" })} />, "/resources/edge-sim/security"));
    expect(await screen.findByText(sec.machine.notInstalled.remoteHint)).toBeTruthy();
  });
});

describe("security tab layout", () => {
  it("puts the incidents in the wide column and the status of the protections in the narrow one", async () => {
    stub();
    const { container } = render(wrap(<ResourceSecurityTab resource={detail({})} />, "/resources/workstation/security"));
    await screen.findByText(sec.machine.cards.audit.title);
    const main = container.querySelector(".rd-main") as HTMLElement;
    const side = container.querySelector(".rd-side") as HTMLElement;
    expect(await within(main).findByText(sec.incidents.pendingMachineTitle)).toBeTruthy();
    expect(await within(main).findByText(sec.incidents.recordsTitle)).toBeTruthy();
    expect(within(main).queryByText(sec.machine.cards.audit.title)).toBeNull();
    for (const title of [sec.machine.cards.audit.title, sec.machine.cards.aide.title, sec.machine.cards.nginx.title, sec.hosts.changeLog, sec.machine.technical]) expect(within(side).getByText(title)).toBeTruthy();
    expect(within(side).getByText(sec.machine.collection.none)).toBeTruthy();
    // Buttons that change a setting stay in the side column.
    expect(within(side).getAllByRole("button", { name: sec.machine.buttons.change }).length).toBeGreaterThan(0);
  });

  it("keeps a remote machine's incidents in the wide column and its notice beside them", async () => {
    stub({ "GET /resources/edge-sim/agent": () => json(agent(["monitor", "security"])) });
    const { container } = render(wrap(<ResourceSecurityTab resource={detail({ id: "machine-2", name: "edge-sim", adapter: "agent" })} />, "/resources/edge-sim/security"));
    await screen.findByText(sec.machine.remote.title);
    expect(within(container.querySelector(".rd-main") as HTMLElement).getByText(sec.incidents.recordsTitle)).toBeTruthy();
    expect(within(container.querySelector(".rd-side") as HTMLElement).getByText(sec.machine.remote.title)).toBeTruthy();
  });
});

describe("service security tab", () => {
  it("shows the incidents that name the service and, beside them, its route and limits", async () => {
    const seen = stub();
    const { container } = render(wrap(<ResourceSecurityTab resource={service()} />, "/resources/demo-site/security"));
    const main = container.querySelector(".rd-main") as HTMLElement;
    const side = container.querySelector(".rd-side") as HTMLElement;
    expect(await within(main).findByText(sec.service.related)).toBeTruthy();
    expect(within(side).getByText(sec.service.routeCard)).toBeTruthy();
    expect(within(side).getByText(sec.service.states.applied!)).toBeTruthy();
    expect(within(side).getByText(sec.service.headersCsp(false))).toBeTruthy();
    expect(await within(side).findByText(sec.service.limitsValue("API", "20r/s", sec.service.limitsObserve))).toBeTruthy();
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/incident-groups") && r.url.searchParams.get("service") === "demo-site")).toBe(true));
    expect(within(side).getByRole("link", { name: sec.service.toConfig }).getAttribute("href")).toBe("/resources/demo-site/config");
  });

  it("no longer draws traffic here: that is on the overview tab", async () => {
    const seen = stub();
    render(wrap(<ResourceSecurityTab resource={service()} />, "/resources/demo-site/security"));
    await screen.findByText(sec.service.routeCard);
    expect(seen.some((r) => r.url.pathname.endsWith("/traffic/series"))).toBe(false);
    expect(screen.queryByText(sec.traffic.outcome)).toBeNull();
  });

  it("marks a route result that belongs to an earlier configuration", async () => {
    stub();
    render(wrap(<ResourceSecurityTab resource={service("demo-site", route({ state: "failed", current: false }))} />));
    expect(await screen.findByText(sec.service.notCurrent)).toBeTruthy();
    expect(screen.getByText(sec.service.states.failed!)).toBeTruthy();
  });

  it("shows the pending incidents that name the service, so the header count and the page agree", async () => {
    stub({ "GET /attention": () => json({ generatedAt: "2026-11-05T00:00:00Z", items: [{ ...attentionItem, subject: "demo-site" }, { ...attentionItem, id: "security:other", ref: "other", subject: "web" }], truncated: false }) });
    render(wrap(<ResourceSecurityTab resource={service()} />, "/resources/demo-site/security"));
    const list = await screen.findByRole("list", { name: sec.incidents.pendingMachineTitle });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  });

  it("says that a service without a route has no traffic through Nginx, and how to add one", async () => {
    stub();
    render(wrap(<ResourceSecurityTab resource={service("demo-site", null)} />));
    expect(await screen.findByText(sec.service.noRoute.title)).toBeTruthy();
    expect(screen.getByText(sec.service.noRoute.body)).toBeTruthy();
    expect(screen.getByRole("link", { name: sec.service.noRoute.config }).getAttribute("href")).toBe("/resources/demo-site/config");
    // Incidents that name the service still show.
    expect(screen.getByText(sec.service.related)).toBeTruthy();
  });
});

describe("router", () => {
  it("shows nothing", () => {
    stub();
    const { container } = render(wrap(<ResourceSecurityTab resource={detail({ type: "router" })} />));
    expect(container.querySelector(".security-console")?.children.length ?? 0).toBe(0);
  });
});
