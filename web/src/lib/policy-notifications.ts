import type { components } from "../api/schema";

type PolicyDocument = components["schemas"]["PolicyDocument"];
type PolicyNode = components["schemas"]["PolicyNode"];

/** Where a notify step sends its message; never the URL itself, which can hold a token. */
export interface NotifyDestination {
  /** The step's `target`: discord, konata, webhook, ntfy, system; "" when it is computed at run time. */
  target: string;
  /** The name of the secret that holds the URL, "" when the step names none. */
  secret: string;
  /** Whether the step has any destination at all; an `optional` step without one sends nothing. */
  configured: boolean;
  /** Whether a target chosen at run time can be the system channels, as the built-in templates do when no destination is given. */
  systemFallback: boolean;
}

/** What makes a notify step run: the node that feeds it and through which output port. */
export interface NotifyWhen {
  /** Id of the feeding node, "" when nothing feeds the step. */
  step: string;
  /** Whether that node is a trigger. */
  trigger: boolean;
  /** The output port of the feeding node (`out`, `error`, `timeout`, `true`, ...). */
  port: string;
}

export interface PolicyNotify {
  id: string;
  destination: NotifyDestination;
  when: NotifyWhen[];
}

/** The notify steps of a policy document. */
export interface PolicyNotifications {
  steps: PolicyNotify[];
}

/** A notify step has the type `notify`; a `notify.` prefix is accepted for node types added later. */
export const isNotifyNode = (node: PolicyNode): boolean => node.type === "notify" || node.type.startsWith("notify.");

const WHOLE_PARAM = /^\{\{\s*params\.([A-Za-z0-9_]+)\s*\}\}$/;

/**
 * A prop value as text. A plain string is itself; `{{ params.x }}` takes the
 * document's own parameter; anything else is computed at run time and reads as
 * unknown (null). Empty or missing is the empty string.
 */
function propText(value: unknown, params: Record<string, unknown>): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const param = WHOLE_PARAM.exec(value.trim());
  if (param) {
    const resolved = params[param[1] ?? ""];
    return typeof resolved === "string" ? resolved : resolved === undefined || resolved === null ? "" : null;
  }
  return value.includes("{{") ? null : value;
}

/** Whether a target expression can evaluate to `system`: it names the literal in a template. */
function computesSystemTarget(value: unknown): boolean {
  return typeof value === "string" && value.includes("{{") && /['"]system['"]/.test(value);
}

function destinationOf(node: PolicyNode, params: Record<string, unknown>): NotifyDestination {
  const props = node.props ?? {};
  const target = propText(props["target"], params) ?? "";
  const url = propText(props["url"], params);
  const secret = propText(props["urlSecret"], params);
  // Computed values cannot be read, so the step counts as configured: it may well send.
  // The system target has no address of its own: it sends through the channels of the server configuration.
  const configured = target === "system" || url === null || secret === null || url !== "" || secret !== "";
  return { target, secret: secret ?? "", configured, systemFallback: target === "" && computesSystemTarget(props["target"]) };
}

/** The notify steps of a policy with where they send and what feeds them; empty when it has none. */
export function policyNotifications(document: PolicyDocument): PolicyNotifications {
  const nodes = document.spec.nodes;
  const params = document.spec.params ?? {};
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const feeders = new Map<string, NotifyWhen[]>();
  for (const node of nodes) {
    for (const [port, targets] of Object.entries(node.next ?? {})) {
      for (const target of targets) {
        feeders.set(target, [...(feeders.get(target) ?? []), { step: node.id, trigger: Boolean(byId.get(node.id)?.type.startsWith("trigger.")), port }]);
      }
    }
  }
  return {
    steps: nodes.filter(isNotifyNode).map((node) => ({
      id: node.id,
      destination: destinationOf(node, params),
      when: feeders.get(node.id) ?? [],
    })),
  };
}

/** A destination as one key, so steps that send to the same place fold into one entry. */
export const destinationKey = (destination: NotifyDestination): string => `${destination.target}|${destination.secret}|${destination.configured ? "1" : "0"}|${destination.systemFallback ? "1" : "0"}`;
