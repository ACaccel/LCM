import { render, screen } from "@testing-library/react";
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
    ["/policies", "/automation/policies"],
    ["/policies/deploy%20web", "/automation/policies/deploy%20web"],
    ["/runs?policy=web&status=failed", "/automation/runs?policy=web&status=failed"],
    ["/runs/run-0001", "/automation/runs/run-0001"],
    ["/timeline?kind=alert", "/history/timeline?kind=alert"],
    ["/audit?actor=ci#top", "/history/audit?actor=ci#top"],
    ["/alerts?state=resolved", "/history/alerts?state=resolved"],
  ])("sends %s to %s", async (from, to) => {
    expect((await land(from)).textContent).toBe(to);
  });
});
