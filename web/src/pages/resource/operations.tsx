import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { client, isApiError, unwrap } from "../../api/client";
import { operationQuery, operationsQuery } from "../../api/observations";
import { qk } from "../../api/queries";
import type { ResourceOperation } from "../../api/types";
import { Dialog } from "../../components/dialog";
import { Disclosure } from "../../components/disclosure";
import { Facts } from "../../components/layout-blocks";
import { ErrorBox, Pill, Spinner } from "../../components/ui";
import { actionLabel } from "../../lib/actions";
import { formatDateTime, formatTime } from "../../lib/format";
import { translate } from "../../lib/messages";
import { clearAttempt, newAttempt, operationView, readAttempt, submitAttempt, writeAttempt } from "../../lib/operation";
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

export function ResolveDialog({ resource, id, version, onClose }: { resource: string; id: string; version: number; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [ack, setAck] = useState(false);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: () =>
      unwrap(
        client.POST("/resources/{resource}/operations/{id}/resolve", {
          params: { path: { resource, id }, header: { "If-Match": String(version) } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.resourceAll(resource) });
      onClose();
    },
  });
  return (
    <Dialog
      title={s.operation.resolve}
      onClose={() => !mutation.isPending && onClose()}
      footer={
        <>
          <button type="button" className="btn" disabled={mutation.isPending} onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="button" className="btn danger" disabled={mutation.isPending || !reason.trim() || !ack} onClick={() => mutation.mutate()}>
            {s.operation.resolve}
          </button>
        </>
      }
    >
      <div className="stack">
        <p>
          {s.operation.target}: {resource} / <code>{id}</code>
        </p>
        <div className="banner warn">{s.operation.resolveNote}</div>
        <div className="field">
          <label htmlFor="resolve-reason">{s.operation.reason}</label>
          <textarea id="resolve-reason" maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <label className="check">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          {s.operation.resolveAck}
        </label>
        <ErrorBox error={mutation.error} />
      </div>
    </Dialog>
  );
}

/** What an operation says to a reader deciding what to do: who, when, why, how it ended; raw identifiers and payloads stay under technical details. */
function OperationBody({ resource, op }: { resource: string; op: ResourceOperation }) {
  const [resolve, setResolve] = useState(false);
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
      {(op.resolvedBy || op.resolution) && <div className="banner warn">{s.operation.resolveNote}</div>}
      {op.unresolved && op.state === "indeterminate" && (
        <div>
          <button type="button" className="btn danger" onClick={() => setResolve(true)}>
            {s.operation.resolve}
          </button>
        </div>
      )}
      <Disclosure summary={s.common.technicalDetails}>
        <Facts items={raw} />
      </Disclosure>
      {resolve && <ResolveDialog resource={resource} id={op.id} version={op.version} onClose={() => setResolve(false)} />}
    </div>
  );
}

export function OperationCard({ resource, op }: { resource: string; op: ResourceOperation }) {
  return (
    <article className="panel stack">
      <div className="row">
        <strong>{actionLabel(op.action)}</strong>
        <Pill view={operationView(op)} />
      </div>
      <OperationBody resource={resource} op={op} />
    </article>
  );
}

/** Operations as one compact row each; the open ones, which need a decision, start expanded. */
export function OperationsList({ resource }: { resource: string }) {
  const q = useInfiniteQuery(operationsQuery(resource));
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section className="stack">
      <h2>{s.operation.title}</h2>
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.isPending && <Spinner />}
      {items.length > 0 && (
        <div className="panel op-list">
          {items.map((op) => (
            <details key={op.id} className="op-row" open={op.unresolved}>
              <summary>
                <Pill view={operationView(op)} />
                <b>{actionLabel(op.action)}</b>
                <span className="meta">
                  {formatTime(op.createdAt)} · {op.actor.name}
                </span>
              </summary>
              <OperationBody resource={resource} op={op} />
            </details>
          ))}
        </div>
      )}
      {q.data && !items.length && <p className="meta">{s.common.empty}</p>}
      {q.hasNextPage && (
        <div>
          <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {s.common.more}
          </button>
        </div>
      )}
    </section>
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

  return { attempt, storageError: stored.error, operation, mutation, start, finish, safelyFinished };
}

export type DurableOperation = ReturnType<typeof useDurableOperation>;

/** The kept attempt: its exact request, what is known of its outcome, and the safe next steps. */
export function AttemptPanel({ resource, op }: { resource: string; op: DurableOperation }) {
  const { attempt, operation, mutation, safelyFinished } = op;
  if (!attempt) return null;
  return (
    <div className="panel stack">
      <h3>{s.operation.retained}</h3>
      <code>{attempt.key}</code>
      <div>
        {actionLabel(attempt.action)} / {s.config.version(attempt.version)}
      </div>
      <div className="banner warn">
        {attempt.phase === "rejected" ? s.operation.rejected : attempt.phase === "accepted" ? s.operation.accepted : s.operation.uncertain}
      </div>
      {attempt.operationId ? (
        <button type="button" className="btn" disabled={operation.isFetching} onClick={() => void operation.refetch()}>
          {s.operation.queryOperation}
        </button>
      ) : (
        attempt.phase !== "rejected" && (
          <button type="button" className="btn" disabled={mutation.isPending} onClick={() => mutation.mutate(attempt)}>
            {s.operation.retryAttempt}
          </button>
        )
      )}
      {operation.data && <OperationCard resource={resource} op={operation.data} />}
      <ErrorBox error={operation.error} />
      {safelyFinished && (
        <button type="button" className="btn" onClick={op.finish}>
          {s.operation.newAttempt}
        </button>
      )}
    </div>
  );
}
