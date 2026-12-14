import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s } from "../../strings";
import { json, stub, systemNotifications, wrap } from "../security/test-fixtures";
import { SystemNotificationsCard, heartbeatState } from "./system-notifications";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const t = s.settings.systemNotifications;

describe("system notifications", () => {
  it("shows a switch for each kind with its meaning and the last send", async () => {
    stub();
    render(wrap(<SystemNotificationsCard />, "/settings/notifications"));
    expect(await screen.findByText(t.kinds.run.name)).toBeTruthy();
    for (const kind of Object.values(t.kinds)) {
      expect(screen.getByText(kind.name)).toBeTruthy();
      expect(screen.getByText(kind.meaning)).toBeTruthy();
    }
    expect(screen.getAllByText(t.on).length).toBe(3);
    expect(screen.getAllByText(t.off).length).toBe(1);
    expect(screen.queryByText(t.noChannel)).toBeNull();
    // The heartbeat is read-only and says how to set it up.
    expect(screen.getByText(t.heartbeat.name)).toBeTruthy();
    expect(screen.getByText(t.heartbeat.setup)).toBeTruthy();
  });

  it("warns that nothing is sent without a channel", async () => {
    stub({ "GET /system-notifications": () => json({ ...systemNotifications, configured: false, channels: [] }) });
    render(wrap(<SystemNotificationsCard />, "/settings/notifications"));
    expect(await screen.findByText(t.noChannel)).toBeTruthy();
  });

  it("turns a kind off with a reason and the reviewed version", async () => {
    const seen = stub();
    render(wrap(<SystemNotificationsCard />, "/settings/notifications"));
    const row = (await screen.findByText(t.kinds.run.name)).closest(".ui-set") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: t.turnOff }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(t.turnOffBody)).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: t.turnOff });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "noisy while testing" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(seen.some((r) => r.method === "PUT")).toBe(true));
    const put = seen.find((r) => r.method === "PUT");
    expect(put?.match).toBe('"2"');
    expect(put?.body).toEqual({ kinds: { run: false }, reason: "noisy while testing" });
  });

  it("turns a switched-off kind on again", async () => {
    const seen = stub();
    render(wrap(<SystemNotificationsCard />, "/settings/notifications"));
    const row = (await screen.findByText(t.kinds.backup.name)).closest(".ui-set") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: t.turnOn }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "wanted again" } });
    fireEvent.click(within(dialog).getByRole("button", { name: t.turnOn }));
    await waitFor(() => expect(seen.some((r) => r.method === "PUT")).toBe(true));
    expect(seen.find((r) => r.method === "PUT")?.body).toEqual({ kinds: { backup: true }, reason: "wanted again" });
  });

  it("reads the heartbeat state", () => {
    const base = { configured: true, intervalSeconds: 300, lastSuccessAt: null, lastFailureAt: null, lastFailure: "" };
    expect(heartbeatState({ ...base, configured: false })).toBe("off");
    expect(heartbeatState(base)).toBe("waiting");
    expect(heartbeatState({ ...base, lastSuccessAt: "2026-11-02T01:00:00Z" })).toBe("ok");
    expect(heartbeatState({ ...base, lastSuccessAt: "2026-11-02T01:00:00Z", lastFailureAt: "2026-11-02T01:05:00Z" })).toBe("bad");
    expect(heartbeatState({ ...base, lastSuccessAt: "2026-11-02T01:05:00Z", lastFailureAt: "2026-11-02T01:00:00Z" })).toBe("ok");
  });

  it("shows a failing heartbeat with its error", async () => {
    stub({
      "GET /system-notifications": () =>
        json({
          ...systemNotifications,
          heartbeat: { configured: true, intervalSeconds: 300, lastSuccessAt: "2026-11-02T01:00:00Z", lastFailureAt: "2026-11-02T01:05:00Z", lastFailure: "the monitor answered 502" },
        }),
    });
    render(wrap(<SystemNotificationsCard />, "/settings/notifications"));
    expect(await screen.findByText(t.heartbeat.states.bad)).toBeTruthy();
    expect(screen.getByText(/the monitor answered 502/)).toBeTruthy();
  });
});
