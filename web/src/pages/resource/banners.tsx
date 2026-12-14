import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { resourceGrantsQuery } from "../../api/queries";
import type { ActionName, MachineMaintenance, ResourceDetail } from "../../api/types";
import { Banner } from "../../components/banner";
import { useToast } from "../../components/toast";
import { actionLabel } from "../../lib/actions";
import { useTick } from "../../hooks";
import { isRemote } from "../../lib/machine";
import { translate } from "../../lib/messages";
import { formatSpan, formatWhen } from "../../lib/time";
import type { ResourceState } from "../../lib/resource-status";
import { s } from "../../strings";
import { itemName } from "./grants";
import { HostDriftNotice } from "./machine/host-drift";
import type { PowerControl } from "./power";

export interface BannerHandlers {
  onAction: (a: ActionName) => void;
  /** Closes the unconfirmed operation by hand. */
  onResolve: (id: string, version: number) => void;
  onMaintenance: (exit: boolean) => void;
  onIdentity: () => void;
  /** Goes to a tab of the page. */
  openTab: (tab: "overview" | "records" | "config") => void;
}

/** The failing check that began after the latest deployment, with the action that undoes that deployment. */
function deploymentProblem(detail: ResourceDetail) {
  const last = detail.service?.lastDeployment;
  if (!last || last.outcome !== "succeeded") return null;
  const failing = detail.checks.find((c) => c.status === "down" && c.since && Date.parse(c.since) >= Date.parse(last.startedAt));
  const rollback = detail.actions.find((a) => a.name === "rollback" && a.available);
  return failing && rollback ? { check: failing, startedAfter: Date.parse(failing.since ?? "") - Date.parse(last.finishedAt ?? last.startedAt) } : null;
}

/**
 * What needs the reader's eye, directly under the header, most important
 * first. Each condition names the way out as a button; the page's dialogs
 * (rollback, resolve, maintenance, identity) belong to the caller.
 */
export function ResourceBanners({
  detail,
  state,
  power,
  maintenance,
  tab,
  handlers,
}: {
  detail: ResourceDetail;
  state: ResourceState;
  power: PowerControl | null;
  maintenance: MachineMaintenance | null;
  tab: string;
  handlers: BannerHandlers;
}) {
  const toast = useToast();
  const now = useTick(30_000);
  const managed = detail.phase === "managed";
  const grants = useQuery({ ...resourceGrantsQuery(detail.name), enabled: managed });
  const archived = detail.phase === "unmanaged";
  const local = detail.type === "machine" && !isRemote(detail);

  const banners: ReactNode[] = [];

  if (archived) {
    banners.push(
      <Banner key="archived" tone="off" status={s.ui.status.unmanaged}>
        {s.resource.archivedBanner}
      </Banner>,
    );
  } else if (detail.phase === "retired") {
    banners.push(
      <Banner key="retired" tone="warn" status={s.ui.status.retired}>
        {s.resource.retiredBanner}
      </Banner>,
    );
  }

  const op = detail.operation;
  const attempt = power?.op.attempt ?? null;
  if (managed && op?.unresolved) {
    banners.push(
      <Banner
        key="unresolved"
        tone="warn"
        status={s.rd.banner.unconfirmed}
        actions={
          <>
            <button type="button" className="btn sm small" onClick={() => void power?.op.operation.refetch()} disabled={!power}>
              {s.rd.banner.query}
            </button>
            <button type="button" className="btn sm small" onClick={() => handlers.onResolve(op.id, op.version)}>
              {s.rd.banner.resolve}
            </button>
          </>
        }
      >
        {s.rd.banner.unconfirmedText(actionLabel(op.action), op.reason ? translate(op.reasonMessage) : "")}
      </Banner>,
    );
  } else if (managed && op) {
    banners.push(
      <Banner
        key="operation"
        tone="info"
        status={s.rd.banner.running}
        actions={
          power && attempt ? (
            <button type="button" className="btn sm small" onClick={power.showProgress}>
              {s.rd.banner.progress}
            </button>
          ) : undefined
        }
      >
        {s.rd.banner.operationText(actionLabel(op.action), formatSpan(now - Date.parse(op.createdAt)))}
      </Banner>,
    );
  } else if (managed && attempt) {
    // A kept browser-side attempt without an open operation: show where it stands so it is never forgotten.
    banners.push(
      <Banner
        key="attempt"
        tone={power?.op.safelyFinished ? "info" : "warn"}
        status={s.rd.banner.attempt}
        actions={
          <>
            <button type="button" className="btn sm small" onClick={power?.showProgress}>
              {s.rd.banner.progress}
            </button>
            {power?.op.canRetry && (
              <button type="button" className="btn sm small" onClick={power.op.retry}>
                {s.operation.retryAttempt}
              </button>
            )}
            {power?.op.safelyFinished && (
              <button type="button" className="btn sm small" onClick={power.op.finish}>
                {s.operation.newAttempt}
              </button>
            )}
          </>
        }
      >
        {s.rd.banner.attemptText(actionLabel(attempt.action))}
      </Banner>,
    );
  } else if (managed && ["deploying", "updating", "rolling_back"].includes(detail.state)) {
    banners.push(
      <Banner key="working" tone="info" status={s.rd.banner.running}>
        {s.state[detail.state] ?? detail.state}
      </Banner>,
    );
  }

  if (managed && detail.machine?.status && local && detail.machine.status.identity !== "verified" && detail.machine.status.identity !== "") {
    banners.push(
      <Banner
        key="identity"
        tone="bad"
        status={s.rd.banner.identityChanged}
        actions={
          <button type="button" className="btn sm small" onClick={handlers.onIdentity}>
            {s.rd.banner.acceptIdentity}
          </button>
        }
      >
        {s.rd.banner.identityText}
      </Banner>,
    );
  }

  if (managed && maintenance) {
    banners.push(
      <Banner
        key="maintenance"
        tone="off"
        status={s.ui.status.maintenance}
        actions={
          <button type="button" className="btn sm small" onClick={() => handlers.onMaintenance(true)}>
            {s.rd.banner.endMaintenance}
          </button>
        }
      >
        {s.rd.banner.maintenanceText(maintenance.actor.name, formatWhen(maintenance.enteredAt), maintenance.reason)}
      </Banner>,
    );
  }

  // The fix for a problem is shown with it; resources in maintenance, retired or working have their own banner.
  if (managed && state.problem) {
    const caused = detail.type === "service" ? deploymentProblem(detail) : null;
    const failing = detail.checks.find((c) => c.status === "down");
    const text = caused ? translate(caused.check.messageDetail) || caused.check.message : failing ? translate(failing.messageDetail) || failing.message : state.reason;
    banners.push(
      <Banner
        key="problem"
        tone={state.state === "bad" ? "bad" : "warn"}
        status={state.label ?? s.ui.status[state.state]}
        actions={
          <>
            {detail.checks.length > 0 && tab !== "overview" && (
              <button type="button" className="btn sm small" onClick={() => handlers.openTab("overview")}>
                {s.rd.banner.viewChecks}
              </button>
            )}
            {caused && (
              <button type="button" className="btn sm small" onClick={() => handlers.onAction("rollback")}>
                {s.rd.banner.rollbackPrevious}
              </button>
            )}
          </>
        }
      >
        {failing ? <b>{s.rd.banner.checkFailed(failing.name)}</b> : <b>{state.reason}</b>}
        {failing && text}
        {caused && ` ${s.rd.banner.sinceDeployment(Math.max(0, Math.round(caused.startedAfter / 60_000)))}`}
      </Banner>,
    );
  }

  const waiting = (grants.data?.items ?? []).filter((i) => i.state === "waiting");
  if (managed && waiting.length > 0) {
    const line = grants.data?.commands[0]?.line;
    banners.push(
      <Banner
        key="grants"
        tone="warn"
        status={s.rd.banner.waitingGrant}
        actions={
          <>
            {line && (
              <button type="button" className="btn sm small" onClick={() => void navigator.clipboard?.writeText(line).then(() => toast.success(s.common.copied))}>
                {s.rd.banner.copyCommand}
              </button>
            )}
            {tab !== "config" && (
              <button type="button" className="btn sm small" onClick={() => handlers.openTab("config")}>
                {s.rd.banner.openConfig}
              </button>
            )}
          </>
        }
      >
        <b>{waiting.map((i) => itemName(i.key)).join(s.punct.list)}</b>
        {s.rd.banner.waitingGrantText(tab === "config")}
      </Banner>,
    );
  }

  return (
    <>
      {banners.length > 0 && <div className="rd-banners">{banners}</div>}
      {/* The config tab carries the same notice in its host components card. */}
      {managed && local && tab !== "config" && <HostDriftNotice />}
    </>
  );
}
