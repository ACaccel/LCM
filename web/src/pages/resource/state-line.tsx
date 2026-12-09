import type { Health, ResourceDetail } from "../../api/types";
import { StatusLine } from "../../components/status-line";
import { formatTime, shortVersion } from "../../lib/format";
import type { Tone } from "../../lib/status";
import { s } from "../../strings";
import { mergedStatus, whenText } from "./summary";

const HEALTH_TONE: Record<Health, Tone> = { healthy: "ok", degraded: "warn", down: "bad", unknown: "neutral" };

/**
 * The state of a resource in one sentence under the page head: its state, how
 * many checks pass and, for a service, which version runs and who deployed
 * it. It replaces the row of badges.
 */
export function ResourceStateLine({ detail }: { detail: ResourceDetail }) {
  const checks = detail.checks;
  const up = checks.filter((c) => c.status === "up").length;
  const passing = checks.length > 0 ? s.checks.passing(up, checks.length) : "";
  const managed = detail.phase === "managed";
  const views = mergedStatus({ state: detail.state, health: detail.health.status });
  const parts = managed ? views.map((v, i) => (i > 0 && passing ? passing : v.label)) : [s.phase[detail.phase]];
  if (managed && views.length === 1 && passing) parts.push(passing);

  const facts: string[] = [];
  const svc = detail.service;
  if (svc) {
    const last = svc.lastDeployment;
    const when = last ? whenText(last.finishedAt ?? last.startedAt, formatTime) : "";
    if (svc.deployedVersion) {
      const version = shortVersion(svc.deployedVersion);
      if (last && last.outcome === "succeeded" && last.version === svc.deployedVersion) {
        facts.push(last.actor.name ? s.resource.status.deployedBy(version, when, last.actor.name) : s.resource.status.deployed(version, when));
      } else {
        facts.push(s.resource.status.version(version));
      }
    }
    if (last && (last.outcome === "failed" || last.outcome === "interrupted")) {
      facts.push(s.resource.status.lastFailed(s.deployments.outcomes[last.outcome], when));
    }
  }
  const firing = detail.alerts.filter((a) => !a.resolvedAt).length;
  if (firing > 0) facts.push(s.resource.status.alerts(firing));

  const tone: Tone = !managed ? "neutral" : detail.state === "failed" || detail.state === "offline" ? "bad" : HEALTH_TONE[detail.health.status];
  return <StatusLine tone={tone} headline={parts.join(s.punct.comma)} facts={facts} />;
}
