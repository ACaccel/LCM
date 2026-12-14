import type { Incident, IncidentGroup } from "../../api/security";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../components/status-badge";
import { sec } from "../../strings";

/** The server's default grace period, used until the settings load. */
export const DEFAULT_GRACE_SECONDS = 900;

export type IncidentLike = Pick<Incident, "state" | "severity" | "tier" | "openedAt" | "handling">;

/**
 * Whether the incident is on the home page's attention list: the rule of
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
  tone: StatusTone;
  /** The badge word. */
  label: string;
  /** What the word leaves out, such as "ended, not acknowledged yet". */
  note: string;
}

/**
 * One rule for every place an incident shows its state. While it still needs
 * handling it is red (critical) or amber, labelled "pending"; green with the
 * state word means nothing is left to do; grey means it is still firing but
 * handled, paused or not worth handling.
 */
export function incidentStatus(incident: IncidentLike, graceSeconds: number, now: number = Date.now()): IncidentStatus {
  const t = sec.incidents.status;
  const n = sec.incidents.statusNote;
  const handling = incident.handling;
  if (needsHandling(incident, graceSeconds, now)) {
    return { open: true, tone: incident.severity === "critical" ? "bad" : "warn", label: t.pending, note: incident.state === "firing" ? "" : n.endedOpen };
  }
  if (incident.state === "firing") {
    const silenced = Boolean(handling.silenceUntil) && Date.parse(handling.silenceUntil ?? "") > now;
    if (handling.acknowledged) return { open: false, tone: "off", label: t.acknowledged, note: "" };
    if (silenced) return { open: false, tone: "off", label: t.silenced, note: "" };
    return { open: false, tone: "off", label: t.firing, note: incident.tier === "record" ? n.recordOnly : n.waiting(sec.duration(graceSeconds)) };
  }
  return { open: false, tone: "done", label: incident.state === "resolved" ? t.resolved : incident.state === "retired" ? t.retired : t.ended, note: "" };
}

/** The status of an incident as a badge; the note stays out of the badge and belongs in the line under the title. */
export function IncidentBadge({ status, pill }: { status: IncidentStatus; pill?: boolean }) {
  return <StatusBadge tone={status.tone} label={status.label} pill={pill} />;
}

/** When a condition notifies, in the words of a row's reason line. */
export function tierText(group: Pick<IncidentGroup, "tier" | "fingerprint">, graceSeconds: number): string {
  const t = sec.incidents.tier;
  if (group.tier === "immediate") return t.immediate;
  if (group.tier === "sustained") return t.sustained(sec.duration(graceSeconds));
  return group.fingerprint.endsWith(":lcm") ? t.expected : t.record;
}

/** Important ones notify when they open; LCM's own changes are expected, everything else is routine. */
export function groupTag(group: Pick<IncidentGroup, "tier" | "fingerprint">): "important" | "routine" | "expected" {
  if (group.tier === "immediate") return "important";
  return group.fingerprint.endsWith(":lcm") ? "expected" : "routine";
}
