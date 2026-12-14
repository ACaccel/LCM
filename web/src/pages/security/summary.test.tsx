import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SecurityStatus } from "../../api/security";
import { s, sec } from "../../strings";
import { SecuritySummary, notificationMode, pendingIncidents, summarizeMonitor } from "./summary";
import { attentionItem, host as fixtureHost, json, settings, stub, wrap } from "./test-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const now = Date.parse("2026-11-02T02:00:00Z");
const host = { ...fixtureHost, collector: { ...fixtureHost.collector, observedAt: "2026-11-02T01:59:30Z" } };
const status: SecurityStatus = { enabled: true, notificationsEnabled: true, machineId: "m", pending: 0, failed: 0, overflow: 0, expired: 0, lastError: "", lastPollAt: "2026-11-02T01:59:00Z" };

describe("monitor summary", () => {
  it("says everything is fine in one phrase", () => {
    expect(summarizeMonitor(status, host, now)).toEqual({ tone: "ok", problems: [] });
  });
  it("turns red on delivery failures and warns about disabled monitoring, stale polls and a stale collector", () => {
    expect(summarizeMonitor({ ...status, failed: 2 }, host, now)).toMatchObject({ tone: "bad", problems: [sec.area.deliveryFailed(2)] });
    expect(summarizeMonitor({ ...status, enabled: false }, host, now).problems).toEqual([sec.area.monitorOff]);
    expect(summarizeMonitor({ ...status, lastPollAt: "2026-11-02T01:00:00Z" }, host, now).problems).toEqual([sec.area.monitorStale]);
    expect(summarizeMonitor(status, { ...host, collector: { ...host.collector, observedAt: "2026-11-02T01:00:00Z" } }, now).problems).toEqual([sec.area.collectorStale]);
    expect(summarizeMonitor({ ...status, overflow: 1, expired: 1 }, host, now).problems).toEqual([sec.area.dropped(2)]);
    expect(summarizeMonitor({ ...status, lastError: "boom" }, host, now).tone).toBe("bad");
  });
  it("never reads a disabled or unreadable monitor as healthy", () => {
    expect(summarizeMonitor({ ...status, enabled: false, lastPollAt: null }, undefined, now).tone).toBe("warn");
  });
});

describe("pending incidents", () => {
  it("keeps the security items of the chosen machine", () => {
    const items = [attentionItem, { ...attentionItem, id: "b", machineId: "machine-2" }, { ...attentionItem, id: "r", kind: "run" }] as never;
    expect(pendingIncidents(items, "").map((i) => i.id)).toEqual(["security:incident-1", "b"]);
    expect(pendingIncidents(items, "machine-2").map((i) => i.id)).toEqual(["b"]);
    expect(pendingIncidents(undefined, "")).toEqual([]);
  });
});

describe("notification mode", () => {
  it("names the scope or that notifications are off", () => {
    expect(notificationMode(settings)).toEqual({ text: sec.area.notifications(sec.area.presetShort.important), off: false });
    expect(notificationMode({ ...settings, preset: "all" }).text).toBe(sec.area.notifications(sec.area.presetShort.all));
    expect(notificationMode({ ...settings, notificationsEnabled: false })).toEqual({ text: sec.area.notificationsOff, off: true });
  });
});

describe("summary sentence", () => {
  it("joins the monitor, the open count and the notification mode", async () => {
    stub({ "GET /security/status": () => json({ ...status, lastPollAt: new Date().toISOString() }) });
    const { container } = render(wrap(<SecuritySummary machineId="" />));
    await screen.findByText(sec.area.pending(1));
    expect(container.textContent).toBe([sec.area.monitorOk, sec.area.pending(1), sec.area.notifications(sec.area.presetShort.important)].join(sec.area.sep));
    expect(s.punct).toBeTruthy();
  });
});
