import type { HostStatus } from "../../api/security";
import type { StatusTone } from "../../components/status-badge";
import { sec } from "../../strings";

/** A protection's state as the words of a status badge, plus a line that says more. */
export interface Conclusion {
  tone: StatusTone;
  word: string;
  help: string;
}

const isProblem = (entry: unknown): boolean => typeof entry === "object" && entry !== null && (entry as { problem?: unknown }).problem === true;

const NOT_REPORTED: Conclusion = { tone: "off", word: sec.notReported, help: "" };

/** What auditd reports, as the answer to "is auditing working". */
export function auditState(host: HostStatus): Conclusion {
  const t = sec.machine;
  const audit = host.audit;
  if (audit.enabled === null) return NOT_REPORTED;
  if (audit.enabled === 0 || audit.rulesLoaded === false) return { tone: "bad", word: t.states.problem, help: t.auditDisabled };
  if (audit.lost) return { tone: "warn", word: t.states.lost, help: t.auditLost(audit.lost) };
  return { tone: "ok", word: t.states.running, help: audit.enabled === 2 ? t.auditOkLocked : t.auditOk };
}

/** The last AIDE comparison. */
export function aideState(host: HostStatus): Conclusion {
  const t = sec.machine.states;
  switch (host.aide.result) {
    case "clean":
      return { tone: "ok", word: t.aideClean, help: "" };
    case "accepted":
      return { tone: "ok", word: t.aideAccepted, help: "" };
    case "explained":
      return { tone: "ok", word: t.aideExplained, help: "" };
    case "changed":
      return { tone: "warn", word: t.aideChanged, help: "" };
    case "error":
      return { tone: "bad", word: t.aideError, help: "" };
    case "baseline-missing":
      return { tone: "warn", word: t.aideNoBaseline, help: "" };
    default:
      return { tone: "off", word: t.aideNever, help: "" };
  }
}

export type LimitMode = "enforced" | "observing" | "unknown";

/** Whether the ingress limits requests or only observes them; unknown while the host does not say. */
export function limitMode(host: HostStatus | undefined): LimitMode {
  const mode = host?.configured ? host.nginx.mode : undefined;
  if (!host || !mode) return "unknown";
  return host.nginx.dryRunOnly || mode === "dry-run" ? "observing" : "enforced";
}

/** Whether the ingress only observes or also limits requests. */
export function nginxState(host: HostStatus): Conclusion {
  const t = sec.machine.states;
  switch (limitMode(host)) {
    case "unknown":
      return NOT_REPORTED;
    case "observing":
      return { tone: "warn", word: t.observing, help: sec.machine.modeObserve };
    default:
      return { tone: "ok", word: t.enforced, help: sec.machine.modeEnforce };
  }
}

/** The data collection: how many of the collector's sources have a problem. */
export function collectionState(host: HostStatus): Conclusion & { total: number; problems: number } {
  const entries = Object.entries(host.collector.health);
  const problems = entries.filter(([, entry]) => isProblem(entry)).length;
  if (entries.length === 0) return { tone: "off", word: sec.hosts.cells.collectionNone, help: "", total: 0, problems: 0 };
  if (problems === 0) return { tone: "ok", word: sec.hosts.cells.collectionOk, help: "", total: entries.length, problems };
  return { tone: "warn", word: sec.hosts.cells.collectionProblems(problems), help: "", total: entries.length, problems };
}

/** The collection sources that have a problem, by key. */
export function problemSources(host: HostStatus): string[] {
  return Object.entries(host.collector.health)
    .filter(([, entry]) => isProblem(entry))
    .map(([key]) => key);
}

/** A collector health key such as `backlog:audit`, in words. */
export function describeHealth(key: string): string {
  const t = sec.machine;
  const fixed = t.healthKeys[key];
  if (fixed) return fixed;
  const [kind = "", ...rest] = key.split(":");
  const describe = t.healthKinds[kind];
  return describe ? describe(rest.join(":")) : key;
}

type Advice = keyof typeof sec.machine.advice;

/** What to do about a collection problem: one-time gaps clear by themselves, the rest points at the collector service or auditd. */
export function healthAdvice(key: string): Advice {
  const kind = key.split(":")[0] ?? "";
  if (key.startsWith("audit:")) return "audit";
  if (["input", "read", "stale", "missing", "backlog"].includes(kind)) return "service";
  return "transient";
}

/** Whether a source key has a problem entry. */
export const hasProblem = isProblem;
