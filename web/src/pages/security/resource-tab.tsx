import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { agentQuery } from "../../api/queries";
import type { ResourceDetail } from "../../api/types";
import type { HostStatus } from "../../api/security";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { SettingRow } from "../../components/setting-row";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../components/status-badge";
import { Time } from "../../components/time";
import { Async } from "../../components/ui";
import { sec, secLabels } from "../../strings";
import { HostChanges } from "./host-actions";
import { limitMode } from "./host-state";
import { DrawerHost, PendingIncidents, RecentIncidents } from "./incidents";
import { CollectionBanner, Protections, ReadOnlyNotice, TechnicalDetails, useHost } from "./protection";
import { routeGuide, securityComponentGuide } from "./shared";
import "../../styles/security.css";

/** Says where the global notification settings are, with a link there. */
function PendingNote() {
  return (
    <Link className="muted small" to="/settings/notifications">
      {sec.machine.pendingNote}
    </Link>
  );
}

/**
 * The security tab of a resource page: a machine shows its incidents with
 * data collection and protections beside them, a service the incidents that
 * name it with its route's limits beside them. Routers have no security data
 * and no tab.
 */
export function ResourceSecurityTab({ resource }: { resource: ResourceDetail }) {
  return (
    <div className="stack security-console sec-tab">
      {resource.type === "machine" && <MachineSecurity resource={resource} />}
      {resource.type === "service" && <ServiceSecurity resource={resource} />}
      <DrawerHost />
    </div>
  );
}

/** What needs action in the wide column, the status and settings of what protects in the narrow one, as on the overview tab. */
function Columns({ main, side }: { main: ReactNode; side: ReactNode }) {
  return (
    <div className="grid g-main">
      <div className="rd-main">{main}</div>
      <div className="rd-side sec-side">{side}</div>
    </div>
  );
}

/** A machine without the security component: how to install it. */
function NotInstalled({ remote }: { remote: boolean }) {
  const t = sec.machine.notInstalled;
  return (
    <EmptyState title={t.title} hint={remote ? t.remoteHint : t.localHint}>
      <a className="btn" href={securityComponentGuide} target="_blank" rel="noreferrer">
        {t.docs}
      </a>
    </EmptyState>
  );
}

function MachineSecurity({ resource }: { resource: ResourceDetail }) {
  const remote = resource.adapter === "agent";
  return remote ? <RemoteMachine resource={resource} /> : <LocalMachine resource={resource} />;
}

/** The machine LCM runs on: the security host when the component is installed for it. */
function LocalMachine({ resource }: { resource: ResourceDetail }) {
  const host = useHost();
  return (
    <Async q={host}>
      {(status) => (status.configured && status.machineId === resource.id ? <HostView resource={resource} host={status} /> : <NotInstalled remote={false} />)}
    </Async>
  );
}

function HostView({ resource, host }: { resource: ResourceDetail; host: HostStatus }) {
  return (
    <Columns
      main={
        <>
          <PendingIncidents machineId={resource.id} title={sec.incidents.pendingMachineTitle} note={<PendingNote />} />
          <RecentIncidents machineId={resource.id} />
        </>
      }
      side={
        <>
          <CollectionBanner host={host} />
          <ReadOnlyNotice host={host} />
          <Protections host={host} />
          <HostChanges limit={4} />
          <TechnicalDetails host={host} />
        </>
      }
    />
  );
}

/**
 * A remote machine reports events and traffic through its agent, but the
 * helper that changes the protections runs on the machine LCM itself runs
 * on, so the protection state is not available here and cannot be changed.
 */
function RemoteMachine({ resource }: { resource: ResourceDetail }) {
  const agent = useQuery(agentQuery(resource.name));
  const t = sec.machine.remote;
  return (
    <Async q={agent}>
      {(state) =>
        state.credential?.agent.grants.includes("security") ? (
          <Columns
            main={
              <>
                <PendingIncidents machineId={resource.id} title={sec.incidents.pendingMachineTitle} note={<PendingNote />} />
                <RecentIncidents machineId={resource.id} />
              </>
            }
            side={
              <Banner tone="info" status={t.status}>
                <b>{t.title}</b>
                <div className="muted small">{t.body}</div>
              </Banner>
            }
          />
        ) : (
          <NotInstalled remote />
        )
      }
    </Async>
  );
}

const ROUTE_TONE: Record<string, StatusTone> = { applied: "ok", pending: "info", refused: "bad", failed: "bad", unknown: "warn", skipped: "warn", "": "off" };

/** The incidents that name a service, and beside them its route's limits and headers; its traffic is on the overview tab. */
function ServiceSecurity({ resource }: { resource: ResourceDetail }) {
  const host = useHost();
  const t = sec.service;
  const hasRoute = Boolean(resource.service?.route?.configured);
  return (
    <Columns
      main={
        <>
          <PendingIncidents machineId="" service={resource.name} title={sec.incidents.pendingMachineTitle} />
          <RecentIncidents machineId="" service={resource.name} title={t.related} />
        </>
      }
      side={
        hasRoute ? (
          <RouteCard resource={resource} host={host.data} />
        ) : (
          <Card title={t.noRoute.title}>
            <div className="stack">
              <p className="muted small">{t.noRoute.body}</p>
              <div className="row">
                <Link className="btn" to={`/resources/${encodeURIComponent(resource.name)}/config`}>
                  {t.noRoute.config}
                </Link>
                <a className="btn ghost" href={routeGuide} target="_blank" rel="noreferrer">
                  {t.noRoute.docs}
                </a>
              </div>
            </div>
          </Card>
        )
      }
    />
  );
}

/** How the route was last applied, what limits and headers it has. */
function RouteCard({ resource, host }: { resource: ResourceDetail; host: HostStatus | undefined }) {
  const t = sec.service;
  const route = resource.service?.route;
  const spec = resource.document.spec.config?.route;
  const limits = host?.configured ? host.nginx.limits : [];
  const mode = limitMode(host);
  // A route without proxy locations either serves a static directory or proxies everything as api.
  const categories = new Set<string>(spec?.proxy?.length ? spec.proxy.map((p) => p.category ?? "api") : [spec?.static ? "static" : "api"]);
  const used = limits.filter((limit) => categories.has(limit.category));
  const headers = spec?.headers;
  return (
    <Card title={t.routeCard} right={<Link to={`/resources/${encodeURIComponent(resource.name)}/config`}>{t.toConfig}</Link>} flush>
      <SettingRow
        label={t.applyState}
        value={
          <>
            <StatusBadge tone={ROUTE_TONE[route?.state ?? ""] ?? "off"} label={t.states[route?.state ?? ""] ?? route?.state} />
            {route?.at && (
              <span className="muted small">
                {" "}
                <Time at={route.at} />
              </span>
            )}
            {route && !route.current && route.state !== "" && <div className="muted small">{t.notCurrent}</div>}
          </>
        }
      />
      <SettingRow
        label={t.limits}
        value={
          used.length === 0 ? (
            <span className="muted">{t.limitsNone}</span>
          ) : (
            <>
              {used.map((limit) => (
                <div key={limit.category}>{t.limitsValue(secLabels.category[limit.category] ?? limit.category, limit.rate, mode === "observing" ? t.limitsObserve : t.limitsEnforce)}</div>
              ))}
            </>
          )
        }
      />
      <SettingRow label={t.headers} value={headers?.csp ? t.headersCsp(Boolean(headers.cspReportOnly)) : <span className="muted">{t.headersNone}</span>} />
    </Card>
  );
}
