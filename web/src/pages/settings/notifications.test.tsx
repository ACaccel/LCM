import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s, sec } from "../../strings";
import { json, stub, wrap } from "../security/test-fixtures";
import { NotificationsPanel } from "./notifications";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("notifications tab", () => {
  it("says what the page answers and shows the incident notifications and the policy notifications as two sections", async () => {
    stub({ "GET /policies": () => json({ items: [], nextCursor: null }) });
    render(wrap(<NotificationsPanel />, "/settings/notifications"));
    expect(await screen.findByText(s.settings.notifications.about)).toBeTruthy();
    expect(await screen.findByText(sec.notify.rows.security)).toBeTruthy();
    expect(await screen.findByText(sec.notify.rows.test)).toBeTruthy();
    expect(screen.getByText(sec.notify.settingsTitle)).toBeTruthy();
    expect(await screen.findByText(sec.notify.other.title)).toBeTruthy();
    expect(await screen.findByText(sec.notify.other.empty)).toBeTruthy();
  });
});
