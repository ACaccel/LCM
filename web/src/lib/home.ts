import type { AttentionItem, Message, Overview } from "../api/types";
import { s } from "../strings";
import { hostComponentsHref } from "./host-components";
import type { HostDrift } from "./host-components";
import { translate } from "./messages";
import { countProblems, hostFlagged, resourceState } from "./resource-status";
import type { HostFlag } from "./resource-status";
import type { ObjectState } from "./state";

/** Where an attention item is handled. */
export function attentionHref(item: AttentionItem): string {
  switch (item.kind) {
    case "security":
      return `/security/incidents?incident=${encodeURIComponent(item.ref)}`;
    case "run":
      return `/automation/runs?run=${encodeURIComponent(item.ref)}`;
    case "alert":
      return item.subject ? `/resources/${encodeURIComponent(item.subject)}` : "/history/activity?kind=alert";
    case "backupStale":
      return "/settings/account";
  }
}

const AREA_OF_KIND: Record<AttentionItem["kind"], HomeArea> = { security: "security", run: "automation", alert: "alert", backupStale: "backup" };

/** The area an item belongs to, which labels its tag and picks its button. */
export type HomeArea = "resource" | "security" | "automation" | "alert" | "backup";

/** The button of a row: it opens the place that explains or handles the item. */
export type HomeAction = "view" | "handle" | "viewRun";

/** One row of "needs attention": what is wrong, where, since when and the one place to go. */
export interface HomeItem {
  id: string;
  /** Red or amber: a row is only ever a problem. */
  state: Extract<ObjectState, "bad" | "warn">;
  title: string;
  reason: string;
  area: HomeArea;
  /** When the condition started; the age of a row. */
  since: string | null;
  /** The resource or policy the row is about, for a link. */
  href: string;
  action: HomeAction;
  /** Items that only go away with time can be hidden in this browser. */
  dismissible: boolean;
  /** Set for an item that comes from the attention list. */
  source?: AttentionItem;
  /** Set for a resource row: how many external alerts were merged into it. */
  mergedAlerts?: number;
}

/** The row for host components that are behind this build. */
export const HOST_COMPONENTS_ID = "host:components";

/** The most rows the page ever shows, whatever the server sent. */
export const MAX_ITEMS = 200;

type OverviewResource = Overview["resources"][number];
type OverviewAttention = Overview["attention"][number];

/** The shared facts of an overview resource: always a managed one. */
export const factsOfOverview = (r: Pick<OverviewResource, "state" | "health" | "firingAlerts">) => ({
  phase: "managed" as const,
  state: r.state,
  health: r.health,
  firingAlerts: r.firingAlerts,
});

/** The overview's managed resources counted by the one status rule (host files behind this build included), with the number that are plainly fine. */
export function resourceCounts(resources: readonly OverviewResource[], host?: HostFlag) {
  const counts = countProblems(
    resources.map((r) => ({ ...factsOfOverview(r), name: r.name })),
    host,
  );
  const ok = resources.filter((r) => resourceState(factsOfOverview(r)).state === "ok" && !hostFlagged(r.name, host)).length;
  return { ...counts, ok };
}

type Cause = "offline" | "down" | "degraded" | "alerts";

/** Why a resource is a problem: its own condition first, external alerts only when nothing else is wrong. */
function causeOf(r: Pick<OverviewResource, "state" | "health">): Cause {
  if (r.state === "offline") return "offline";
  if (r.health === "down" || r.state === "failed") return "down";
  if (r.health === "degraded") return "degraded";
  return "alerts";
}

function reasonsOf(messages: readonly Message[]): string {
  return messages.map(translate).join(s.punct.clauses);
}

const rank = (i: Pick<HomeItem, "state">) => (i.state === "bad" ? 0 : 1);

/** Severity first, then the oldest condition first; rows without a start time go last. */
export function sortItems(items: readonly HomeItem[]): HomeItem[] {
  const at = (i: HomeItem) => (i.since ? Date.parse(i.since) : Number.POSITIVE_INFINITY);
  return [...items].sort((a, b) => rank(a) - rank(b) || at(a) - at(b));
}

/**
 * Everything that needs the operator, one row each. Resources come from the
 * overview by the shared status rule, so the rows and the navigation count
 * the same resources; an external alert about a resource that has a row is
 * folded into that row's reason line instead of a row of its own. Hidden
 * items (dismissed in this browser) are left out.
 */
export function buildItems(overview: Overview, attention: readonly AttentionItem[], hidden: ReadonlySet<string>, hostDrift?: HostDrift): HomeItem[] {
  const reasons = new Map<string, OverviewAttention>(overview.attention.map((a) => [a.name, a]));
  const rows: HomeItem[] = [];
  const merged = new Map<string, number>();
  const causes = new Map<string, Cause>();

  for (const r of overview.resources) {
    const found = reasons.get(r.name);
    const text = found ? reasonsOf(found.reasons) : "";
    const state = resourceState({ ...factsOfOverview(r), reasons: text ? [text] : undefined });
    if (!state.problem || (state.state !== "bad" && state.state !== "warn")) continue;
    const cause = causeOf(r);
    causes.set(`resource:${r.name}`, cause);
    rows.push({
      id: `resource:${r.name}`,
      state: state.state,
      title: s.overview.attention.resource[cause](r.name),
      reason: state.reason,
      area: "resource",
      since: found?.since ?? null,
      href: `/resources/${encodeURIComponent(r.name)}`,
      action: "view",
      dismissible: false,
    });
  }
  const byResource = new Map(rows.map((row) => [row.id, row]));

  const others: HomeItem[] = [];
  for (const item of attention) {
    if (hidden.has(item.id)) continue;
    const state = item.severity === "critical" ? "bad" : "warn";
    if (item.kind === "alert" && item.subject) {
      const row = byResource.get(`resource:${item.subject}`);
      if (row) {
        merged.set(row.id, (merged.get(row.id) ?? 0) + 1);
        continue;
      }
    }
    others.push({
      id: item.id,
      state,
      title: translate(item.title),
      reason: item.detail.message ? translate(item.detail) : "",
      area: AREA_OF_KIND[item.kind],
      since: item.since,
      href: attentionHref(item),
      action: item.kind === "security" ? "handle" : item.kind === "run" ? "viewRun" : "view",
      dismissible: item.kind === "run" || item.kind === "alert",
      source: item,
    });
  }
  for (const [id, n] of merged) {
    const row = byResource.get(id);
    // An alert-only row already says so in its reason line.
    if (row?.reason && causes.get(id) !== "alerts") {
      row.reason = `${row.reason}${s.punct.clauses}${s.overview.attention.resource.alsoAlerts(n)}`;
      row.mergedAlerts = n;
    }
  }
  // Host files behind this build are a finding on the local machine, listed with the resources.
  if (hostDrift && hostDrift.behind.length > 0) {
    others.push({
      id: HOST_COMPONENTS_ID,
      state: "warn",
      title: s.overview.attention.hostComponents,
      reason: hostDrift.behind.map((c) => s.settings.host.names[c.name] ?? c.name).join(s.punct.list),
      area: "resource",
      since: null,
      href: hostComponentsHref(hostDrift.machine),
      action: "view",
      dismissible: false,
    });
  }
  return sortItems([...rows, ...others]).slice(0, MAX_ITEMS);
}
