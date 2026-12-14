import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import {
  backupsQuery,
  resourcePoliciesQuery,
  seriesQuery,
  summaryQuery,
} from "../../api/queries";
import type { ResourceDetail, ServiceInstance } from "../../api/types";
import { Card } from "../../components/card";
import { MoreMenu } from "../../components/more-menu";
import { StatusBadge } from "../../components/status-badge";
import { Stat } from "../../components/stat";
import { Tag } from "../../components/ui";
import { triggersText } from "../../lib/automation";
import { formatBytes, shortVersion } from "../../lib/format";
import { mergeSeries, latencyStats } from "../../lib/series";
import { formatWhen } from "../../lib/time";
import { s } from "../../strings";
import { ServiceTrafficCard } from "../security/traffic-card";
import { TemplateDialog } from "../template-dialog";
import { ActionDialog } from "./action-dialog";
import { LatencyCard, ChecksCard } from "./checks";
import { OUTPUT_ANCHOR, hasOutput } from "./output";
import { TechnicalDetails } from "./facts";
import { FactList, dashboardRows } from "./facts";
import { MachineOverview } from "./machine/monitoring";
import { HEALTH_DOT, RelationsCard } from "./relations";
import { RoutePanel } from "./route";
import { RouterOverview } from "./router";

/** The adapter in words: how LCM reaches the service's process. */
function runtimeLabel(adapter: string): string {
  return s.adapter[adapter] ?? adapter;
}

type InstanceAction = "start" | "stop" | "restart";

/**
 * The instances of a managed service, one row each: its health, name and
 * port. Restart, stop and start of that instance alone are in the row's menu
 * and go through the action dialog.
 */
export function InstancesPanel({
  detail,
  instances,
}: {
  detail: ResourceDetail;
  instances: ServiceInstance[];
}) {
  const [open, setOpen] = useState<{
    action: InstanceAction;
    instance: string;
  } | null>(null);
  return (
    <Card title={s.instances.title} note={String(instances.length)} flush>
      <div role="list">
        {instances.map((i) => (
          <div key={i.name} className="rd-li" role="listitem">
            <span
              className={`rd-dot ${HEALTH_DOT[i.health]}`}
              title={i.checks.join(s.punct.list)}
              aria-hidden="true"
            />
            <div className="what">
              <code>{i.name}</code>
              {i.port !== null && (
                <span className="muted small"> :{i.port}</span>
              )}
              {i.state !== "active" && (
                <span className="muted small">
                  {" "}
                  {s.instances.states[i.state] ?? i.state}
                </span>
              )}
            </div>
            {i.stopped && (
              <Tag title={s.instances.disabledHint}>{s.instances.disabled}</Tag>
            )}
            <MoreMenu
              compact
              label={s.instances.rowActions(i.name)}
              items={i.actions.map((a) => ({
                key: a.name,
                label: s.actionName[a.name] ?? a.name,
                onSelect: () => setOpen({ action: a.name, instance: i.name }),
                disabledReason: a.available
                  ? undefined
                  : (s.instances.unavailable[a.reason] ??
                    (a.reason || s.action.unavailable.notOffered)),
              }))}
            />
          </div>
        ))}
      </div>
      {open && (
        <ActionDialog
          resource={detail.name}
          action={open.action}
          instance={open.instance}
          onClose={() => setOpen(null)}
        />
      )}
    </Card>
  );
}

/** Whether a policy deploys or backs up the resource decides which word it gets. */
function policyRole(
  types: readonly string[],
): "autoDeploy" | "backup" | "policy" {
  if (types.includes("lifecycle.deploy")) return "autoDeploy";
  if (types.includes("lifecycle.backup")) return "backup";
  return "policy";
}

/** The policies that deploy, back up or watch the resource, and the template dialog that adds one. */
export function AutomationCard({ detail }: { detail: ResourceDetail }) {
  const q = useQuery(resourcePoliciesQuery(detail.name));
  const [applying, setApplying] = useState(false);
  const matched = (q.data ?? []).filter((p) => p.relation);
  const canApply = detail.type === "service" && detail.phase === "managed";
  return (
    <Card
      title={s.rd.automation.title}
      right={
        canApply ? (
          <button
            type="button"
            className="btn link small"
            onClick={() => setApplying(true)}
          >
            {s.resourcePolicies.applyTemplate}
          </button>
        ) : undefined
      }
      flush
    >
      {matched.length === 0 && (
        <div className="rd-li muted">{s.resourcePolicies.empty}</div>
      )}
      {matched.map((p) => {
        const rel = p.relation;
        const role = rel
          ? rel.kind === "acts"
            ? policyRole(rel.types)
            : rel.kind === "watches"
              ? "watches"
              : "policy"
          : "policy";
        const triggers = triggersText(p.triggers);
        const failed =
          p.lastRun &&
          (p.lastRun.status === "interrupted" ||
            p.lastRun.status === "dropped");
        return (
          <div key={p.name} className="rd-li">
            <div className="what">
              <Link to={`/automation/policies/${encodeURIComponent(p.name)}`}>
                <b>{p.name}</b>
              </Link>
              <div className="sub">
                {s.resource.related[role]}
                {triggers && `${s.punct.list}${triggers}`}
                {p.paused && `${s.punct.list}${s.policies.paused}`}
              </div>
            </div>
            {failed && (
              <StatusBadge state="warn" label={s.rd.automation.lastFailed} />
            )}
          </div>
        );
      })}
      {matched.length > 0 && (
        <div className="rd-li">
          <Link to={`/automation/runs?resource=${encodeURIComponent(detail.name)}&range=30d`}>{s.rd.automation.runs}</Link>
        </div>
      )}
      {applying && (
        <TemplateDialog
          resource={detail.name}
          onClose={() => setApplying(false)}
        />
      )}
    </Card>
  );
}

/** How the service runs and where its document comes from. */
function RuntimeCard({ detail }: { detail: ResourceDetail }) {
  const config = detail.document.spec.config ?? {};
  const source = config["source"] as
    { url?: string; branch?: string } | undefined;
  const host = typeof config["host"] === "string" ? config["host"] : "";
  const unit =
    typeof config["unit"] === "string"
      ? config["unit"]
      : typeof config["container"] === "string"
        ? config["container"]
        : "";
  const rows: { label: ReactNode; value: ReactNode }[] = [
    {
      label: s.rd.runtime.run,
      value: unit
        ? `${runtimeLabel(detail.adapter)}${s.punct.list}${unit}`
        : runtimeLabel(detail.adapter),
    },
    ...(host
      ? [
          {
            label: s.rd.runtime.host,
            value: (
              <Link to={`/resources/${encodeURIComponent(host)}`}>{host}</Link>
            ),
          },
        ]
      : []),
    ...(source?.url
      ? [
          {
            label: s.rd.runtime.source,
            value: source.branch
              ? s.rd.runtime.git(source.branch)
              : s.rd.runtime.gitOnly,
          },
        ]
      : []),
    ...dashboardRows(detail),
  ];
  return (
    <Card title={s.rd.runtime.title}>
      <FactList rows={rows} />
    </Card>
  );
}

function ServiceOverview({
  detail,
  selector,
  base,
}: {
  detail: ResourceDetail;
  selector: string;
  base: string;
}) {
  const day = useQuery({
    ...summaryQuery(selector, "24h"),
    enabled: detail.checks.length > 0,
  });
  const recent = useQueries({
    queries: detail.checks.map((c) =>
      seriesQuery(selector, c.name, 3_600_000, 12),
    ),
  });
  const backups = useQuery({
    ...backupsQuery(selector),
    enabled: detail.actions.some(
      (a) => a.name === "backup" && a.reason !== "notConfigured",
    ),
  });
  const svc = detail.service;
  const last = svc?.lastDeployment;
  const latency = latencyStats(
    mergeSeries(recent.flatMap((q) => (q.data ? [q.data] : []))),
  );
  const uptime = day.data && day.data.count > 0 ? day.data.uptime : null;
  const backup = (backups.data?.items ?? []).find(
    (b) => b.kind === "backup" && b.outcome === "succeeded" && !b.prunedAt,
  );
  const configured = detail.actions.some(
    (a) => a.name === "backup" && a.reason !== "notConfigured",
  );
  const props: Record<string, Record<string, unknown> | undefined> = {};
  for (const c of detail.document.spec.checks ?? [])
    props[c.name] = c.props as Record<string, unknown> | undefined;

  return (
    <div className="grid g-main">
      <div className="rd-main">
        <div className="grid g4">
          <Stat
            label={s.rd.stats.availability}
            value={uptime === null ? "—" : (uptime * 100).toFixed(1)}
            unit={uptime === null ? undefined : "%"}
            tone={
              uptime === null
                ? undefined
                : uptime >= 0.99
                  ? "ok"
                  : uptime >= 0.95
                    ? "warn"
                    : "bad"
            }
            detail={s.rd.stats.availabilityNote}
          />
          <Stat
            label={s.rd.stats.latency}
            value={latency ? Math.round(latency.avg) : "—"}
            unit={latency ? "ms" : undefined}
            detail={s.rd.stats.latencyNote}
          />
          <Stat
            label={s.rd.stats.version}
            value={
              svc?.deployedVersion ? shortVersion(svc.deployedVersion) : "—"
            }
            detail={
              last && last.version === svc?.deployedVersion
                ? s.rd.stats.deployedAgo(
                    formatWhen(last.finishedAt ?? last.startedAt),
                  )
                : undefined
            }
          />
          {configured ? (
            <Stat
              label={s.rd.stats.backup}
              value={
                backup ? formatWhen(backup.startedAt) : s.rd.stats.noBackup
              }
              detail={backup ? formatBytes(backup.size) : undefined}
            />
          ) : (
            <Stat
              label={s.rd.stats.backup}
              value={s.rd.stats.backupNone}
              detail={
                <Link to={`${base}/config`}>{s.rd.stats.setupBackup}</Link>
              }
            />
          )}
        </div>
        {detail.checks.length > 0 ? (
          <>
            <ChecksCard
              resource={selector}
              checks={detail.checks}
              props={props}
              outputTo={hasOutput(detail) ? `${base}/records#${OUTPUT_ANCHOR}` : undefined}
            />
            <LatencyCard resource={selector} checks={detail.checks} />
          </>
        ) : (
          <Card title={s.rd.checks.title}>
            <p className="muted">{s.checks.none}</p>
          </Card>
        )}
        <ServiceTrafficCard detail={detail} />
        {svc?.instances && (
          <InstancesPanel detail={detail} instances={svc.instances} />
        )}
        <RoutePanel detail={detail} />
      </div>
      <div className="rd-side">
        <RuntimeCard detail={detail} />
        <RelationsCard detail={detail} />
        <AutomationCard detail={detail} />
        <TechnicalDetails detail={detail} />
      </div>
    </div>
  );
}

/**
 * The overview of a resource: key figures first, then what the type has to
 * watch (checks, usage, observations) in the wide column, and what it runs on,
 * depends on and is automated by in the narrow one.
 */
export function OverviewTab({
  detail,
  selector,
  base,
  securityCount,
}: {
  detail: ResourceDetail;
  selector: string;
  base: string;
  securityCount: number;
}) {
  if (detail.type === "service")
    return <ServiceOverview detail={detail} selector={selector} base={base} />;
  if (detail.type === "router")
    return <RouterOverview resource={detail} selector={selector} />;
  return (
    <MachineOverview
      resource={detail}
      selector={selector}
      base={base}
      securityCount={securityCount}
    />
  );
}
