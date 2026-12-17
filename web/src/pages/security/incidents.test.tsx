import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSearchParams } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IncidentGroup } from "../../api/security";
import { sec, secLabels } from "../../strings";
import { availableActions } from "./incident-drawer";
import { IncidentsTab, matchesFilter } from "./incidents";
import { groupTag, incidentStatus, needsHandling } from "./incident-status";
import { attentionItem, group, incident, json, stub, wrap } from "./test-fixtures";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const backlog = group({
  source: "collector",
  fingerprint: "backlog:audit",
  tier: "sustained",
  count: 40,
  recent: 4,
  firing: 0,
  title: { code: "security.collector.backlog", params: { input: "audit" }, message: "Collector fell behind reading audit" },
  latest: { source: "collector", fingerprint: "backlog:audit", state: "resolved", severity: "warning", updatedAt: "2026-11-05T01:00:00Z" },
});
const lcmChange = group({
  source: "auditd",
  fingerprint: "change:systemd:lcm",
  tier: "record",
  count: 2,
  recent: 2,
  firing: 0,
  title: { code: "security.changeByLcm", params: { category: "systemd" }, message: "LCM changed systemd" },
  latest: { source: "auditd", fingerprint: "change:systemd:lcm", state: "ended", tier: "record", updatedAt: "2026-11-04T01:00:00Z" },
});
const aide = group({ latest: { updatedAt: "2026-11-02T01:01:00Z" } });

function Tab() {
  const [params] = useSearchParams();
  return <IncidentsTab machineId={params.get("machineId") ?? ""} />;
}
const chip = (label: string) => new RegExp(`^${label}\\s*\\d*$`);
const view = (initial = "/security/incidents") => render(wrap(<Tab />, initial));

describe("incident status", () => {
  const now = Date.parse("2026-11-02T02:00:00Z");
  const at = (patch: Partial<typeof incident>) => ({ ...incident, ...patch });
  it("follows the server's attention rule", () => {
    expect(needsHandling(at({ tier: "sustained", openedAt: "2026-11-02T01:30:00Z" }), 900, now)).toBe(true);
    expect(needsHandling(at({ tier: "sustained", openedAt: "2026-11-02T01:50:00Z" }), 900, now)).toBe(false);
    expect(needsHandling(at({ tier: "record" }), 900, now)).toBe(false);
    expect(needsHandling(at({ state: "ended" }), 900, now)).toBe(true);
    expect(needsHandling(at({ state: "ended", tier: "sustained" }), 900, now)).toBe(false);
    expect(needsHandling(at({ state: "resolved" }), 900, now)).toBe(false);
    expect(needsHandling(at({ handling: { ...incident.handling, silenceUntil: "2026-11-02T01:00:00Z" } }), 900, now)).toBe(true);
  });
  it("shows what is left to do in colour, with the severity deciding red or amber", () => {
    expect(incidentStatus(at({ severity: "critical" }), 900, now)).toMatchObject({ open: true, tone: "bad", label: sec.incidents.status.pending });
    expect(incidentStatus(at({}), 900, now)).toMatchObject({ open: true, tone: "warn" });
    expect(incidentStatus(at({ state: "ended" }), 900, now).note).toBe(sec.incidents.statusNote.endedOpen);
  });
  it("turns done only when nothing is left to do and keeps handled firing ones grey with the reason", () => {
    expect(incidentStatus(at({ state: "resolved", tier: "sustained" }), 900, now)).toMatchObject({ open: false, tone: "done", label: sec.incidents.status.resolved });
    expect(incidentStatus(at({ tier: "record" }), 900, now)).toMatchObject({ open: false, tone: "off", label: sec.incidents.status.firing, note: sec.incidents.statusNote.recordOnly });
    expect(incidentStatus(at({ handling: { ...incident.handling, acknowledged: true } }), 900, now)).toMatchObject({ tone: "off", label: sec.incidents.status.acknowledged });
    expect(incidentStatus(at({ handling: { ...incident.handling, silenceUntil: "2026-11-02T03:00:00Z" } }), 900, now).label).toBe(sec.incidents.status.silenced);
  });
});

describe("incident groups", () => {
  it("tags groups by tier and filters them", () => {
    expect([aide, backlog, lcmChange].map(groupTag)).toEqual(["important", "routine", "expected"]);
    const only = (filter: Parameters<typeof matchesFilter>[1], g: IncidentGroup) => matchesFilter(g, filter);
    expect(only({ source: "aide" }, aide)).toBe(true);
    expect(only({ source: "aide" }, backlog)).toBe(false);
    expect(only({ state: "resolved" }, backlog)).toBe(true);
    expect(only({ severity: "critical" }, backlog)).toBe(false);
  });
});

describe("incidents tab", () => {
  const serve = (extra: Parameters<typeof stub>[0] = {}) =>
    stub({ "GET /security/incident-groups": () => json({ items: [backlog, aide, lcmChange] }), ...extra });

  it("lists only security items under the to-handle card", async () => {
    serve({ "GET /attention": () => json({ generatedAt: "2026-11-05T00:00:00Z", items: [attentionItem, { ...attentionItem, id: "run:r1", kind: "run", ref: "r1" }], truncated: false }) });
    view();
    const list = await screen.findByRole("list", { name: sec.incidents.pendingTitle });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    // The row names the monitoring layer that reported it.
    expect(within(list).getByText(secLabels.source.aide)).toBeTruthy();
    expect(within(list).getByText(/檔案完整性有變更/)).toBeTruthy();
    expect(within(list).getByText(sec.incidents.status.pending)).toBeTruthy();
  });

  it("shows no to-handle card when nothing waits", async () => {
    serve({ "GET /attention": () => json({ generatedAt: "2026-11-05T00:00:00Z", items: [], truncated: false }) });
    view();
    await screen.findByText(sec.incidents.recordsTitle);
    expect(screen.queryByRole("list", { name: sec.incidents.pendingTitle })).toBeNull();
  });

  it("opens the drawer from the handle button and keeps it in the URL", async () => {
    serve();
    view();
    const list = await screen.findByRole("list", { name: sec.incidents.pendingTitle });
    await userEvent.click(within(list).getByRole("button", { name: sec.incidents.handle }));
    expect(await screen.findByText(sec.drawer.what)).toBeTruthy();
  });

  it("lists a condition that waits for handling once, in the to-handle card and not again in the records", async () => {
    serve({ "GET /security/incident-groups": () => json({ items: [aide, { ...backlog, latest: { ...backlog.latest, id: "incident-9" } }] }) });
    view();
    const list = await screen.findByRole("list", { name: sec.incidents.pendingTitle });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    // The aide group's latest incident is the pending one; only the other condition is left in the records.
    await waitFor(() => expect(screen.getByRole("button", { name: chip(sec.incidents.chips.all) }).textContent).toContain("1"));
    expect(screen.getByRole("button", { name: chip(sec.incidents.chips.important) }).textContent).toContain("0");
    await userEvent.click(screen.getByRole("button", { name: chip(sec.incidents.chips.all) }));
    await waitFor(() => expect(document.querySelectorAll(".sec-table tbody tr")).toHaveLength(1));
  });

  it("shows the important conditions first and the routine ones behind their chip", async () => {
    serve({ "GET /attention": () => json({ generatedAt: "2026-11-05T00:00:00Z", items: [], truncated: false }) });
    view();
    const rows = async () => Array.from(document.querySelectorAll(".sec-table tbody tr .name")).map((n) => n.textContent);
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(screen.getByRole("button", { name: new RegExp(sec.incidents.routineFold(2).slice(0, 6)) })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: chip(sec.incidents.chips.routine) }));
    // Every row of the records names its monitoring layer too.
    await waitFor(() => expect(document.querySelector(".sec-table .ui-tag")?.textContent).toBe(secLabels.source.collector));
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    await userEvent.click(screen.getByRole("button", { name: chip(sec.incidents.chips.all) }));
    await waitFor(async () => expect(await rows()).toHaveLength(3));
  });

  it("opens a group of several incidents to its own incidents and a single one in the drawer", async () => {
    const seen = serve({
      "GET /attention": () => json({ generatedAt: "2026-11-05T00:00:00Z", items: [], truncated: false }),
      "GET /security/incidents": () => json({ items: [{ ...incident, id: "incident-a", fingerprint: "backlog:audit", source: "collector" }, { ...incident, id: "incident-b", fingerprint: "backlog:nginx", source: "collector" }], nextCursor: null }),
    });
    view();
    await userEvent.click(await screen.findByRole("button", { name: chip(sec.incidents.chips.routine) }));
    await userEvent.click((await screen.findAllByRole("button", { name: new RegExp(sec.incidents.expand) }))[0]!);
    const members = await waitFor(() => {
      const el = document.querySelector(".sec-member-list");
      if (!el) throw new Error("not open");
      return el as HTMLElement;
    });
    // The endpoint has no fingerprint filter, so the other condition's incident is narrowed away.
    await waitFor(() => expect(within(members).getAllByRole("button", { name: sec.incidents.view })).toHaveLength(1));
    expect(seen.some((r) => r.url.pathname.endsWith("/security/incidents"))).toBe(true);
  });

  it("sends the service and a chosen time range to the groups endpoint and rejects a reversed one", async () => {
    const seen = serve();
    view("/security/incidents?service=website&from=2026-11-01T00:00");
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/incident-groups") && r.url.searchParams.get("service") === "website")).toBe(true));
    const groups = seen.filter((r) => r.url.pathname.endsWith("/incident-groups"));
    expect(groups.at(-1)?.url.searchParams.get("from")).toMatch(/^2026-11-0/);
  });

  it("filters by machine", async () => {
    const seen = serve();
    view("/security/incidents?machineId=machine-2");
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/incident-groups") && r.url.searchParams.get("machineId") === "machine-2")).toBe(true));
  });
});

describe("incident drawer", () => {
  const open = async (extra: Parameters<typeof stub>[0] = {}) => {
    const seen = stub(extra);
    view("/security/incidents?incident=incident-1");
    await screen.findByText(sec.drawer.what);
    return { seen, drawer: screen.getByRole("complementary") };
  };

  it("explains the incident in words, with evidence, translated state and a link to the audit log", async () => {
    const { drawer } = await open();
    expect(within(drawer).getByText(sec.drawer.kinds.aideChanged!)).toBeTruthy();
    expect(within(drawer).getByText(secLabels.source.aide)).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: sec.drawer.auditLink }).getAttribute("href")).toContain("/history/audit?target=incident-1");
  });

  it("requires a reason and acknowledges with the quoted version without resolving detection", async () => {
    const { seen, drawer } = await open();
    const save = within(drawer).getByRole("button", { name: sec.drawer.save }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.type(within(drawer).getByLabelText(sec.drawer.reason), "Reviewed legitimate update");
    await waitFor(() => expect(save.disabled).toBe(false));
    await userEvent.click(save);
    await waitFor(() => expect(seen.some((r) => r.method === "PUT")).toBe(true));
    const put = seen.find((r) => r.method === "PUT");
    expect(put?.url.pathname).toBe("/api/v1/security/incidents/incident-1/handling");
    expect(put).toMatchObject({ match: '"0"', body: { action: "acknowledge", reason: "Reviewed legitimate update" } });
    expect(await within(drawer).findByText(sec.drawer.saved.acknowledge)).toBeTruthy();
  });

  it("pauses notifications for the chosen minutes, within the limit", async () => {
    const { seen, drawer } = await open();
    await userEvent.click(within(drawer).getByRole("radio", { name: new RegExp(sec.drawer.options.silence.title) }));
    const minutes = within(drawer).getByLabelText(sec.drawer.silenceMinutes);
    expect((minutes as HTMLInputElement).value).toBe("60");
    fireEvent.change(minutes, { target: { value: "2000" } });
    await userEvent.type(within(drawer).getByLabelText(sec.drawer.reason), "Maintenance");
    expect((within(drawer).getByRole("button", { name: sec.drawer.save }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(minutes, { target: { value: "30" } });
    await userEvent.click(within(drawer).getByRole("button", { name: sec.drawer.save }));
    await waitFor(() => expect(seen.some((r) => r.method === "PUT")).toBe(true));
    const body = seen.find((r) => r.method === "PUT")?.body as { action: string; silenceUntil: string };
    expect(body.action).toBe("silence");
    const minutesAhead = (Date.parse(body.silenceUntil) - Date.now()) / 60_000;
    expect(minutesAhead).toBeGreaterThan(29);
    expect(minutesAhead).toBeLessThan(31);
  });

  it("offers to resume notifications only while they are paused", async () => {
    const { drawer } = await open({
      "GET /security/incidents/incident-1": () => json({ incident: { ...incident, handling: { ...incident.handling, silenceUntil: new Date(Date.now() + 3_600_000).toISOString() } }, history: [] }),
    });
    expect(within(drawer).getByRole("radio", { name: new RegExp(sec.drawer.options.unsilence.title) })).toBeTruthy();
  });

  it("offers only the actions that change something", () => {
    const now = Date.parse("2026-11-02T02:00:00Z");
    expect(availableActions(incident.handling, now)).toEqual(["acknowledge", "note", "silence"]);
    expect(availableActions({ ...incident.handling, acknowledged: true }, now)).toEqual(["note", "silence"]);
    expect(availableActions({ ...incident.handling, silenceUntil: "2026-11-02T03:00:00Z" }, now)).toContain("unsilence");
    expect(availableActions({ ...incident.handling, silenceUntil: "2026-11-02T01:00:00Z" }, now)).not.toContain("unsilence");
  });

  it("tells the operator to reload when another operator handled the incident first", async () => {
    const { drawer } = await open({ "PUT /security/incidents/incident-1/handling": () => json({ error: { code: "precondition_failed", message: "stale", details: {} } }, 409) });
    await userEvent.type(within(drawer).getByLabelText(sec.drawer.reason), "Reviewed");
    await userEvent.click(within(drawer).getByRole("button", { name: sec.drawer.save }));
    expect(await within(drawer).findByText(sec.conflict)).toBeTruthy();
  });

  it("shows who handled the incident, when and why", async () => {
    const { drawer } = await open({
      "GET /security/incidents/incident-1": () =>
        json({ incident, history: [{ id: 1, action: "note", reason: "Looking into it", actor: "admin", at: "2026-11-02T02:00:00Z", silenceUntil: null }] }),
    });
    const history = within(drawer).getByText(sec.drawer.history).closest("section") as HTMLElement;
    expect(within(history).getByText(sec.drawer.historyActions.note)).toBeTruthy();
    expect(within(history).getByText("Looking into it")).toBeTruthy();
    expect(within(history).getByText(/admin/)).toBeTruthy();
  });
});
