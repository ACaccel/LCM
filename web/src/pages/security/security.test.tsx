import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostStatusQuery } from "../../api/security";
import type { HostStatus, Incident, IncidentGroup, SecuritySettings, SecurityStatus, TrafficPoint } from "../../api/security";
import { HandlingForm, availableActions } from "./incident-details";
import { SecurityIncidents, groupTag, matchesFilter } from "./incidents";
import { SecurityStatusLine, summarizeStatus } from "./status";
import { ProfileFields, SecurityHost } from "./controls";
import { HostActions } from "./host-actions";
import { NotificationTest, SettingsForm, SettingsHistory } from "./notifications";
import { coverage, trafficTotals, TrafficDisplay } from "./traffic";
import { s, sec, secLabels } from "../../strings";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const incident: Incident = { seq: 1, id: "incident-1", machineId: "machine-1", service: "", source: "aide", fingerprint: "aide-change", state: "firing", severity: "warning", summary: "Integrity differs", openedAt: "2026-11-02T01:00:00Z", observedAt: "2026-11-02T01:01:00Z", updatedAt: "2026-11-02T01:01:00Z", occurrences: 2, revision: 2, delivery: "sent", lastError: "", handling: { version: 0, acknowledged: false, note: "", silenceUntil: null, updatedAt: null, updatedBy: "" }, tier: "immediate", endedAt: null, title: { code: "security.aideChanged", params: {}, message: "File integrity changes detected (AIDE)" }, detail: { code: "", params: {}, message: "" } };
const settings: SecuritySettings = { version: 3, notificationsEnabled: true, cooldownSeconds: 900, minimumSeverity: "info", preset: "important", graceSeconds: 900, rootEnabled: true, notificationConfigured: true, notificationChannels: ["konata"], maxSilenceSeconds: 86400 };
const host: HostStatus = { configured: true, available: true, reason: "", machineId: "machine-1", effectiveDigest: "digest-1", capabilities: [{ action: "aide.schedule", enabled: true, reason: "" }, { action: "audit.profile", enabled: true, reason: "" }, { action: "aide.check", enabled: true, reason: "" }], aide: { targets: null, result: "clean", lastRunAt: null, nextRunAt: null, baselineCreatedAt: null, baselineDigest: null, schedule: { hour: 4, minute: 20 }, profiles: [], reportSummary: null }, audit: { enabled: 1, lost: 0, backlog: 0, rulesLoaded: true, profiles: [{ name: "core", enabled: true, required: true }, { name: "optional", enabled: true, required: false }] }, nginx: { mode: null, dryRunOnly: true, r11Approved: false, limits: [] }, collector: { observedAt: null, lastDelivery: null, queued: null, dropped: null, deliveryError: null, health: {} } };
function wrap(node: ReactNode, initial = "/security/incidents") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return <QueryClientProvider client={qc}><MemoryRouter initialEntries={[initial]}>{node}</MemoryRouter></QueryClientProvider>;
}
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });


const group = (patch: Omit<Partial<IncidentGroup>, "latest"> & { latest?: Partial<Incident> }): IncidentGroup => {
  const { latest, ...rest } = patch;
  return {
    source: "aide", fingerprint: "aide-change", service: "", tier: "immediate", count: 1, recent: 1, firing: 1,
    title: incident.title, ...rest,
    latest: { ...incident, ...latest },
  };
};
const backlog = group({ source: "collector", fingerprint: "backlog:audit", tier: "sustained", count: 40, recent: 4, firing: 0, title: { code: "security.collector.backlog", params: { input: "audit" }, message: "Collector fell behind reading audit" }, latest: { source: "collector", fingerprint: "backlog:audit", state: "resolved", severity: "warning", updatedAt: "2026-11-05T01:00:00Z" } });
const lcmChange = group({ source: "auditd", fingerprint: "change:systemd:lcm", tier: "record", count: 2, recent: 2, firing: 0, title: { code: "security.changeByLcm", params: { category: "systemd" }, message: "LCM changed systemd" }, latest: { source: "auditd", fingerprint: "change:systemd:lcm", state: "ended", tier: "record", updatedAt: "2026-11-04T01:00:00Z" } });
const aideGroup = group({ latest: { updatedAt: "2026-11-02T01:01:00Z" } });
const attentionItem = { id: "security:incident-1", kind: "security", ref: "incident-1", subject: "", severity: "warning", title: incident.title, detail: { code: "", params: {}, message: "" }, since: "2026-11-02T01:00:00Z", count: 2 };
const otherItem = { ...attentionItem, id: "run:r1", kind: "run", ref: "r1", title: { code: "attention.runFailed", params: { policy: "nightly" }, message: "The latest run of nightly failed" } };

describe("security status line", () => {
  const status: SecurityStatus = { enabled: true, notificationsEnabled: true, machineId: "machine-1", pending: 0, failed: 0, overflow: 0, expired: 0, lastError: "", lastPollAt: new Date().toISOString() };
  const live: HostStatus = { ...host, collector: { ...host.collector, observedAt: new Date().toISOString() } };
  it("says everything is fine in one sentence", () => {
    const summary = summarizeStatus(status, settings, live);
    expect(summary).toMatchObject({ tone: "ok", headline: sec.ui.status.ok });
    expect(summary.facts).toContain(sec.ui.status.notificationsOn(sec.ui.presetShort.important));
  });
  it("turns red on delivery failures and warns about off notifications, stale polls and a stale collector", () => {
    expect(summarizeStatus({ ...status, failed: 2 }, settings, live)).toMatchObject({ tone: "bad", headline: sec.ui.status.deliveryFailed(2) });
    expect(summarizeStatus({ ...status, notificationsEnabled: false }, settings, live)).toMatchObject({ tone: "warn", headline: sec.ui.status.notificationsOff });
    expect(summarizeStatus({ ...status, lastPollAt: "2020-01-01T00:00:00Z" }, settings, live)).toMatchObject({ tone: "warn", headline: sec.ui.status.stale });
    expect(summarizeStatus({ ...status, enabled: false }, settings, live).headline).toBe(sec.ui.status.off);
    // The helper's own data older than five minutes means the collector stopped reporting.
    expect(summarizeStatus(status, settings, { ...live, collector: { ...live.collector, observedAt: "2020-01-01T00:00:00Z" } })).toMatchObject({ tone: "warn", headline: sec.ui.status.collectorStale });
    expect(summarizeStatus(status, settings, live).tone).toBe("ok");
  });
  it("shows the counters only under Details", async () => {
    vi.stubGlobal("fetch", async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/security/status")) return json({ ...status, pending: 3 });
      if (path.endsWith("/security/settings")) return json(settings);
      return json(live);
    });
    render(wrap(<SecurityStatusLine />));
    expect(await screen.findByText(sec.ui.status.ok)).toBeTruthy();
    const details = screen.getByText(sec.ui.status.details).closest("details");
    expect(details?.contains(screen.getByText(sec.pending))).toBe(true);
  });
});

describe("security incidents", () => {
  /** Serves the pages of the incidents tab and records every request. */
  function stub(overrides: Partial<Record<string, (request: Request, url: URL) => Response | Promise<Response>>> = {}) {
    const seen: { url: URL; method: string; body?: unknown; match: string | null }[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      const url = new URL(request.url);
      const body = request.method === "GET" ? undefined : await request.json();
      seen.push({ url, method: request.method, body, match: request.headers.get("If-Match") });
      const custom = overrides[`${request.method} ${url.pathname.replace("/api/v1", "")}`];
      if (custom) return custom(request, url);
      switch (url.pathname) {
        case "/api/v1/attention": return json({ generatedAt: "2026-11-05T00:00:00Z", items: [attentionItem, otherItem], truncated: false });
        case "/api/v1/security/incident-groups": return json({ items: [backlog, aideGroup, lcmChange] });
        case "/api/v1/security/incidents": return json({ items: [{ ...incident, id: "incident-a", fingerprint: "backlog:audit", source: "collector" }, { ...incident, id: "incident-b", fingerprint: "backlog:nginx", source: "collector" }], nextCursor: null });
        case "/api/v1/security/incidents/incident-1/handling": return json({ ...incident.handling, version: 1, acknowledged: true });
        case "/api/v1/security/incidents/incident-1": return json({ incident, history: [] });
        case "/api/v1/security/settings": return json(settings);
        default: return json({ items: [], nextCursor: null });
      }
    });
    return seen;
  }
  const titles = () => Array.from(document.querySelectorAll(".record-list .title")).map((node) => node.textContent);

  it("lists only security items under Needs attention and acknowledges with a reason and the stored version", async () => {
    const seen = stub();
    render(wrap(<SecurityIncidents machineId="" />));
    const list = await screen.findByRole("list", { name: s.overview.attention.title });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByText(/檔案完整性有變更/)).toBeTruthy();
    await userEvent.click(within(list).getByRole("button", { name: sec.acknowledge }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: sec.acknowledge });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(sec.ui.ack.reason), "Reviewed legitimate update");
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(confirm);
    await waitFor(() => expect(seen.some((r) => r.method === "PUT")).toBe(true));
    const put = seen.find((r) => r.method === "PUT");
    expect(put?.url.pathname).toBe("/api/v1/security/incidents/incident-1/handling");
    expect(put).toMatchObject({ match: '"0"', body: { action: "acknowledge", reason: "Reviewed legitimate update" } });
  });
  it("says so when nothing needs attention", async () => {
    stub({ "GET /attention": () => json({ generatedAt: "2026-11-05T00:00:00Z", items: [otherItem], truncated: false }) });
    render(wrap(<SecurityIncidents machineId="" />));
    expect(await screen.findByText(sec.ui.attention.empty)).toBeTruthy();
  });
  it("folds each condition into one translated row with its tag and counts", async () => {
    const seen = stub();
    render(wrap(<SecurityIncidents machineId="" />));
    await waitFor(() => expect(titles()).toHaveLength(3));
    // Firing conditions first, then the most recently active.
    expect(titles()).toEqual(["檔案完整性有變更（AIDE）", "收集器讀取 audit 延遲", "LCM 部署時修改了systemd 設定"]);
    const rows = Array.from(document.querySelectorAll(".record-list > li"));
    expect(rows[0]?.textContent).toContain(sec.ui.records.tags.important);
    expect(rows[1]?.textContent).toContain(sec.ui.records.tags.routine);
    expect(rows[1]?.textContent).toContain(sec.ui.records.countsBoth(4, 40));
    expect(rows[2]?.textContent).toContain(sec.ui.records.tags.expected);
    // The default window is the last seven days.
    const groups = seen.find((r) => r.url.pathname.endsWith("incident-groups"));
    const span = Date.now() - Date.parse(groups?.url.searchParams.get("from") ?? "");
    expect(span).toBeGreaterThan(6.9 * 86_400_000);
    expect(span).toBeLessThan(7.1 * 86_400_000);
  });
  it("narrows the records with the tier chips", async () => {
    stub();
    render(wrap(<SecurityIncidents machineId="" />));
    await waitFor(() => expect(titles()).toHaveLength(3));
    await userEvent.click(screen.getByRole("button", { name: new RegExp(sec.ui.records.chips.important) }));
    expect(titles()).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(sec.ui.records.chips.routine) }));
    expect(titles()).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(sec.ui.records.chips.all) }));
    expect(titles()).toHaveLength(3);
  });
  it("opens a group to its own incidents only", async () => {
    const seen = stub();
    render(wrap(<SecurityIncidents machineId="" />));
    await waitFor(() => expect(titles()).toHaveLength(3));
    const row = document.querySelectorAll(".record-list > li")[1] as HTMLElement;
    expect(within(row).queryByRole("link", { name: sec.ui.attention.view })).toBeNull();
    await userEvent.click(within(row).getByText(/收集器讀取 audit 延遲/));
    // Only the incident with the group's fingerprint is listed; the other condition's one is filtered out.
    const view = await within(row).findAllByRole("link", { name: sec.ui.attention.view });
    expect(view).toHaveLength(1);
    expect(view[0]?.getAttribute("href")).toContain("incident=incident-a");
    const list = seen.filter((r) => r.url.pathname === "/api/v1/security/incidents").at(-1);
    expect(Object.fromEntries(list?.url.searchParams ?? [])).toMatchObject({ source: "collector", service: "__unassigned__" });
    expect(list?.url.searchParams.has("from")).toBe(true);
  });
  it("applies the advanced filters to the records and keeps them in the URL", async () => {
    stub();
    render(wrap(<SecurityIncidents machineId="" />));
    await waitFor(() => expect(titles()).toHaveLength(3));
    await userEvent.selectOptions(screen.getByLabelText(sec.source), "collector");
    await waitFor(() => expect(titles()).toEqual(["收集器讀取 audit 延遲"]));
    await userEvent.selectOptions(screen.getByLabelText(sec.source), "");
    await userEvent.selectOptions(screen.getByLabelText(sec.state), "firing");
    await waitFor(() => expect(titles()).toHaveLength(1));
    await userEvent.selectOptions(screen.getByLabelText(sec.state), "ended");
    await waitFor(() => expect(titles()).toHaveLength(1));
    expect(titles()[0]).toBe("LCM 部署時修改了systemd 設定");
  });
  it("sends a chosen time range to the groups endpoint and rejects a reversed one", async () => {
    const seen = stub();
    render(wrap(<SecurityIncidents machineId="" />));
    await waitFor(() => expect(titles()).toHaveLength(3));
    fireEvent.change(screen.getByLabelText(sec.from), { target: { value: "2026-11-01T10:00" } });
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("incident-groups") && Date.parse(r.url.searchParams.get("from") ?? "") === new Date("2026-11-01T10:00").getTime())).toBe(true));
    const reads = seen.length;
    fireEvent.change(screen.getByLabelText(sec.to), { target: { value: "2026-10-01T10:00" } });
    expect(await screen.findByText(sec.filterInvalid)).toBeTruthy();
    expect(seen).toHaveLength(reads);
  });
  it("tags groups by tier and filters them by source, service and state", () => {
    expect(groupTag(backlog)).toBe("routine");
    expect(groupTag(aideGroup)).toBe("important");
    expect(groupTag(lcmChange)).toBe("expected");
    expect(groupTag({ tier: "record", fingerprint: "probe" })).toBe("routine");
    expect(matchesFilter(backlog, { service: "__unassigned__" })).toBe(true);
    expect(matchesFilter({ ...backlog, service: "web" }, { service: "__unassigned__" })).toBe(false);
    expect(matchesFilter({ ...backlog, service: "web" }, { service: "we" })).toBe(true);
    expect(matchesFilter(backlog, { state: "firing" })).toBe(false);
    expect(matchesFilter(aideGroup, { state: "firing", machineId: "machine-1" })).toBe(true);
    expect(matchesFilter(aideGroup, { machineId: "machine-2" })).toBe(false);
  });

  it("opens the incident of a deep link with its translated title, tier and state", async () => {
    stub();
    render(wrap(<SecurityIncidents machineId="" />, "/security/incidents?incident=incident-1"));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("heading", { name: "檔案完整性有變更（AIDE）" })).toBeTruthy();
    expect(within(dialog).getByText(sec.ui.tier.immediate)).toBeTruthy();
    expect(within(dialog).getByText(new RegExp(secLabels.state.firing))).toBeTruthy();
    // The delivery state is hidden when it is the normal one; the collector's English summary is under the technical details.
    expect(within(dialog).queryByText(secLabels.delivery.sent)).toBeNull();
    expect(within(dialog).getByText("Integrity differs").closest("details")).not.toBeNull();
  });
  it("shows an ended incident as ended, a failed delivery and a sustained tier explanation", async () => {
    const ended: Incident = { ...incident, state: "ended", endedAt: "2026-11-03T01:00:00Z", tier: "sustained", delivery: "failed" };
    stub({ "GET /security/incidents/incident-1": () => json({ incident: ended, history: [] }) });
    render(wrap(<SecurityIncidents machineId="" />, "/security/incidents?incident=incident-1"));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(new RegExp(secLabels.state.ended))).toBeTruthy();
    expect(within(dialog).queryByText(new RegExp(secLabels.state.firing))).toBeNull();
    expect(within(dialog).getByText(sec.ui.tier.sustained(sec.ui.duration(900)))).toBeTruthy();
    expect(within(dialog).getByText(secLabels.delivery.failed)).toBeTruthy();
  });
  it("requires a reason and acknowledges with quoted version without resolving detection", async () => {
    const seen: { body: unknown; match: string | null }[] = [];
    vi.stubGlobal("fetch", async (request: Request) => { seen.push({ body: await request.json(), match: request.headers.get("If-Match") }); return json({ ...incident.handling, version: 1, acknowledged: true }); });
    render(wrap(<HandlingForm incident={incident} />));
    const button = screen.getByRole("button", { name: sec.saveHandling }); expect((button as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText(sec.reason), "Reviewed legitimate update"); await userEvent.click(button);
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual({ match: '"0"', body: { action: "acknowledge", reason: "Reviewed legitimate update" } });
  });
  it("confirms a save prominently and clears it when the form is edited", async () => {
    vi.stubGlobal("fetch", async () => json({ ...incident.handling, version: 1, acknowledged: true }));
    render(wrap(<HandlingForm incident={incident} />));
    expect(screen.getByText(sec.ui.handling.help.acknowledge)).toBeTruthy();
    await userEvent.type(screen.getByLabelText(sec.reason), "Known deployment");
    await userEvent.click(screen.getByRole("button", { name: sec.saveHandling }));
    const status = await screen.findByRole("status");
    expect(status.className).toContain("banner ok");
    expect(status.textContent).toContain(sec.ui.handling.done.acknowledge);
    expect((screen.getByLabelText(sec.reason) as HTMLInputElement).value).toBe("");
    await userEvent.type(screen.getByLabelText(sec.reason), "x");
    expect(screen.queryByRole("status")).toBeNull();
  });
  it("offers only the actions that change something", () => {
    const now = Date.parse("2026-11-02T02:00:00Z");
    expect(availableActions(incident.handling, now)).toEqual(["acknowledge", "note", "silence"]);
    const acknowledged = { ...incident.handling, acknowledged: true };
    expect(availableActions(acknowledged, now)).toEqual(["note", "silence"]);
    expect(availableActions({ ...acknowledged, silenceUntil: "2026-11-02T03:00:00Z" }, now)).toEqual(["note", "silence", "unsilence"]);
    expect(availableActions({ ...acknowledged, silenceUntil: "2026-11-02T01:00:00Z" }, now)).toEqual(["note", "silence"]);
    render(wrap(<HandlingForm incident={{ ...incident, handling: acknowledged }} />));
    const options = within(screen.getByLabelText(sec.ui.handling.label)).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual([sec.ui.handling.actions.note, sec.ui.handling.actions.silence]);
  });
  it("does not silently replace the reviewed handling version after another update", async () => {
    const view = render(wrap(<HandlingForm incident={incident} />));
    await userEvent.type(screen.getByLabelText(sec.reason), "Review in progress");
    view.rerender(wrap(<HandlingForm incident={{ ...incident, handling: { ...incident.handling, version: 1 } }} />));
    expect(screen.getByText(sec.conflict)).toBeTruthy(); expect((screen.getByRole("button", { name: sec.saveHandling }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("traffic observations", () => {
  const point = (start: string, requests: number, sum: number): TrafficPoint => ({ windowStart: start, windowEnd: new Date(Date.parse(start) + 60_000).toISOString(), requests, requestTimeSumMs: sum, requestTimeMaxMs: 40, status429: 0, status5xx: 0, dryRunHits: 0, requestBytes: 100, responseBytes: 200, averageMs: requests ? sum / requests : 0, requestsPerSecond: requests / 60, observedWindows: 1, observedSeconds: 60 });
  it("weights average latency by requests", () => {
    const points = [point("2026-11-02T00:00:00Z", 1, 10), point("2026-11-02T00:01:00Z", 9, 360), point("2026-11-02T00:03:00Z", 0, 0)];
    expect(trafficTotals(points).averageMs).toBe(37);
    expect(trafficTotals([]).averageMs).toBeNull();
  });
  it("shows times and sizes in units and the newest period first", () => {
    const points = [
      { ...point("2026-11-02T00:00:00Z", 1, 10), responseBytes: 2048, observedSeconds: 60 },
      { ...point("2026-11-02T00:05:00Z", 2, 3_000_000), responseBytes: 0, observedSeconds: 150 },
    ];
    render(wrap(<TrafficDisplay data={{ items: points, from: "2026-11-02T00:00:00Z", to: "2026-11-02T00:10:00Z", bucketSeconds: 300 }} />));
    expect(screen.getAllByText("2.0 KiB").length).toBeGreaterThan(0);
    expect(screen.getAllByText("25m").length).toBeGreaterThan(0);
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]?.textContent).toContain("50%");
    expect(rows[1]?.textContent).toContain("20%");
    expect(coverage(400, 300)).toBe("100%");
  });
  it("shows no observation as unknown instead of successful zero", () => {
    render(wrap(<TrafficDisplay data={{ items: [], from: "2026-11-02T00:00:00Z", to: "2026-11-02T01:00:00Z", bucketSeconds: 60 }} />));
    expect(screen.getByText(sec.noTraffic)).toBeTruthy(); expect(screen.queryByText(sec.requests)).toBeNull();
  });
});

describe("notification operations", () => {
  it("shows persisted notification version history and actor reasons", async () => {
    vi.stubGlobal("fetch", async () => json({ items: [{ version: 3, actor: "operator", at: "2026-11-02T01:00:00Z", reason: "Reviewed notification scope", notificationsEnabled: true, preset: "important", graceSeconds: 900, cooldownSeconds: 900, minimumSeverity: "warning" }] }));
    render(wrap(<SettingsHistory />));
    expect(await screen.findByText("Reviewed notification scope")).toBeTruthy(); expect(screen.getByText("operator")).toBeTruthy();
  });
  it("uses the reviewed settings version and a structured body", async () => {
    let body: unknown; let match: string | null = null;
    vi.stubGlobal("fetch", async (request: Request) => { body = await request.json(); match = request.headers.get("If-Match"); return json({ ...settings, version: 4 }); });
    render(wrap(<SettingsForm settings={settings} />));
    await userEvent.type(screen.getByLabelText(sec.reason), "Reduce repeated warnings"); await userEvent.click(screen.getByRole("button", { name: sec.saveSettings }));
    await waitFor(() => expect(body).toMatchObject({ reason: "Reduce repeated warnings", cooldownSeconds: 900, preset: "important", graceSeconds: 900 })); expect(match).toBe('"3"');
  });
  it("shows each preset's own settings and sends the chosen preset with them", async () => {
    let body: unknown;
    vi.stubGlobal("fetch", async (request: Request) => { body = await request.json(); return json({ ...settings, version: 4 }); });
    render(wrap(<SettingsForm settings={settings} />));
    expect(screen.queryByLabelText(sec.cooldown)).toBeNull();
    fireEvent.change(screen.getByLabelText(sec.ui.notify.grace), { target: { value: "1800" } });
    await userEvent.click(screen.getByRole("radio", { name: new RegExp(sec.ui.notify.presets.all) }));
    expect(screen.getByLabelText(sec.cooldown)).toBeTruthy();
    expect(screen.queryByLabelText(sec.ui.notify.grace)).toBeNull();
    await userEvent.type(screen.getByLabelText(sec.reason), "Notify everything"); await userEvent.click(screen.getByRole("button", { name: sec.saveSettings }));
    await waitFor(() => expect(body).toMatchObject({ preset: "all", graceSeconds: 1800, minimumSeverity: "info", cooldownSeconds: 900, notificationsEnabled: true }));
  });
  it("refuses a grace period outside 60 to 86400 seconds", async () => {
    render(wrap(<SettingsForm settings={settings} />));
    await userEvent.type(screen.getByLabelText(sec.reason), "Short grace");
    const save = screen.getByRole("button", { name: sec.saveSettings }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    for (const value of ["59", "86401"]) { fireEvent.change(screen.getByLabelText(sec.ui.notify.grace), { target: { value } }); expect(save.disabled).toBe(true); }
    fireEvent.change(screen.getByLabelText(sec.ui.notify.grace), { target: { value: "60" } }); expect(save.disabled).toBe(false);
  });
  it("respects root disable and unconfigured destination", () => {
    render(wrap(<SettingsForm settings={{ ...settings, rootEnabled: false, notificationConfigured: false, notificationChannels: [] }} />));
    expect(screen.getByText(sec.rootDisabled)).toBeTruthy(); expect(screen.getByText(new RegExp(sec.ui.notify.destinationOff))).toBeTruthy(); expect((screen.getByRole("button", { name: sec.saveSettings }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("names every configured channel and links to the channel docs", () => {
    render(wrap(<SettingsForm settings={{ ...settings, notificationChannels: ["konata", "webhook"] }} />));
    expect(screen.getByText(new RegExp(`${sec.ui.notify.destinationOn} ${sec.ui.notify.channels.konata}${s.punct.list}${sec.ui.notify.channels.webhook}$`))).toBeTruthy();
    expect(screen.queryByText(new RegExp(sec.ui.notify.destinationOff))).toBeNull();
    expect((screen.getByRole("link", { name: sec.ui.notify.destinationLink }) as HTMLAnchorElement).href).toContain("security.md#notification-channels");
  });
  it("persists test identity before a lost POST response and queries it after remount", async () => {
    const posts: string[] = []; const reads: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => { if (request.method === "POST") { const body = await request.json() as { requestId: string }; posts.push(body.requestId); throw new Error("Lost response"); } reads.push(new URL(request.url).pathname); return json({ requestId: posts[0], incidentId: "test-1", state: "resolved", pending: false }); });
    const view = render(wrap(<NotificationTest settings={settings} />));
    await userEvent.type(screen.getByLabelText(sec.reason), "Acceptance check"); await userEvent.click(screen.getByRole("checkbox")); await userEvent.click(screen.getByRole("button", { name: sec.test }));
    await waitFor(() => expect(posts).toHaveLength(1)); view.unmount();
    render(wrap(<NotificationTest settings={settings} />));
    expect(await screen.findByText(new RegExp(sec.testState))).toBeTruthy(); expect(reads.some((path) => path.endsWith(posts[0]!))).toBe(true); expect(posts).toHaveLength(1);
  });
  it("does not send a notification when attempt persistence fails", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); render(wrap(<NotificationTest settings={settings} />));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Blocked"); });
    await userEvent.type(screen.getByLabelText(sec.reason), "Acceptance check"); await userEvent.click(screen.getByRole("checkbox")); await userEvent.click(screen.getByRole("button", { name: sec.test }));
    expect(screen.getByText(sec.storageError)).toBeTruthy(); expect(fetch).not.toHaveBeenCalled();
  });
});

describe("host controls", () => {
  it("shows setup guidance for an unconfigured host and stops polling it", async () => {
    const unconfigured: HostStatus = { ...host, configured: false, available: false, machineId: "", reason: "not configured" };
    const fetch = vi.fn(async () => json(unconfigured)); vi.stubGlobal("fetch", fetch);
    render(wrap(<SecurityHost />));
    expect(await screen.findByText(sec.hostNotConfigured)).toBeTruthy();
    expect(screen.getByRole("link", { name: sec.hostSetupLink }).getAttribute("href")).toContain("docs/host-components.md#security-component");
    expect(screen.queryByRole("button", { name: sec.ui.host.change })).toBeNull();
    const interval = hostStatusQuery().refetchInterval as (query: { state: { data?: HostStatus } }) => number | false;
    expect(interval({ state: { data: unconfigured } })).toBe(false);
    expect(interval({ state: { data: host } })).toBeGreaterThan(0);
    expect(interval({ state: {} })).toBeGreaterThan(0);
  });
  it("answers the three host questions and folds healthy collection sources into one line", async () => {
    const health = { "input:audit": { problem: false }, "input:nginx": { problem: false }, "stale:aide": { problem: false } };
    vi.stubGlobal("fetch", async () => json({ ...host, aide: { ...host.aide, result: "changed", nextRunAt: "2026-11-06T04:28:00Z" }, nginx: { ...host.nginx, mode: "dry-run" }, collector: { ...host.collector, health } }));
    render(wrap(<SecurityHost />));
    expect(await screen.findByText(sec.ui.host.auditOk)).toBeTruthy();
    expect(screen.getByText(sec.ui.host.aideChanged)).toBeTruthy();
    expect(screen.getByText(sec.ui.host.nginxObserve)).toBeTruthy();
    expect(screen.getByText(sec.ui.host.collectionOk(3))).toBeTruthy();
    // The raw health JSON only exists under the technical details.
    // Every source with its state is listed only under the technical details.
    const sources = screen.getByText(sec.collectionHealth).closest("details")!;
    expect(sources.parentElement?.closest("details")?.querySelector("summary")?.textContent).toBe(s.common.technicalDetails);
    expect(within(sources).getByText(sec.ui.host.healthKinds.input!("audit"))).toBeTruthy();
  });
  it("lists only the failing collection sources, explained", async () => {
    const health = { "input:audit": { problem: false }, "backlog:nginx": { problem: true }, "audit:loss": { problem: true } };
    vi.stubGlobal("fetch", async () => json({ ...host, audit: { ...host.audit, lost: 4 }, collector: { ...host.collector, health } }));
    render(wrap(<SecurityHost />));
    const line = (await screen.findByText(sec.ui.host.collectionProblems(2, 3))).closest("details")!;
    expect(within(line).getByText(sec.ui.host.healthKinds.backlog!("nginx"))).toBeTruthy();
    expect(within(line).getByText(sec.ui.host.healthKeys["audit:loss"]!)).toBeTruthy();
    expect(within(line).queryByText(sec.ui.host.healthKinds.input!("audit"))).toBeNull();
    expect(within(line).getByText(sec.ui.host.collectionHelp)).toBeTruthy();
    expect(screen.getByText(sec.ui.host.auditLostValue)).toBeTruthy();
  });
  it("shows each component with its settings on one line each and edits one in a dialog that ends in the preview", async () => {
    const all = ["aide.schedule", "audit.profile", "aide.check", "nginx.configure", "baseline.request"].map((action) => ({ action, enabled: true, reason: "" }));
    let previewed: unknown = null;
    vi.stubGlobal("fetch", async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/operations")) return json({ items: [], nextCursor: null });
      if (path.endsWith("/preview")) { previewed = await request.json(); return json({ requestId: "r-1", action: "aide.schedule", previewHash: "h", expiresAt: new Date(Date.now() + 300000).toISOString(), changes: {}, requiresLocalApproval: false }); }
      return json({ ...host, capabilities: all, nginx: { ...host.nginx, limits: [{ category: "public", rate: "10r/s", burst: 20, connections: 30 }] } });
    });
    render(wrap(<SecurityHost />));
    expect(await screen.findByText(sec.ui.host.scheduleValue("04:20"))).toBeTruthy();
    expect(screen.queryByLabelText(sec.reason)).toBeNull();
    expect(screen.getAllByRole("button", { name: sec.ui.host.change })).toHaveLength(2);
    expect(screen.getByRole("button", { name: sec.ui.host.adjust })).toBeTruthy();
    expect(screen.getByRole("button", { name: sec.ui.host.checkNow })).toBeTruthy();
    expect(screen.getByRole("button", { name: sec.ui.host.requestUpdate })).toBeTruthy();
    // The AIDE profile list has no optional item, so only the schedule and the audit profiles can change.
    await userEvent.click(screen.getAllByRole("button", { name: sec.ui.host.change })[1]!);
    const dialog = screen.getByRole("dialog", { name: sec.ui.host.titles["aide.schedule"] });
    const hour = within(dialog).getByLabelText(sec.hour);
    await userEvent.clear(hour); await userEvent.type(hour, "5");
    await userEvent.type(within(dialog).getByLabelText(sec.reason), "Quieter hour");
    await userEvent.click(within(dialog).getByRole("button", { name: sec.preview }));
    expect(await screen.findByRole("dialog", { name: sec.previewTitle })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: sec.ui.host.titles["aide.schedule"] })).toBeNull();
    expect(previewed).toMatchObject({ action: "aide.schedule", settings: { hour: 5, minute: 20 }, reason: "Quieter hour", expectedDigest: "digest-1" });
  });
  it("keeps the editor and its input when the preview fails", async () => {
    vi.stubGlobal("fetch", async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/operations")) return json({ items: [], nextCursor: null });
      if (path.endsWith("/preview")) return json({ error: { code: "invalid", message: "Preview refused" } }, 400);
      return json(host);
    });
    render(wrap(<SecurityHost />));
    await userEvent.click(await screen.findByRole("button", { name: sec.ui.host.checkNow }));
    const dialog = screen.getByRole("dialog", { name: sec.ui.host.titles["aide.check"] });
    await userEvent.type(within(dialog).getByLabelText(sec.reason), "Manual inspection");
    await userEvent.click(within(dialog).getByRole("button", { name: sec.preview }));
    expect(await within(dialog).findByText(/Preview refused/)).toBeTruthy();
    expect((within(dialog).getByLabelText(sec.reason) as HTMLInputElement).value).toBe("Manual inspection");
  });
  it("folds the operation history into one latest line", async () => {
    const operation = { id: "op-1", seq: 1, action: "baseline.request", state: "succeeded", reason: "Rebuild", actor: "operator", createdAt: "2026-11-14T01:00:00Z", updatedAt: "2026-11-14T01:00:00Z", result: "", error: "", previewHash: "", effectiveDigest: "" };
    vi.stubGlobal("fetch", async (request: Request) => (new URL(request.url).pathname.endsWith("/operations") ? json({ items: [operation], nextCursor: null }) : json(host)));
    render(wrap(<SecurityHost />));
    expect((await screen.findAllByText(new RegExp(sec.ui.host.actions["baseline.request"]!))).length).toBeGreaterThan(0);
    expect((await screen.findByText(sec.operations)).closest("details")?.className).toBe("operations");
  });
  it("shows helper absence once and opens no form", async () => {
    vi.stubGlobal("fetch", async (request: Request) => (new URL(request.url).pathname.endsWith("/operations") ? json({ items: [], nextCursor: null }) : json({ ...host, available: false, reason: "Helper not installed" })));
    render(wrap(<SecurityHost />));
    expect(await screen.findByText(/Helper not installed/)).toBeTruthy();
    expect(screen.getAllByText(/Helper not installed/)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: sec.ui.host.checkNow })).toBeNull();
    expect(screen.queryByLabelText(sec.reason)).toBeNull();
  });
  it("explains a refused setting in words instead of offering a button", async () => {
    const refused = "No optional profiles have been approved by the local administrator.";
    const capabilities = [{ action: "nginx.configure", enabled: false, reason: "Nginx traffic observation is not installed on this host." }, { action: "audit.profile", enabled: false, reason: refused }, { action: "aide.schedule", enabled: true, reason: "" }];
    vi.stubGlobal("fetch", async (request: Request) => (new URL(request.url).pathname.endsWith("/operations") ? json({ items: [], nextCursor: null }) : json({ ...host, capabilities, audit: { ...host.audit, profiles: [{ name: "core", enabled: true, required: true }] } })));
    render(wrap(<SecurityHost />));
    expect(await screen.findByText(sec.ui.host.helperReasons["Nginx traffic observation is not installed on this host."]!)).toBeTruthy();
    // Fixed profiles need no button and no explanation.
    expect(screen.queryByText(sec.ui.host.helperReasons[refused]!)).toBeNull();
    expect(screen.queryByText(refused)).toBeNull();
    // Only the schedule remains changeable; scan and baseline are refused by the fixture's missing capabilities.
    expect(screen.getAllByRole("button", { name: sec.ui.host.change })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: sec.ui.host.adjust })).toBeNull();
  });
  it("keeps required profiles enabled and reports the whole profile list", async () => {
    const onChange = vi.fn(); render(<ProfileFields profiles={host.audit.profiles} onChange={onChange} />);
    expect((screen.getByRole("checkbox", { name: /core/ }) as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: /optional/ }));
    expect(onChange).toHaveBeenLastCalledWith({ profiles: [{ name: "core", enabled: true }, { name: "optional", enabled: false }] });
  });
  it("requires preview acknowledgement then persists and reuses the operation identity", async () => {
    const applied: unknown[] = []; let previewId = "";
    vi.stubGlobal("fetch", async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/preview")) { const body = await request.json() as { requestId: string }; previewId = body.requestId; return json({ requestId: previewId, action: "aide.check", previewHash: "preview-1", expiresAt: new Date(Date.now() + 300000).toISOString(), changes: { scan: true }, requiresLocalApproval: false }); }
      if (path.endsWith("/apply")) { applied.push(await request.json()); return json({ id: previewId, action: "aide.check", state: "running" }); }
      if (path.endsWith("/operations")) return json({ items: [], nextCursor: null });
      return json({ id: previewId, action: "aide.check", state: "running", reason: "Manual inspection" });
    });
    render(wrap(<HostActions host={host}>{(begin, busy) => <button disabled={busy} onClick={() => void begin("aide.check", {}, "Manual inspection")}>Start preview</button>}</HostActions>));
    await userEvent.click(screen.getByRole("button", { name: "Start preview" }));
    const button = await screen.findByRole("button", { name: sec.applyHost }); expect((button as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox")); await userEvent.click(button);
    await waitFor(() => expect(applied).toHaveLength(1)); expect(applied[0]).toMatchObject({ requestId: previewId, previewHash: "preview-1", reason: "Manual inspection" });
    expect(JSON.parse(localStorage.getItem("lcm:security:host-attempt:machine-1")!)).toMatchObject({ requestId: previewId });
  });
});
