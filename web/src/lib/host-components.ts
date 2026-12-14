import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { hostComponentsQuery, resourcesQuery } from "../api/queries";
import type { HostComponent, ResourceSummary } from "../api/types";
import type { HostFlag } from "./resource-status";

/** A component that is installed and differs from this build; an optional one that is not installed is a choice, not a finding. */
export const behind = (c: HostComponent): boolean => c.state === "outdated" || c.state === "missing";

/** The managed machine LCM runs on, the one whose page owns the host components; remote machines have their own agent. */
export function localMachine(resources: readonly ResourceSummary[] | undefined): ResourceSummary | undefined {
  return resources?.find((r) => r.type === "machine" && r.adapter === "local" && r.phase === "managed");
}

/** Where the host components are shown: the local machine's config tab, or the settings page while no machine resource stands for the host. */
export function hostComponentsHref(machine: Pick<ResourceSummary, "name"> | undefined): string {
  return machine ? `/resources/${encodeURIComponent(machine.name)}/config` : "/settings/api";
}

/** The host finding as the shared problem counts take it. */
export function hostFlagOf(drift: HostDrift | undefined): HostFlag | undefined {
  return drift ? { behind: drift.behind.length > 0, machine: drift.machine?.name } : undefined;
}

export interface HostDrift {
  /** The components that differ from this build. */
  behind: HostComponent[];
  /** The managed local machine, when there is one. */
  machine: ResourceSummary | undefined;
}

/**
 * Whether the root-owned files of the host are behind this build, for the
 * navigation count and the home page. Undefined until both reads answer; a
 * failed read says nothing, so a page never looks broken because of it.
 */
export function useHostDrift(): HostDrift | undefined {
  const components = useQuery(hostComponentsQuery());
  const resources = useQuery(resourcesQuery());
  return useMemo(() => (components.data && resources.data ? { behind: components.data.filter(behind), machine: localMachine(resources.data) } : undefined), [components.data, resources.data]);
}
