import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { agentQuery, attentionQuery } from "../../api/queries";
import type { AgentState, ResourceDetail } from "../../api/types";
import { StatusBadge } from "../../components/status-badge";
import { useTick } from "../../hooks";
import { isRemote } from "../../lib/machine";
import { factsOfDetail, resourceState } from "../../lib/resource-status";
import type { ResourceState } from "../../lib/resource-status";
import { shortVersion } from "../../lib/format";
import { formatSpan, formatWhen } from "../../lib/time";
import { s } from "../../strings";
import { monitorOnly } from "./summary";

/** The type tag next to the name: service, machine (local or remote) or router. */
export function typeTag(detail: Pick<ResourceDetail, "type" | "adapter">): string {
  if (detail.type === "machine") return isRemote(detail) ? s.rd.type.machineRemote : s.rd.type.machineLocal;
  return s.rd.type[detail.type];
}

/** The shared status of the page: the same rule the lists and the navigation use. */
export function pageState(detail: ResourceDetail, maintenance: boolean): ResourceState {
  return resourceState(factsOfDetail(detail, { maintenance }));
}

export function PageStatus({ state }: { state: ResourceState }) {
  return <StatusBadge pill state={state.state} label={state.label} />;
}

/**
 * Pending security incidents that belong to the resource: those of a service
 * by its name, those of a machine by the machine they come from. They never
 * change the resource's state; the header only mentions the count.
 */
export function useSecurityCount(detail: ResourceDetail): number {
  const q = useQuery({ ...attentionQuery(), enabled: detail.type !== "router" && detail.phase === "managed" });
  const items = (q.data?.items ?? []).filter((i) => i.kind === "security");
  if (detail.type === "service") return items.filter((i) => i.subject === detail.name).length;
  if (detail.type === "machine") return items.filter((i) => (i.machineId ? i.machineId === detail.id : !isRemote(detail))).length;
  return 0;
}

const SEP = s.rd.sum.sep;

function ServiceSummary({ detail }: { detail: ResourceDetail }): ReactNode[] {
  const parts: ReactNode[] = [];
  const word = s.state[detail.state] ?? detail.state;
  const total = detail.checks.length;
  const failing = detail.checks.filter((c) => c.status === "down").length;
  if (monitorOnly(detail) || detail.state === "registered") {
    parts.push(total > 0 ? (failing > 0 ? s.rd.sum.checksFailing(total, failing) : s.rd.sum.checksOk(total)) : s.rd.sum.watched);
  } else if (failing > 0 && detail.state === "running") {
    parts.push(s.rd.sum.runningBut(word, total, failing));
  } else {
    parts.push(word);
    if (total > 0) parts.push(failing > 0 ? s.rd.sum.checksFailing(total, failing) : s.rd.sum.checksOk(total));
  }
  const svc = detail.service;
  const last = svc?.lastDeployment;
  if (svc?.deployedVersion) {
    const version = shortVersion(svc.deployedVersion);
    if (last && last.outcome === "succeeded" && last.version === svc.deployedVersion) {
      const when = formatWhen(last.finishedAt ?? last.startedAt);
      parts.push(last.actor.name ? s.rd.sum.deployedBy(version, when, last.actor.name) : s.rd.sum.deployed(version, when));
    } else {
      parts.push(s.rd.sum.version(version));
    }
  }
  return parts;
}

function MachineSummary({ detail }: { detail: ResourceDetail }): ReactNode[] {
  const parts: ReactNode[] = [s.state[detail.state] ?? detail.state];
  const snapshot = detail.machine?.status?.snapshot;
  if (snapshot) {
    parts.push(s.rd.sum.observed(formatWhen(snapshot.observedAt)));
    if (snapshot.uptimeSeconds > 0) parts.push(s.rd.sum.uptime(formatSpan(snapshot.uptimeSeconds * 1000)));
  }
  return parts;
}

function RouterSummary({ detail }: { detail: ResourceDetail }): ReactNode[] {
  const parts: ReactNode[] = [s.state[detail.state] ?? detail.state];
  const snapshot = detail.router?.status?.snapshot;
  if (snapshot) {
    parts.push(s.rd.sum.observed(formatWhen(snapshot.observedAt)));
    if (snapshot.uptimeSeconds != null) parts.push(s.rd.sum.uptime(formatSpan(snapshot.uptimeSeconds * 1000)));
  }
  return parts;
}

function RemoteSummary({ detail, agent }: { detail: ResourceDetail; agent: AgentState | undefined }): ReactNode[] {
  const parts = MachineSummary({ detail });
  const info = agent?.credential?.agent;
  const last = agent?.credential?.lastSeenAt;
  if (agent?.state === "active" && last) parts[0] = s.agent.state.connected;
  if (last) parts[1] = s.rd.sum.lastReport(formatWhen(last));
  if (info?.version) parts.push(agent?.versionMatches === false ? s.rd.sum.agentOther(info.version) : s.rd.sum.agentOfficial(info.version));
  return parts;
}

/**
 * The state of the page in one sentence: service: state, checks, version and
 * who deployed it; machine: observation, uptime and the pending security
 * count. A resource that is not managed says only that.
 */
export function ResourceSummary({ detail, state, security }: { detail: ResourceDetail; state: ResourceState; security: number }) {
  // Relative times in the sentence age without any data changing.
  useTick(30_000);
  const remote = detail.type === "machine" && isRemote(detail);
  const agent = useQuery({ ...agentQuery(detail.name), enabled: remote && detail.phase === "managed" });
  if (detail.phase !== "managed") return <>{state.reason}</>;
  const parts = detail.type === "service" ? ServiceSummary({ detail }) : detail.type === "router" ? RouterSummary({ detail }) : remote ? RemoteSummary({ detail, agent: agent.data }) : MachineSummary({ detail });
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && SEP}
          {p}
        </span>
      ))}
      {security > 0 && (
        <span>
          {SEP}
          <b className="rd-bad">{s.rd.sum.security(security)}</b>
        </span>
      )}
    </>
  );
}
