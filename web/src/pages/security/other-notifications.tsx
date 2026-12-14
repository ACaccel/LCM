import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { policiesQuery, policyQuery } from "../../api/queries";
import { Card } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { ErrorBox, Spinner } from "../../components/ui";
import { destinationKey, policyNotifications } from "../../lib/policy-notifications";
import type { NotifyDestination, NotifyWhen, PolicyNotify } from "../../lib/policy-notifications";
import { s, sec } from "../../strings";

/** How many distinct phrases a cell names before the rest are counted. */
const SHOWN = 2;

/** When a step runs, in words: the feeding step and the port it leaves through. */
export function whenText(when: NotifyWhen): string {
  const t = sec.notify.other;
  if (when.trigger || when.step === "") return t.onTrigger;
  switch (when.port) {
    case "out":
    case "success":
      return t.afterStep(when.step);
    case "error":
    case "failure":
      return t.afterError(when.step);
    case "timeout":
      return t.afterTimeout(when.step);
    case "true":
      return t.afterTrue(when.step);
    case "false":
      return t.afterFalse(when.step);
    default:
      return t.afterPort(when.step, when.port);
  }
}

/** The destination in words: the kind, with the secret that holds its address when there is one. */
export function destinationText(destination: NotifyDestination): string {
  const t = sec.notify.other;
  if (destination.systemFallback) return t.systemFallback;
  if (!destination.configured) return t.none;
  const kind = t.destinations[destination.target] ?? (destination.target || sec.unknown);
  return destination.secret ? t.secret(kind, destination.secret) : kind;
}

/** The distinct phrases, the first few and a count of the rest. */
function summarize(values: string[]): string {
  const distinct = [...new Set(values)];
  const shown = distinct.slice(0, SHOWN).join(s.punct.list);
  return distinct.length > SHOWN ? `${shown}${s.punct.list}${sec.notify.other.moreSteps(distinct.length - SHOWN)}` : shown;
}

export interface NotifyRow {
  policy: string;
  paused: boolean;
  when: string;
  destination: string;
  muted: boolean;
}

/** One row per policy: the destinations and the moments of all its notify steps. */
export function notifyRow(policy: string, paused: boolean, steps: PolicyNotify[]): NotifyRow {
  const destinations = new Map<string, NotifyDestination>();
  for (const step of steps) destinations.set(destinationKey(step.destination), step.destination);
  const list = [...destinations.values()];
  return {
    policy,
    paused,
    when: summarize(steps.flatMap((step) => step.when.map(whenText))),
    destination: summarize(list.map(destinationText)),
    // Steps that send nowhere read as muted: the policy has a notify step, but nothing is delivered.
    muted: list.every((d) => !d.configured && !d.systemFallback),
  };
}

/**
 * The notifications that policies send themselves (deployments, backups,
 * health changes). The policy list says which deployed policies have a notify
 * step that can send (`notifications`, the same set as the automation
 * filter); only those documents are read, for when each step runs, which the
 * list does not carry.
 */
export function OtherNotifications() {
  const t = sec.notify.other;
  const list = useQuery(policiesQuery());
  const deployed = (list.data ?? []).filter((p) => p.deployed && p.notifications.length > 0);
  const documents = useQueries({
    queries: deployed.map((p) => ({ ...policyQuery(p.name), staleTime: 30_000 })),
  });
  const failed = documents.some((d) => d.isError);
  const loading = list.isPending || documents.some((d) => d.isPending);
  const rows: NotifyRow[] = [];
  deployed.forEach((p, i) => {
    const doc = documents[i]?.data?.document;
    if (!doc) return;
    const steps = policyNotifications(doc).steps;
    if (steps.length > 0) rows.push(notifyRow(p.name, p.paused, steps));
  });
  return (
    <Card title={t.title} note={t.note} right={<Link to="/automation/policies">{t.all}</Link>} flush>
      {loading && <Spinner />}
      <ErrorBox error={list.error} onRetry={() => void list.refetch()} />
      {failed && <p className="sec-error" role="alert">{t.failed}</p>}
      {!loading && !list.error && rows.length === 0 && <EmptyState title={t.empty} hint={t.emptyHint} />}
      {rows.length > 0 && (
        <table className="t sec-table">
          <thead>
            <tr>
              <th>{t.heads.policy}</th>
              <th>{t.heads.when}</th>
              <th>{t.heads.destination}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.policy}>
                <td>
                  <Link className="name" to={`/automation/policies/${encodeURIComponent(row.policy)}`}>
                    {row.policy}
                  </Link>
                  {row.paused && <span className="ui-tag">{t.paused}</span>}
                </td>
                <td>{row.when}</td>
                <td className={row.muted ? "muted" : undefined}>{row.destination}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
