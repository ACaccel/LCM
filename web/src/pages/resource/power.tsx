import { useState } from "react";
import type { ReactNode } from "react";
import type { ResourceDetail } from "../../api/types";
import { s } from "../../strings";
import { PowerDialog } from "./machine/dialogs";
import type { PowerMaintenance } from "./machine/dialogs";
import { useDurableOperation } from "./operations";
import type { DurableOperation } from "./operations";

/**
 * The durable power requests of a machine or router (reboot, shutdown). The
 * state lives above the page header and its banners, so the menu item, the
 * banner and the dialog all work on the same kept attempt.
 */
export interface PowerControl {
  op: DurableOperation;
  /** Actions this resource offers as requests. */
  offered: readonly string[];
  /** Why the action cannot be requested now; empty when it can. */
  reason: (action: string) => string;
  /** Whether the item of the action is disabled. */
  disabled: (action: string) => boolean;
  /** Why the action is refused now, in words to show beside the item; empty when it is offered or only disabled by a storage fault. */
  refusal: (action: string) => string;
  /** Opens the confirmation at the resource's current version. */
  request: (action: string) => void;
  /** Opens the progress of the kept attempt. */
  showProgress: () => void;
  /** The confirmation dialog while one is open, else null. */
  dialog: ReactNode;
}

export interface PowerConfig {
  offered: readonly string[];
  reason: (action: string) => string;
  /** Extra conditions that keep the items disabled. */
  blocked: (action: string) => boolean;
  /** Why the open confirmation cannot be sent; empty when it can. */
  unavailable: (action: string) => string;
  disclosure: string;
  /** The maintenance a request enters or keeps; machines only. */
  maintenance?: PowerMaintenance;
}

export function usePowerRequest(resource: ResourceDetail, config: PowerConfig): PowerControl {
  const op = useDurableOperation(resource);
  const [confirm, setConfirm] = useState<{ action: string; version: number; started: boolean } | null>(null);
  // Ending a settled attempt closes its progress with it.
  const dialog = confirm && !(confirm.started && !op.attempt) && (
    <PowerDialog
      resource={resource}
      action={confirm.action}
      version={confirm.version}
      disclosure={config.disclosure}
      maintenance={config.maintenance}
      op={op}
      started={confirm.started}
      onClose={() => setConfirm(null)}
      onConfirm={(c) => {
        if (op.start(confirm.action, confirm.version, c)) setConfirm({ ...confirm, started: true });
      }}
    />
  );
  return {
    op,
    offered: config.offered,
    reason: config.reason,
    disabled: (action) => !!config.reason(action) || !!op.attempt || !!op.storageError || config.blocked(action),
    refusal: (action) => {
      const reason = config.reason(action);
      if (reason) return reason;
      if (config.blocked(action)) return config.unavailable(action) || s.action.unavailable.notOffered;
      return op.attempt ? s.operation.attemptKept : "";
    },
    request: (action) => setConfirm({ action, version: resource.version, started: false }),
    showProgress: () => op.attempt && setConfirm({ action: op.attempt.action, version: op.attempt.version, started: true }),
    dialog,
  };
}
