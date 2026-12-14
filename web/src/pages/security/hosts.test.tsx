import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sec } from "../../strings";
import { SecurityHosts, protectionOf } from "./hosts";
import { host, json, machine, stub, wrap } from "./test-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const two = [machine("machine-1", "workstation"), machine("machine-2", "edge-sim", "agent")];
const agent = { resource: "edge-sim", state: "active", server: { version: "x", commit: "" }, versionMatches: true, enrollment: null, credential: { id: "c", createdAt: "2026-11-01T00:00:00Z", lastSeenAt: new Date().toISOString(), revokedAt: null, revokeReason: "", agent: { version: "x", commit: "", platform: "linux", grants: ["monitor", "security"], dropped: 0 } } };

describe("host table", () => {
  it("lists one row per machine with its protections, to-handle count and a link to its security tab", async () => {
    stub({ "GET /resources": () => json({ items: two, nextCursor: null }), "GET /resources/edge-sim/agent": () => json(agent) });
    render(wrap(<SecurityHosts />, "/security/hosts"));
    const link = await screen.findByRole("link", { name: sec.hosts.open("workstation") });
    expect(link.getAttribute("href")).toBe("/resources/workstation/security");
    const rows = Array.from(document.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(2);
    const local = rows.find((row) => row.textContent?.includes("workstation")) as HTMLElement;
    expect(within(local).getByText(sec.hosts.local)).toBeTruthy();
    // The incident title of the machine's first pending item sits under its name.
    expect(within(local).getByText(/檔案完整性有變更/)).toBeTruthy();
    expect(within(local).getAllByText(sec.machine.states.running)).toHaveLength(2);
    expect(within(local).getByText(sec.hosts.cells.observing)).toBeTruthy();
    const remote = rows.find((row) => row.textContent?.includes("edge-sim")) as HTMLElement;
    expect(within(remote).getByText(sec.hosts.remote)).toBeTruthy();
    expect(within(remote).getAllByText(sec.hosts.cells.notReported)).toHaveLength(4);
  });

  it("says once that routers are not listed, and that remote machines manage themselves", async () => {
    stub({ "GET /resources": () => json({ items: two, nextCursor: null }), "GET /resources/edge-sim/agent": () => json(agent) });
    render(wrap(<SecurityHosts />, "/security/hosts"));
    expect(await screen.findByText(sec.hosts.routersFold)).toBeTruthy();
    expect(await screen.findByText(sec.hosts.remoteFold)).toBeTruthy();
  });

  it("lists the host change log below with the machine and the operator name in each line", async () => {
    stub({
      "GET /resources": () => json({ items: two, nextCursor: null }),
      "GET /resources/edge-sim/agent": () => json(agent),
      "GET /security/host/operations": () =>
        json({ items: [{ seq: 1, id: "op-1", action: "aide.schedule", state: "succeeded", reason: "avoid backups", actor: "admin", createdAt: "2026-11-02T01:00:00Z", updatedAt: "2026-11-02T01:00:05Z", result: "", error: "", previewHash: "h", effectiveDigest: "d" }], nextCursor: null }),
    });
    render(wrap(<SecurityHosts />, "/security/hosts"));
    expect(await screen.findByText(sec.hosts.changeLine("workstation", sec.machine.editor.actions["aide.schedule"]!))).toBeTruthy();
    expect(screen.getByText(sec.hosts.changeBy("admin", "avoid backups"))).toBeTruthy();
  });

  it("shows a local machine without the component as not installed and a remote one as not reported", () => {
    expect(protectionOf(undefined, { id: "m", adapter: "local" }).audit.word).toBe(sec.hosts.cells.notInstalled);
    expect(protectionOf({ ...host, configured: false }, { id: "machine-1", adapter: "local" }).limits.word).toBe(sec.hosts.cells.notInstalled);
    expect(protectionOf(host, { id: "machine-1", adapter: "agent" }).audit.word).toBe(sec.hosts.cells.notReported);
    expect(protectionOf(host, { id: "machine-1", adapter: "local" }).audit.word).toBe(sec.machine.states.running);
  });

  it("flags a failing audit as a problem of the row", () => {
    expect(protectionOf({ ...host, audit: { ...host.audit, enabled: 0 } }, { id: "machine-1", adapter: "local" }).problem).toBe(true);
  });
});
