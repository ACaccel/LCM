import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TestReceipt } from "../../api/security";
import type { components } from "../../api/schema";
import { sec } from "../../strings";
import { NotificationTest, Notifications, SettingsHistory, scopeText, settingText, testOutcome } from "./notifications";
import { notifyRow } from "./other-notifications";
import { policyNotifications } from "../../lib/policy-notifications";
import { json, settings, stub, wrap } from "./test-fixtures";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const receipt = (state: string): TestReceipt => ({ requestId: "r", incidentId: "i", state, pending: false });
const history = (n: number) => ({
  items: Array.from({ length: n }, (_, i) => ({ version: n - i, actor: "admin", at: "2026-11-02T01:00:00Z", reason: `change ${n - i}`, notificationsEnabled: true, preset: "important", graceSeconds: 900, changeBurstSeconds: 1800, cooldownSeconds: 900, minimumSeverity: "info" })),
});

describe("words for settings", () => {
  it("states the scope and the on/off setting in one phrase", () => {
    expect(scopeText(settings)).toBe(sec.notify.scope.important(sec.duration(900)));
    expect(scopeText({ ...settings, preset: "all", minimumSeverity: "warning", cooldownSeconds: 3600 })).toBe(sec.notify.scope.all("警告", "1 小時"));
    expect(settingText({ ...settings, notificationsEnabled: false })).toBe(sec.notify.off);
  });
  it("puts the delivery state of a test into words, never the raw pair", () => {
    expect(testOutcome(receipt("resolved-sent"))).toMatchObject({ text: sec.notify.testOutcome.done, done: true });
    expect(testOutcome(receipt("firing-sent"))).toMatchObject({ text: sec.notify.testOutcome.sent, done: false });
    expect(testOutcome(receipt("firing-pending")).done).toBe(false);
    expect(testOutcome(receipt("firing-failed"))).toMatchObject({ tone: "bad", done: true });
    expect(testOutcome(receipt("firing-expired")).text).toBe(sec.notify.testOutcome.dropped);
    expect(testOutcome(receipt("firing-disabled")).text).toBe(sec.notify.testOutcome.off);
    expect(testOutcome(receipt("odd")).text).toBe(sec.notify.testOutcome.unknown);
  });
});

describe("notification settings", () => {
  const open = async (extra: Parameters<typeof stub>[0] = {}) => {
    const seen = stub(extra);
    render(wrap(<Notifications />, "/settings/notifications"));
    await screen.findByText(sec.notify.rows.security);
    return seen;
  };
  const row = (label: string) => screen.getByText(label).closest(".ui-set") as HTMLElement;

  it("shows the setting, the configured channels with the guide, and the quiet queue", async () => {
    await open();
    expect(within(row(sec.notify.rows.security)).getByText(settingText(settings))).toBeTruthy();
    expect(within(row(sec.notify.rows.channels)).getByText("Konata")).toBeTruthy();
    expect(within(row(sec.notify.rows.channels)).getByRole("link", { name: sec.notify.channelsLink }).getAttribute("href")).toContain("security.md");
    expect(await within(row(sec.notify.rows.queue)).findByText(sec.notify.queueIdle)).toBeTruthy();
  });

  it("lists only the queue counters that are not zero", async () => {
    await open({ "GET /security/status": () => json({ enabled: true, notificationsEnabled: true, machineId: "m", pending: 0, failed: 2, overflow: 0, expired: 1, lastError: "", lastPollAt: new Date().toISOString() }) });
    const queue = row(sec.notify.rows.queue);
    await within(queue).findByText(new RegExp(sec.notify.queueItems.failed));
    expect(within(queue).queryByText(new RegExp(sec.notify.queueItems.pending))).toBeNull();
    expect(within(queue).getByText(new RegExp(sec.notify.queueItems.expired))).toBeTruthy();
  });

  it("badges the queue counters by how bad they are", async () => {
    await open({ "GET /security/status": () => json({ enabled: true, notificationsEnabled: true, machineId: "m", pending: 1, failed: 2, overflow: 3, expired: 0, lastError: "", lastPollAt: new Date().toISOString() }) });
    const queue = row(sec.notify.rows.queue);
    const badge = async (label: string) => (await within(queue).findByText(new RegExp(label))).closest(".status") as HTMLElement | null;
    const failed = await badge(sec.notify.queueItems.failed);
    const overflow = await badge(sec.notify.queueItems.overflow);
    const pending = await badge(sec.notify.queueItems.pending);
    expect(failed?.className).toContain("bad");
    expect(overflow?.className).toContain("warn");
    expect(pending?.className).not.toContain("bad");
  });

  it("changes the setting with a reason and the reviewed version", async () => {
    const seen = await open({ "PUT /security/settings": () => json({ ...settings, version: 4, notificationsEnabled: false }) });
    await userEvent.click(within(row(sec.notify.rows.security)).getByRole("button", { name: sec.notify.change }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("checkbox", { name: sec.notify.enable }));
    const confirm = within(dialog).getByRole("button", { name: sec.notify.save }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText("理由"), "Quiet week");
    await userEvent.click(confirm);
    await waitFor(() => expect(seen.some((r) => r.method === "PUT")).toBe(true));
    expect(seen.find((r) => r.method === "PUT")).toMatchObject({ match: '"3"', body: { notificationsEnabled: false, reason: "Quiet week", preset: "important", graceSeconds: 900, changeBurstSeconds: 1800 } });
  });

  it("shows each preset's own settings and refuses a grace period outside 60 to 86400 seconds", async () => {
    await open();
    await userEvent.click(within(row(sec.notify.rows.security)).getByRole("button", { name: sec.notify.change }));
    const dialog = await screen.findByRole("dialog");
    const grace = within(dialog).getByLabelText(sec.notify.grace);
    await userEvent.type(within(dialog).getByLabelText("理由"), "x");
    const confirm = within(dialog).getByRole("button", { name: sec.notify.save }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    await userEvent.clear(grace);
    await userEvent.type(grace, "30");
    expect(confirm.disabled).toBe(true);
    await userEvent.click(within(dialog).getByRole("radio", { name: new RegExp(sec.notify.presets.all) }));
    expect(within(dialog).getByLabelText(sec.notify.cooldown)).toBeTruthy();
    expect(within(dialog).queryByLabelText(sec.notify.grace)).toBeNull();
  });

  it("sets the quiet time between two bursts of audited changes, within 300 to 86400 seconds", async () => {
    const seen = await open();
    await userEvent.click(within(row(sec.notify.rows.security)).getByRole("button", { name: sec.notify.change }));
    const dialog = await screen.findByRole("dialog");
    const burst = within(dialog).getByLabelText(sec.notify.burst);
    await userEvent.type(within(dialog).getByLabelText("理由"), "x");
    const confirm = within(dialog).getByRole("button", { name: sec.notify.save }) as HTMLButtonElement;
    await userEvent.clear(burst);
    await userEvent.type(burst, "120");
    expect(confirm.disabled).toBe(true);
    await userEvent.clear(burst);
    await userEvent.type(burst, "3600");
    expect(confirm.disabled).toBe(false);
    await userEvent.click(confirm);
    await waitFor(() => expect(seen.find((r) => r.method === "PUT")).toMatchObject({ body: { changeBurstSeconds: 3600 } }));
  });

  it("tells a dialog opened before another operator's change to reload", async () => {
    await open({ "PUT /security/settings": () => json({ error: { code: "precondition_failed", message: "stale", details: {} } }, 409) });
    await userEvent.click(within(row(sec.notify.rows.security)).getByRole("button", { name: sec.notify.change }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("理由"), "x");
    await userEvent.click(within(dialog).getByRole("button", { name: sec.notify.save }));
    expect(await within(dialog).findByText(sec.conflict)).toBeTruthy();
  });

  it("explains in place why the host configuration blocks a change instead of offering a button", async () => {
    await open({ "GET /security/settings": () => json({ ...settings, rootEnabled: false }) });
    const line = row(sec.notify.rows.security);
    expect(within(line).getByText(sec.notify.refusedRoot)).toBeTruthy();
    expect(within(line).queryByRole("button")).toBeNull();
  });

  it("names the missing channel when only that blocks a change", async () => {
    await open({ "GET /security/settings": () => json({ ...settings, notificationConfigured: false, notificationChannels: [] }) });
    expect(within(row(sec.notify.rows.security)).getByText(sec.notify.refusedChannel)).toBeTruthy();
    expect(within(row(sec.notify.rows.channels)).getByText(sec.notify.channelsNone)).toBeTruthy();
    expect(within(row(sec.notify.rows.test)).getByText(sec.notify.testRefused)).toBeTruthy();
  });
});

describe("test notification", () => {
  const line = () => wrap(<div><NotificationTest settings={settings} /></div>);
  it("stores the request before sending, asks for a reason, and queries it again after a reload", async () => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      if (request.method === "POST") {
        posts.push(((await request.json()) as { requestId: string }).requestId);
        throw new Error("Lost response");
      }
      return json({ requestId: posts[0], incidentId: "test-incident", state: "resolved-sent", pending: false });
    });
    const view = render(line());
    await userEvent.click(screen.getByRole("button", { name: sec.notify.testSend }));
    const dialog = await screen.findByRole("dialog");
    const send = within(dialog).getByRole("button", { name: sec.notify.testSendConfirm }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText("理由"), "Acceptance check");
    await userEvent.click(send);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(localStorage.getItem("lcm:security:notification-test")!)).toMatchObject({ requestId: posts[0], reason: "Acceptance check" });
    view.unmount();
    render(line());
    expect(await screen.findByText(sec.notify.testOutcome.done)).toBeTruthy();
    expect(screen.queryByText(/resolved-sent/)).toBeNull();
    expect(posts).toHaveLength(1);
    expect(screen.getByRole("button", { name: sec.notify.testAgain })).toBeTruthy();
  });

  it("shows the last test from the audit log when this browser sent none, with the time it was sent", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/audit") {
        return json({ items: [{ id: 9, time: "2026-11-05T01:00:00Z", actor: { type: "user", id: "admin" }, action: "security.notification.test", target: "req-9", details: {}, outcome: "ok" }], nextBefore: null });
      }
      asked.push(url.pathname);
      return json({ requestId: "req-9", incidentId: "test-incident", state: "resolved-sent", pending: false });
    });
    render(line());
    expect(await screen.findByText(sec.notify.testOutcome.done)).toBeTruthy();
    expect(asked.some((path) => path.endsWith("req-9"))).toBe(true);
    expect(screen.queryByText(sec.notify.testNever)).toBeNull();
    expect(screen.getByRole("button", { name: sec.notify.testAgain })).toBeTruthy();
    expect(document.querySelector("time")).not.toBeNull();
  });

  it("does not send a notification when the request cannot be stored", async () => {
    const post = vi.fn();
    vi.stubGlobal("fetch", async (request: Request) => {
      if (request.method === "POST") post();
      return json({});
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    render(line());
    await userEvent.click(screen.getByRole("button", { name: sec.notify.testSend }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("理由"), "x");
    await userEvent.click(within(dialog).getByRole("button", { name: sec.notify.testSendConfirm }));
    expect(await within(dialog).findByText(sec.storageError)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });
});

describe("change history", () => {
  it("shows the latest three and all of them on request", async () => {
    stub({ "GET /security/settings/history": () => json(history(5)) });
    render(wrap(<SettingsHistory />));
    await screen.findByText("版本 5");
    expect(screen.getAllByText(/^版本 \d$/)).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: sec.notify.historyAll }));
    expect(screen.getAllByText(/^版本 \d$/)).toHaveLength(5);
    expect(screen.getAllByText(sec.notify.historyBy("admin", "change 5")).length).toBeGreaterThan(0);
  });
});

describe("other notifications", () => {
  type Doc = components["schemas"]["PolicyDocument"];
  const policy = (name: string, nodes: Doc["spec"]["nodes"], params: Record<string, unknown> = {}) => ({
    name, labels: {}, latestVersion: 1, deployedVersion: 1, deployed: true, paused: false, deployedAt: null, updatedAt: "2026-11-01T00:00:00Z", triggers: [], targets: [], lastRun: null, relation: null, recentRuns: [],
    notifications: nodes.filter((n) => n.type === "notify").map((n) => ({ node: n.id, kind: "", destination: "" })),
    document: { apiVersion: "lcm/v2", kind: "Policy", metadata: { name }, spec: { params, nodes } },
  });
  it("summarises a policy's notify steps into when and where", () => {
    const steps = policyNotifications(policy("deploy", [
      { id: "deploy", type: "lifecycle.deploy", next: { out: ["ok"], error: ["bad"] } },
      { id: "ok", type: "notify", props: { target: "discord", urlSecret: "ops" } },
      { id: "bad", type: "notify", props: { target: "discord", urlSecret: "ops" } },
    ]).document as Doc).steps;
    const row = notifyRow("deploy", false, steps);
    expect(row.when).toBe(`${sec.notify.other.afterStep("deploy")}${"、"}${sec.notify.other.afterError("deploy")}`);
    expect(row.destination).toBe(sec.notify.other.secret("Discord", "ops"));
    expect(row.muted).toBe(false);
  });
  it("states the real destination of a step, whether it is written out or chosen by a template parameter", () => {
    const row = (name: string, props: Record<string, unknown>, params: Record<string, unknown> = {}) =>
      notifyRow(name, false, policyNotifications(policy(name, [{ id: "n", type: "notify", props }], params).document as Doc).steps);
    const direct = row("p", { target: "system" });
    expect(direct.destination).toBe(sec.notify.other.destinations["system"]);
    expect(direct.muted).toBe(false);
    // The expressions the built-in templates use, over their notifyTarget and notifySecret parameters.
    const props = {
      target: "{{ params.notifyTarget == 'none' ? 'discord' : params.notifyTarget }}",
      optional: true,
      urlSecret: "{{ params.notifyTarget == 'discord' ? params.notifySecret : '' }}",
    };
    const system = row("t", props, { notifyTarget: "system", notifySecret: "" });
    expect(system.destination).toBe(sec.notify.other.destinations["system"]);
    expect(system.muted).toBe(false);
    const webhook = row("t", props, { notifyTarget: "discord", notifySecret: "ops" });
    expect(webhook.destination).toBe(sec.notify.other.secret("Discord", "ops"));
    expect(webhook.muted).toBe(false);
    for (const params of [{ notifyTarget: "none", notifySecret: "ignored" }, { notifyTarget: "discord", notifySecret: "" }]) {
      const none = row("t", props, params);
      expect(none.destination).toBe(sec.notify.other.none);
      expect(none.muted).toBe(true);
    }
  });
  it("lists deployed policies that have a notify step, links them and shows a missing destination in grey", async () => {
    const withNotify = policy("nightly", [{ id: "n", type: "notify", props: { target: "discord", urlSecret: "ops" } }]);
    const without = policy("quiet", [{ id: "a", type: "flow.if" }]);
    const unset = policy("template", [{ id: "n", type: "notify", props: { target: "{{ params.t }}", urlSecret: "{{ params.s }}", optional: true } }], { t: "discord", s: "" });
    const drafts = { ...policy("draft", [{ id: "n", type: "notify", props: { target: "discord", urlSecret: "x" } }]), deployed: false };
    stub({
      "GET /policies": () => json({ items: [withNotify, without, unset, drafts], nextCursor: null }),
      "GET /policies/nightly": () => json(withNotify),
      "GET /policies/quiet": () => json(without),
      "GET /policies/template": () => json(unset),
    });
    render(wrap(<Notifications />, "/settings/notifications"));
    const link = await screen.findByRole("link", { name: "nightly" });
    expect(link.getAttribute("href")).toBe("/automation/policies/nightly");
    expect(screen.queryByRole("link", { name: "quiet" })).toBeNull();
    expect(screen.queryByRole("link", { name: "draft" })).toBeNull();
    const none = await screen.findByText(sec.notify.other.none);
    expect(none.className).toContain("muted");
  });
  it("says so when no policy has a notify step", async () => {
    stub({ "GET /policies": () => json({ items: [], nextCursor: null }) });
    render(wrap(<Notifications />, "/settings/notifications"));
    expect(await screen.findByText(sec.notify.other.empty)).toBeTruthy();
  });
});
