import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { isApiError } from "../api/client";
import { resourceQuery } from "../api/queries";
import type { ActionName, ResourceDetail, ResourceTypeName } from "../api/types";
import { TimelinePanel } from "../components/timeline-panel";
import { ErrorBox, PageHead, Spinner } from "../components/ui";
import { isRemote } from "../lib/machine";
import { translateAll } from "../lib/messages";
import { s } from "../strings";
import { ActionDialog } from "./resource/action-dialog";
import { BackupsTab } from "./resource/backups";
import { ConfigTab, resourceRef } from "./resource/config-tab";
import { DeploymentsTab } from "./resource/deployments";
import { HeaderActions, resolveDeepLink } from "./resource/header-actions";
import { GrantsPanel } from "./resource/grants";
import { AgentPanel } from "./resource/machine/agent";
import { MachineOperationsTab, MachinePowerHost } from "./resource/machine/controls";
import { OverviewTab } from "./resource/overview";
import { PhaseDialog } from "./resource/phase";
import type { PhaseAction } from "./resource/phase";
import { PoliciesTab } from "./resource/policies";
import type { PowerControl } from "./resource/power";
import { RouterOperationsTab, RouterPowerHost } from "./resource/router";
import { ResourceStateLine } from "./resource/state-line";
import { monitorOnly } from "./resource/summary";

export type Tab = "overview" | "manage" | "automation" | "history" | "config";

/** The tabs of every resource type; `manage` holds the management items and the panels of the type. */
export const TABS: readonly Tab[] = ["overview", "manage", "automation", "history", "config"];

/** Tab names of earlier versions and the tab that now holds their content. */
const LEGACY_TABS: Readonly<Record<string, Tab>> = {
  delivery: "manage",
  deployments: "manage",
  backups: "manage",
  maintenance: "manage",
  operations: "manage",
  checks: "overview",
  timeline: "history",
  policies: "automation",
  relations: "config",
};

interface Pending {
  action: ActionName;
  version?: string;
  backupId?: string;
}

/** Where an old tab address goes, with its query string; undefined when the tab is current or unknown. */
function legacyTarget(type: ResourceTypeName, tab: string | undefined, search: string): { tab: Tab; search: string } | undefined {
  if (!tab) return undefined;
  const mapped = LEGACY_TABS[tab];
  if (mapped) return { tab: mapped, search };
  // Machines and routers once had a monitoring tab and an events tab.
  if (type === "service") return undefined;
  if (tab === "monitoring") return { tab: "overview", search };
  if (tab === "events") {
    const params = new URLSearchParams(search);
    params.set("kind", "observation");
    return { tab: "history", search: `?${params.toString()}` };
  }
  return undefined;
}

function Detail({ detail, tab, power }: { detail: ResourceDetail; tab: string | undefined; power: PowerControl | null }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [phase, setPhase] = useState<PhaseAction | null>(null);
  const [params, setParams] = useSearchParams();
  const { search } = useLocation();
  const requested = params.get("action");

  // An address can ask for an action's dialog (`?action=deploy`), as the
  // command palette does. The dialog opens as if its button was pressed and
  // the parameter is consumed, whether or not the action applies.
  const [seen, setSeen] = useState<string | null>(null);
  if (requested !== seen) {
    setSeen(requested);
    const hit = requested === null ? null : resolveDeepLink(detail, power, requested);
    if (hit?.kind === "service") setPending({ action: hit.action });
    else if (hit?.kind === "phase") setPhase(hit.action);
  }
  useEffect(() => {
    if (requested === null) return;
    const hit = resolveDeepLink(detail, power, requested);
    if (hit?.kind === "power") power?.request(hit.action);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("action");
        return next;
      },
      { replace: true },
    );
  }, [requested, detail, power, setParams]);

  const selector = resourceRef(detail);
  const archived = detail.phase === "unmanaged";
  const base = `/resources/${encodeURIComponent(selector)}`;
  const legacy = legacyTarget(detail.type, tab, search);
  if (legacy) return <Navigate to={{ pathname: `${base}/${legacy.tab}`, search: legacy.search }} replace />;
  const active: Tab = TABS.includes(tab as Tab) ? (tab as Tab) : "overview";
  const config = detail.document.spec.config ?? {};
  const jobs = typeof config["jobs"] === "object" && config["jobs"] !== null ? Object.keys(config["jobs"]) : [];

  return (
    <div className="page">
      <PageHead
        title={detail.name}
        meta={<ResourceStateLine detail={detail} />}
      >
        {!archived && <HeaderActions detail={detail} base={base} power={power} onAction={(a) => setPending({ action: a })} onPhase={setPhase} />}
      </PageHead>
      {detail.health.reasons.length > 0 && (
        <p className="meta">
          {s.resource.healthReasons}: {translateAll(detail.health.reasonMessages)}
        </p>
      )}
      {archived && <div className="banner">{s.resource.archivedBanner}</div>}
      {detail.phase === "retired" && <div className="banner warn">{s.resource.retiredBanner}</div>}

      <nav className="tabs" aria-label={detail.name}>
        {TABS.map((t) => (
          // A plain link: the shown tab is not always the URL's (unknown tabs fall back to the overview).
          <Link key={t} to={`${base}/${t}`} aria-current={active === t ? "page" : undefined} className={active === t ? "active" : undefined}>
            {s.resource.tabs[t]}
          </Link>
        ))}
      </nav>

      {active === "overview" && <OverviewTab detail={detail} selector={selector} />}
      {active === "manage" && (
        <ManageTab
          detail={detail}
          selector={selector}
          power={power}
          hasSource={!archived && !!config["source"]}
          onAction={setPending}
        />
      )}
      {active === "automation" && <PoliciesTab detail={detail} />}
      {active === "history" && (
        <TimelinePanel resource={detail.name} observations={detail.type === "service" ? undefined : selector} note={detail.type === "machine" ? s.machine.journalNote : undefined} />
      )}
      {active === "config" && <ConfigTab detail={detail} />}

      {pending && <ActionDialog resource={detail.name} action={pending.action} version={pending.version} backupId={pending.backupId} jobs={jobs} onClose={() => setPending(null)} />}
      {phase && <PhaseDialog key={phase} detail={detail} action={phase} onClose={() => setPhase(null)} />}
    </div>
  );
}

/**
 * What LCM may do with the resource and whether the host grants it, then the
 * panels of its type: deployments and backups of a service, maintenance and
 * power of a machine, operations of a router. A remote machine has the agent
 * panel instead: it is only observed, so it has no maintenance or power.
 */
function ManageTab({
  detail,
  selector,
  power,
  hasSource,
  onAction,
}: {
  detail: ResourceDetail;
  selector: string;
  power: PowerControl | null;
  hasSource: boolean;
  onAction: (p: Pending) => void;
}) {
  const archived = detail.phase === "unmanaged";
  return (
    <div className="stack">
      <GrantsPanel detail={detail} selector={selector} />
      {isRemote(detail) && <AgentPanel detail={detail} selector={selector} />}
      {detail.type === "machine" && power && <MachineOperationsTab resource={detail} selector={selector} power={power} />}
      {detail.type === "router" && power && <RouterOperationsTab resource={detail} selector={selector} power={power} />}
      {detail.type === "service" && !monitorOnly(detail) && (
        <>
          <section className="stack">
            <h2>{s.deployments.title}</h2>
            <DeploymentsTab
              resource={selector}
              deployedVersion={detail.service?.deployedVersion ?? ""}
              hasSource={hasSource}
              onDeploy={(version) => onAction({ action: "deploy", version })}
            />
          </section>
          <section className="stack">
            <h2>{s.backups.title}</h2>
            <BackupsTab
              resource={selector}
              canRestore={!archived && detail.actions.some((a) => a.name === "restore" && a.available)}
              onRestore={(backupId) => onAction({ action: "restore", backupId })}
            />
          </section>
        </>
      )}
    </div>
  );
}

/** The page of a resource; the local machine and routers share one power request state between header and operations tab. */
function DetailWithPower({ detail, tab }: { detail: ResourceDetail; tab: string | undefined }) {
  const selector = resourceRef(detail);
  if (detail.type === "machine" && !isRemote(detail)) {
    return (
      <MachinePowerHost resource={detail} selector={selector}>
        {(power) => <Detail detail={detail} tab={tab} power={power} />}
      </MachinePowerHost>
    );
  }
  if (detail.type === "router") {
    return (
      <RouterPowerHost resource={detail} selector={selector}>
        {(power) => <Detail detail={detail} tab={tab} power={power} />}
      </RouterPowerHost>
    );
  }
  return <Detail detail={detail} tab={tab} power={null} />;
}

export function ResourceDetailPage() {
  const { name = "", tab } = useParams();
  const q = useQuery({
    ...resourceQuery(name),
    // Observation freshness changes with time and snapshots do not travel as
    // events, so observed resources are polled while they are managed.
    refetchInterval: (query) => (query.state.data && query.state.data.type !== "service" && query.state.data.phase === "managed" ? 15_000 : false),
  });
  if (q.isPending) {
    return (
      <div className="page">
        <Spinner />
      </div>
    );
  }
  if (q.isError) {
    const notFound = isApiError(q.error) && q.error.status === 404;
    return (
      <div className="page">
        <ErrorBox error={notFound ? new Error(s.resource.notFound) : q.error} onRetry={() => void q.refetch()} />
        <p>
          <Link to="/resources">{s.common.back}</Link>
        </p>
      </div>
    );
  }
  // A new incarnation under the same name gets a fresh page state.
  return <DetailWithPower key={q.data.id} detail={q.data} tab={tab} />;
}
