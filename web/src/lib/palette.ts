import type { ActionName, PolicySummary, ResourceDetail } from "../api/types";
import { s } from "../strings";
import { actionLabel } from "./actions";

/** Lifecycle actions the palette offers for a resource, in the order they are listed. */
export const PALETTE_ACTIONS: readonly ActionName[] = ["deploy", "restart", "start", "stop", "backup", "rollback"];

/**
 * Actions that run straight from the palette: reversible, with no impact
 * dialog of their own. Every other action opens the resource page, which
 * shows the impact and asks for the confirmation.
 */
const DIRECT_ACTIONS: ReadonlySet<string> = new Set<ActionName>(["backup"]);

export function runsDirectly(action: string): boolean {
  return DIRECT_ACTIONS.has(action);
}

/** Where an action that needs confirmation is handled: the resource page opens its dialog. */
export function actionHref(resource: string, action: string): string {
  return `/resources/${encodeURIComponent(resource)}/overview?action=${encodeURIComponent(action)}`;
}

/** The words of a search text, lowercased; empty for a blank text. */
export function searchTokens(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Every token must be contained in the haystack. */
export function matchesAll(haystack: string, tokens: readonly string[]): boolean {
  const h = haystack.toLowerCase();
  return tokens.every((t) => h.includes(t));
}

/** Whether a word names an action (by its id or its label in the UI language). */
function namesAction(token: string, action: string): boolean {
  return action.toLowerCase().startsWith(token) || actionLabel(action).toLowerCase().startsWith(token);
}

/**
 * Splits a search into the words that name an action and the rest, which
 * name a resource: "backup plei" is the backup action on resources
 * matching "plei".
 */
export function splitQuery(query: string): { verbs: string[]; names: string[] } {
  const verbs: string[] = [];
  const names: string[] = [];
  for (const token of searchTokens(query)) {
    if (PALETTE_ACTIONS.some((a) => namesAction(token, a))) verbs.push(token);
    else names.push(token);
  }
  return { verbs, names };
}

export interface ActionChoice {
  resource: string;
  action: ActionName;
  /** Runs without a confirmation dialog. */
  direct: boolean;
}

/** The available palette actions of a resource whose name matched, narrowed by the action words typed. */
export function actionChoices(detail: Pick<ResourceDetail, "name" | "actions">, verbs: readonly string[]): ActionChoice[] {
  return PALETTE_ACTIONS.flatMap((action) => {
    const offered = detail.actions.find((a) => a.kind === "action" && a.name === action);
    if (!offered?.available) return [];
    if (!verbs.every((v) => namesAction(v, action))) return [];
    return [{ resource: detail.name, action, direct: runsDirectly(action) }];
  });
}

/** The first trigger of a policy in plain words, such as "on Git push". */
export function triggerText(triggers: PolicySummary["triggers"]): string {
  const first = triggers[0];
  if (!first) return s.palette.triggers.none;
  const known = s.palette.triggers.byType[first.type];
  return known ?? first.type;
}
