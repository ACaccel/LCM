import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PolicySummary, ResourceDetail } from "../../api/types";
import { s } from "../../strings";
import { AutomationCard } from "./overview";
import { freshMachine, jsonResponse, resourceFixture } from "./test-fixtures";

const policy = (name: string, relation: PolicySummary["relation"], over: Partial<PolicySummary> = {}): PolicySummary => ({
  name,
  labels: {},
  latestVersion: 1,
  deployedVersion: 1,
  deployed: true,
  paused: false,
  deployedAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  triggers: [],
  targets: [],
  lastRun: null,
  notifications: [],
  recentRuns: [],
  relation,
  ...over,
});

function mount(detail: ResourceDetail, items: PolicySummary[]) {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/v1/policies") {
      urls.push(url);
      return jsonResponse({ items, nextCursor: null });
    }
    return jsonResponse({ items: [], nextCursor: null });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <AutomationCard detail={detail} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("automation card", () => {
  it("asks the server for the policies of this resource and shows how each concerns it", async () => {
    const urls = mount(resourceFixture({ name: "web" }), [
      policy("web-restart", { kind: "acts", types: ["lifecycle.restart", "notify.log"] }),
      policy("watch-web", { kind: "watches", types: [] }),
      policy("pick-at-run", { kind: "dynamic", types: [] }, { paused: true }),
    ]);
    const first = (await screen.findByRole("link", { name: "web-restart" })).closest(".rd-li") as HTMLElement;
    expect(urls[0]?.searchParams.get("resource")).toBe("web");
    expect(screen.getByRole("link", { name: "web-restart" }).getAttribute("href")).toBe("/automation/policies/web-restart");
    expect(first.textContent).toContain(s.resource.related.policy);
    const watching = screen.getByRole("link", { name: "watch-web" }).closest(".rd-li") as HTMLElement;
    expect(watching.textContent).toContain(s.resource.related.watches);
    const paused = screen.getByRole("link", { name: "pick-at-run" }).closest(".rd-li") as HTMLElement;
    expect(paused.textContent).toContain(s.policies.paused);
    expect(screen.getByRole("link", { name: s.rd.automation.runs }).getAttribute("href")).toBe("/automation/runs?resource=web&range=30d");
  });

  it("says so when no policy concerns the resource", async () => {
    mount(resourceFixture({ name: "web" }), []);
    expect(await screen.findByText(s.resourcePolicies.empty)).toBeTruthy();
    expect(screen.queryByRole("link", { name: s.rd.automation.runs })).toBeNull();
  });

  it("offers a template only for a managed service", async () => {
    mount(resourceFixture({ name: "web", phase: "managed" }), []);
    expect(await screen.findByRole("button", { name: s.resourcePolicies.applyTemplate })).toBeTruthy();
    cleanup();
    mount(resourceFixture({ name: "web", phase: "retired" }), []);
    await screen.findByText(s.resourcePolicies.empty);
    expect(screen.queryByRole("button", { name: s.resourcePolicies.applyTemplate })).toBeNull();
    cleanup();
    mount(freshMachine(), []);
    await screen.findByText(s.resourcePolicies.empty);
    expect(screen.queryByRole("button", { name: s.resourcePolicies.applyTemplate })).toBeNull();
  });
});
