import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { capabilitiesQuery, maintenanceQuery } from "../../../api/observations";
import type { MachineMaintenance, ResourceCapability, ResourceDetail } from "../../../api/types";
import { Line, Lines } from "../../../components/layout-blocks";
import { ErrorBox } from "../../../components/ui";
import { useTick } from "../../../hooks";
import { actionLabel, unavailableReason } from "../../../lib/actions";
import { formatDateTime } from "../../../lib/format";
import { machineFresh, powerUnavailable } from "../../../lib/machine";
import { s } from "../../../strings";
import { AttemptPanel, OperationsList } from "../operations";
import { PowerLines, usePowerRequest } from "../power";
import type { PowerControl } from "../power";
import { IdentityRebindDialog, MaintenanceDialog, PowerMaintenance } from "./dialogs";

const POWER = ["reboot", "graceful-shutdown"] as const;

interface MachinePowerInput {
  caps?: ResourceCapability[];
  maintenance?: MachineMaintenance | null;
  /** The capabilities or the maintenance could not be read. */
  unavailable?: boolean;
}

/**
 * Reboot and shutdown of the local machine. They need fresh verified
 * healthy observations and a ready helper; one confirmed request enters
 * maintenance (or keeps the active one) and submits. Power-on is not
 * offered: there is no independent channel.
 */
export function useMachinePower(resource: ResourceDetail, { caps, maintenance, unavailable }: MachinePowerInput): PowerControl {
  // Freshness is measured against the clock, so it is re-evaluated on a slow tick.
  const now = useTick(5000);
  const status = resource.machine?.status;
  const notReady =
    !!unavailable || !machineFresh(resource, now) || status?.identity !== "verified" || status.health !== "healthy" || resource.phase !== "managed";
  return usePowerRequest(resource, {
    offered: POWER,
    reason: (action) => powerUnavailable(action, caps),
    blocked: () => notReady,
    unavailable: (action) => (notReady ? s.machine.notReady : powerUnavailable(action, caps)),
    disclosure: s.machine.powerDisclosure,
    extra: <PowerMaintenance machine={resource.name} active={maintenance?.state === "active" ? maintenance : null} />,
  });
}

/** Reads what the machine power requests depend on and hands the control to a page. */
export function MachinePowerHost({
  resource,
  selector,
  children,
}: {
  resource: ResourceDetail;
  selector: string;
  children: (power: PowerControl) => ReactNode;
}) {
  const caps = useQuery(capabilitiesQuery(selector));
  const maintenance = useQuery(maintenanceQuery(selector));
  const power = useMachinePower(resource, {
    caps: caps.isSuccess ? caps.data.items : undefined,
    maintenance: maintenance.data?.maintenance,
    unavailable: caps.isError || maintenance.isError || maintenance.isPending,
  });
  return (
    <>
      {children(power)}
      {power.dialog}
    </>
  );
}

/** What the maintenance line needs: the active maintenance, whether it could be read and what its button does. */
export interface MaintenanceLine {
  active: MachineMaintenance | null | undefined;
  /** The maintenance was read successfully, so entering or exiting is safe to offer. */
  ready: boolean;
  loading: boolean;
  onToggle: () => void;
}

function MaintenanceState({ active, loading }: { active: MachineMaintenance | null | undefined; loading: boolean }) {
  if (loading) return <>{s.common.loading}</>;
  if (!active) return <>{s.machine.noMaintenance}</>;
  return (
    <>
      <b>{s.machine.maintenanceActive}</b>
      <span className="meta block">
        {active.actor.name} · {formatDateTime(active.enteredAt)}
        {active.reason ? ` · ${active.reason}` : ""}
      </span>
      {active.action && (
        <span className="meta block">
          {s.machine.enteredFor}: {actionLabel(active.action)}
        </span>
      )}
    </>
  );
}

/**
 * Maintenance, reboot and shutdown, one line each with one button or the one
 * reason it is refused, then the kept attempt. Power-on is never offered; the
 * warning about that is said once under the lines.
 */
export function MachineControls({ resource, power, maintenance }: { resource: ResourceDetail; power: PowerControl; maintenance?: MaintenanceLine }) {
  const { op } = power;
  const managed = resource.phase === "managed";
  return (
    <section className="panel stack narrow">
      <h2>{s.machine.controls}</h2>
      <PowerLines power={power}>
        {maintenance && (
          <Line
            label={s.machine.maintenance}
            value={<MaintenanceState active={maintenance.active} loading={maintenance.loading} />}
            control={
              !managed
                ? { refused: s.machine.notManaged }
                : { label: maintenance.active ? actionLabel("maintenance-exit") : actionLabel("maintenance-enter"), disabled: !maintenance.ready, onClick: maintenance.onToggle }
            }
          />
        )}
      </PowerLines>
      <p className="meta">{s.machine.noPowerOn}</p>
      <ErrorBox error={op.storageError} />
      <ErrorBox error={op.mutation.error} />
      <AttemptPanel resource={resource.name} op={op} />
    </section>
  );
}

/**
 * Offered while the machine reports another device identity than the one
 * LCM expects: accepting it keeps the resource, its history and its
 * helper binding. Nothing is shown while the identity is not changed.
 */
export function IdentityPanel({ resource }: { resource: ResourceDetail }) {
  const [open, setOpen] = useState(false);
  if (resource.machine?.status?.identity !== "changed") return null;
  const blocked = unavailableReason(resource, "rebind-identity");
  return (
    <section className="panel stack">
      <Lines>
        <Line
          label={s.machine.identityTitle}
          value={<b>{s.machine.identityChanged}</b>}
          control={blocked ? { refused: blocked } : { label: s.machine.identityAction, danger: true, onClick: () => setOpen(true) }}
        />
      </Lines>
      {open && <IdentityRebindDialog machine={resource} onClose={() => setOpen(false)} />}
    </section>
  );
}

/** The machine's maintenance and operations tab. */
export function MachineOperationsTab({ resource, selector, power }: { resource: ResourceDetail; selector: string; power: PowerControl }) {
  const caps = useQuery(capabilitiesQuery(selector));
  const maintenance = useQuery(maintenanceQuery(selector));
  const [dialog, setDialog] = useState<"enter" | "exit" | null>(null);
  const active = maintenance.data?.maintenance;
  return (
    <div className="stack">
      <IdentityPanel resource={resource} />
      <ErrorBox error={maintenance.error} onRetry={() => void maintenance.refetch()} />
      <ErrorBox error={caps.error} onRetry={() => void caps.refetch()} />
      <div className="two">
        <MachineControls
          resource={resource}
          power={power}
          maintenance={{
            active,
            loading: maintenance.isPending,
            ready: maintenance.isSuccess && !maintenance.isRefetchError,
            onToggle: () => setDialog(active ? "exit" : "enter"),
          }}
        />
        <OperationsList resource={selector} />
      </div>
      {dialog && <MaintenanceDialog machine={resource} exit={dialog === "exit"} onClose={() => setDialog(null)} />}
    </div>
  );
}
