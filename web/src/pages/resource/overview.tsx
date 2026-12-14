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
import { Facts } from "../../components/layout-blocks";
import { Pill, Tag } from "../../components/ui";
import { formatDateTime, formatTime, formatUptime, shortVersion } from "../../lib/format";
import { isRemote } from "../../lib/machine";
import { bucketUptime, mergeSeries } from "../../lib/series";
import { severityView } from "../../lib/status";
import { s } from "../../strings";
import { ActionDialog } from "./action-dialog";
import { ChecksTab } from "./checks";
import { HostDriftNotice } from "./machine/host-drift";
import { MachineOverview } from "./machine/monitoring";
import { OperationCard } from "./operations";
import { RouterOverview } from "./router";
import { RoutePanel } from "./route";
import { whenText } from "./summary";

/** The adapter in words: how LCM reaches the service's process. */
function runtimeLabel(adapter: string): string {
  return s.adapter[adapter] ?? adapter;
}

/** Where the checks look: the URL or address of each http and tcp check. */
function checkTargets(detail: ResourceDetail): string[] {
  const targets = (detail.document.spec.checks ?? []).flatMap((c) => {
    const props = (c.props ?? {}) as Record<string, unknown>;
    const target = typeof props["url"] === "string" ? props["url"] : typeof props["address"] === "string" ? props["address"] : "";
    return target ? [target] : [];
  });
  return [...new Set(targets)];
}

/**
 * What the service is at a glance: how it runs, where it answers, which
 * version is current, the latest deployment and its availability over the
 * last day. Facts that do not apply (a monitored service has no deployments)
 * are left out rather than shown empty.
 */
function ServiceSummary({ detail, selector }: { detail: ResourceDetail; selector: string }) {
  const day = useQuery({ ...summaryQuery(selector, "24h"), enabled: detail.checks.length > 0 });
  const svc = detail.service;
  const last = svc?.lastDeployment;
  const targets = checkTargets(detail);
  const items: { key: string; label: string; value: ReactNode }[] = [{ key: "runtime", label: s.resource.runtime, value: runtimeLabel(detail.adapter) }];
  if (targets.length > 0) items.push({ key: "address", label: s.resource.address, value: targets.map((x) => <div key={x}><code>{x}</code></div>) });
  if (svc?.deployedVersion) items.push({ key: "version", label: s.resource.currentVersion, value: <code title={svc.deployedVersion}>{shortVersion(svc.deployedVersion)}</code> });
  if (last) {
    items.push({
      key: "deployment",
      label: s.resource.lastDeployment,
      value: (
        <>
          {s.deployments.outcomes[last.outcome]} · <code title={last.version}>{shortVersion(last.version)}</code>
          <span className="meta block">
            {whenText(last.finishedAt ?? last.startedAt, formatTime)}
            {last.actor.name ? ` · ${last.actor.name}` : ""}
          </span>
        </>
      ),
    });
  }
  if (day.data && day.data.count > 0) items.push({ key: "uptime", label: s.resource.health.uptime, value: formatUptime(day.data.uptime, day.data.count) });
  if (detail.stateSince) items.push({ key: "since", label: s.resource.stateSince, value: <span title={formatDateTime(detail.stateSince)}>{formatTime(detail.stateSince)}</span> });
  return (
    <section className="panel">
      <Facts items={items} />
    </section>
  );
}

/**
 * The health section: for a service with several checks their combined
 * 24-hour availability as a strip, then every check open as a card with its
 * result, last run, message and latency chart. A single check's card already
 * carries the same strip.
 */
function HealthCard({ detail, selector, strip: service }: { detail: ResourceDetail; selector: string; strip: boolean }) {
  const checks = detail.checks;
  const strip = service && checks.length > 1;
  const series = useQueries({ queries: strip ? checks.map((c) => seriesQuery(selector, c.name, RANGE_MS["24h"], 96)) : [] });
  const loaded = series.flatMap((q) => (q.data ? [q.data] : []));
  const first = loaded[0];
  const points = mergeSeries(loaded);
  return (
    <section className="stack">
      <h2>{s.resource.health.title}</h2>
      {checks.length === 0 ? (
        <p className="meta">{s.checks.none}</p>
      ) : (
        <>
          {strip && first && (
            <div className="panel stack">
              <span className="meta">{s.resource.health.uptime}</span>
              <UptimeStrip buckets={bucketUptime(points, Date.parse(first.from), Date.parse(first.to), STRIP_CELLS)} from={Date.parse(first.from)} to={Date.parse(first.to)} />
            </div>
          )}
          <ChecksTab resource={selector} checks={checks} />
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
  const labels = Object.entries(detail.labels);
  const items: { key: string; label: string; value: ReactNode }[] = [
    { key: "id", label: s.resource.id, value: <code>{detail.id}</code> },
    ...(detail.connection ? [{ key: "connection", label: s.resource.connection, value: <code>{detail.connection}</code> }] : []),
    ...(labels.length > 0
      ? [
          {
            key: "labels",
            label: s.resource.labels,
            value: (
              <div className="row tight">
                {labels.map(([k, v]) => (
                  <Tag key={k}>{`${k}=${v}`}</Tag>
                ))}
              </div>
            ),
          },
        ]
      : []),
    {
      key: "config",
      label: s.resource.configVersion,
      value: `${s.config.version(detail.version)} · ${formatDateTime(detail.updatedAt)} · ${detail.updatedBy.name}`,
    },
    { key: "created", label: s.resource.created, value: formatDateTime(detail.createdAt) },
    {
      key: "managed",
      label: s.resource.managedBy,
      value: (
        <div className="row tight">
          <ManagedBadges managedBy={detail.managedBy} />
        </div>
      ),
    },
    ...(detail.service?.route?.siteSha256 ? [{ key: "site", label: s.resource.siteSha256, value: <code>{detail.service.route.siteSha256}</code> }] : []),
  ];
  return (
    <Disclosure summary={s.common.technicalDetails}>
      <Facts items={items} />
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
      {detail.type === "machine" && !isRemote(detail) && <HostDriftNotice />}
      {service && <ServiceSummary detail={detail} selector={selector} />}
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
                <b>{a.name}</b> <Pill view={severityView(a.severity)} />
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
