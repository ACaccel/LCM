import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { isApiError } from "../../api/client";
import { applyHostAction, hostOperationQuery, hostOperationsQuery, previewHostAction, sk } from "../../api/security";
import type { HostAction, HostOperation, HostPreview, HostSettings, HostStatus } from "../../api/security";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { EmptyState } from "../../components/empty-state";
import { Fold } from "../../components/fold";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../components/status-badge";
import { Time } from "../../components/time";
import { ErrorBox, Spinner } from "../../components/ui";
import { useNow } from "../../hooks";
import { newRequestId } from "../../lib/request-id";
import { s, sec } from "../../strings";
import { clearAttempt, readAttempt, saveAttempt } from "./attempts";
import type { Attempt } from "./attempts";
import { MutationError, UnknownReport } from "./shared";

/** Starts a preview; resolves to the error that stopped it, or null once the preview dialog is open. */
export type BeginHostAction = (action: HostAction, settings: HostSettings, reason: string) => Promise<unknown>;

export interface HostControls {
  /** Preview with a written reason, then the review dialog. */
  begin: BeginHostAction;
  /** A harmless action with a fixed reason: preview and apply in one step, no dialog. */
  direct: (action: HostAction) => Promise<void>;
  busy: boolean;
}

interface Prepared {
  preview: HostPreview;
  reason: string;
  digest: string;
}

/** Operation states after which the browser record of an attempt can be dropped. */
const SETTLED_STATES = ["succeeded", "failed", "awaiting-local-approval"];

const OPERATION_TONE: Record<HostOperation["state"], StatusTone> = {
  prepared: "info",
  running: "info",
  succeeded: "ok",
  failed: "bad",
  indeterminate: "warn",
  "awaiting-local-approval": "warn",
};

/** The state of a host operation as a badge. */
export function OperationBadge({ state }: { state: HostOperation["state"] }) {
  return <StatusBadge tone={OPERATION_TONE[state]} label={sec.machine.editor.operationStates[state]} />;
}

/**
 * Runs host actions as preview, review and apply. The attempt is stored
 * before the apply request leaves, so a lost response can be queried after a
 * reload instead of being sent again.
 */
export function HostActions({ host, children }: { host: HostStatus; children: (controls: HostControls) => ReactNode }) {
  const key = `lcm:security:host-attempt:${host.machineId}`;
  const t = sec.machine;
  const [attempt, setAttempt] = useState<Attempt | null>(() => readAttempt(key));
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [storageError, setStorageError] = useState("");
  const operation = useQuery({ ...hostOperationQuery(attempt?.requestId ?? ""), enabled: Boolean(attempt), retry: false });
  const qc = useQueryClient();
  const preview = useMutation({
    mutationFn: (input: { action: HostAction; settings: HostSettings; reason: string; expectedDigest: string }) =>
      previewHostAction({ requestId: newRequestId(), ...input }),
  });
  const apply = useMutation({
    mutationFn: (value: Attempt) => applyHostAction({ requestId: value.requestId, previewHash: value.previewHash ?? "", reason: value.reason }),
    onSuccess: () => {
      setPrepared(null);
      void qc.invalidateQueries({ queryKey: sk.all });
    },
  });

  /** Stores the attempt before the request leaves; false when the browser refuses to keep it. */
  function start(value: Attempt): boolean {
    try {
      saveAttempt(key, value);
    } catch {
      setStorageError(sec.storageError);
      return false;
    }
    setAttempt(value);
    apply.mutate(value);
    return true;
  }

  async function begin(action: HostAction, settings: HostSettings, reason: string): Promise<unknown> {
    if (reason.trim() === "" || attempt) return null;
    try {
      const value = await preview.mutateAsync({ action, settings, reason: reason.trim(), expectedDigest: host.effectiveDigest });
      setPrepared({ preview: value, reason: reason.trim(), digest: host.effectiveDigest });
      return null;
    } catch (error) {
      return error;
    }
  }
  async function direct(action: HostAction) {
    if (attempt) return;
    setStorageError("");
    try {
      const value = await preview.mutateAsync({ action, settings: {}, reason: t.editor.checkReason, expectedDigest: host.effectiveDigest });
      start({ requestId: value.requestId, previewHash: value.previewHash, reason: t.editor.checkReason });
    } catch {
      // The failed preview shows below.
    }
  }
  function confirm() {
    if (!prepared || Date.parse(prepared.preview.expiresAt) <= Date.now() || prepared.digest !== host.effectiveDigest) return;
    start({ requestId: prepared.preview.requestId, previewHash: prepared.preview.previewHash, reason: prepared.reason });
  }
  function closeAttempt() {
    try {
      clearAttempt(key);
      setAttempt(null);
      apply.reset();
      preview.reset();
    } catch {
      setStorageError(sec.storageError);
    }
  }

  const settled = operation.data !== undefined && SETTLED_STATES.includes(operation.data.state);
  const missing = isApiError(operation.error) && operation.error.status === 404;
  const op = operation.data;
  return (
    <div className="stack">
      {storageError && <Banner tone="bad">{storageError}</Banner>}
      {!attempt && preview.error && !prepared && <MutationError error={preview.error} />}
      {attempt && (
        <Banner
          tone={op ? (op.state === "failed" ? "bad" : op.state === "succeeded" ? "info" : "warn") : "warn"}
          status={op ? t.editor.operationStates[op.state] : sec.notReported}
          actions={
            <>
              <button type="button" className="btn small" disabled={operation.isFetching} onClick={() => void operation.refetch()}>
                {t.operation.query}
              </button>
              {missing && (
                <button type="button" className="btn small" disabled={apply.isPending || !host.available} onClick={() => apply.mutate(attempt)}>
                  {t.operation.apply}
                </button>
              )}
              {settled && (
                <button type="button" className="btn small" onClick={closeAttempt}>
                  {t.operation.close}
                </button>
              )}
            </>
          }
        >
          <b>{t.operation.title}</b>
          {op ? (
            <>
              <span className="muted">{sec.area.sep}{op.actorName ?? op.actor}</span>
              {op.error && <div className="muted small">{op.error}</div>}
            </>
          ) : (
            <div className="muted small">{sec.uncertain}</div>
          )}
          <div className="muted small">{t.operation.keep}</div>
          <ErrorBox error={operation.error} />
          <MutationError error={apply.error} />
          <Fold summary={t.operation.details}>
            <p className="small">
              {t.operation.id}{s.punct.colon}<code>{attempt.requestId}</code>
            </p>
            {op && <UnknownReport value={op.result} />}
          </Fold>
        </Banner>
      )}
      {children({ begin, direct, busy: Boolean(attempt) || preview.isPending || apply.isPending })}
      {prepared && (
        <PreviewDialog
          prepared={prepared}
          host={host}
          busy={apply.isPending}
          error={apply.error}
          onConfirm={confirm}
          onClose={() => {
            if (!apply.isPending) {
              setPrepared(null);
              apply.reset();
            }
          }}
        />
      )}
    </div>
  );
}

function PreviewDialog({
  prepared,
  host,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  prepared: Prepared;
  host: HostStatus;
  busy: boolean;
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = sec.machine;
  const now = useNow(true);
  const expired = Date.parse(prepared.preview.expiresAt) <= now || prepared.digest !== host.effectiveDigest;
  const capable = host.available && host.capabilities.some((item) => item.action === prepared.preview.action && item.enabled);
  return (
    <ConfirmDialog
      title={t.editor.applyTitle}
      tier="preview"
      confirmLabel={t.editor.apply}
      busy={busy}
      disabled={expired || !capable}
      onConfirm={onConfirm}
      onClose={onClose}
      body={
        <div className="stack">
          <p>
            <b>{t.editor.titles[prepared.preview.action]}</b>
          </p>
          <p className="muted small">
            {sec.drawer.reason}{s.punct.colon}{prepared.reason}
          </p>
          <UnknownReport value={prepared.preview.changes} />
          <p className="muted small">
            {t.editor.expires("")}
            <Time at={prepared.preview.expiresAt} />
          </p>
          {prepared.preview.requiresLocalApproval && <Banner tone="warn">{t.editor.localApproval}</Banner>}
          {expired && <Banner tone="warn">{t.editor.stale}</Banner>}
          <MutationError error={error} />
        </div>
      }
    />
  );
}

const action = (value: HostAction) => sec.machine.editor.actions[value] ?? value;
const AUDIT_ACTION = "/history/audit?action=security.host.apply";

/**
 * The host changes made through the console, newest first, as one card. The
 * helper manages one host, so the list is that host's.
 */
export function HostChanges({ machineName, limit }: { machineName?: string; limit?: number }) {
  const q = useInfiniteQuery(hostOperationsQuery());
  const t = sec.hosts;
  const rows = (q.data?.pages.flatMap((page) => page.items) ?? []).slice(0, limit);
  return (
    <Card title={t.changeLog} note={machineName ? t.changeLogNote : undefined} right={<Link to={AUDIT_ACTION}>{t.auditAll}</Link>} flush>
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && rows.length === 0 && <EmptyState title={t.changeLogEmpty} />}
      {rows.length > 0 && (
        <ul className="sec-list">
          {rows.map((item) => (
            <li key={item.id}>
              <OperationBadge state={item.state} />
              <div className="grow">
                <div className="name">{machineName ? t.changeLine(machineName, action(item.action)) : action(item.action)}</div>
                <div className="muted small">{t.changeBy(item.actorName ?? item.actor, item.reason)}</div>
                {item.error && <div className="muted small">{item.error}</div>}
              </div>
              <Time at={item.updatedAt} />
            </li>
          ))}
        </ul>
      )}
      {q.hasNextPage && limit === undefined && (
        <div className="sec-more">
          <button type="button" className="btn small" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {sec.more}
          </button>
        </div>
      )}
    </Card>
  );
}
