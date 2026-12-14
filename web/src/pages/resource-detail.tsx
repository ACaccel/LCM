import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { isApiError } from "../api/client";
import { maintenanceQuery } from "../api/observations";
import { resourceQuery } from "../api/queries";
import type { ActionName, ResourceDetail, ResourceTypeName } from "../api/types";
import { PageHeader } from "../components/page-header";
import { Tabs } from "../components/tabs";
import { ErrorBox, Spinner } from "../components/ui";
import { isRemote } from "../lib/machine";
import { s } from "../strings";
import { ResourceSecurityTab } from "./security/resource-tab";
import { ActionDialog } from "./resource/action-dialog";
import { ResourceBanners } from "./resource/banners";
import { ConfigTab, resourceRef } from "./resource/config-tab";
import { HeaderActions, resolveDeepLink } from "./resource/header-actions";
import { PageStatus, ResourceSummary, pageState, typeTag, useSecurityCount } from "./resource/header";
import { IdentityRebindDialog, MaintenanceDialog } from "./resource/machine/dialogs";
import { MachinePowerHost } from "./resource/machine/controls";
import { ResolveDialog } from "./resource/operations";
import { OverviewTab } from "./resource/overview";
import { PhaseDialog } from "./resource/phase";
import type { PhaseAction } from "./resource/phase";
import type { PowerControl } from "./resource/power";
import { RecordsTab } from "./resource/records";
import { RouterPowerHost } from "./resource/router";
import "../styles/resource.css";

export type Tab = "overview" | "security" | "records" | "config";

/**
 * The tabs of a resource: machines and services have a security tab, routers
 * (which have no security data) do not.
 */
export function tabsOf(type: ResourceTypeName): readonly Tab[] {
  return type === "router" ? ["overview", "records", "config"] : ["overview", "security", "records", "config"];
}

interface Pending {
  action: ActionName;
  version?: string;
  backupId?: string;
}

function Detail({ detail, tab, power }: { detail: ResourceDetail; tab: string | undefined; power: PowerControl | null }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [phase, setPhase] = useState<PhaseAction | null>(null);
  const [maintenanceDialog, setMaintenanceDialog] = useState<{ exit: boolean } | null>(null);
  const [identity, setIdentity] = useState(false);
  const [resolving, setResolving] = useState<{ id: string; version: number } | null>(null);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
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
  const local = detail.type === "machine" && !isRemote(detail);
  const base = `/resources/${encodeURIComponent(selector)}`;
  const tabs = tabsOf(detail.type);
  const active: Tab = tabs.includes(tab as Tab) ? (tab as Tab) : "overview";
  const config = detail.document.spec.config ?? {};
  const jobs = typeof config["jobs"] === "object" && config["jobs"] !== null ? Object.keys(config["jobs"]) : [];

  // Maintenance is a machine fact the detail does not carry; the same query feeds the power control.
  const maintenanceQ = useQuery({ ...maintenanceQuery(selector), enabled: local && !archived });
  const maintenance = maintenanceQ.data?.maintenance?.state === "active" ? maintenanceQ.data.maintenance : null;
  const status = pageState(detail, !!maintenance);
  const security = useSecurityCount(detail);

  return (
    <div className="page rd-page">
      <PageHeader
        title={detail.name}
        crumbs={[{ label: s.nav.resources, to: "/resources" }, { label: s.resourceType[detail.type] }]}
        tag={typeTag(detail)}
        status={<PageStatus state={status} />}
        summary={<ResourceSummary detail={detail} state={status} security={security} />}
        actions={
          archived ? undefined : (
            <HeaderActions
              detail={detail}
              power={power}
              onAction={(a) => setPending({ action: a })}
              onPhase={setPhase}
              onMaintenance={(exit) => setMaintenanceDialog({ exit })}
            />
          )
        }
      />
      <ResourceBanners
        detail={detail}
        state={status}
        power={power}
        maintenance={maintenance}
        tab={active}
        handlers={{
          onAction: (a) => setPending({ action: a }),
          onResolve: (id, version) => setResolving({ id, version }),
          onMaintenance: (exit) => setMaintenanceDialog({ exit }),
          onIdentity: () => setIdentity(true),
          openTab: (t) => void navigate(t === "overview" ? base : `${base}/${t}`),
        }}
      />

      <Tabs
        label={detail.name}
        base={base}
        active={active}
        tabs={tabs.map((id) => ({ id, label: s.resource.tabs[id], count: id === "security" ? security : undefined }))}
      />

      {active === "overview" && <OverviewTab detail={detail} selector={selector} base={base} securityCount={security} />}
      {active === "security" && <ResourceSecurityTab resource={detail} />}
      {active === "records" && (
        <RecordsTab
          detail={detail}
          selector={selector}
          onRollback={(version) => setPending({ action: "deploy", version })}
          onRestore={(backupId) => setPending({ action: "restore", backupId })}
        />
      )}
      {active === "config" && <ConfigTab detail={detail} selector={selector} />}

      {pending && <ActionDialog resource={detail.name} action={pending.action} version={pending.version} backupId={pending.backupId} jobs={jobs} onClose={() => setPending(null)} />}
      {phase && <PhaseDialog key={phase} detail={detail} action={phase} onClose={() => setPhase(null)} />}
      {maintenanceDialog && <MaintenanceDialog machine={detail} exit={maintenanceDialog.exit} onClose={() => setMaintenanceDialog(null)} />}
      {identity && <IdentityRebindDialog machine={detail} onClose={() => setIdentity(false)} />}
      {resolving && <ResolveDialog resource={detail.name} id={resolving.id} version={resolving.version} onClose={() => setResolving(null)} />}
    </div>
  );
}

/** The page of a resource; the local machine and routers share one power request state between header and banners. */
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
