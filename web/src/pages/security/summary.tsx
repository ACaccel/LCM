import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { attentionQuery } from "../../api/queries";
import { hostStatusQuery, securitySettingsQuery, securityStatusQuery } from "../../api/security";
import type { HostStatus, SecuritySettings, SecurityStatus } from "../../api/security";
import type { AttentionItem } from "../../api/types";
import { s, sec } from "../../strings";
import { stale } from "./shared";

export interface MonitorSummary {
  tone: "ok" | "warn" | "bad";
  /** Everything wrong with the monitor, worst first; empty when it is healthy. */
  problems: string[];
}

/**
 * The monitor's state as sentence parts. Disabled, stale and unreadable states
 * never read as healthy: each one becomes a problem, worst first.
 */
export function summarizeMonitor(status: SecurityStatus, host: HostStatus | undefined, now = Date.now()): MonitorSummary {
  const t = sec.area;
  const bad: string[] = [];
  const warn: string[] = [];
  if (status.failed > 0) bad.push(t.deliveryFailed(status.failed));
  if (status.lastError) bad.push(t.monitorError);
  if (host?.configured && host.collector.deliveryError) bad.push(t.collectorDelivery);
  if (status.overflow + status.expired > 0) warn.push(t.dropped(status.overflow + status.expired));
  if (!status.enabled) warn.push(t.monitorOff);
  else if (stale(status.lastPollAt, now)) warn.push(t.monitorStale);
  if (host?.configured && host.available && stale(host.collector.observedAt, now)) warn.push(t.collectorStale);
  return { tone: bad.length > 0 ? "bad" : warn.length > 0 ? "warn" : "ok", problems: [...bad, ...warn] };
}

/** The pending security items of the attention list, for one machine or all; `service` narrows them to the ones that name that service. */
export function pendingIncidents(items: readonly AttentionItem[] | undefined, machineId: string, service?: string): AttentionItem[] {
  return (items ?? []).filter((item) => item.kind === "security" && (!machineId || item.machineId === machineId) && (service === undefined || item.subject === service));
}

/** The scope of notifications in a few words, or that they are off. */
export function notificationMode(settings: SecuritySettings): { text: string; off: boolean } {
  if (!settings.notificationsEnabled) return { text: sec.area.notificationsOff, off: true };
  return { text: sec.area.notifications(sec.area.presetShort[settings.preset]), off: false };
}

interface Part {
  key: string;
  tone: "ok" | "warn" | "bad" | "plain";
  text: string;
  to?: string;
}

function PartText({ part }: { part: Part }) {
  const text = part.tone === "plain" ? part.text : <b className={`sec-tone ${part.tone}`}>{part.text}</b>;
  return part.to ? <Link to={part.to}>{text}</Link> : text;
}

/**
 * The one sentence under the page title: the monitor's state, how many
 * incidents wait for handling and what notifications do. Each part carries its
 * own colour; the sentence is meaningful without it. The notification part
 * links to the settings page that owns the notification settings.
 */
export function SecuritySummary({ machineId }: { machineId: string }) {
  const status = useQuery(securityStatusQuery());
  const settings = useQuery(securitySettingsQuery());
  const host = useQuery(hostStatusQuery());
  const attention = useQuery(attentionQuery());
  const monitor = status.data ? summarizeMonitor(status.data, host.data) : null;
  const pending = attention.data ? pendingIncidents(attention.data.items, machineId) : null;
  const mode = settings.data ? notificationMode(settings.data) : null;
  const parts: Part[] = [];
  if (monitor) parts.push({ key: "monitor", tone: monitor.tone === "ok" ? "plain" : monitor.tone, text: monitor.problems.length > 0 ? monitor.problems.join(s.punct.list) : sec.area.monitorOk });
  if (pending) {
    const critical = pending.some((item) => item.severity === "critical");
    parts.push(pending.length > 0 ? { key: "pending", tone: critical ? "bad" : "warn", text: sec.area.pending(pending.length) } : { key: "pending", tone: "plain", text: sec.area.nothingPending });
  }
  if (mode) parts.push({ key: "mode", tone: mode.off ? "warn" : "plain", text: mode.text, to: "/settings/notifications" });
  return (
    <>
      {parts.map((part, i) => (
        <span key={part.key}>
          {i > 0 && <span aria-hidden="true">{sec.area.sep}</span>}
          <PartText part={part} />
        </span>
      ))}
    </>
  );
}
