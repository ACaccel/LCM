import { triggersText } from "../../lib/automation";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { resourcePoliciesQuery, seriesQuery, summaryQuery } from "../../api/queries";
import type { Health, ResourceDetail, ServiceInstance } from "../../api/types";
import { ManagedBadges } from "../../components/badges";
import { ActionMenu } from "../../components/action-menu";
import { RANGE_MS } from "../../components/chart";
import { STRIP_CELLS, UptimeStrip } from "../../components/charts";
import { Disclosure } from "../../components/disclosure";
import { Tag } from "../../components/ui";
import { formatDateTime, formatUptime } from "../../lib/format";
import { bucketUptime, mergeSeries } from "../../lib/series";
import { s } from "../../strings";
import { ActionDialog } from "./action-dialog";
import { ChecksTab } from "./checks";
import { HostDriftNotice } from "./machine/host-drift";
import { MachineOverview } from "./machine/monitoring";
import { OperationCard } from "./operations";
import { RouterOverview } from "./router";
import { RoutePanel } from "./route";

/**
 * The health card: 24-hour availability as a strip for a service and one line
 * saying how many checks pass. The line opens the checks with their latency;
 * they load only once it is open, and it starts open while a check fails.
 */
function HealthCard({ detail, selector, strip }: { detail: ResourceDetail; selector: string; strip: boolean }) {
  const checks = detail.checks;
  const up = checks.filter((c) => c.status === "up").length;
  const allUp = up === checks.length;
  const [open, setOpen] = useState(!allUp);
  const series = useQueries({ queries: strip ? checks.map((c) => seriesQuery(selector, c.name, RANGE_MS["24h"], 96)) : [] });
  const day = useQuery({ ...summaryQuery(selector, "24h"), enabled: strip && checks.length > 0 });
  const loaded = series.flatMap((q) => (q.data ? [q.data] : []));
  const first = loaded[0];
  const points = mergeSeries(loaded);
  return (
    <section className="panel stack">
      <h2>{s.resource.health.title}</h2>
      {checks.length === 0 ? (
        <p className="meta">{s.checks.none}</p>
      ) : (
        <>
          {strip && day.data && (
            <p>
              <span className="meta">{s.resource.health.uptime}</span> <b>{formatUptime(day.data.uptime, day.data.count)}</b>
            </p>
          )}
          {strip && first && <UptimeStrip buckets={bucketUptime(points, Date.parse(first.from), Date.parse(first.to), STRIP_CELLS)} from={Date.parse(first.from)} to={Date.parse(first.to)} />}
          <details className="checks-line" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
            <summary>
              <b>{allUp ? s.resource.health.allPassing(checks.length) : s.checks.passing(up, checks.length)}</b>
            </summary>
            {open && <ChecksTab resource={selector} />}
          </details>
        </>
      )}
    </section>
  );
}

type InstanceAction = "start" | "stop" | "restart";

const INSTANCE_DOT: Record<Health, string> = { healthy: "d-ok", degraded: "d-warn", down: "d-bad", unknown: "d-neutral" };

/**
 * The instances of a managed service, one row each: its health, name and
 * port. Restart, stop and start of that instance alone are in the row's menu
 * and go through the action dialog.
 */
export function InstancesPanel({ detail, instances }: { detail: ResourceDetail; instances: ServiceInstance[] }) {
  const [open, setOpen] = useState<{ action: InstanceAction; instance: string } | null>(null);
  return (
    <section className="panel stack">
      <h2>
        {s.instances.title} <span className="count">{instances.length}</span>
      </h2>
      <ul className="instance-list">
        {instances.map((i) => (
          <li key={i.name}>
            <span className={`dot ${INSTANCE_DOT[i.health]}`} title={i.checks.join(s.punct.list)} aria-hidden="true" />
            <code>{i.name}</code>
            {i.port !== null && <span className="meta">:{i.port}</span>}
            {i.state !== "active" && <span className="meta">{s.instances.states[i.state] ?? i.state}</span>}
            {i.stopped && <Tag title={s.instances.disabledHint}>{s.instances.disabled}</Tag>}
            <ActionMenu
              compact
              label={s.instances.rowActions(i.name)}
              items={i.actions.map((a) => ({
                key: a.name,
                label: s.actionName[a.name] ?? a.name,
                onSelect: () => setOpen({ action: a.name, instance: i.name }),
                disabledReason: a.available ? undefined : (s.instances.unavailable[a.reason] ?? (a.reason || s.action.unavailable.notOffered)),
              }))}
            />
          </li>
        ))}
      </ul>
      {open && <ActionDialog resource={detail.name} action={open.action} instance={open.instance} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** Whether a policy deploys or backs up the resource decides which label it gets in the related line. */
function policyRole(types: readonly string[]): "autoDeploy" | "backup" | "policy" {
  if (types.includes("lifecycle.deploy")) return "autoDeploy";
  if (types.includes("lifecycle.backup")) return "backup";
  return "policy";
}

/**
 * One line of what is connected to the resource: the policies that deploy,
 * back up or watch it with their triggers, and what it depends on. The full
 * lists are in the history tab.
 */
function RelatedLine({ detail }: { detail: ResourceDetail }) {
  const q = useQuery(resourcePoliciesQuery(detail.name));
  const link = (to: string, name: string) => <Link to={to}>{name}</Link>;
  const entries: { key: string; label: string; body: ReactNode }[] = [];
  for (const p of q.data ?? []) {
    if (!p.relation) continue;
    const role = p.relation.kind === "acts" ? policyRole(p.relation.types) : p.relation.kind === "watches" ? "watches" : "policy";
    const triggers = triggersText(p.triggers);
    entries.push({
      key: `policy/${p.name}`,
      label: s.resource.related[role],
      body: (
        <>
          {link(`/automation/policies/${encodeURIComponent(p.name)}`, p.name)}
          {triggers && <span className="meta"> ({triggers})</span>}
        </>
      ),
    });
  }
  const deps = (detail.document.spec.relations ?? []).filter((r) => r.type === "dependsOn");
  if (deps.length > 0) {
    entries.push({
      key: "dependsOn",
      label: s.resource.related.dependsOn,
      body: deps.map((d, i) => (
        <span key={d.target}>
          {i > 0 && s.punct.list}
          {link(`/resources/${encodeURIComponent(d.target)}`, d.target)}
        </span>
      )),
    });
  }
  if (entries.length === 0) return null;
  return (
    <p className="related-line">
      <b>{s.resource.related.title}</b>
      {entries.map((e) => (
        <span key={e.key} className="entry">
          <span className="meta">{e.label}</span>
          {s.punct.colon}
          {e.body}
        </span>
      ))}
    </p>
  );
}

/** Identity and bookkeeping of the resource: what an operator rarely needs and an engineer sometimes does. */
function TechnicalDetails({ detail }: { detail: ResourceDetail }) {
  return (
    <Disclosure
      summary={
        <>
          {s.common.technicalDetails} <span className="meta">{s.resource.technicalHint}</span>
        </>
      }
    >
      <dl className="kv">
        <dt>{s.resource.id}</dt>
        <dd>
          <code>{detail.id}</code>
          <div className="meta">{s.resource.hints.id}</div>
        </dd>
        {detail.connection && (
          <>
            <dt>{s.resource.connection}</dt>
            <dd>
              <code>{detail.connection}</code>
            </dd>
          </>
        )}
        {Object.keys(detail.labels).length > 0 && (
          <>
            <dt>{s.resource.labels}</dt>
            <dd>
              <div className="row tight">
                {Object.entries(detail.labels).map(([k, v]) => (
                  <Tag key={k}>{`${k}=${v}`}</Tag>
                ))}
              </div>
              <div className="meta">{s.resource.hints.labels}</div>
            </dd>
          </>
        )}
        <dt>{s.resource.configVersion}</dt>
        <dd>
          {s.config.version(detail.version)} · {formatDateTime(detail.updatedAt)} · {detail.updatedBy.name}
          <div className="meta">{s.resource.hints.configVersion}</div>
        </dd>
        <dt>{s.resource.created}</dt>
        <dd>
          {formatDateTime(detail.createdAt)}
          <div className="meta">{s.resource.hints.created}</div>
        </dd>
        <dt>{s.resource.managedBy}</dt>
        <dd>
          <div className="row tight">
            <ManagedBadges managedBy={detail.managedBy} />
          </div>
          <div className="meta">{s.resource.hints.managedBy}</div>
        </dd>
        {detail.stateSince && (
          <>
            <dt>{s.resource.stateSince}</dt>
            <dd>
              {formatDateTime(detail.stateSince)}
              <div className="meta">{s.resource.hints.stateSince}</div>
            </dd>
          </>
        )}
        {detail.service?.route?.siteSha256 && (
          <>
            <dt>{s.resource.siteSha256}</dt>
            <dd>
              <code>{detail.service.route.siteSha256}</code>
              <div className="meta">{s.resource.hints.siteSha256}</div>
            </dd>
          </>
        )}
      </dl>
    </Disclosure>
  );
}

/**
 * The overview of a resource. The status line already says the state, so
 * this holds what the reader checks next: health, the service's instances or
 * the machine's or router's usage, what is related, and the technical
 * details closed.
 */
export function OverviewTab({ detail, selector }: { detail: ResourceDetail; selector: string }) {
  const firing = detail.alerts.filter((a) => !a.resolvedAt);
  const service = detail.type === "service";
  return (
    <div className="stack">
      {detail.operation && (
        <section className="stack">
          <h2>{s.resource.openOperation}</h2>
          <OperationCard resource={selector} op={detail.operation} />
        </section>
      )}
      {detail.type === "machine" && <HostDriftNotice />}
      {(service || detail.checks.length > 0) && <HealthCard detail={detail} selector={selector} strip={service} />}
      {detail.service?.instances && <InstancesPanel detail={detail} instances={detail.service.instances} />}
      {detail.type === "machine" && <MachineOverview resource={detail} selector={selector} />}
      {detail.type === "router" && <RouterOverview resource={detail} selector={selector} />}
      {service && <RoutePanel detail={detail} />}
      {firing.length > 0 && (
        <section className="panel stack">
          <h2>
            {s.resource.alerts} {firing.length}
          </h2>
          <ul>
            {firing.map((a) => (
              <li key={`${a.source}/${a.fingerprint}`}>
                <b>{a.name}</b> <span className="meta">{a.severity}</span>
                {a.message && <div className="meta">{a.message}</div>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <RelatedLine detail={detail} />
      <TechnicalDetails detail={detail} />
    </div>
  );
}
