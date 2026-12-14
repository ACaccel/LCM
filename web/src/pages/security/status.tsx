import { useQuery } from "@tanstack/react-query";
import { hostStatusQuery, securitySettingsQuery, securityStatusQuery } from "../../api/security";
import type { HostStatus, SecuritySettings, SecurityStatus } from "../../api/security";
import { Disclosure } from "../../components/disclosure";
import { StatusLine } from "../../components/status-line";
import { ErrorBox, Spinner } from "../../components/ui";
import type { Tone } from "../../lib/status";
import { sec } from "../../strings";
import { Metric, ago, number, stale } from "./shared";

export interface StatusSummary {
  tone: Tone;
  headline: string;
  facts: string[];
}

/**
 * The one sentence the page opens with. Disabled, stale and unreadable states
 * never read as healthy: each one becomes the headline, worst first.
 */
export function summarizeStatus(status: SecurityStatus, settings: SecuritySettings | undefined, host: HostStatus | undefined, now = Date.now()): StatusSummary {
  const t = sec.ui.status;
  const bad: string[] = [];
  const warn: string[] = [];
  if (status.failed > 0) bad.push(t.deliveryFailed(status.failed));
  if (status.lastError) bad.push(t.monitorError);
  if (host?.configured && host.collector.deliveryError) bad.push(t.collectorDelivery);
  if (status.overflow + status.expired > 0) warn.push(t.dropped(status.overflow + status.expired));
  if (!status.enabled) warn.push(t.off);
  else if (stale(status.lastPollAt)) warn.push(t.stale);
  if (host?.configured && host.available && stale(host.collector.observedAt)) warn.push(t.collectorStale);
  if (settings && !status.notificationsEnabled) warn.push(t.notificationsOff);
  const problems = [...bad, ...warn];
  const [headline, ...rest] = problems;
  if (headline !== undefined) return { tone: bad.length > 0 ? "bad" : "warn", headline, facts: rest };
  const preset = settings ? sec.ui.presetShort[settings.preset] : undefined;
  return {
    tone: "ok",
    headline: t.ok,
    facts: [preset ? t.notificationsOn(preset) : sec.enabled, t.checked(ago(status.lastPollAt, now))],
  };
}

/** The state of the security monitor in one line, with the counters it is made of behind "Details". */
export function SecurityStatusLine() {
  const status = useQuery(securityStatusQuery());
  const settings = useQuery(securitySettingsQuery());
  const host = useQuery(hostStatusQuery());
  if (status.isPending) return <Spinner />;
  if (!status.data) return <ErrorBox error={status.error} onRetry={() => void status.refetch()} />;
  const value = status.data;
  const summary = summarizeStatus(value, settings.data, host.data);
  // Only the queue counters that are not zero say something.
  const queue = (
    [
      [sec.pending, value.pending],
      [sec.failed, value.failed],
      [sec.overflow, value.overflow],
      [sec.expired, value.expired],
    ] as const
  ).filter(([, count]) => count > 0);
  return (
    <div className="stack tight">
      <StatusLine tone={summary.tone} headline={summary.headline} facts={summary.facts} />
      {(queue.length > 0 || value.lastError) && (
        <Disclosure summary={sec.ui.status.details}>
          {queue.length > 0 && (
            <div className="security-metrics">
              {queue.map(([label, count]) => (
                <Metric key={label} label={label} value={number(count)} />
              ))}
            </div>
          )}
          {value.lastError && <p className="banner error">{value.lastError}</p>}
        </Disclosure>
      )}
    </div>
  );
}
