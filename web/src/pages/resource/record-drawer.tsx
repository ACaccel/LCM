import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { operationQuery } from "../../api/observations";
import { backupsQuery, deploymentsQuery } from "../../api/queries";
import type { Backup, Deployment, ResourceDetail, TimelineEntry } from "../../api/types";
import { Drawer } from "../../components/drawer";
import { Fold } from "../../components/fold";
import { StatusBadge } from "../../components/status-badge";
import type { StatusBadgeProps } from "../../components/status-badge";
import { ErrorBox, Spinner } from "../../components/ui";
import { formatBytes, formatDateTime, shortVersion, spanMs } from "../../lib/format";
import { translate } from "../../lib/messages";
import { operationView } from "../../lib/operation";
import { timelineField } from "../../lib/timeline";
import { formatSpan } from "../../lib/time";
import { s } from "../../strings";
import { describeSource, restorable } from "./backups";
import { OperationFacts } from "./operations";

/** Label and value pairs of a record, in the drawer's two-column list. */
function Facts({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="rd-facts">
      {rows.map((r) => (
        <div key={r.label}>
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** The last lines of a log, which is what fits the drawer. */
function tail(text: string, lines = 6): string {
  return text.trimEnd().split("\n").slice(-lines).join("\n");
}

/** The deployment a timeline entry points at, from the list the records tab already holds. */
function useDeployment(selector: string, entry: TimelineEntry, enabled: boolean) {
  const q = useQuery({ ...deploymentsQuery(selector), enabled });
  const id = Number(timelineField(entry.data ?? {}, "deploymentId") ?? entry.ref);
  return { q, deployment: q.data?.items.find((d) => d.id === id) ?? null };
}

function useBackup(selector: string, entry: TimelineEntry, enabled: boolean) {
  const q = useQuery({ ...backupsQuery(selector), enabled });
  const setId = String(timelineField(entry.data ?? {}, "backupId") ?? "");
  const at = Date.parse(entry.time);
  const items = q.data?.items ?? [];
  const byId = setId ? items.find((b) => b.backupId === setId && (b.kind === "backup" || b.kind === "pre-restore")) : undefined;
  // A failed backup has no set id; the nearest record by start time is the one.
  const near = items.find((b) => b.kind === "backup" && Math.abs(Date.parse(b.startedAt) - at) < 5 * 60_000);
  return { q, backup: byId ?? near ?? null };
}

/**
 * One record in the right-hand drawer, by its kind: a deployment with its log
 * and the rollback to it, a backup with the restore from it, an operation
 * with its facts and result, anything else with its facts. Every record links
 * to the audit log filtered to the resource.
 */
export function RecordDrawer({
  detail,
  selector,
  entry,
  status,
  onClose,
  onPrevious,
  onNext,
  onRollback,
  onRestore,
}: {
  detail: ResourceDetail;
  selector: string;
  entry: TimelineEntry;
  status: StatusBadgeProps | null;
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onRollback: (version: string) => void;
  onRestore: (backupId: string) => void;
}) {
  const archived = detail.phase === "unmanaged";
  const kind = entry.kind;
  const deploy = useDeployment(selector, entry, kind === "deployment");
  const backup = useBackup(selector, entry, kind === "backup");
  const operation = useQuery({ ...operationQuery(selector, kind === "operation" ? entry.ref : ""), enabled: kind === "operation" });
  const d = entry.data ?? {};
  const actor = timelineField(d, "actor");
  const duration = timelineField(d, "durationMs");

  const subtitle = [formatDateTime(entry.time), typeof actor === "string" && actor ? actor : "", typeof duration === "number" ? s.rd.record.took(formatSpan(duration)) : ""].filter(Boolean).join(s.punct.list);
  const title = kind === "deployment" && deploy.deployment ? s.rd.record.deployTitle(deploy.deployment.action, shortVersion(deploy.deployment.version)) : translate(entry.summaryMessage);
  const link = `/history/audit?target=${encodeURIComponent(detail.name)}`;

  let body: ReactNode;
  if (kind === "deployment") {
    body = deploy.q.isPending ? <Spinner /> : deploy.q.isError ? <ErrorBox error={deploy.q.error} /> : <DeploymentFacts detail={detail} deployment={deploy.deployment} entry={entry} onRollback={onRollback} />;
  } else if (kind === "backup") {
    body = backup.q.isPending ? <Spinner /> : backup.q.isError ? <ErrorBox error={backup.q.error} /> : <BackupFacts detail={detail} backup={backup.backup} entry={entry} archived={archived} onRestore={onRestore} />;
  } else if (kind === "operation") {
    body = operation.isPending ? (
      <Spinner />
    ) : operation.isError ? (
      <ErrorBox error={operation.error} />
    ) : (
      <div className="stack">
        <Facts rows={[{ label: s.rd.record.result, value: <StatusBadge tone={toneOf(operationView(operation.data).tone)} label={operationView(operation.data).label} /> }]} />
        <OperationFacts op={operation.data} />
      </div>
    );
  } else {
    body = <GenericFacts entry={entry} />;
  }

  return (
    <Drawer
      title={title}
      status={status ? <StatusBadge pill {...status} /> : undefined}
      subtitle={subtitle}
      onClose={onClose}
      onPrevious={onPrevious}
      onNext={onNext}
      footer={
        <Link className="btn" to={link}>
          {s.rd.record.viewAudit}
        </Link>
      }
    >
      {body}
    </Drawer>
  );
}

function toneOf(t: string): "ok" | "bad" | "warn" | "info" {
  return t === "ok" ? "ok" : t === "bad" ? "bad" : t === "warn" ? "warn" : "info";
}

function DeploymentFacts({ detail, deployment: dep, entry, onRollback }: { detail: ResourceDetail; deployment: Deployment | null; entry: TimelineEntry; onRollback: (v: string) => void }) {
  if (!dep) return <GenericFacts entry={entry} />;
  const hasSource = !!(detail.document.spec.config ?? {})["source"];
  const canRollback = hasSource && detail.phase === "managed" && dep.outcome === "succeeded" && !!dep.version && dep.version !== detail.service?.deployedVersion && detail.actions.some((a) => a.name === "rollback" && a.available);
  const log = [dep.error, dep.logExcerpt].filter(Boolean).join("\n");
  return (
    <div className="stack">
      <Facts
        rows={[
          {
            label: s.rd.record.version,
            value: (
              <>
                <b title={dep.version}>{shortVersion(dep.version)}</b>
                {dep.previousVersion && (
                  <span className="muted rd-gap">{s.rd.record.replaced(shortVersion(dep.previousVersion))}</span>
                )}
              </>
            ),
          },
          { label: s.rd.record.trigger, value: dep.actor.name ? s.rd.record.triggeredBy(dep.actor.name, dep.action) : s.rd.record.triggeredAuto(dep.action) },
          { label: s.rd.record.duration, value: formatSpan(spanMs(dep.startedAt, dep.finishedAt)) },
          ...(dep.runId ? [{ label: s.common.run, value: <Link to={`/automation/runs?run=${encodeURIComponent(dep.runId)}`}>{dep.runId}</Link> }] : []),
        ]}
      />
      {log && (
        <section className="ui-sect">
          <h3>{s.rd.record.logTail(6)}</h3>
          <pre className="ui-log">{tail(log)}</pre>
          <p className="small">
            <button type="button" className="btn link" onClick={() => downloadText(`${detail.name}-${shortVersion(dep.version)}.log`, log)}>
              {s.rd.record.downloadLog}
            </button>
          </p>
        </section>
      )}
      {canRollback && (
        <div>
          <button type="button" className="btn" onClick={() => onRollback(dep.version)}>
            {s.rd.record.rollbackTo}
          </button>
        </div>
      )}
    </div>
  );
}

function BackupFacts({ detail, backup, entry, archived, onRestore }: { detail: ResourceDetail; backup: Backup | null; entry: TimelineEntry; archived: boolean; onRestore: (id: string) => void }) {
  if (!backup) return <GenericFacts entry={entry} />;
  const canRestore = !archived && detail.actions.some((a) => a.name === "restore" && a.available);
  const offered = (backup.kind === "backup" || backup.kind === "pre-restore") && !backup.prunedAt;
  const why = backup.prunedAt ? s.backups.removed : !backup.restorable ? s.backups.restoreDisabled : !canRestore ? s.backups.restoreUnavailable : "";
  return (
    <div className="stack">
      <Facts
        rows={[
          { label: s.rd.record.size, value: backup.kind === "restore" ? "-" : formatBytes(backup.size) },
          ...(backup.backupId ? [{ label: s.rd.record.set, value: <code>{backup.backupId}</code> }] : []),
          {
            label: s.backups.columns.sources,
            value:
              backup.sources.length === 0 ? (
                "-"
              ) : (
                <ul className="plain-list">
                  {backup.sources.map((src, i) => (
                    <li key={i}>
                      {describeSource(src)}
                      {!restorable(src) && <span className="muted"> ({s.backups.notRestored})</span>}
                    </li>
                  ))}
                </ul>
              ),
          },
          ...(backup.skipped > 0 ? [{ label: s.rd.record.skipped, value: s.backups.skipped(backup.skipped) }] : []),
          ...(backup.error ? [{ label: s.rd.record.result, value: backup.error }] : []),
        ]}
      />
      {backup.manifestSha256 && (
        <Fold summary={s.backups.manifest}>
          <code>{backup.manifestSha256}</code>
        </Fold>
      )}
      {offered && (
        <div className="stack">
          <div>
            <button type="button" className="btn" disabled={!!why} title={why || s.backups.restoreOf(backup.backupId)} onClick={() => onRestore(backup.backupId)}>
              {s.rd.record.restoreFrom}
            </button>
          </div>
          {why && <p className="muted small">{why}</p>}
        </div>
      )}
    </div>
  );
}

/** Facts of a record that has no record of its own: what the timeline entry carries. */
function GenericFacts({ entry }: { entry: TimelineEntry }) {
  const d = entry.data ?? {};
  const rows = Object.entries(d).filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean");
  return (
    <div className="stack">
      <Facts rows={[{ label: s.rd.record.what, value: translate(entry.summaryMessage) }, { label: s.rd.record.when, value: formatDateTime(entry.time) }]} />
      {rows.length > 0 && (
        <Fold summary={s.common.technicalDetails}>
          <Facts rows={rows.map(([k, v]) => ({ label: k, value: String(v) }))} />
        </Fold>
      )}
    </div>
  );
}
