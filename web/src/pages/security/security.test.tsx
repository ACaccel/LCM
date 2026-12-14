import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostStatusQuery } from "../../api/security";
import type { HostStatus, Incident, IncidentGroup, SecuritySettings, SecurityStatus, TrafficPoint } from "../../api/security";
import { HandlingForm, auditLink, availableActions, incidentKind, incidentMeaning } from "./incident-details";
import { incidentStatus, needsHandling } from "./incident-status";
import { SecurityIncidents, groupTag, matchesFilter, tagText } from "./incidents";
import { SecurityStatusLine, summarizeStatus } from "./status";
import { ProfileFields, SecurityHost, healthAdvice, limitMode } from "./controls";
import { HostActions } from "./host-actions";
import { NotificationTest, SettingsHistory, SettingsLines, scopeText, settingText, testOutcome } from "./notifications";
import { coverage, percent, trafficTotals, TrafficDisplay } from "./traffic";
import { Lines } from "../../components/layout-blocks";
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
  it("shows only the queue counters that are not zero, under Details", async () => {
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
    expect(screen.queryByText(sec.failed)).toBeNull();
  });
  it("has no Details at all while every counter is zero", async () => {
    vi.stubGlobal("fetch", async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/security/status")) return json(status);
      if (path.endsWith("/security/settings")) return json(settings);
      return json(live);
    });
    render(wrap(<SecurityStatusLine />));
    expect(await screen.findByText(sec.ui.status.ok)).toBeTruthy();
    expect(screen.queryByText(sec.ui.status.details)).toBeNull();
  });
});

describe("incident status", () => {
  const now = Date.parse("2026-11-02T02:00:00Z");
  const at = (patch: Partial<Incident>) => ({ ...incident, ...patch });
  const ack = { ...incident.handling, acknowledged: true };
  it("shows severity colour and word while something is left to do, with the state as a plain word", () => {
    expect(incidentStatus(at({ severity: "critical" }), 900, now)).toMatchObject({ open: true, tone: "bad", done: false, text: `${s.overview.attention.severities.critical} · ${sec.ui.state.firing}` });
    expect(incidentStatus(at({ severity: "info" }), 900, now)).toMatchObject({ open: true, tone: "warn", word: s.overview.attention.severities.warning });
    // An ended one-shot change still needs a look until it is acknowledged: red, not a green check.
    expect(incidentStatus(at({ severity: "critical", state: "ended", endedAt: "2026-11-02T01:30:00Z" }), 900, now)).toMatchObject({ open: true, tone: "bad", done: false, note: sec.ui.state.endedOpen });
  });
  it("turns green only when nothing is left to do", () => {
    expect(incidentStatus(at({ state: "ended", handling: ack }), 900, now)).toMatchObject({ open: false, tone: "ok", done: true, note: sec.ui.state.acknowledged });
    expect(incidentStatus(at({ state: "resolved", tier: "sustained" }), 900, now)).toMatchObject({ open: false, tone: "ok", done: true, word: secLabels.state.resolved });
    expect(incidentStatus(at({ state: "ended", tier: "sustained" }), 900, now)).toMatchObject({ tone: "ok", done: true });
  });
  it("keeps a firing incident that is not on the attention list grey, with the reason", () => {
    expect(incidentStatus(at({ tier: "record" }), 900, now)).toMatchObject({ open: false, tone: "idle", done: false, word: sec.ui.state.firing, note: sec.ui.state.recordOnly });
    expect(incidentStatus(at({ tier: "sustained", openedAt: "2026-11-02T01:55:00Z" }), 900, now).note).toBe(sec.ui.state.waiting(sec.ui.duration(900)));
    expect(incidentStatus(at({ handling: ack }), 900, now).note).toBe(sec.ui.state.acknowledged);
    expect(incidentStatus(at({ handling: { ...incident.handling, silenceUntil: "2026-11-02T03:00:00Z" } }), 900, now).note).toBe(sec.ui.state.silenced);
  });
  it("follows the server's attention rule", () => {
    expect(needsHandling(at({ tier: "sustained", openedAt: "2026-11-02T01:30:00Z" }), 900, now)).toBe(true);
    expect(needsHandling(at({ tier: "sustained", openedAt: "2026-11-02T01:50:00Z" }), 900, now)).toBe(false);
    expect(needsHandling(at({ tier: "record" }), 900, now)).toBe(false);
    expect(needsHandling(at({ state: "ended" }), 900, now)).toBe(true);
    expect(needsHandling(at({ state: "ended", tier: "sustained" }), 900, now)).toBe(false);
    expect(needsHandling(at({ state: "resolved" }), 900, now)).toBe(false);
    expect(needsHandling(at({ handling: { ...incident.handling, silenceUntil: "2026-11-02T01:00:00Z" } }), 900, now)).toBe(true);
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
    // The dot never stands alone: the severity is written next to it.
    expect(within(list).getByText(s.overview.attention.severities.warning!)).toBeTruthy();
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
    expect(rows[1]?.textContent).toContain(sec.ui.records.tags.sustained);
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
    const groupReads = () => seen.filter((r) => r.url.pathname.endsWith("incident-groups")).length;
    const reads = groupReads();
    fireEvent.change(screen.getByLabelText(sec.to), { target: { value: "2026-10-01T10:00" } });
    expect(await screen.findByText(sec.filterInvalid)).toBeTruthy();
    expect(groupReads()).toBe(reads);
  });
  it("tags groups by tier and filters them by source, service and state", () => {
    expect(groupTag(backlog)).toBe("routine");
    expect(groupTag(aideGroup)).toBe("important");
    expect(groupTag(lcmChange)).toBe("expected");
    expect(groupTag({ tier: "record", fingerprint: "probe" })).toBe("routine");
    // The tag says when the condition notifies, so nobody has to know what "routine" means.
    expect(tagText(aideGroup)).toBe("important");
    expect(tagText(backlog)).toBe("sustained");
    expect(tagText(lcmChange)).toBe("expected");
    expect(tagText({ tier: "record", fingerprint: "probe" })).toBe("record");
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
    expect(within(dialog).getByText(sec.ui.tier.immediate, { exact: false })).toBeTruthy();
    // While it still needs handling it shows its severity colour and word, with the state as a plain word.
    const state = within(dialog).getByText(`${s.overview.attention.severities.warning} · ${sec.ui.state.firing}`);
    expect(state.closest(".state-summary")?.querySelector(".dot")?.className).toContain("d-warn");
    // The delivery state is hidden when it is the normal one; the collector's English summary is under the technical details.
    expect(within(dialog).queryByText(secLabels.delivery.sent)).toBeNull();
    expect(within(dialog).getByText("Integrity differs").closest("details")).not.toBeNull();
  });
  it("lets the operator decide without opening anything: meaning, evidence and the handling form are all open", async () => {
    stub({ "GET /security/incidents/incident-1": () => json({ incident: { ...incident, detail: { code: "security.aideDetail", params: { changed: "true" }, message: "files modified" } }, history: [] }) });
    render(wrap(<SecurityIncidents machineId="" />, "/security/incidents?incident=incident-1"));
    const dialog = await screen.findByRole("dialog");
    const meaning = await within(dialog).findByText(sec.ui.incident.kinds.aideChanged!);
    expect(meaning.closest("details")).toBeNull();
    expect(within(dialog).getByText(secLabels.source.aide)).toBeTruthy();
    expect(within(dialog).getByText(sec.occurrences).closest("details")).toBeNull();
    const save = within(dialog).getByRole("button", { name: sec.saveHandling });
    expect(save.closest("details")).toBeNull();
    // The two columns are siblings, so a narrow screen can stack them.
    expect(dialog.querySelector(".incident-view")?.children).toHaveLength(2);
    // Only raw ids are folded.
    expect(within(dialog).getByText("incident-1").closest("details")).not.toBeNull();
  });
  it("explains each incident kind and falls back to a generic sentence", () => {
    const title = (code: string) => ({ code, params: {}, message: "" });
    expect(incidentKind({ source: "aide", fingerprint: "integrity", title: title("security.aideError") })).toBe("aideError");
    expect(incidentKind({ source: "aide", fingerprint: "integrity", title: title("security.aideChanged") })).toBe("aideChanged");
    expect(incidentKind({ source: "auditd", fingerprint: "change:systemd:lcm", title: title("") })).toBe("auditLcm");
    expect(incidentKind({ source: "auditd", fingerprint: "change:ssh", title: title("") })).toBe("auditChange");
    expect(incidentKind({ source: "collector", fingerprint: "backlog:audit", title: title("") })).toBe("collectorService");
    expect(incidentKind({ source: "collector", fingerprint: "rotation:audit", title: title("") })).toBe("collectorGap");
    expect(incidentKind({ source: "collector", fingerprint: "audit:loss", title: title("") })).toBe("auditLoss");
    expect(incidentKind({ source: "collector", fingerprint: "notification-test:r1", title: title("") })).toBe("test");
    expect(incidentKind({ source: "nginx", fingerprint: "limit-observation:web:auth", title: title("") })).toBe("nginxLimit");
    expect(incidentKind({ source: "nginx", fingerprint: "server-error:web:api", title: title("") })).toBe("nginxErrors");
    expect(incidentKind({ source: "machine", fingerprint: "resource-pressure", title: title("") })).toBe("resourcePressure");
    expect(incidentKind({ source: "service", fingerprint: "health", title: title("") })).toBe("serviceHealth");
    const unknown = { source: "nginx" as const, fingerprint: "something-new", title: title("") };
    expect(incidentMeaning(unknown)).toBe(sec.ui.incident.kinds.other);
  });
  it("shows an ended incident as ended, a failed delivery and a sustained tier explanation", async () => {
    const ended: Incident = { ...incident, state: "ended", endedAt: "2026-11-03T01:00:00Z", tier: "sustained", delivery: "failed" };
    stub({ "GET /security/incidents/incident-1": () => json({ incident: ended, history: [] }) });
    render(wrap(<SecurityIncidents machineId="" />, "/security/incidents?incident=incident-1"));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(new RegExp(secLabels.state.ended))).toBeTruthy();
    expect(within(dialog).queryByText(new RegExp(secLabels.state.firing))).toBeNull();
    expect(within(dialog).getByText(sec.ui.tier.sustained(sec.ui.duration(900)), { exact: false })).toBeTruthy();
    expect(within(dialog).getByText(secLabels.delivery.failed)).toBeTruthy();
  });
  it("shows an ended but unconfirmed critical change in red with its state, as the attention list does", async () => {
    const ended: Incident = { ...incident, state: "ended", severity: "critical", endedAt: "2026-11-03T01:00:00Z", tier: "immediate" };
    stub({ "GET /security/incidents/incident-1": () => json({ incident: ended, history: [] }) });
    render(wrap(<SecurityIncidents machineId="" />, "/security/incidents?incident=incident-1"));
    const dialog = await screen.findByRole("dialog");
    const state = await within(dialog).findByText(`${s.overview.attention.severities.critical} · ${sec.ui.state.endedOpen}`);
    expect(state.closest(".state-summary")?.querySelector(".dot")?.className).toContain("d-bad");
    expect(within(dialog).queryByText("✓")).toBeNull();
  });
  it("shows who handled an incident, when and why, with a link to the operation log filtered to it", async () => {
    const handled: Incident = { ...incident, handling: { version: 2, acknowledged: true, note: "", silenceUntil: null, updatedAt: "2026-11-02T02:00:00Z", updatedBy: "alice" } };
    const history = [{ id: 1, action: "acknowledge", reason: "Deployed by me", actor: "alice", at: "2026-11-02T02:00:00Z", silenceUntil: null }];
    stub({ "GET /security/incidents/incident-1": () => json({ incident: handled, history }) });
    render(wrap(<SecurityIncidents machineId="" />, "/security/incidents?incident=incident-1"));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Deployed by me")).toBeTruthy();
    expect(within(dialog).getAllByText(/alice/).length).toBeGreaterThan(0);
    const link = within(dialog).getByRole("link", { name: sec.ui.incident.auditLink });
    expect(link.getAttribute("href")).toBe(auditLink(handled));
    expect(auditLink(handled)).toBe(`/history/audit?target=incident-1&range=custom&from=${encodeURIComponent(handled.openedAt)}`);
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
    const options = screen.getAllByRole("radio").map((radio) => radio.closest("label")?.textContent);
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
  const point = (start: string, requests: number, sum: number): TrafficPoint => ({ windowStart: start, windowEnd: new Date(Date.parse(start) + 60_000).toISOString(), requests, requestTimeSumMs: sum, requestTimeMaxMs: 40, status429: 0, status5xx: 0, dryRunHits: 0, requestBytes: 100, responseBytes: 200, observedWindows: 1, averageMs: requests ? sum / requests : 0, requestsPerSecond: requests / 60, observedSeconds: 60 });
  const data = (items: TrafficPoint[], bucketSeconds = 60) => ({ items, from: "2026-11-02T00:00:00Z", to: "2026-11-02T00:10:00Z", bucketSeconds });
  const summary = () => Array.from(document.querySelectorAll(".stat-tile > .meta:first-child")).map((node) => node.textContent);
  it("weights average latency by requests and measures the server error share", () => {
    const points = [point("2026-11-02T00:00:00Z", 1, 10), { ...point("2026-11-02T00:01:00Z", 9, 360), status5xx: 1 }, point("2026-11-02T00:03:00Z", 0, 0)];
    expect(trafficTotals(points).averageMs).toBe(37);
    expect(trafficTotals(points).errorShare).toBeCloseTo(0.1);
    expect(trafficTotals([]).averageMs).toBeNull();
    expect(trafficTotals([]).errorShare).toBeNull();
    expect(percent(0.1)).toBe("10%");
    expect(percent(0.00001)).toBe("<0.01%");
    expect(percent(null)).toBe("-");
  });
  it("keeps the summary to what supports a decision and moves the longest time and the data volumes to the charts", () => {
    render(wrap(<TrafficDisplay data={data([point("2026-11-02T00:00:00Z", 10, 100)])} />));
    expect(summary()).toEqual([sec.requests, sec.ui.traffic.errorRate, sec.average]);
    expect(screen.queryByText(sec.maximum, { selector: ".stat-tile *" })).toBeNull();
    expect(screen.queryByText(sec.requestBytes, { selector: ".stat-tile *" })).toBeNull();
    // The one hint a figure needs: what its time counts.
    expect(screen.getByText(sec.ui.traffic.responseHint)).toBeTruthy();
  });
  it("shows 429s only when they happened or limits are enforced, and over-limit requests only when they happened or limits are observed", () => {
    const quiet = data([point("2026-11-02T00:00:00Z", 10, 100)]);
    const view = render(wrap(<TrafficDisplay data={quiet} limits="enforced" />));
    expect(summary()).toContain(sec.status429);
    expect(summary()).not.toContain(sec.dryRun);
    view.unmount();
    const observing = render(wrap(<TrafficDisplay data={quiet} limits="observing" />));
    expect(summary()).toContain(sec.dryRun);
    expect(summary()).not.toContain(sec.status429);
    observing.unmount();
    render(wrap(<TrafficDisplay data={data([{ ...point("2026-11-02T00:00:00Z", 10, 100), status429: 2, dryRunHits: 3 }])} limits="unknown" />));
    expect(summary()).toEqual([sec.requests, sec.ui.traffic.errorRate, sec.average, sec.status429, sec.dryRun]);
  });
  it("reads the limit mode from the host status", () => {
    expect(limitMode(undefined)).toBe("unknown");
    expect(limitMode({ ...host, nginx: { ...host.nginx, mode: null } })).toBe("unknown");
    expect(limitMode({ ...host, nginx: { ...host.nginx, mode: "dry-run" } })).toBe("observing");
    expect(limitMode({ ...host, nginx: { ...host.nginx, mode: "enforce", dryRunOnly: false } })).toBe("enforced");
    expect(limitMode({ ...host, configured: false })).toBe("unknown");
  });
  it("lists the periods newest first without saying so, hides all-zero columns and marks only partial coverage", () => {
    const points = [
      { ...point("2026-11-02T00:00:00Z", 1, 10), observedSeconds: 60 },
      { ...point("2026-11-02T00:05:00Z", 2, 3_000_000), observedSeconds: 150 },
    ];
    render(wrap(<TrafficDisplay data={data(points, 300)} />));
    expect(screen.getByText(sec.chartTable)).toBeTruthy();
    expect(screen.getAllByText("25m").length).toBeGreaterThan(0);
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual([sec.period, sec.requests, sec.rate, sec.average]);
    const rows = screen.getAllByRole("row").slice(1);
    // 150 of 300 seconds and 60 of 300 seconds; the newest row comes first.
    expect(rows[0]?.textContent).toContain(`${sec.coverage} 50%`);
    expect(rows[1]?.textContent).toContain(`${sec.coverage} 20%`);
    expect(coverage(400, 300)).toBe("100%");
  });
  it("adds a column only when it has numbers and leaves out full coverage", () => {
    const points = [{ ...point("2026-11-02T00:00:00Z", 5, 50), status5xx: 2, observedSeconds: 60 }];
    render(wrap(<TrafficDisplay data={data(points)} />));
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toContain(sec.status5xx);
    expect(headers).not.toContain(sec.status429);
    expect(headers).not.toContain(sec.dryRun);
    expect(screen.getAllByRole("row")[1]?.textContent).not.toContain(sec.coverage);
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
  const lines = (settingsValue: SecuritySettings = settings) => render(wrap(<SettingsLines settings={settingsValue} />));
  it("shows channels, switch and scope as lines, each with one button, and no form until a button is pressed", () => {
    lines();
    expect(screen.getByText(sec.ui.notify.lines.channels)).toBeTruthy();
    expect(screen.getByText(sec.ui.notify.channels.konata!, { exact: false })).toBeTruthy();
    // Switch and scope are one line: on, and what it notifies about.
    expect(screen.getByText(settingText(settings))).toBeTruthy();
    expect(settingText(settings)).toBe(sec.ui.notify.onWith(scopeText(settings)));
    expect(settingText({ ...settings, notificationsEnabled: false })).toBe(sec.ui.notify.off);
    expect(screen.getAllByRole("button", { name: sec.ui.notify.change })).toHaveLength(1);
    expect(screen.queryByLabelText(sec.reason)).toBeNull();
    expect(screen.queryByText(/true|false/)).toBeNull();
  });
  it("uses the reviewed settings version and a structured body", async () => {
    let body: unknown; let match: string | null = null;
    vi.stubGlobal("fetch", async (request: Request) => { body = await request.json(); match = request.headers.get("If-Match"); return json({ ...settings, version: 4 }); });
    lines();
    await userEvent.click(screen.getByRole("button", { name: sec.ui.notify.change }));
    const dialog = screen.getByRole("dialog", { name: sec.ui.notify.titles.settings });
    await userEvent.click(within(dialog).getByRole("checkbox", { name: sec.ui.notify.enable }));
    // Switching off hides the scope: there is nothing to choose.
    expect(within(dialog).queryByLabelText(sec.ui.notify.grace)).toBeNull();
    const save = within(dialog).getByRole("button", { name: sec.saveSettings }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText(sec.reason), "Quiet the weekend");
    await userEvent.click(save);
    await waitFor(() => expect(body).toMatchObject({ reason: "Quiet the weekend", notificationsEnabled: false, cooldownSeconds: 900, preset: "important", graceSeconds: 900 })); expect(match).toBe('"3"');
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("shows each preset's own settings and sends the chosen preset with them", async () => {
    let body: unknown;
    vi.stubGlobal("fetch", async (request: Request) => { body = await request.json(); return json({ ...settings, version: 4 }); });
    lines();
    await userEvent.click(screen.getByRole("button", { name: sec.ui.notify.change }));
    const dialog = screen.getByRole("dialog", { name: sec.ui.notify.titles.settings });
    expect(within(dialog).queryByLabelText(sec.cooldown)).toBeNull();
    fireEvent.change(within(dialog).getByLabelText(sec.ui.notify.grace), { target: { value: "1800" } });
    await userEvent.click(within(dialog).getByRole("radio", { name: new RegExp(sec.ui.notify.presets.all) }));
    expect(within(dialog).getByLabelText(sec.cooldown)).toBeTruthy();
    expect(within(dialog).queryByLabelText(sec.ui.notify.grace)).toBeNull();
    await userEvent.type(within(dialog).getByLabelText(sec.reason), "Notify everything"); await userEvent.click(within(dialog).getByRole("button", { name: sec.saveSettings }));
    await waitFor(() => expect(body).toMatchObject({ preset: "all", graceSeconds: 1800, minimumSeverity: "info", cooldownSeconds: 900, notificationsEnabled: true }));
  });
  it("refuses a grace period outside 60 to 86400 seconds", async () => {
    lines();
    await userEvent.click(screen.getByRole("button", { name: sec.ui.notify.change }));
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(sec.reason), "Short grace");
    const save = within(dialog).getByRole("button", { name: sec.saveSettings }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    for (const value of ["59", "86401"]) { fireEvent.change(within(dialog).getByLabelText(sec.ui.notify.grace), { target: { value } }); expect(save.disabled).toBe(true); }
    fireEvent.change(within(dialog).getByLabelText(sec.ui.notify.grace), { target: { value: "60" } }); expect(save.disabled).toBe(false);
  });
  it("says in place why the host configuration blocks a change instead of offering a button", () => {
    lines({ ...settings, rootEnabled: false, notificationConfigured: false, notificationChannels: [] });
    expect(screen.getByText(sec.ui.notify.channelsNone)).toBeTruthy();
    expect(screen.getAllByText(sec.ui.notify.refusedRoot)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: sec.ui.notify.change })).toBeNull();
  });
  it("names the missing channel when only that blocks a change", () => {
    lines({ ...settings, notificationConfigured: false, notificationChannels: [] });
    expect(screen.getAllByText(sec.ui.notify.refusedChannel)).toHaveLength(1);
  });
  it("names every configured channel and links to the channel docs", () => {
    lines({ ...settings, notificationChannels: ["konata", "webhook"] });
    expect(screen.getByText(`${sec.ui.notify.channels.konata}${s.punct.list}${sec.ui.notify.channels.webhook}`, { exact: false })).toBeTruthy();
    expect(screen.queryByText(sec.ui.notify.channelsNone)).toBeNull();
    expect((screen.getByRole("link", { name: sec.ui.notify.channelsLink }) as HTMLAnchorElement).href).toContain("security.md#notification-channels");
  });
  it("tells a stale dialog to reload instead of overwriting another operator's change", async () => {
    const view = lines();
    await userEvent.click(screen.getByRole("button", { name: sec.ui.notify.change }));
    view.rerender(wrap(<SettingsLines settings={{ ...settings, version: 4 }} />));
    expect(screen.getByText(sec.conflict)).toBeTruthy();
    await userEvent.type(screen.getByLabelText(sec.reason), "x");
    expect((screen.getByRole("button", { name: sec.saveSettings }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("puts the delivery state of a test into words, never the raw pair", () => {
    const receipt = (state: string, pending = false) => ({ requestId: "r", incidentId: "i", state, pending });
    expect(testOutcome(receipt("resolved-sent"))).toEqual({ tone: "ok", text: sec.ui.notify.testOutcome.done, done: true });
    expect(testOutcome(receipt("firing-sent", true)).text).toBe(sec.ui.notify.testOutcome.sent);
    expect(testOutcome(receipt("firing-pending", true)).text).toBe(sec.ui.notify.testOutcome.pending);
    expect(testOutcome(receipt("firing-failed"))).toEqual({ tone: "bad", text: sec.ui.notify.testOutcome.failed, done: true });
    expect(testOutcome(receipt("firing-sent", true)).done).toBe(false);
    expect(testOutcome(receipt("firing-expired")).text).toBe(sec.ui.notify.testOutcome.dropped);
    expect(testOutcome(receipt("firing-disabled")).text).toBe(sec.ui.notify.testOutcome.off);
    expect(testOutcome(receipt("odd")).text).toBe(sec.ui.notify.testOutcome.unknown);
  });
  const testLine = (value: SecuritySettings = settings) => <Lines><NotificationTest settings={value} /></Lines>;
  it("persists test identity before a lost POST response and queries it after remount", async () => {
    const posts: string[] = []; const reads: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => { if (request.method === "POST") { const body = await request.json() as { requestId: string }; posts.push(body.requestId); throw new Error("Lost response"); } reads.push(new URL(request.url).pathname); return json({ requestId: posts[0], incidentId: "test-incident", state: "resolved-sent", pending: false }); });
    const view = render(wrap(testLine()));
    await userEvent.click(screen.getByRole("button", { name: sec.ui.notify.sendTest }));
    const dialog = screen.getByRole("dialog", { name: sec.ui.notify.titles.test });
    await userEvent.type(within(dialog).getByLabelText(sec.reason), "Acceptance check"); await userEvent.click(within(dialog).getByRole("checkbox")); await userEvent.click(within(dialog).getByRole("button", { name: sec.test }));
    await waitFor(() => expect(posts).toHaveLength(1)); view.unmount();
    render(wrap(testLine()));
    // The line reads the stored request and shows its state in words, not as `resolved-sent`.
    expect(await screen.findByText(sec.ui.notify.testOutcome.done)).toBeTruthy();
    expect(screen.queryByText(/resolved-sent|true|false/)).toBeNull();
    expect(reads.some((path) => path.endsWith(posts[0]!))).toBe(true); expect(posts).toHaveLength(1);
    expect(screen.getByRole("button", { name: sec.ui.notify.viewTest })).toBeTruthy();
  });
  it("forgets a finished test when its dialog is closed", async () => {
    vi.stubGlobal("fetch", async (request: Request) => (request.method === "POST" ? json({ requestId: "x", incidentId: "i", state: "resolved-sent", pending: false }) : json({ requestId: "x", incidentId: "i", state: "resolved-sent", pending: false })));
    render(wrap(testLine()));
    await userEvent.click(screen.getByRole("button", { name: sec.ui.notify.sendTest }));
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(sec.reason), "Acceptance check"); await userEvent.click(within(dialog).getByRole("checkbox")); await userEvent.click(within(dialog).getByRole("button", { name: sec.test }));
    expect(await within(dialog).findByText(sec.ui.notify.testOutcome.done)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: sec.close }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(sec.ui.notify.testNever)).toBeTruthy();
    expect(localStorage.length).toBe(0);
  });
  it("explains in place why a test cannot be sent", () => {
    render(wrap(testLine({ ...settings, notificationsEnabled: false })));
    expect(screen.getByText(sec.ui.notify.testRefused)).toBeTruthy();
    expect(screen.queryByRole("button", { name: sec.ui.notify.sendTest })).toBeNull();
  });
  it("does not send a notification when attempt persistence fails", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); render(wrap(testLine()));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Blocked"); });
    await userEvent.click(screen.getByRole("button", { name: sec.ui.notify.sendTest }));
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(sec.reason), "Acceptance check"); await userEvent.click(within(dialog).getByRole("checkbox")); await userEvent.click(within(dialog).getByRole("button", { name: sec.test }));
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
  it("answers the three host questions and shows the collector as the data collection feeding them, not as a fourth card", async () => {
    const health = { "input:audit": { problem: false }, "input:nginx": { problem: false }, "stale:aide": { problem: false } };
    vi.stubGlobal("fetch", async () => json({ ...host, aide: { ...host.aide, result: "changed", nextRunAt: "2026-11-06T04:28:00Z" }, nginx: { ...host.nginx, mode: "dry-run" }, collector: { ...host.collector, health } }));
    render(wrap(<SecurityHost />));
    expect(await screen.findByText(sec.ui.host.auditOk)).toBeTruthy();
    expect(screen.getByText(sec.ui.host.aideChanged)).toBeTruthy();
    expect(screen.getByText(sec.ui.host.nginxObserve)).toBeTruthy();
    // Three cards, one per protection.
    const cards = document.querySelector(".host-cards .card-grid")!;
    expect(Array.from(cards.querySelectorAll(":scope > .card > .card-head h3")).map((h) => h.textContent)).toEqual([sec.audit, sec.aide, sec.nginx]);
    // The collection is a strip: its state, and that its problems are about missing data.
    const strip = document.querySelector(".collect-strip") as HTMLElement;
    expect(strip.closest(".card")).toBeNull();
    expect(within(strip).getByText(`${sec.ui.host.collection}${s.punct.colon}${sec.ui.host.collectionOk(3)}`)).toBeTruthy();
    expect(within(strip).getByText(sec.ui.host.collectorAbout)).toBeTruthy();
    // Every source with its state is one click away in the strip, not under the technical details.
    const sources = within(strip).getByText(sec.collectionHealth).closest("details")!;
    expect(sources.closest(".disclosure")).toBeNull();
    // A healthy source is never named by its failure text; each shows its key and a word.
    expect(within(sources).queryByText(sec.ui.host.healthKinds.input!("audit"))).toBeNull();
    expect(within(sources).getAllByRole("listitem")).toHaveLength(3);
    expect(within(sources).getByText("input:audit").closest("li")?.textContent).toContain(sec.ui.host.ok);
  });
  it("lists the failing collection sources openly, each with what to do", async () => {
    const health = { "input:audit": { problem: false }, "backlog:nginx": { problem: true }, "audit:loss": { problem: true }, "rotation:audit": { problem: true } };
    vi.stubGlobal("fetch", async () => json({ ...host, audit: { ...host.audit, lost: 4 }, collector: { ...host.collector, health } }));
    render(wrap(<SecurityHost />));
    const strip = (await waitFor(() => {
      const found = document.querySelector(".collect-strip");
      if (!found) throw new Error("no strip yet");
      return found;
    })) as HTMLElement;
    expect(within(strip).getByText(`${sec.ui.host.collection}${s.punct.colon}${sec.ui.host.collectionProblems(3, 4)}`)).toBeTruthy();
    // Open without any click: no collapsed block holds them.
    const backlog = within(strip).getByText(sec.ui.host.healthKinds.backlog!("nginx"));
    expect(backlog.closest("details")).toBeNull();
    expect(backlog.closest("li")?.textContent).toContain(sec.ui.host.advice.service);
    expect(within(strip).getByText(sec.ui.host.healthKeys["audit:loss"]!).closest("li")?.textContent).toContain(sec.ui.host.advice.audit);
    expect(within(strip).getByText(sec.ui.host.healthKinds.rotation!("audit")).closest("li")?.textContent).toContain(sec.ui.host.advice.transient);
    expect(within(strip).queryByText(sec.ui.host.healthKinds.input!("audit"))).toBeNull();
    expect(screen.getByText(sec.ui.host.auditLostValue)).toBeTruthy();
  });
  it("chooses the advice by kind of problem", () => {
    expect(healthAdvice("backlog:audit")).toBe("service");
    expect(healthAdvice("stale:aide")).toBe("service");
    expect(healthAdvice("audit:loss")).toBe("audit");
    expect(healthAdvice("rotation:nginx")).toBe("transient");
    expect(healthAdvice("traffic:late")).toBe("transient");
    expect(healthAdvice("queue:loss")).toBe("transient");
  });
  it("groups the technical details per component in a card grid", async () => {
    vi.stubGlobal("fetch", async () => json(host));
    render(wrap(<SecurityHost />));
    const details = (await screen.findByText(s.common.technicalDetails)).closest("details")!;
    const grid = details.querySelector(".card-grid")!;
    const g = sec.ui.host.groups;
    expect(Array.from(grid.querySelectorAll(":scope > .card > .card-head h3")).map((h) => h.textContent)).toEqual([g.audit, g.aide, g.nginx, g.collector, g.identity]);
    expect(grid.querySelectorAll(".facts").length).toBeGreaterThanOrEqual(5);
    expect(details.querySelector("dl.kv")).toBeNull();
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
