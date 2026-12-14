import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { agentQuery, attentionQuery } from "../../api/queries";
import { hostStatusQuery } from "../../api/security";
import type { HostStatus } from "../../api/security";
import { Card } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { HealthWord, StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../components/status-badge";
import { Time } from "../../components/time";
import { translate } from "../../lib/messages";
import { sec } from "../../strings";
import { aideState, auditState, collectionState, nginxState } from "./host-state";
import type { Conclusion } from "./host-state";
import { HostChanges } from "./host-actions";
import { useMachines } from "./shared";
import { pendingIncidents } from "./summary";

type Machine = ReturnType<typeof useMachines>["items"][number];

/** A protection column: a health word, or a quiet "not installed". */
function Cell({ conclusion }: { conclusion: Pick<Conclusion, "tone" | "word"> }) {
  return <HealthWord tone={conclusion.tone} label={conclusion.word} />;
}

const NOT_INSTALLED: Conclusion = { tone: "off", word: sec.hosts.cells.notInstalled, help: "" };
const NOT_REPORTED: Conclusion = { tone: "off", word: sec.hosts.cells.notReported, help: "" };

/** The protection of one machine as the table shows it; only the machine the helper manages reports it. */
export function protectionOf(host: HostStatus | undefined, machine: Pick<Machine, "id" | "adapter">) {
  const local = machine.adapter !== "agent";
  if (local && host?.configured && host.machineId === machine.id) {
    const collection = collectionState(host);
    const problem = [auditState(host), aideState(host), nginxState(host)].some((c) => c.tone === "bad") || collection.problems > 0 || Boolean(host.collector.deliveryError);
    return { audit: auditState(host), aide: aideState(host), limits: nginxState(host), collection: { tone: collection.tone, word: collection.word } as Conclusion, problem, reportedAt: host.collector.observedAt };
  }
  // A local machine without the component has nothing to show; a remote one keeps its protection on itself.
  const none = local ? NOT_INSTALLED : NOT_REPORTED;
  return { audit: none, aide: none, limits: none, collection: none, problem: false, reportedAt: null as string | null };
}

/** The row's overall state: red for a critical incident, amber for anything else to look at, green when fine, grey when nothing reports. */
function rowTone(pendingCritical: boolean, pending: number, problem: boolean, reported: boolean): { tone: StatusTone; word: string } {
  const t = sec.hosts.rowStates;
  if (pendingCritical) return { tone: "bad", word: t.bad };
  if (pending > 0 || problem) return { tone: "warn", word: t.warn };
  return reported ? { tone: "ok", word: t.ok } : { tone: "off", word: t.off };
}

function HostRow({ machine, host, pendingItems }: { machine: Machine; host: HostStatus | undefined; pendingItems: ReturnType<typeof pendingIncidents> }) {
  const navigate = useNavigate();
  const remote = machine.adapter === "agent";
  const agent = useQuery({ ...agentQuery(machine.name), enabled: remote });
  const protection = protectionOf(host, machine);
  const reportedAt = remote ? (agent.data?.credential?.lastSeenAt ?? null) : protection.reportedAt;
  const first = pendingItems[0];
  const status = rowTone(
    pendingItems.some((item) => item.severity === "critical"),
    pendingItems.length,
    protection.problem,
    reportedAt !== null,
  );
  const to = `/resources/${encodeURIComponent(machine.name)}/security`;
  return (
    <tr className="sec-row-open" onClick={() => void navigate(to)}>
      <td className="st-col">
        <StatusBadge tone={status.tone} label={status.word} />
      </td>
      <td>
        <Link className="name" to={to} aria-label={sec.hosts.open(machine.name)} onClick={(e) => e.stopPropagation()}>
          {machine.name}
        </Link>{" "}
        <span className="ui-tag">{remote ? sec.hosts.remote : sec.hosts.local}</span>
        {first && <div className="sub">{translate(first.title)}</div>}
      </td>
      <td>
        <Cell conclusion={protection.audit} />
      </td>
      <td>
        <Cell conclusion={protection.aide} />
      </td>
      <td>
        <Cell conclusion={protection.limits} />
      </td>
      <td>
        <Cell conclusion={protection.collection} />
      </td>
      <td className="right sec-num">{pendingItems.length}</td>
      <td className="right">
        <Time at={reportedAt} />
      </td>
    </tr>
  );
}

/** One row per machine: what protects it, whether its data arrives, and what waits for handling. A row opens the machine's security tab. */
export function SecurityHosts() {
  const machines = useMachines();
  const host = useQuery(hostStatusQuery());
  const attention = useQuery(attentionQuery());
  const t = sec.hosts;
  const hostMachine = host.data?.configured ? machines.name(host.data.machineId) : undefined;
  return (
    <div className="stack">
      <Card flush>
        {!machines.pending && machines.items.length === 0 ? (
          <EmptyState title={t.empty} />
        ) : (
          <table className="t sec-table">
            <thead>
              <tr>
                <th>{t.heads.status}</th>
                <th>{t.heads.host}</th>
                <th>{t.heads.audit}</th>
                <th>{t.heads.aide}</th>
                <th>{t.heads.limits}</th>
                <th>{t.heads.collection}</th>
                <th className="right">{t.heads.pending}</th>
                <th className="right">{t.heads.report}</th>
              </tr>
            </thead>
            <tbody>
              {machines.items.map((machine) => (
                <HostRow key={machine.id} machine={machine} host={host.data} pendingItems={pendingIncidents(attention.data?.items, machine.id)} />
              ))}
            </tbody>
          </table>
        )}
        <p className="sec-fold-line muted small">{t.routersFold}</p>
        {machines.items.some((m) => m.adapter === "agent") && <p className="sec-fold-line muted small">{t.remoteFold}</p>}
      </Card>
      <HostChanges machineName={hostMachine} />
    </div>
  );
}
