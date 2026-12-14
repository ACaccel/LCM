import { useQuery } from "@tanstack/react-query";
import { attentionQuery, policiesQuery, resourcesQuery } from "../api/queries";
import type { Attention, PolicySummary, ResourceSummary } from "../api/types";
import { isFailedRun } from "../lib/automation";
import { hostFlagOf, useHostDrift } from "../lib/host-components";
import { countProblems, factsOfSummary } from "../lib/resource-status";
import type { HostFlag } from "../lib/resource-status";

/** The open attention items of a navigation section; `tone` is amber when the worst of them is a warning. */
export interface NavCount {
  count: number;
  tone: "bad" | "warn";
}

export type CountedSection = "resources" | "automation" | "security";
export type NavCounts = Partial<Record<CountedSection, NavCount>>;

const some = (count: number, tone: NavCount["tone"]): NavCount | undefined => (count > 0 ? { count, tone } : undefined);

function fromAttention(items: Attention["items"], kinds: readonly string[]): NavCount | undefined {
  const mine = items.filter((i) => kinds.includes(i.kind));
  return some(mine.length, mine.some((i) => i.severity === "critical") ? "bad" : "warn");
}

/**
 * The number on each navigation entry: the open attention items of that
 * section. Resources count resources with problems by the same rule as the
 * overview and the list; automation counts policies whose last run failed;
 * security counts incidents waiting for handling. Overview, history and
 * settings have no number. Host components that are behind this build make the local machine a problem
 * (once): they are shown on its page.
 */
export function navCounts(input: { resources?: readonly ResourceSummary[]; policies?: readonly PolicySummary[]; attention?: Attention; host?: HostFlag }): NavCounts {
  const out: NavCounts = {};
  if (input.resources) {
    const c = countProblems(input.resources.map((r) => ({ ...factsOfSummary(r), name: r.name })), input.host);
    out.resources = some(c.problems, c.bad > 0 ? "bad" : "warn");
  }
  if (input.policies) out.automation = some(input.policies.filter((p) => p.lastRun && isFailedRun(p.lastRun.status)).length, "warn");
  if (input.attention) {
    out.security = fromAttention(input.attention.items, ["security"]);
  }
  return out;
}

/** The counts for the navigation, from the queries the pages share; a query that fails shows no number. */
export function useNavCounts(): NavCounts {
  const resources = useQuery(resourcesQuery());
  const policies = useQuery(policiesQuery());
  const attention = useQuery(attentionQuery());
  const drift = useHostDrift();
  return navCounts({ resources: resources.data, policies: policies.data, attention: attention.data, host: hostFlagOf(drift) });
}
