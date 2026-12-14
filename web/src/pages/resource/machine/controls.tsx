import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { capabilitiesQuery, maintenanceQuery } from "../../../api/observations";
import type { MachineMaintenance, ResourceCapability, ResourceDetail } from "../../../api/types";
import { useTick } from "../../../hooks";
import { machineFresh, powerUnavailable } from "../../../lib/machine";
import { s } from "../../../strings";
import { usePowerRequest } from "../power";
import type { PowerControl } from "../power";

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
    maintenance: { machine: resource.name, active: maintenance?.state === "active" ? maintenance : null },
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
