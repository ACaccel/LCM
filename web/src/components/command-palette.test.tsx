import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceAction, ResourceSummary } from "../api/types";
import { jsonResponse, resourceFixture } from "../pages/resource/test-fixtures";
import { s } from "../strings";
import { CommandPalette } from "./command-palette";
import { ToastProvider } from "./toast";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const offer = (name: string, available = true): ResourceAction => ({
  name,
  kind: "action",
  available,
  reason: available ? "" : "invalidState",
  reasonMessage: { code: "", params: {}, message: "" },
  risk: "reversible",
  policy: false,
});

const summary = (name: string, type: ResourceSummary["type"] = "service"): ResourceSummary => ({
  id: `id-${name}`,
  name,
  type,
  adapter: "systemd",
  phase: "managed",
  labels: {},
  state: "running",
  stateSince: null,
  health: "healthy",
  version: 1,
  updatedAt: "2026-11-01T00:00:00Z",
  deployedVersion: "",
  managedBy: null,
  relations: [],
});

const policy = (name: string, over: object = {}) => ({
  name,
  labels: {},
  latestVersion: 1,
  deployedVersion: 1,
  deployed: true,
  paused: false,
  deployedAt: null,
  updatedAt: "2026-11-01T00:00:00Z",
  triggers: [{ id: "t", type: "trigger.git", props: {} }],
  targets: [],
  lastRun: null,
  managedBy: null,
  relation: null,
  ...over,
});

interface Call {
  method: string;
  path: string;
  body: string;
}

function stubServer(opts: { actionStatus?: "succeeded" | "failed" } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    const body = req.method === "GET" ? "" : await req.clone().text();
    if (req.method !== "GET") calls.push({ method: req.method, path: url.pathname, body });
    switch (url.pathname) {
      case "/api/v1/resources":
        return jsonResponse({ items: [summary("pleiades"), summary("mongodb-pleiades"), summary("workstation", "machine")], nextCursor: null });
      case "/api/v1/resources/pleiades":
        return jsonResponse(resourceFixture({ name: "pleiades", actions: [offer("deploy"), offer("restart"), offer("backup"), offer("stop", false)] }));
      case "/api/v1/resources/mongodb-pleiades":
        return jsonResponse(resourceFixture({ name: "mongodb-pleiades", actions: [offer("backup")] }));
      case "/api/v1/policies":
        return jsonResponse({
          items: [
            policy("pleiades-auto-deploy", { lastRun: { id: "r1", status: "succeeded", mode: "live", createdAt: "2026-11-01T13:51:00Z" } }),
            policy("nightly", { triggers: [{ id: "c", type: "trigger.cron", props: {} }] }),
          ],
          nextCursor: null,
        });
      case "/api/v1/resources/pleiades/actions/backup":
        return jsonResponse({ actionId: "act-1", status: "running" }, 202);
      case "/api/v1/actions/act-1":
        return jsonResponse({
          id: "act-1",
          resource: "pleiades",
          action: "backup",
          status: opts.actionStatus ?? "succeeded",
          actor: { kind: "user", id: "1", name: "admin" },
          startedAt: "2026-11-01T00:00:00Z",
          finishedAt: "2026-11-01T00:00:05Z",
          result: null,
          error: opts.actionStatus === "failed" ? "disk full" : "",
        });
    }
    return jsonResponse({ error: { code: "not_found", message: `unexpected ${url.pathname}`, details: {} } }, 404);
  });
  return calls;
}

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open palette
      </button>
      <CommandPalette open={open} onClose={() => setOpen(false)} />
      <Where />
    </>
  );
}

function setup() {
  const router = createMemoryRouter([{ path: "*", element: <Harness /> }], { initialEntries: ["/"] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const where = () => screen.getByTestId("where").textContent;
const box = () => screen.getByRole("combobox", { name: s.palette.placeholder });
const rows = () => screen.getAllByRole("option").map((o) => o.textContent);

describe("command palette", () => {
  it("opens as a dialog with a combobox and a listbox, and Escape closes it", async () => {
    stubServer();
    const user = setup();
    expect(screen.getByRole("dialog", { name: s.palette.title })).toBeTruthy();
    expect(document.activeElement).toBe(box());
    expect(screen.getByRole("listbox", { name: s.palette.results })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("filters resources by name and shows their type and health", async () => {
    stubServer();
    const user = setup();
    await screen.findByRole("option", { name: /workstation/ });
    await user.type(box(), "mongo");
    await waitFor(() => expect(rows().some((r) => r?.startsWith("mongodb-pleiades"))).toBe(true));
    expect(rows().some((r) => r?.startsWith("workstation"))).toBe(false);
    expect(screen.getByText(s.palette.meta(s.resourceType.service!, s.health.healthy))).toBeTruthy();
  });

  it("moves with the arrow keys and opens the chosen resource with Enter", async () => {
    stubServer();
    const user = setup();
    await screen.findByRole("option", { name: /workstation/ });
    await user.type(box(), "pleiades");
    await screen.findByRole("option", { name: /pleiades-auto-deploy/ });
    const first = screen.getAllByRole("option")[0]!;
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(box().getAttribute("aria-activedescendant")).toBe(first.id);
    await user.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("option")[1]!.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowUp}{Enter}");
    expect(where()).toBe("/resources/pleiades");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the actions a matched resource offers and sends deploy through the confirmation on its page", async () => {
    stubServer();
    const user = setup();
    await user.type(box(), "pleiades");
    const deploy = await screen.findByRole("option", { name: new RegExp(s.palette.confirmAction("部署", "pleiades")) });
    expect(deploy.textContent).toContain(s.palette.confirmHint);
    // Unavailable actions are not offered.
    expect(screen.queryByRole("option", { name: new RegExp(`${s.actionName.stop} pleiades`) })).toBeNull();
    await user.click(deploy);
    expect(where()).toBe("/resources/pleiades/overview?action=deploy");
  });

  it("narrows the actions by the action word typed", async () => {
    stubServer();
    const user = setup();
    await user.type(box(), "備份 plei");
    await screen.findByRole("option", { name: new RegExp(s.palette.runAction("備份", "pleiades")) });
    expect(screen.queryByRole("option", { name: new RegExp("部署 pleiades") })).toBeNull();
    expect(screen.getByRole("option", { name: new RegExp(s.palette.runAction("備份", "mongodb-pleiades")) })).toBeTruthy();
  });

  it("starts a backup directly with one Enter and reports the result in a toast", async () => {
    const calls = stubServer();
    const user = setup();
    await user.type(box(), "backup pleiades");
    const backup = await screen.findByRole("option", { name: new RegExp(`^${s.palette.runAction("備份", "pleiades")}`) });
    expect(backup.textContent).toContain(s.palette.directHint);
    // Move onto the backup row and run it.
    const index = screen.getAllByRole("option").indexOf(backup);
    await user.keyboard("{ArrowDown}".repeat(index));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(calls).toEqual([{ method: "POST", path: "/api/v1/resources/pleiades/actions/backup", body: "{}" }]));
    expect(await screen.findByText(s.palette.started("備份", "pleiades"))).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(where()).toBe("/");
    // The server answers after the poll interval; the toast then says how it ended.
    expect(await screen.findByText(s.palette.finished("備份", "pleiades"), undefined, { timeout: 4000 })).toBeTruthy();
  });

  it("shows policies with their trigger in plain words and the last result", async () => {
    stubServer();
    const user = setup();
    await user.type(box(), "auto-deploy");
    const row = await screen.findByRole("option", { name: /pleiades-auto-deploy/ });
    expect(row.textContent).toContain("Git 推送時");
    expect(row.textContent).toContain(s.runStatus.succeeded);
    await user.keyboard("{Enter}");
    expect(where()).toBe("/automation/policies/pleiades-auto-deploy");
  });

  it("jumps to pages and says when nothing matches", async () => {
    stubServer();
    const user = setup();
    await user.type(box(), "token");
    await user.click(await screen.findByRole("option", { name: new RegExp(s.settings.tabs.tokens) }));
    expect(where()).toBe("/settings/tokens");
    await user.click(screen.getByRole("button", { name: "open palette" }));
    await user.type(box(), "zzzzzz");
    expect(await screen.findByText(s.palette.empty)).toBeTruthy();
  });
});
