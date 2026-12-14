import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { client, unwrap } from "../../../api/client";
import { qk } from "../../../api/queries";
import type { MachineMaintenance, MachineMaintenancePreview, ResourceDetail } from "../../../api/types";
import { ConfirmDialog } from "../../../components/confirm-dialog";
import type { ConfirmProgress } from "../../../components/confirm-dialog";
import { StatusBadge } from "../../../components/status-badge";
import { ErrorBox, Spinner } from "../../../components/ui";
import { useNow } from "../../../hooks";
import { actionLabel } from "../../../lib/actions";
import { formatSpan } from "../../../lib/time";
import { s } from "../../../strings";
import { ImpactStatus, impactProp, useImpactAck } from "../impact";
import { AttemptNote } from "../operations";
import type { DurableOperation } from "../operations";

export const previewQuery = (machine: string, enabled: boolean) =>
  queryOptions({
    queryKey: [...qk.resourceMaintenance(machine), "preview"],
    queryFn: () => unwrap(client.GET("/resources/{resource}/maintenance/preview", { params: { path: { resource: machine } } })),
    enabled,
    staleTime: 0,
  });

/** The known services maintenance would record; coverage stays partial. */
export function WorkloadList({ preview }: { preview: MachineMaintenancePreview }) {
  return (
    <div className="stack tight">
      {preview.workloads.length ? (
        <ul className="plain-list">
          {preview.workloads.map((w) => (
            <li key={w.name}>
              <code>{w.name}</code> — {s.state[w.state] ?? w.state} (v{w.version})
            </li>
          ))}
        </ul>
      ) : (
        <p>{s.machine.noWorkloads}</p>
      )}
      <p className="muted small">{s.machine.partial}</p>
    </div>
  );
}

/** The maintenance a power request enters (with the workloads it records) or keeps. */
export interface PowerMaintenance {
  machine: string;
  active: Pick<MachineMaintenance, "reason"> | null;
}

/**
 * The one confirmation of a power request: the target, its consequences, the
 * steps, the impact on other resources, a reason and the typed resource
 * name. The version is the one the dialog was opened at. After confirming,
 * the same dialog follows the durable operation; closing it keeps the
 * progress in the page's banner.
 */
export function PowerDialog({
  resource,
  action,
  version,
  disclosure,
  maintenance,
  op,
  started,
  onConfirm,
  onClose,
}: {
  resource: Pick<ResourceDetail, "name" | "id">;
  action: string;
  version: number;
  disclosure: string;
  maintenance?: PowerMaintenance;
  op: DurableOperation;
  /** The request was confirmed: show its progress instead of the form. */
  started: boolean;
  onConfirm: (c: { reason: string; confirm: string; acknowledgeImpact: boolean }) => void;
  onClose: () => void;
}) {
  const impact = useImpactAck(resource.name, action);
  const entering = !!maintenance && !maintenance.active;
  const preview = useQuery(previewQuery(maintenance?.machine ?? "", entering));
  const verb = actionLabel(action);
  const workloads = preview.data?.workloads.length ?? 0;
  const steps = [
    ...(maintenance ? [maintenance.active ? s.machine.keepsMaintenance(maintenance.active.reason) : s.rd.power.stepEnter(workloads)] : []),
    s.rd.power.stepRequest(verb),
    s.rd.power.stepAfter(action),
  ];
  const attempt = op.attempt;
  const data = op.operation.data;
  const submitted = attempt?.phase === "accepted" || !!data;
  const finished = attempt?.phase === "rejected" || (!!data && !data.unresolved);
  const succeeded = data?.state === "succeeded";
  const now = useNow(started && !finished);
  const progress: ConfirmProgress | undefined = started
    ? {
        status: <StatusBadge outcome={!finished ? "running" : succeeded ? "succeeded" : data ? "ended" : "failed"} pill />,
        note: (
          <span className="stack tight">
            <span>{data ? s.rd.dialog.startedAgo(formatSpan(now - Date.parse(data.createdAt))) : s.rd.power.submitting}</span>
            <AttemptNote op={op} />
          </span>
        ),
        steps: [
          { label: s.rd.power.stepRequest(verb), state: submitted ? "done" : op.mutation.isError ? "failed" : "running" },
          { label: s.rd.power.stepAfter(action), state: !submitted ? "pending" : finished ? (succeeded ? "done" : "failed") : "running" },
        ],
        finished,
      }
    : undefined;
  return (
    <ConfirmDialog
      title={s.rd.dialog.titleOf(verb, resource.name)}
      tier="typed"
      typedName={resource.name}
      confirmLabel={s.rd.dialog.confirmVerb(verb)}
      busy={op.mutation.isPending}
      disabled={!impact.ready || (entering && !preview.data)}
      error={op.mutation.error ?? op.storageError}
      progress={progress}
      steps={steps}
      impact={impactProp(impact, preview.data && <WorkloadList preview={preview.data} />, workloads)}
      onConfirm={({ reason }) => onConfirm({ reason, confirm: resource.name, acknowledgeImpact: impact.acknowledged })}
      onClose={onClose}
      body={
        <div className="stack">
          <div className="rd-notice bad">{disclosure}</div>
          <ErrorBox error={preview.error} />
          {entering && preview.isPending && <Spinner />}
          <ImpactStatus ack={impact} />
          <p className="muted small">
            {s.operation.target}: <strong>{resource.name}</strong> / {s.config.version(version)}
          </p>
        </div>
      }
    />
  );
}

/**
 * Entering or exiting maintenance without a power request. Entry shows the
 * workloads it records and sends the preview's hash, so it is refused if
 * they changed meanwhile; exit needs only a reason.
 */
export function MaintenanceDialog({ machine, exit, onClose }: { machine: Pick<ResourceDetail, "name" | "version">; exit: boolean; onClose: () => void }) {
  const preview = useQuery(previewQuery(machine.name, !exit));
  const [baseVersion] = useState(machine.version);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (reason: string) =>
      exit
        ? unwrap(
            client.POST("/resources/{resource}/maintenance/exit", {
              params: { path: { resource: machine.name }, header: { "If-Match": String(baseVersion) } },
              body: { reason },
            }),
          )
        : unwrap(
            client.POST("/resources/{resource}/maintenance", {
              params: { path: { resource: machine.name }, header: { "If-Match": String(baseVersion) } },
              body: { reason, previewHash: preview.data?.hash ?? "" },
            }),
          ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.resourceAll(machine.name) });
      onClose();
    },
  });
  const verb = actionLabel(exit ? "maintenance-exit" : "maintenance-enter");
  const workloads = preview.data?.workloads.length ?? 0;
  return (
    <ConfirmDialog
      title={s.rd.dialog.titleOf(verb, machine.name)}
      tier="reason"
      confirmLabel={s.rd.dialog.confirmVerb(verb)}
      busy={mutation.isPending}
      disabled={!exit && !preview.data}
      error={mutation.error}
      steps={exit ? undefined : [s.rd.maintenance.stepEnter(workloads), s.rd.maintenance.stepKeep]}
      impact={exit || !preview.data ? undefined : { count: 0, tone: "warn", content: <WorkloadList preview={preview.data} /> }}
      onConfirm={({ reason }) => mutation.mutate(reason)}
      onClose={() => !mutation.isPending && onClose()}
      body={
        <div className="stack">
          <p>{exit ? s.machine.exitNote : s.machine.maintenanceNote}</p>
          {!exit && <ErrorBox error={preview.error} />}
          {!exit && preview.isPending && <Spinner />}
        </div>
      }
    />
  );
}

/**
 * Accepting the device identity the machine reports now. The operator
 * types the machine's name and a reason; the version is the one the dialog
 * was opened at.
 */
export function IdentityRebindDialog({ machine, onClose }: { machine: Pick<ResourceDetail, "name" | "id" | "version">; onClose: () => void }) {
  const [baseVersion] = useState(machine.version);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (reason: string) =>
      unwrap(
        client.POST("/resources/{resource}/identity/rebind", {
          params: { path: { resource: machine.name }, header: { "If-Match": String(baseVersion) } },
          body: { reason, confirm: machine.name },
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.resourceAll(machine.name) });
      onClose();
    },
  });
  const verb = actionLabel("rebind-identity");
  return (
    <ConfirmDialog
      title={s.rd.dialog.titleOf(verb, machine.name)}
      tier="typed"
      typedName={machine.name}
      confirmLabel={s.rd.dialog.confirmVerb(verb)}
      busy={mutation.isPending}
      error={mutation.error}
      onConfirm={({ reason }) => mutation.mutate(reason)}
      onClose={() => !mutation.isPending && onClose()}
      body={
        <div className="stack">
          <p className="muted small">
            {s.operation.target}: <strong>{machine.name}</strong> / <code>{machine.id}</code> / {s.config.version(baseVersion)}
          </p>
          <p>{s.machine.identityNote}</p>
          <div className="rd-notice warn">{s.machine.identityEffects}</div>
        </div>
      }
    />
  );
}
