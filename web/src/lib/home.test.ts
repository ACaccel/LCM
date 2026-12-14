import { describe, expect, it } from "vitest";
import type { AttentionItem, Overview } from "../api/types";
import { s } from "../strings";
import { MAX_ITEMS, attentionHref, buildItems, resourceCounts, sortItems } from "./home";

type Card = Overview["resources"][number];

const card = (name: string, over: Partial<Card> = {}): Card => ({
  name,
  type: "service",
  state: "running",
  health: "healthy",
  firingAlerts: 0,
  deployedVersion: "",
  lastDeployedAt: null,
  hasChecks: true,
  uptime: null,
  buckets: [],
  lastActivity: null,
  ...over,
});

const overview = (resources: Card[], attention: Overview["attention"] = []): Overview => ({
  generatedAt: "2026-11-01T12:00:00Z",
  types: [],
  attention,
  resources,
  activeRuns: 0,
  deploys: { since: "2026-11-01T00:00:00Z", count: 0 },
  firingAlerts: 0,
});

const item = (over: Partial<AttentionItem>): AttentionItem => ({
  id: "security:i1",
  kind: "security",
  ref: "i1",
  subject: "",
  severity: "warning",
  title: { code: "", params: {}, message: "Incident" },
  detail: { code: "", params: {}, message: "" },
  since: "2026-11-01T09:00:00Z",
  count: 1,
  ...over,
});

describe("attentionHref", () => {
  it("leads each kind to the page that handles it", () => {
    expect(attentionHref(item({ kind: "run", ref: "r1" }))).toBe("/automation/runs?run=r1");
    expect(attentionHref(item({ kind: "alert", subject: "api" }))).toBe("/resources/api");
    expect(attentionHref(item({ kind: "alert", subject: "" }))).toBe("/history/activity?kind=alert");
    expect(attentionHref(item({ kind: "backup", subject: "lcm", ref: "20261103T030000Z-0a1b2c3d" }))).toBe("/settings/account");
  });
});

describe("host components row", () => {
  const behindOne = { behind: [{ name: "deploy", state: "outdated", files: [] }], machine: { name: "workstation" } } as never;

  it("adds a row that leads to the config tab of the local machine", () => {
    const rows = buildItems(overview([card("a")]), [], new Set(), behindOne);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "host:components", title: s.overview.attention.hostComponents, state: "warn", area: "resource", href: "/resources/workstation/config", dismissible: false });
    expect(rows[0]?.reason).toBe(s.settings.host.names["deploy"]);
  });

  it("falls back to the settings page while no machine resource stands for the host", () => {
    const rows = buildItems(overview([]), [], new Set(), { behind: [{ name: "core", state: "missing", files: [] }], machine: undefined } as never);
    expect(rows[0]?.href).toBe("/settings/api");
  });

  it("adds nothing when every component matches this build or the read has not answered", () => {
    expect(buildItems(overview([card("a")]), [], new Set(), { behind: [], machine: undefined })).toEqual([]);
    expect(buildItems(overview([card("a")]), [], new Set())).toEqual([]);
  });
});

describe("resourceCounts", () => {
  it("counts problems and fine resources by the shared rule, a stopped service being fine", () => {
    const counts = resourceCounts([card("a"), card("b", { health: "down" }), card("c", { health: "degraded" }), card("d", { state: "stopped" })]);
    expect(counts).toMatchObject({ total: 4, problems: 2, bad: 1, ok: 2 });
  });


  it("counts the local machine as a problem, once, when host files are behind this build", () => {
    const counts = resourceCounts([card("a"), card("workstation")], { behind: true, machine: "workstation" });
    expect(counts).toMatchObject({ total: 2, problems: 1, bad: 0, ok: 1 });
  });
});

describe("buildItems", () => {
  it("makes a row for each failing resource with the reasons the overview found", () => {
    const rows = buildItems(
      overview([card("api"), card("web", { health: "down" })], [{ name: "web", type: "service", state: "running", health: "down", since: "2026-11-01T10:00:00Z", firingAlerts: 0, reasons: [{ code: "", params: {}, message: "check http is down" }] }]),
      [],
      new Set(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "resource:web", state: "bad", title: s.overview.attention.resource.down("web"), area: "resource", href: "/resources/web", action: "view", dismissible: false, since: "2026-11-01T10:00:00Z" });
    expect(rows[0]?.reason).toContain("http");
  });

  it("folds an external alert about a failing resource into its row and keeps other alerts as rows", () => {
    const rows = buildItems(overview([card("web", { health: "down" })]), [item({ id: "alert:1", kind: "alert", subject: "web" }), item({ id: "alert:2", kind: "alert", subject: "other" })], new Set());
    expect(rows.map((r) => r.id).sort()).toEqual(["alert:2", "resource:web"]);
    expect(rows.find((r) => r.id === "resource:web")?.mergedAlerts).toBe(1);
  });

  it("does not repeat the alert text of an alert-only resource row", () => {
    const rows = buildItems(overview([card("web", { firingAlerts: 1 })]), [item({ id: "alert:1", kind: "alert", subject: "web" })], new Set());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBe(s.overview.attention.resource.alerts("web"));
    expect(rows[0]?.mergedAlerts).toBeUndefined();
  });

  it("maps each kind to its area and button, and lets only runs and alerts be hidden", () => {
    const rows = buildItems(overview([]), [item({}), item({ id: "run:r1", kind: "run", ref: "r1" }), item({ id: "alert:a", kind: "alert", subject: "" }), item({ id: "backup:b", kind: "backup", subject: "lcm", ref: "b" })], new Set());
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by["security:i1"]).toMatchObject({ area: "security", action: "handle", dismissible: false });
    expect(by["run:r1"]).toMatchObject({ area: "automation", action: "viewRun", dismissible: true });
    expect(by["alert:a"]).toMatchObject({ area: "alert", dismissible: true });
    expect(by["backup:b"]).toMatchObject({ area: "backup", action: "view", dismissible: false, href: "/settings/account" });
  });

  it("leaves out items hidden in this browser", () => {
    expect(buildItems(overview([]), [item({ id: "run:r1", kind: "run" })], new Set(["run:r1"]))).toEqual([]);
  });

  it("shows at most the page limit", () => {
    const many = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => item({ id: `security:${i}`, ref: String(i) }));
    expect(buildItems(overview([]), many, new Set())).toHaveLength(MAX_ITEMS);
  });
});

describe("sortItems", () => {
  it("puts red before amber and the oldest condition first", () => {
    const row = (id: string, state: "bad" | "warn", since: string | null) => ({ id, state, title: id, reason: "", area: "security" as const, since, href: "", action: "view" as const, dismissible: false });
    const sorted = sortItems([row("late", "warn", "2026-11-01T09:00:00Z"), row("none", "bad", null), row("old", "bad", "2026-11-01T01:00:00Z"), row("early", "warn", "2026-11-01T02:00:00Z")]);
    expect(sorted.map((r) => r.id)).toEqual(["old", "none", "early", "late"]);
  });
});
