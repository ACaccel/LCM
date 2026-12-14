import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { client, isApiError, unwrap } from "../../api/client";
import { operationQuery } from "../../api/observations";
import { qk } from "../../api/queries";
import type { ResourceOperation } from "../../api/types";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { Fold } from "../../components/fold";
import { Facts } from "../../components/layout-blocks";
import { formatDateTime } from "../../lib/format";
import { translate } from "../../lib/messages";
import { clearAttempt, newAttempt, readAttempt, submitAttempt, writeAttempt } from "../../lib/operation";
import type { AttemptConfirmation, OperationAttempt } from "../../lib/operation";
import { s } from "../../strings";

const TIME_KEY = /(At|deadline|validUntil)$/;

/** Scalar fields of a type-specific object (request, receipt, evidence); nested values are left out. */
function OpenFields({ value }: { value: Record<string, unknown> | null | undefined }) {
  const entries = Object.entries(value ?? {}).filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean");
  if (!entries.length) return <>{s.machine.unknown}</>;
  return (
    <>
      {entries.map(([k, v]) => (
        <div key={k}>
          <span className="meta">{k}</span>: {typeof v === "string" && TIME_KEY.test(k) ? formatDateTime(v) : String(v)}
        </div>
      ))}
    </>
  );
}

/**
 * Closing an operation whose outcome is unknown by hand. It only records
 * who did it and why: the operator also acknowledges that nothing was
 * verified.
 */
export function ResolveDialog({ resource, id, version, onClose }: { resource: string; id: string; version: number; onClose: () => void }) {
  const [ack, setAck] = useState(false);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (reason: string) =>
      unwrap(
        client.POST("/resources/{resource}/operations/{id}/resolve", {
          params: { path: { resource, id }, header: { "If-Match": String(version) } },
          body: { reason },
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.resourceAll(resource) });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={s.operation.resolve}
      tier="reason"
      confirmLabel={s.operation.resolve}
      danger
      busy={mutation.isPending}
      disabled={!ack}
      error={mutation.error}
      onConfirm={({ reason }) => mutation.mutate(reason)}
      onClose={() => !mutation.isPending && onClose()}
      body={
        <div className="stack">
          <p className="muted small">
            {s.operation.target}: {resource} / <code>{id}</code>
          </p>
          <div className="rd-notice warn">{s.operation.resolveNote}</div>
          <label className="check">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            {s.operation.resolveAck}
          </label>
        </div>
      }
    />
  );
}

/**
 * What an operation says to a reader deciding what to do: who, when, why, how
 * it ended; raw identifiers and payloads stay under technical details. The
 * resolve action is the caller's, because it needs the page's dialog.
 */
export function OperationFacts({ op }: { op: ResourceOperation }) {
  const facts = [
    { key: "actor", label: s.common.actor, value: op.actor.name },
    { key: "time", label: s.common.time, value: `${formatDateTime(op.createdAt)} / ${formatDateTime(op.updatedAt)}` },
    ...(op.reason ? [{ key: "state", label: s.operation.stateReason, value: translate(op.reasonMessage) }] : []),
    ...(op.requestReason ? [{ key: "request", label: s.operation.requestReason, value: op.requestReason }] : []),
    ...(op.resolvedBy
      ? [
          { key: "resolvedBy", label: s.operation.resolvedBy, value: `${op.resolvedBy.name} / ${formatDateTime(op.resolvedAt)}` },
          { key: "resolution", label: s.operation.resolution, value: op.resolution },
        ]
      : []),
  ];
  const raw = [
    { key: "id", label: s.operation.operation, value: <code>{op.id}</code> },
    { key: "version", label: s.common.version, value: op.version },
    { key: "req", label: s.operation.request, value: <OpenFields value={op.request} /> },
    { key: "receipt", label: s.operation.receipt, value: <OpenFields value={op.receipt} /> },
    ...(op.evidence && Object.keys(op.evidence).length > 0 ? [{ key: "evidence", label: s.operation.evidence, value: <OpenFields value={op.evidence} /> }] : []),
  ];
  return (
    <div className="stack">
      <Facts items={facts} />
      {(op.resolvedBy || op.resolution) && <div className="rd-notice warn">{s.operation.resolveNote}</div>}
      <Fold summary={s.common.technicalDetails}>
        <Facts items={raw} />
      </Fold>
    </div>
  );
}

function loadAttempt(id: string): { attempt: OperationAttempt | null; error?: unknown } {
  try {
    return { attempt: readAttempt(id) };
  } catch {
    return { attempt: null, error: new Error(s.operation.storageError) };
  }
}

/**
 * The browser side of a durable operation. The request is persisted before
 * it is sent; after an uncertain answer only the same request (same key and
 * version) may be retried, and a new attempt is possible only once the
 * server definitively rejected the first one or its outcome is settled.
 */
export function useDurableOperation(resource: { id: string; name: string }) {
  const [stored, setStored] = useState(() => loadAttempt(resource.id));
  const qc = useQueryClient();
  useEffect(() => {
    const sync = () => setStored(loadAttempt(resource.id));
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [resource.id]);
  const attempt = stored.attempt;
  const operation = useQuery(operationQuery(resource.name, attempt?.operationId ?? ""));
  const mutation = useMutation({
    mutationFn: async (a: OperationAttempt) => {
      // The durable browser record must exist before any request can leave.
      const uncertain: OperationAttempt = { ...a, phase: "uncertain" };
      writeAttempt(uncertain);
      setStored({ attempt: uncertain });
      try {
        const op = await submitAttempt(resource.name, a);
        const accepted: OperationAttempt = { ...a, phase: "accepted", operationId: op.id };
        writeAttempt(accepted);
        setStored({ attempt: accepted });
        qc.setQueryData(operationQuery(resource.name, op.id).queryKey, op);
        return op;
      } catch (error) {
        // Only a first, definitive client rejection permits a new attempt.
        // Once a response is uncertain, a later error cannot prove no handoff.
        if (a.phase === "prepared" && isApiError(error) && [400, 401, 403, 404, 409, 413, 422].includes(error.status)) {
          const rejected: OperationAttempt = { ...a, phase: "rejected" };
          writeAttempt(rejected);
          setStored({ attempt: rejected });
        }
        throw error;
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.resourceAll(resource.name) });
    },
  });

  /** Persists and sends a new request; returns false when an attempt is already kept. */
  function start(action: string, version: number, confirmation: AttemptConfirmation): boolean {
    if (attempt || stored.error) return false;
    try {
      const existing = readAttempt(resource.id);
      if (existing) {
        setStored({ attempt: existing });
        return false;
      }
      const a = newAttempt({ id: resource.id, version }, action, confirmation);
      writeAttempt(a);
      setStored({ attempt: a });
      mutation.mutate(a);
      return true;
    } catch {
      setStored({ attempt: null, error: new Error(s.operation.storageError) });
      return false;
    }
  }

  const safelyFinished = attempt?.phase === "rejected" || (!!operation.data && !operation.data.unresolved);
  function finish() {
    if (!safelyFinished) return;
    try {
      clearAttempt(resource.id);
      setStored({ attempt: null });
      mutation.reset();
    } catch {
      setStored({ attempt, error: new Error(s.operation.storageError) });
    }
  }

  /** Sends the kept request again with the same key and version; only a request whose answer was not seen can be sent again. */
  const canRetry = !!attempt && attempt.phase !== "rejected" && !attempt.operationId;
  function retry() {
    if (attempt && canRetry) mutation.mutate(attempt);
  }

  return { attempt, storageError: stored.error, operation, mutation, start, finish, safelyFinished, canRetry, retry };
}

export type DurableOperation = ReturnType<typeof useDurableOperation>;

/**
 * The kept attempt of a durable request: its key, what is known of its
 * outcome and the safe next steps. After an uncertain answer only the same
 * request may be sent again; a new one needs the first to be settled.
 */
export function AttemptNote({ op }: { op: DurableOperation }) {
  const { attempt, operation, mutation, safelyFinished } = op;
  if (!attempt) return null;
  return (
    <span className="stack tight">
      <span>{attempt.phase === "rejected" ? s.operation.rejected : attempt.phase === "accepted" ? s.operation.accepted : s.operation.uncertain}</span>
      <code>{attempt.key}</code>
      <span className="row tight">
        {op.canRetry && (
          <button type="button" className="btn small" disabled={mutation.isPending} onClick={op.retry}>
            {s.operation.retryAttempt}
          </button>
        )}
        {attempt.operationId && (
          <button type="button" className="btn small" disabled={operation.isFetching} onClick={() => void operation.refetch()}>
            {s.operation.queryOperation}
          </button>
        )}
        {safelyFinished && (
          <button type="button" className="btn small" onClick={op.finish}>
            {s.operation.newAttempt}
          </button>
        )}
      </span>
    </span>
  );
}
