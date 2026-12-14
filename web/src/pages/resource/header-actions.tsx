import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { client, unwrap } from "../../api/client";
import { qk } from "../../api/queries";
import type { ActionName, ResourceAction, ResourceDetail } from "../../api/types";
import { ActionMenu } from "../../components/action-menu";
import type { MenuItem } from "../../components/action-menu";
import { useToast } from "../../components/toast";
import { actionLabel, reasonText } from "../../lib/actions";
import { isRemote } from "../../lib/machine";
import { dashboardUrl } from "../../lib/yamldoc";
import { s } from "../../strings";
import { phaseActions } from "./phase";
import type { PhaseAction } from "./phase";
import type { PowerControl } from "./power";

/** Service actions in the order the menu lists them; deploy and restart are the page's buttons. */
const SERVICE_ACTIONS: readonly ActionName[] = ["deploy", "restart", "stop", "backup", "restore", "rollback", "run-job", "apply-route", "start"];
const PRIMARY: ReadonlySet<string> = new Set(["deploy", "restart"]);
/** Actions that ask for more input or a confirmation, marked with an ellipsis as menus do. */
const ASKS_MORE: ReadonlySet<string> = new Set(["restore", "rollback", "run-job", "retire", "unmanage", "reboot", "graceful-shutdown"]);

const label = (name: string) => (ASKS_MORE.has(name) ? `${actionLabel(name)}…` : actionLabel(name));

/** Why a service action is unavailable, in the plain words the menu shows next to it. */
function unavailableText(a: ResourceAction, state: string): string {
  if (a.reason === "invalidState" && a.name === "start" && state === "running") return s.resource.alreadyRunning;
  if (a.reason === "invalidState" && a.name === "stop" && state === "stopped") return s.resource.alreadyStopped;
  return reasonText(a, state) || s.action.unavailable.notOffered;
}

/**
 * Service actions this resource can ever perform. Those its configuration
 * lacks or its runtime cannot do (stop of an external service) are hidden;
 * only the ones unavailable right now stay listed, disabled with a reason.
 */
function serviceActions(detail: ResourceDetail): ResourceAction[] {
  return SERVICE_ACTIONS.flatMap((name) => {
    const a = detail.actions.find((x) => x.kind === "action" && x.name === name);
    return a && a.reason !== "notConfigured" && a.reason !== "unsupported" ? [a] : [];
  });
}

export type DeepLink = { kind: "service"; action: ActionName } | { kind: "phase"; action: PhaseAction } | { kind: "power"; action: string };

/**
 * The dialog a `?action=` parameter asks for, or null when the resource does
 * not offer that action now. Observation has no confirmation, so it is never
 * started from an address.
 */
export function resolveDeepLink(detail: ResourceDetail, power: PowerControl | null, name: string): DeepLink | null {
  if (detail.phase === "unmanaged") return null;
  const service = serviceActions(detail).find((a) => a.name === name);
  if (service) return service.available ? { kind: "service", action: service.name as ActionName } : null;
  const phase = phaseActions(detail).find((a) => a.name === name);
  if (phase) return phase.available ? { kind: "phase", action: phase.name } : null;
  if (power?.offered.includes(name) && detail.actions.some((a) => a.kind === "operation" && a.name === name && a.available) && !power.disabled(name)) {
    return { kind: "power", action: name };
  }
  return null;
}

/**
 * The page's actions: the type's common ones as buttons and the rest in
 * "More", destructive ones last. Service actions open the preview dialog;
 * observation runs at once; power requests open their confirmation here and
 * phase changes have their own.
 */
export function HeaderActions({
  detail,
  base,
  power,
  onAction,
  onPhase,
}: {
  detail: ResourceDetail;
  base: string;
  power: PowerControl | null;
  onAction: (a: ActionName) => void;
  onPhase: (a: PhaseAction) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const observe = useMutation({
    mutationFn: () => unwrap(client.POST("/resources/{resource}/observe", { params: { path: { resource: detail.name } } })),
    onSuccess: (d) => {
      qc.setQueryData(qk.resource(detail.name), d);
      void qc.invalidateQueries({ queryKey: qk.resourceAll(detail.name) });
      toast.success(s.resource.observed);
    },
    onError: (e) => toast.error(e.message),
  });

  const service = serviceActions(detail);
  const primary = service.filter((a) => PRIMARY.has(a.name));
  const observeAction = detail.actions.find((x) => x.kind === "action" && x.name === "observe");
  const items: MenuItem[] = [];

  for (const a of service.filter((x) => !PRIMARY.has(x.name))) {
    items.push({ key: a.name, label: label(a.name), onSelect: () => onAction(a.name as ActionName), disabledReason: a.available ? undefined : unavailableText(a, detail.state) });
  }
  // Machines and routers lead with observation; a service keeps it in the menu.
  if (observeAction && detail.type === "service") {
    items.push({
      key: "observe",
      label: actionLabel("observe"),
      onSelect: () => observe.mutate(),
      disabledReason: observeAction.available ? (observe.isPending ? "" : undefined) : unavailableText(observeAction, detail.state),
    });
  }
  const dash = dashboardUrl(detail.document);
  if (dash) {
    items.push({ key: "dashboard", label: `${s.resource.dashboard} ↗`, onSelect: () => void window.open(dash, "_blank", "noopener,noreferrer") });
  }
  for (const a of detail.actions.filter((x) => x.kind === "operation" && x.available)) {
    const direct = power?.offered.includes(a.name);
    items.push({
      key: a.name,
      label: label(a.name),
      onSelect: () => (direct && power ? power.request(a.name) : void navigate(`${base}/manage`)),
      disabledReason: direct && power?.disabled(a.name) ? power.reason(a.name) : undefined,
      danger: true,
    });
  }
  for (const a of phaseActions(detail)) {
    items.push({
      key: a.name,
      label: label(a.name),
      onSelect: () => onPhase(a.name),
      disabledReason: a.available ? undefined : reasonText(a, detail.state) || s.action.unavailable.notOffered,
      danger: a.name !== "resume",
    });
  }

  return (
    <div className="row" role="group" aria-label={s.resource.actionsGroup}>
      {primary.map((a) => (
        <button
          key={a.name}
          type="button"
          className={`btn${a.name === "deploy" ? " primary" : ""}`}
          disabled={!a.available}
          title={a.available ? undefined : unavailableText(a, detail.state)}
          onClick={() => onAction(a.name as ActionName)}
        >
          {actionLabel(a.name)}
        </button>
      ))}
      {observeAction && detail.type !== "service" && !isRemote(detail) && (
        <button
          type="button"
          className="btn"
          disabled={!observeAction.available || observe.isPending}
          title={observeAction.available ? undefined : unavailableText(observeAction, detail.state)}
          onClick={() => observe.mutate()}
        >
          {actionLabel("observe")}
        </button>
      )}
      <ActionMenu items={items} />
    </div>
  );
}
