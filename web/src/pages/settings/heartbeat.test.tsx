import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s } from "../../strings";
import { json, stub, systemNotifications, wrap } from "../security/test-fixtures";
import { HeartbeatCard, heartbeatState } from "./heartbeat";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const t = s.settings.heartbeat;

describe("heartbeat card", () => {
  it("shows the heartbeat and says how to set it up, with no switches", async () => {
    stub();
    render(wrap(<HeartbeatCard />, "/settings/notifications"));
    expect(await screen.findByText(t.states.off)).toBeTruthy();
    expect(screen.getByText(t.setup)).toBeTruthy();
    // LCM sends nothing on its own: nothing to turn on or off, and an idle queue is not shown.
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(t.queue)).toBeNull();
  });

  it("shows the queue of policy messages only when something is waiting or lost", async () => {
    stub({ "GET /system-notifications": () => json({ ...systemNotifications, pending: 2, dropped: 1, lastError: "Delivery failed on webhook; retry scheduled" }) });
    render(wrap(<HeartbeatCard />, "/settings/notifications"));
    expect(await screen.findByText(t.queue)).toBeTruthy();
    expect(screen.getByText(`${t.queueItems.pending} 2`)).toBeTruthy();
    expect(screen.getByText(`${t.queueItems.dropped} 1`)).toBeTruthy();
    expect(screen.getByText(/Delivery failed on webhook/)).toBeTruthy();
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
    render(wrap(<HeartbeatCard />, "/settings/notifications"));
    expect(await screen.findByText(t.states.bad)).toBeTruthy();
    expect(screen.getByText(/the monitor answered 502/)).toBeTruthy();
  });
});
