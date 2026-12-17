import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "../api/types";
import type { TimeRange } from "../components/range-switch";
import { s } from "../strings";
import { actionLabel, actorClass, actorName, AuditTab, foldAudit } from "./audit";
import { jsonResponse } from "./resource/test-fixtures";

const entry = (id: number, over: Partial<AuditEntry> = {}): AuditEntry => ({
  id,
  time: "2026-11-01T10:00:00Z",
  actor: { kind: "user", id: "1", name: "admin" },
  action: "service.restart",
  target: "web",
  details: { actionId: "act-1" },
  outcome: "ok",
  ...over,
});
const system = (id: number, over: Partial<AuditEntry> = {}) =>
  entry(id, { actor: { kind: "system", id: "security", name: "security" }, action: "security.prune", target: "", details: {}, ...over });

interface Served {
  /** The tab's own requests (a page of 100). */
  tab: URL[];
  /** The read that counts the hidden system entries. */
  hidden: URL[];
  /** The read that counts what LCM and its policies did on their own. */
  automatic: URL[];
  /** Reads of one entry by cursor. */
  lone: URL[];
  router: ReturnType<typeof createMemoryRouter>;
}

/** Serves the audit endpoint: a first page, an optional second page behind `before=9`, system entries for the hidden count. */
function setup(initial = "/history/audit", first?: AuditEntry[], hiddenEntries: AuditEntry[] = [system(100), system(99)], range: TimeRange = { id: "custom" }): Served {
  const served: Served = { tab: [], hidden: [], automatic: [], lone: [], router: undefined as never };
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname !== "/api/v1/audit") return jsonResponse({ error: { code: "not_found", message: url.pathname, details: {} } }, 404);
    const limit = url.searchParams.get("limit");
    if (limit === "1") {
      served.lone.push(url);
      const before = Number(url.searchParams.get("before"));
      return jsonResponse({ items: before === 43 ? [entry(42, { action: "token.create", target: "token:3", details: { scope: "admin", flag: true } })] : [], nextBefore: null });
    }
    if (url.searchParams.get("action") === "security" && limit === "1000") {
      served.hidden.push(url);
      return jsonResponse({ items: hiddenEntries, nextBefore: null });
    }
    if (url.searchParams.get("actorKind") === "system" && limit === "1000") {
      served.automatic.push(url);
      return jsonResponse({ items: [system(98, { action: "service.deploy", target: "web" })], nextBefore: null });
    }
    served.tab.push(url);
    if (first && !url.searchParams.has("before")) return jsonResponse({ items: first, nextBefore: null });
    if (url.searchParams.get("before") === "9") return jsonResponse({ items: [entry(8, { action: "token.create", target: "token:3", details: {}, outcome: "denied" })], nextBefore: null });
    return jsonResponse({
      items: [entry(10), entry(9, { actor: { kind: "token", id: "2", name: "ci" }, action: "service.deploy", outcome: "error" })],
      nextBefore: 9,
    });
  });
  const router = createMemoryRouter([{ path: "/history/:tab?", element: <AuditTab range={range} /> }], { initialEntries: [initial] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  served.router = router;
  return served;
}
const openFilter = () => userEvent.click(screen.getByText(`${s.common.filter} ▾`));
/** The filter popover: its labels repeat column and group names elsewhere on the page. */
const popover = () => within(document.querySelector<HTMLElement>(".ui-chip-popover")!);
const params = (r: Served) => new URLSearchParams(r.router.state.location.search);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("audit table", () => {
  it("has the columns of the spec, one row per entry, and groups the rows by day", async () => {
    setup();
    await screen.findByText(actionLabel("service.restart"));
    const table = screen.getByRole("table", { name: s.audit.title });
    expect(within(table).getAllByRole("columnheader").map((c) => c.textContent)).toEqual([s.audit.heads.time, s.audit.heads.actor, s.audit.heads.action, s.audit.heads.target, s.audit.heads.outcome]);
    expect(within(table).getAllByRole("rowgroup").length).toBeGreaterThan(1);
    expect(table.querySelectorAll("tr.group")).toHaveLength(1);
    const rows = Array.from(table.querySelectorAll("tr.hist-row"));
    expect(rows).toHaveLength(2);
    // The person: name and the kind of actor; the target is a link to the resource.
    expect(rows[0]!.textContent).toContain("admin");
    expect(rows[0]!.textContent).toContain(s.audit.kinds["user"]!);
    expect(within(rows[0] as HTMLElement).getByRole("link", { name: "web" }).getAttribute("href")).toBe("/resources/web");
    expect(within(rows[0] as HTMLElement).getByText(s.ui.status.succeeded)).toBeTruthy();
    expect(rows[1]!.textContent).toContain(s.audit.kinds["token"]!);
    expect(within(rows[1] as HTMLElement).getByText(s.ui.status.failed)).toBeTruthy();
  });

  it("names the actor of a policy run without the server's prefix", async () => {
    setup("/history/audit", [
      entry(5, { actor: { kind: "system", id: "run:r1", name: "policy nightly-backup" }, action: "service.backup" }),
    ]);
    const rows = await screen.findAllByRole("row");
    const flow = rows.find((r) => r.textContent?.includes("nightly-backup"))!;
    expect(flow.textContent).toContain(s.audit.kinds["flow"]!);
    expect(within(flow).getByRole("link", { name: "nightly-backup" }).getAttribute("href")).toBe("/automation/policies/nightly-backup");
  });

  it("classifies actors and keeps an action nobody has named as its code", () => {
    expect(actorClass({ kind: "user", id: "1", name: "admin" })).toBe("user");
    expect(actorClass({ kind: "token", id: "agent:x", name: "agent:x" })).toBe("token");
    expect(actorClass({ kind: "system", id: "run:1", name: "policy nightly" })).toBe("flow");
    expect(actorClass({ kind: "system", id: "security", name: "security" })).toBe("system");
    expect(actorName({ kind: "system", id: "run:1", name: "policy nightly" })).toBe("nightly");
    expect(actionLabel("made.up")).toBe("made.up");
  });

  it("loads the next page behind a button", async () => {
    const r = setup();
    await userEvent.click(await screen.findByRole("button", { name: s.common.more }));
    await waitFor(() => expect(r.tab.at(-1)?.searchParams.get("before")).toBe("9"));
    expect(await screen.findByText(actionLabel("token.create"))).toBeTruthy();
    expect(screen.getByText(s.audit.outcomes["denied"]!)).toBeTruthy();
    expect(screen.queryByRole("button", { name: s.common.more })).toBeNull();
  });

  it("says nothing matched, and that system entries are hidden", async () => {
    setup("/history/audit", []);
    expect(await screen.findByText(s.audit.empty)).toBeTruthy();
    // What LCM did on its own is one click away even when nobody did anything.
    expect(await screen.findByText(s.audit.emptyAuto)).toBeTruthy();
    expect(await screen.findByRole("button", { name: s.audit.hiddenAuto("1") })).toBeTruthy();
  });
});

describe("automatic work", () => {
  it("is left out as the tab opens, counted in one folded line, and shown from it", async () => {
    const r = setup();
    await screen.findByText(actionLabel("service.restart"));
    expect(r.tab[0]!.searchParams.getAll("actorKind")).toEqual(["user", "ai", "token"]);
    expect(r.automatic[0]!.searchParams.getAll("excludeAction")).toHaveLength(4);
    // The scheduled collection is a fold within the automatic work, not beside it.
    expect(screen.queryByRole("button", { name: s.audit.hidden("2") })).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: s.audit.hiddenAuto("1") }));
    expect(params(r).get("auto")).toBe("1");
    await waitFor(() => expect(r.tab.at(-1)?.searchParams.has("actorKind")).toBe(false));
    expect(await screen.findByRole("button", { name: s.audit.hidden("2") })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.audit.hideAuto }));
    expect(params(r).has("auto")).toBe(false);
  });

  it("is not left out when a filter, an automatic actor's chip or an open entry asks for it", async () => {
    for (const path of ["/history/audit?target=web", "/history/audit?class=system", "/history/audit?class=flow", "/history/audit?entry=10"]) {
      const r = setup(path);
      await waitFor(() => expect(r.tab.length).toBeGreaterThan(0));
      expect(r.tab[0]!.searchParams.has("actorKind")).toBe(false);
      cleanup();
    }
  });
});

describe("system routine work", () => {
  it("is left out by the server's excludeAction and counted in one folded line", async () => {
    const r = setup("/history/audit?auto=1");
    await screen.findByText(actionLabel("service.restart"));
    expect(r.tab[0]!.searchParams.getAll("excludeAction")).toEqual(["security.ingest", "security.observe", "security.traffic", "security.prune"]);
    expect(r.tab[0]!.searchParams.has("routine")).toBe(false);
    expect(await screen.findByRole("button", { name: s.audit.hidden("2") })).toBeTruthy();
  });

  it("is shown from the folded line, with identical consecutive entries folded into a counted row", async () => {
    const r = setup("/history/audit?auto=1", [
      system(5, { time: "2026-11-01T12:00:00Z" }),
      system(4, { time: "2026-11-01T11:00:00Z" }),
      system(3, { time: "2026-11-01T10:00:00Z" }),
      entry(2, { target: "web" }),
      system(1, { time: "2026-11-01T09:00:00Z" }),
    ]);
    await screen.findByText(actionLabel("service.restart"));
    await userEvent.click(await screen.findByRole("button", { name: s.audit.hidden("2") }));
    await waitFor(() => expect(r.tab.at(-1)?.searchParams.has("excludeAction")).toBe(false));
    expect(params(r).get("routine")).toBe("1");
    const rows = document.querySelectorAll("tr.hist-row");
    // Three prune entries fold; the person's entry and the earlier prune stay separate.
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain(s.audit.repeated(3));
    expect(rows[2]!.textContent).not.toContain(s.audit.repeated(1));
    // The same line hides them again.
    await userEvent.click(screen.getByRole("button", { name: s.audit.hideRoutine }));
    expect(params(r).has("routine")).toBe(false);
  });

  it("folds on the target for system actions that are not routine collection and keeps people apart", () => {
    const run = (id: number, target: string) => entry(id, { actor: { kind: "system", id: "run:1", name: "policy nightly" }, action: "run.start", target });
    expect(foldAudit([run(3, "run:a"), run(2, "run:a"), run(1, "run:b")]).map((x) => x.count)).toEqual([2, 1]);
    expect(foldAudit([entry(2), entry(1)]).map((x) => x.count)).toEqual([1, 1]);
    const ingest = (id: number, target: string) => system(id, { action: "security.ingest", target });
    expect(foldAudit([ingest(2, "e1"), ingest(1, "e2")]).map((x) => x.count)).toEqual([2]);
    // Notifications each name their own incident and still fold, keeping every entry for the row to list.
    const notify = (id: number) => system(id, { action: "security.notify", target: `sec-${id.toString(16).padStart(8, "0")}` });
    const folded = foldAudit([notify(3), notify(2), notify(1)]);
    expect(folded.map((x) => x.count)).toEqual([3]);
    expect(folded[0]?.members.map((m) => m.id)).toEqual([3, 2, 1]);
    expect(foldAudit([ingest(2, "e1"), { ...ingest(1, "e2"), outcome: "error" }]).map((x) => x.count)).toEqual([1, 1]);
  });
});

describe("targets and folded rows", () => {
  it("links an incident, a run, a policy and a resource target to their places", async () => {
    setup("/history/audit", [
      entry(5, { actor: { kind: "system", id: "security", name: "security" }, action: "security.notify", target: "sec-5bfb14f56f01b6f7665145eeae624e9d", details: {} }),
      entry(4, { action: "run.cancel", target: "run:r1", details: {} }),
      entry(3, { action: "policy.deploy", target: "policy:nightly", details: {} }),
      entry(2, { action: "resource.save", target: "edge-sim", details: {} }),
    ]);
    await screen.findByText(actionLabel("security.notify"));
    const href = (text: string) => screen.getByRole("link", { name: text }).getAttribute("href");
    expect(href("sec-5bfb14f5")).toBe("/security/incidents?incident=sec-5bfb14f56f01b6f7665145eeae624e9d");
    expect(href("r1")).toBe("/automation/runs?run=r1");
    expect(href("nightly")).toBe("/automation/policies/nightly");
    expect(href("edge-sim")).toBe("/resources/edge-sim");
  });

  it("folds consecutive system entries with different targets into one row that opens to its entries", async () => {
    const notify = (id: number) => system(id, { action: "security.notify", target: `sec-${id}aaaaaaaaaaaa` });
    setup("/history/audit", [notify(3), notify(2), notify(1)]);
    await screen.findByText(actionLabel("security.notify"));
    expect(document.querySelectorAll("tr.hist-row")).toHaveLength(1);
    const row = document.querySelector("tr.hist-row") as HTMLElement;
    expect(row.textContent).toContain(s.audit.repeated(3));
    expect(row.textContent).toContain(s.audit.targets(3));
    await userEvent.click(within(row).getByRole("button", { name: new RegExp(s.audit.expand) }));
    expect(document.querySelectorAll("tr.hist-member")).toHaveLength(3);
    expect(within(document.querySelector("tr.hist-member") as HTMLElement).getByRole("link").getAttribute("href")).toContain("/security/incidents?incident=sec-3aaaaaaaaaaaa");
  });
});

describe("filters", () => {
  it("narrows the loaded rows by the kind of actor and keeps it in the address", async () => {
    const r = setup();
    await screen.findByText(actionLabel("service.restart"));
    const group = screen.getByRole("group", { name: s.audit.heads.actor });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual([s.common.all, ...["user", "flow", "token", "system"].map((k) => s.audit.kinds[k]!)]);
    await userEvent.click(within(group).getByRole("button", { name: s.audit.kinds["token"]! }));
    expect(params(r).get("class")).toBe("token");
    // A chip that leaves few rows loads the next page by itself; its entry is by a person.
    await waitFor(() => expect(r.tab).toHaveLength(2));
    const rows = Array.from(document.querySelectorAll("tr.hist-row"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("ci");
    expect(rows[0]!.textContent).not.toContain(s.audit.kinds["user"]!);
    await userEvent.click(within(group).getByRole("button", { name: s.common.all }));
    expect(document.querySelectorAll("tr.hist-row")).toHaveLength(3);
  });

  it("searches the action in words, its code, the target and the actor", async () => {
    setup("/history/audit?q=deploy");
    await screen.findByText(actionLabel("service.deploy"));
    expect(document.querySelectorAll("tr.hist-row")).toHaveLength(1);
    await userEvent.clear(screen.getByRole("searchbox", { name: s.audit.search }));
    await userEvent.type(screen.getByRole("searchbox", { name: s.audit.search }), "web");
    expect(document.querySelectorAll("tr.hist-row")).toHaveLength(2);
  });

  it("sends actor, action prefix and target to the server and keeps them in the next page request", async () => {
    const r = setup();
    await screen.findByText(actionLabel("service.restart"));
    await openFilter();
    await userEvent.type(popover().getByLabelText(s.audit.actor), "admin");
    await userEvent.type(popover().getByLabelText(s.audit.action), "service");
    await userEvent.type(popover().getByLabelText(s.audit.target), "web");
    await userEvent.click(screen.getByRole("button", { name: s.common.confirm }));
    await waitFor(() => expect(r.tab.at(-1)?.searchParams.get("actor")).toBe("admin"));
    expect(Object.fromEntries(r.tab.at(-1)!.searchParams)).toMatchObject({ actor: "admin", action: "service", target: "web" });
    await userEvent.click(await screen.findByRole("button", { name: s.common.more }));
    await waitFor(() => expect(r.tab.at(-1)?.searchParams.get("before")).toBe("9"));
    expect(Object.fromEntries(r.tab.at(-1)!.searchParams)).toMatchObject({ before: "9", actor: "admin", action: "service", target: "web" });
  });

  it("starts from the filters in the address and clears them", async () => {
    const r = setup("/history/audit?actor=ci&action=service.deploy");
    await screen.findByText(actionLabel("service.restart"));
    expect(Object.fromEntries(r.tab[0]!.searchParams)).toMatchObject({ actor: "ci", action: "service.deploy" });
    await openFilter();
    expect((popover().getByLabelText(s.audit.actor) as HTMLInputElement).value).toBe("ci");
    await userEvent.click(screen.getByRole("button", { name: s.audit.clear }));
    await waitFor(() => expect(r.tab.at(-1)?.searchParams.has("actor")).toBe(false));
    expect((popover().getByLabelText(s.audit.actor) as HTMLInputElement).value).toBe("");
  });
});

describe("audit drawer", () => {
  it("opens from a row with the details and the raw action code folded, and closes back to the list", async () => {
    const r = setup();
    await userEvent.click(await screen.findByRole("button", { name: actionLabel("service.restart") }));
    expect(params(r).get("entry")).toBe("10");
    const drawer = screen.getByRole("complementary", { name: actionLabel("service.restart") });
    expect(within(drawer).getByText("actionId")).toBeTruthy();
    expect(within(drawer).getByText("act-1")).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: s.audit.drawer.openTarget }).getAttribute("href")).toBe("/resources/web");
    // The raw action code sits behind a fold.
    const fold = within(drawer).getByText(s.audit.drawer.raw).closest("details")!;
    expect(fold.open).toBe(false);
    expect(within(fold).getByText("service.restart", { selector: "code" })).toBeTruthy();
    await userEvent.click(within(drawer).getByRole("button", { name: s.ui.drawer.close }));
    expect(params(r).has("entry")).toBe(false);
    expect(screen.queryByRole("complementary")).toBeNull();
    // The list stays.
    expect(screen.getByText(actionLabel("service.deploy"))).toBeTruthy();
  });

  it("steps through the rows with the arrow keys", async () => {
    const r = setup();
    await userEvent.click(await screen.findByRole("button", { name: actionLabel("service.restart") }));
    await userEvent.keyboard("{ArrowDown}");
    expect(params(r).get("entry")).toBe("9");
    expect(screen.getByRole("complementary", { name: actionLabel("service.deploy") })).toBeTruthy();
  });

  it("reopens an entry named by the address, reading it alone when it is not on the loaded page", async () => {
    const r = setup("/history/audit?entry=42");
    const drawer = await screen.findByRole("complementary", { name: actionLabel("token.create") });
    expect(r.lone[0]!.searchParams.get("before")).toBe("43");
    expect(within(drawer).getByText(s.common.yes)).toBeTruthy();
    expect(within(drawer).getAllByText("admin").length).toBeGreaterThan(0);
  });

  it("says when the entry does not exist", async () => {
    setup("/history/audit?entry=7");
    expect(await screen.findByRole("complementary", { name: s.audit.drawer.notFoundTitle })).toBeTruthy();
  });
});
