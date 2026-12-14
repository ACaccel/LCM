import type { components } from "../api/schema";

type PolicyDocument = components["schemas"]["PolicyDocument"];
type PolicyNode = components["schemas"]["PolicyNode"];

/** Where a notify step sends its message; never the URL itself, which can hold a token. */
export interface NotifyDestination {
  /** The step's `target`: discord, konata, webhook, ntfy, system; "" when it is computed at run time. */
  target: string;
  /** The name of the secret that holds the URL, "" when the step names none. */
  secret: string;
  /** Whether the step has any destination at all; a step without one sends nothing. */
  configured: boolean;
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

/**
 * The expression language the built-in templates use for destinations:
 * `params.name`, quoted strings, `==`, `!=`, `cond ? a : b` and parentheses.
 * Anything else is computed at run time and cannot be read here.
 */
type Token = { kind: "str" | "param" | "op"; text: string };

function tokenize(source: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source.charAt(i);
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === "'" || c === '"') {
      const end = source.indexOf(c, i + 1);
      if (end < 0) return null;
      tokens.push({ kind: "str", text: source.slice(i + 1, end) });
      i = end + 1;
    } else if (source.startsWith("==", i) || source.startsWith("!=", i)) {
      tokens.push({ kind: "op", text: source.slice(i, i + 2) });
      i += 2;
    } else if ("?:()".includes(c)) {
      tokens.push({ kind: "op", text: c });
      i += 1;
    } else {
      const word = /^params\.([A-Za-z0-9_]+)/.exec(source.slice(i));
      if (!word) return null;
      tokens.push({ kind: "param", text: word[1] ?? "" });
      i += word[0].length;
    }
  }
  return tokens;
}

type Value = string | boolean;

/** Evaluates a destination expression over the document's own parameters; null when it uses anything else. */
function evaluate(source: string, params: Record<string, unknown>): Value | null {
  const tokens = tokenize(source);
  if (!tokens) return null;
  let at = 0;
  const peek = () => tokens[at];
  const accept = (text: string) => {
    const t = peek();
    if (t?.kind === "op" && t.text === text) {
      at += 1;
      return true;
    }
    return false;
  };
  const fail = (): never => {
    throw new Error("unreadable");
  };
  const primary = (): Value => {
    const t = peek();
    if (!t) return fail();
    at += 1;
    if (t.kind === "str") return t.text;
    if (t.kind === "param") {
      const v = params[t.text];
      if (v === undefined || v === null) return "";
      return typeof v === "string" ? v : fail();
    }
    if (t.text !== "(") return fail();
    const inner = cond();
    return accept(")") ? inner : fail();
  };
  const equality = (): Value => {
    const left = primary();
    if (accept("==")) return left === primary();
    if (accept("!=")) return left !== primary();
    return left;
  };
  const cond = (): Value => {
    const test = equality();
    if (!accept("?")) return test;
    const yes = cond();
    if (!accept(":")) return fail();
    const no = cond();
    return test === true ? yes : test === false ? no : fail();
  };
  try {
    const value = cond();
    return at === tokens.length ? value : null;
  } catch {
    return null;
  }
}

const TEMPLATE = /^\{\{([^{}]*)\}\}$/;

/**
 * A prop value as text. A plain string is itself; `{{ ... }}` over the
 * document's own parameters is evaluated; anything else is computed at run
 * time and reads as unknown (null). Empty or missing is the empty string.
 */
function propText(value: unknown, params: Record<string, unknown>): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const template = TEMPLATE.exec(value.trim());
  if (template) {
    const result = evaluate(template[1] ?? "", params);
    return typeof result === "string" ? result : null;
  }
  return value.includes("{{") ? null : value;
}

function destinationOf(node: PolicyNode, params: Record<string, unknown>): NotifyDestination {
  const props = node.props ?? {};
  const computed = propText(props["target"], params);
  const target = computed ?? "";
  const url = propText(props["url"], params);
  const secret = propText(props["urlSecret"], params);
  // Computed values cannot be read, so the step counts as configured: it may well send.
  // The system target has no address of its own: it sends through the channels of the server configuration.
  const configured = target === "system" || computed === null || url === null || secret === null || url !== "" || secret !== "";
  return { target, secret: secret ?? "", configured };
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
export const destinationKey = (destination: NotifyDestination): string => `${destination.target}|${destination.secret}|${destination.configured ? "1" : "0"}`;
