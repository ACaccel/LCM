import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Deployment } from "../../api/types";
import { DeploymentChart, DeploymentSummary, chartedDeployments } from "./deployments";

const T0 = Date.parse("2026-11-05T00:00:00Z");
const deployment = (id: number, minutes: number, seconds: number | null, outcome: Deployment["outcome"]): Deployment => ({
  id,
  resource: "web",
  action: "deploy",
  version: `abcdef${id}0123456789`,
  previousVersion: "",
  startedAt: new Date(T0 + minutes * 60_000).toISOString(),
  finishedAt: seconds === null ? null : new Date(T0 + minutes * 60_000 + seconds * 1000).toISOString(),
  outcome,
  actor: { kind: "user", id: "u", name: "Test admin" },
  runId: "",
  error: "",
  logExcerpt: "",
});

describe("deployment chart", () => {
  it("charts the latest deployments oldest first", () => {
    const items = Array.from({ length: 40 }, (_, i) => deployment(i, 40 - i, 10, "succeeded"));
    const shown = chartedDeployments(items);
    expect(shown).toHaveLength(30);
    expect(Date.parse(shown[0]!.startedAt)).toBeLessThan(Date.parse(shown[29]!.startedAt));
    expect(shown.at(-1)?.id).toBe(0);
  });

  it("draws a bar per deployment coloured by outcome", () => {
    const items = [deployment(3, 30, 20, "failed"), deployment(2, 20, 60, "succeeded"), deployment(1, 10, 5, "succeeded")];
    const { container } = render(<DeploymentChart items={items} />);
    const fills = [...container.querySelectorAll("rect.chart-bar")].map((r) => r.getAttribute("fill"));
    expect(fills).toEqual(["var(--ok)", "var(--ok)", "var(--bad)"]);
    // The tallest bar is the 60 s deployment.
    const heights = [...container.querySelectorAll("rect.chart-bar")].map((r) => Number(r.getAttribute("height")));
    expect(heights[1]).toBe(Math.max(...heights));
    expect(screen.getByRole("group", { name: /部署耗時/ })).toBeTruthy();
  });

  it("describes a deployment by keyboard", () => {
    render(<DeploymentChart items={[deployment(2, 20, 60, "succeeded"), deployment(1, 10, 5, "failed")]} />);
    const frame = screen.getByRole("group", { name: /部署耗時/ });
    fireEvent.focus(frame);
    fireEvent.keyDown(frame, { key: "Home" });
    expect(screen.getByRole("status").textContent).toContain("失敗");
    expect(screen.getByRole("status").textContent).toContain("5s");
  });
});

describe("deployment summary", () => {
  it("shows the success rate of the finished deployments beside the chart", () => {
    render(<DeploymentSummary items={[deployment(3, 30, 20, "failed"), deployment(2, 20, 60, "succeeded"), deployment(1, 10, 5, "succeeded")]} />);
    expect(screen.getByText(/成功率 67% \(2\/3\)/)).toBeTruthy();
    expect(screen.getByRole("group", { name: /部署耗時/ })).toBeTruthy();
  });

  it("leaves a running deployment out of the rate", () => {
    render(<DeploymentSummary items={[deployment(2, 20, null, "running"), deployment(1, 10, 5, "succeeded")]} />);
    expect(screen.getByText(/成功率 100% \(1\/1\)/)).toBeTruthy();
  });
});
