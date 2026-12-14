import { cleanup, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { describe, expect, it } from "vitest";
import { Moved, movedPages } from "./redirects";

function Where() {
  const { pathname, search, hash } = useLocation();
  return <p data-testid="where">{`${pathname}${search}${hash}`}</p>;
}

function land(entry: string) {
  const router = createMemoryRouter([...movedPages.map((m) => ({ path: m.path, element: <Moved to={m.to} /> })), { path: "*", element: <Where /> }], {
    initialEntries: [entry],
  });
  render(<RouterProvider router={router} />);
  return screen.findByTestId("where");
}

describe("moved pages", () => {
  it.each([
    // The regrouped top-level pages.
    ["/policies", "/automation/policies"],
    ["/policies/deploy%20web", "/automation/policies/deploy%20web"],
    ["/runs?policy=web&status=failed", "/automation/runs?policy=web&status=failed"],
    ["/timeline?type=health", "/history/activity?type=health"],
    ["/audit?actor=ci#top", "/history/audit?actor=ci#top"],
    // History: the alerts are an activity filter.
    ["/alerts?state=resolved", "/history/activity?state=resolved&kind=alert"],
    ["/history/timeline", "/history/activity"],
    ["/history/timeline?range=7d", "/history/activity?range=7d"],
    ["/history/alerts?range=7d", "/history/activity?range=7d&kind=alert"],
    // A run opens by a search parameter.
    ["/runs/run-0001", "/automation/runs?run=run-0001"],
    ["/automation/runs/run-0001", "/automation/runs?run=run-0001"],
    ["/automation/runs/run-0001?view=graph", "/automation/runs?view=graph&run=run-0001"],
    // The topology is a view of the resource list.
    ["/topology", "/resources?view=graph"],
    ["/topology?onlyLinked=0", "/resources?onlyLinked=0&view=graph"],
    // Security tabs.
    ["/security/host", "/security/hosts"],
    ["/security/host?machineId=m1", "/security/hosts?machineId=m1"],
    ["/security/overview", "/security/incidents"],
    ["/security/rules", "/security/hosts"],
    ["/security/checks", "/security/hosts"],
    // Settings tabs.
    ["/settings/ownership", "/settings"],
    ["/settings/sources", "/settings"],
    ["/settings/tokens", "/settings/api"],
    ["/settings/host", "/settings/api"],
    ["/settings/host#inbound", "/settings/api#inbound"],
    ["/settings/locks", "/automation/runs"],
    ["/settings/connections", "/settings/api"],
    ["/security/notifications", "/settings/notifications"],
  ])("sends %s to %s", async (from, to) => {
    expect((await land(from)).textContent).toBe(to);
  });

  it.each([
    ["manage", "records"],
    ["deployments", "records"],
    ["backups", "records"],
    ["maintenance", "records"],
    ["operations", "records"],
    ["delivery", "records"],
    ["history", "records"],
    ["timeline", "records"],
    ["automation", "overview"],
    ["policies", "overview"],
    ["checks", "overview"],
    ["monitoring", "overview"],
    ["relations", "config"],
  ])("sends the old resource tab %s to %s", async (old, current) => {
    expect((await land(`/resources/notes-api/${old}`)).textContent).toBe(`/resources/notes-api/${current}`);
    cleanup();
    expect((await land(`/resources/notes-api/${old}?range=7d#x`)).textContent).toBe(`/resources/notes-api/${current}?range=7d#x`);
  });

  it("sends the old events tab to the records filtered to observations, and encodes the name", async () => {
    expect((await land("/resources/home%20router/events")).textContent).toBe("/resources/home%20router/records?kind=observation");
  });

  it("leaves current addresses alone", async () => {
    for (const current of ["/resources/notes-api/overview", "/resources/notes-api/security", "/resources/notes-api/records", "/resources/notes-api/config", "/security/hosts", "/settings/api", "/settings/notifications", "/history/activity"]) {
      cleanup();
      expect((await land(current)).textContent).toBe(current);
    }
  });
});
