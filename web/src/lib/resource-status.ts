import type { Health, ResourceDetail, ResourcePhase, ResourceSummary } from "../api/types";
import { s } from "../strings";
import { translate } from "./messages";
import type { ObjectState } from "./state";

/**
 * What decides a resource's state. A summary has the first five; a detail
 * adds the open operation, the findings and (for a machine) maintenance.
 * Security incidents are not an input: they never change a resource's state
 * and are counted apart, so one problem is not counted twice.
 */
export interface ResourceFacts {
  phase: ResourcePhase;
  /** The type's own state: running, failed, deploying ...; online, offline for observed resources. */
  state: string;
  health: Health;
  /** External alerts firing for the resource. */
  firingAlerts?: number;
  /** A durable operation is open; `unresolved` when its outcome is not known. */
  operation?: { unresolved: boolean } | null;
  /** The machine is in maintenance. Only the machine's own page knows this. */
  maintenance?: boolean;
  /** The findings behind the health, already translated. */
  reasons?: readonly string[];
}

/** The state of a resource, the word that overrides the default one, and the reason line shown under its name. */
export interface ResourceState {
  state: ObjectState;
  /** Set when the state has its own word: maintenance, retired, stopped. */
  label?: string;
  reason: string;
  /** In every count of problems: only red and amber states of a managed resource. */
  problem: boolean;
}

const WORKING = new Set(["deploying", "updating", "rolling_back"]);

/**
 * The one rule that turns a resource into one of five states. The overview,
 * the list, the detail page and the navigation all call it, so they cannot
 * disagree. Order of precedence:
 *
 * 1. Not managed (retired, unmanaged): grey with its own word; never a problem.
 * 2. In maintenance: grey, deliberate.
 * 3. An operation whose outcome is unconfirmed: amber.
 * 4. LCM is working (an open operation, deploying, updating): blue.
 * 5. Down, failed or offline: red.
 * 6. Degraded or firing alerts: amber.
 * 7. Healthy: green. Anything else: grey (stopped, unknown).
 */
export function resourceState(f: ResourceFacts): ResourceState {
  const ui = s.ui;
  const done = (state: ObjectState, reason: string, label?: string): ResourceState => ({
    state,
    reason,
    label,
    problem: f.phase === "managed" && (state === "bad" || state === "warn"),
  });
  if (f.phase === "unmanaged") return done("off", ui.reason.unmanaged, ui.status.unmanaged);
  if (f.phase === "retired") return done("off", ui.reason.retired, ui.status.retired);
  if (f.maintenance) return done("off", ui.reason.maintenance, ui.status.maintenance);
  if (f.operation?.unresolved) return done("warn", ui.reason.unconfirmed);
  if (f.operation || WORKING.has(f.state)) return done("info", WORKING.has(f.state) ? (s.state[f.state] ?? f.state) : ui.reason.operating);

  const alerts = f.firingAlerts ?? 0;
  const found = f.reasons?.join(s.punct.clauses) ?? "";
  if (f.health === "down" || f.state === "failed" || f.state === "offline") return done("bad", found || (f.state === "offline" ? (s.state["offline"] ?? ui.reason.down) : ui.reason.down));
  if (f.health === "degraded") return done("warn", found || ui.reason.degraded);
  if (alerts > 0) return done("warn", ui.reason.alerts(alerts));
  if (f.health === "healthy") return done("ok", "");
  if (f.state === "stopped") return done("off", ui.reason.stopped, ui.status.stopped);
  return done("off", ui.reason.unknown);
}

export function factsOfSummary(r: Pick<ResourceSummary, "phase" | "state" | "health" | "firingAlerts">): ResourceFacts {
  return { phase: r.phase, state: r.state, health: r.health, firingAlerts: r.firingAlerts };
}

/** The facts of a detail; `maintenance` comes from the machine's maintenance query, which the detail does not carry. */
export function factsOfDetail(d: ResourceDetail, extra: { maintenance?: boolean } = {}): ResourceFacts {
  return {
    phase: d.phase,
    state: d.state,
    health: d.health.status,
    firingAlerts: d.alerts.filter((a) => !a.resolvedAt).length,
    operation: d.operation ? { unresolved: d.operation.unresolved } : null,
    maintenance: extra.maintenance,
    reasons: d.health.reasonMessages.map(translate),
  };
}

export interface ProblemCounts {
  /** Managed resources: the denominator of every "x of y". */
  total: number;
  /** Red. */
  bad: number;
  /** Amber. */
  warn: number;
  /** `bad + warn`: the number the overview, the list and the navigation show. */
  problems: number;
}

/** Counts managed resources by the one rule. Retired and unmanaged resources are in no number. */
export function countProblems(items: readonly Pick<ResourceFacts, "phase" | "state" | "health" | "firingAlerts">[]): ProblemCounts {
  const out: ProblemCounts = { total: 0, bad: 0, warn: 0, problems: 0 };
  for (const r of items) {
    if (r.phase !== "managed") continue;
    out.total++;
    const st = resourceState(r).state;
    if (st === "bad") out.bad++;
    else if (st === "warn") out.warn++;
  }
  out.problems = out.bad + out.warn;
  return out;
}
