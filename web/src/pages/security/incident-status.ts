import type { Incident } from "../../api/security";
import type { Tone } from "../../components/layout-blocks";
import { s, sec, secLabels } from "../../strings";

/** The server's default grace period, used until the settings load. */
export const DEFAULT_GRACE_SECONDS = 900;

export type IncidentLike = Pick<Incident, "state" | "severity" | "tier" | "openedAt" | "handling">;

/**
 * Whether the incident is on the home page's Needs attention list: the rule of
 * the server's attention list. A firing incident of the record tier never is, a
 * sustained one only after the grace period; an ended one only when it is of the
 * immediate tier. Acknowledged and paused ones are left out.
 */
export function needsHandling(incident: IncidentLike, graceSeconds: number, now: number = Date.now()): boolean {
  if (incident.tier === "record") return false;
  if (incident.state === "ended") {
    if (incident.tier !== "immediate") return false;
  } else if (incident.state !== "firing") {
    return false;
  }
  if (incident.tier === "sustained" && now - Date.parse(incident.openedAt) < graceSeconds * 1000) return false;
  if (incident.handling.acknowledged) return false;
  if (incident.handling.silenceUntil && Date.parse(incident.handling.silenceUntil) > now) return false;
  return true;
}

export interface IncidentStatus {
  /** Whether something is left to do about it. */
  open: boolean;
  /** Red or amber while something is left to do, green when it is done, grey while it only fires. */
  tone: Tone;
  /** A check mark instead of a dot: nothing is left to do. */
  done: boolean;
  /** The bold word: the severity while handling is open, otherwise the state. */
  word: string;
  /** What the word leaves out, such as "ended, not acknowledged yet". */
  note: string;
  /** Word and note as one phrase. */
  text: string;
}

/**
 * One rule for every place an incident shows its state. While it still needs
 * handling it carries its severity colour and word, with its state as a plain
 * word after it. Green and the check mark mean nothing is left to do.
 */
export function incidentStatus(incident: IncidentLike, graceSeconds: number, now: number = Date.now()): IncidentStatus {
  const t = sec.ui.state;
  const handling = incident.handling;
  const silenced = Boolean(handling.silenceUntil) && Date.parse(handling.silenceUntil ?? "") > now;
  let status: Omit<IncidentStatus, "text">;
  if (needsHandling(incident, graceSeconds, now)) {
    const critical = incident.severity === "critical";
    status = {
      open: true,
      tone: critical ? "bad" : "warn",
      done: false,
      word: s.overview.attention.severities[critical ? "critical" : "warning"] ?? "",
      note: incident.state === "firing" ? t.firing : t.endedOpen,
    };
  } else if (incident.state === "firing") {
    const note = handling.acknowledged ? t.acknowledged : silenced ? t.silenced : incident.tier === "record" ? t.recordOnly : t.waiting(sec.ui.duration(graceSeconds));
    status = { open: false, tone: "idle", done: false, word: t.firing, note };
  } else {
    status = { open: false, tone: "ok", done: true, word: secLabels.state[incident.state], note: handling.acknowledged ? t.acknowledged : "" };
  }
  return { ...status, text: status.note ? `${status.word} · ${status.note}` : status.word };
}
