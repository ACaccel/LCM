import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Alert } from "../api/types";
import type { TimeRange } from "../components/range-switch";
import { s, sec } from "../strings";
import { AlertsView, alertParam } from "./alerts";
import { jsonResponse } from "./resource/test-fixtures";

const alert = (name: string, over: Partial<Alert> = {}): Alert => ({
  source: "alertmanager",
  fingerprint: name,
  resource: "web",
  name,
  severity: "warning",
  labels: { env: "prod" },
  message: `${name} message`,
  startedAt: "2026-11-01T10:00:00Z",
  updatedAt: "2026-11-01T10:05:00Z",
  ...over,
});

const RANGE: TimeRange = { id: "custom", from: "2026-10-31T00:00:00Z" };

function setup(initial = "/history/activity?type=alerts", items?: Alert[], range: TimeRange = RANGE, resource = "") {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname !== "/api/v1/alerts") return jsonResponse({ error: { code: "not_found", message: url.pathname, details: {} } }, 404);
    urls.push(url);
    return jsonResponse({
      items: items ?? [
        alert("HighErrorRate", { severity: "critical", message: "Error ratio above 5% for 10 minutes", labels: { env: "prod", team: "core" } }),
        alert("DiskFull", { resource: undefined, labels: { host: "nas" }, startedAt: "2026-10-01T10:00:00Z" }),
        alert("Latency", { resolvedAt: "2026-11-01T11:00:00Z" }),
        alert("OldNoise", { resolvedAt: "2026-09-01T11:00:00Z" }),
      ],
      nextCursor: null,
    });
  });
  const router = createMemoryRouter([{ path: "/history/:tab?", element: <AlertsView range={range} resource={resource} /> }], { initialEntries: [initial] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { urls, router };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("external alerts view", () => {
  it("lists firing alerts first whatever the range, then the resolved ones of the range by day", async () => {
    const { urls } = setup();
    await screen.findByText("HighErrorRate");
    expect(urls[0]?.searchParams.get("state")).toBe("all");
    const groups = Array.from(document.querySelectorAll("tr.group")).map((g) => g.textContent);
    expect(groups[0]).toBe(s.alerts.firingGroup(2));
    expect(groups).toHaveLength(2);
    // DiskFull started a month before the range and is still shown: a firing alert is always current.
    expect(screen.getByText("DiskFull")).toBeTruthy();
    expect(screen.getByText("Latency")).toBeTruthy();
    // A resolved alert outside the range is not.
    expect(screen.queryByText("OldNoise")).toBeNull();
    const names = Array.from(document.querySelectorAll("tr.hist-row .hist-open")).map((b) => b.textContent);
    expect(names).toEqual(["HighErrorRate", "DiskFull", "Latency"]);
  });

  it("shows severity as the state of a firing alert and a resolved one as ended, with source and resource", async () => {
    setup();
    const row = (await screen.findByText("HighErrorRate")).closest("tr")!;
    expect(row.textContent).toContain(s.alerts.firing);
    expect(row.textContent).toContain(sec.severityLabels.critical);
    expect(within(row).getByText("alertmanager")).toBeTruthy();
    expect(within(row).getByRole("link", { name: "web" }).getAttribute("href")).toBe("/resources/web");
    expect(within(screen.getByText("DiskFull").closest("tr")!).getByText(s.alerts.unmapped)).toBeTruthy();
    expect(within(screen.getByText("Latency").closest("tr")!).getByText(s.alerts.resolved)).toBeTruthy();
  });

  it("opens a drawer with the full message and the labels, addressed by source and fingerprint", async () => {
    const { router } = setup();
    await userEvent.click(await screen.findByRole("button", { name: "HighErrorRate" }));
    expect(new URLSearchParams(router.state.location.search).get("entry")).toBe(alertParam(alert("HighErrorRate")));
    const drawer = screen.getByRole("complementary", { name: "HighErrorRate" });
    expect(within(drawer).getByText("Error ratio above 5% for 10 minutes")).toBeTruthy();
    expect(within(drawer).getByText("env=prod")).toBeTruthy();
    expect(within(drawer).getByText("team=core")).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: s.alerts.drawer.openResource }).getAttribute("href")).toBe("/resources/web");
    // The fingerprint is technical detail, folded.
    expect(within(drawer).getByText(s.common.technicalDetails).closest("details")!.open).toBe(false);
    await userEvent.click(within(drawer).getByRole("button", { name: s.ui.drawer.close }));
    expect(new URLSearchParams(router.state.location.search).has("entry")).toBe(false);
  });

  it("reopens the alert a link names and steps to the next one", async () => {
    const { router } = setup(`/history/activity?type=alerts&entry=${encodeURIComponent(alertParam(alert("DiskFull")))}`);
    expect(await screen.findByRole("complementary", { name: "DiskFull" })).toBeTruthy();
    await userEvent.keyboard("{ArrowDown}");
    expect(new URLSearchParams(router.state.location.search).get("entry")).toBe(alertParam(alert("Latency")));
  });

  it("searches names, messages, labels and resources, and keeps the search in the address", async () => {
    const { router } = setup();
    await screen.findByText("HighErrorRate");
    await userEvent.type(screen.getByRole("searchbox", { name: s.alerts.search }), "nas");
    expect(screen.queryByText("HighErrorRate")).toBeNull();
    expect(screen.getByText("DiskFull")).toBeTruthy();
    expect(new URLSearchParams(router.state.location.search).get("q")).toBe("nas");
  });

  it("asks the server for the alerts of the chosen resource", async () => {
    const { urls } = setup("/history/activity?type=alerts", [alert("OnlyOne")], RANGE, "web");
    await screen.findByText("OnlyOne");
    expect(urls[0]?.searchParams.get("resource")).toBe("web");
  });

  it("points an empty list at the inbound endpoints", async () => {
    setup("/history/activity?type=alerts", []);
    expect(await screen.findByText(s.alerts.empty)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("link", { name: s.alerts.emptyLink }).getAttribute("href")).toBe("/settings/api#inbound"));
  });
});
