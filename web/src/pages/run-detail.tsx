import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { client, isApiError, unwrap } from "../api/client";
import { nodeTypesQuery, policyVersionQuery, qk, runQuery } from "../api/queries";
import type { Run, RunNode } from "../api/types";
import { ConfirmDialog, Dialog } from "../components/dialog";
import { Disclosure } from "../components/disclosure";
import { PolicyGraph } from "../components/graph";
import { StatusLine } from "../components/status-line";
import { useToast } from "../components/toast";
import { ErrorBox, PageHead, Pill, Spinner } from "../components/ui";
import { splitSteps, triggeredBy, whenLabel } from "../lib/automation";
import { formatDateTime, formatDuration, spanMs } from "../lib/format";
import { useNow } from "../hooks";
import { firstFailedNode } from "../lib/gantt";
import { nodeStatusView, RUN_ACTIVE, runStatusView } from "../lib/status";
import { autoLayout } from "../policy/issues";
import { buildModel } from "../policy/model";
import { statusByTopLevelNode, takenEdgeIds } from "../policy/runview";
import { s } from "../strings";
import { RunGantt } from "./run-gantt";

/** The run graph is shown whole even when it is wide; text may get small, the user zooms in. */
const RUN_FIT_MIN_ZOOM = 0.3;

function Json({ value }: { value: unknown }) {
  return <pre className="block">{JSON.stringify(value, null, 2)}</pre>;
}

function ResumeDialog({ run, node, onClose }: { run: Run; node: RunNode; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [payload, setPayload] = useState("");
  const [bad, setBad] = useState(false);
  const m = useMutation({
    mutationFn: () => {
      let parsed: unknown;
      if (payload.trim()) {
        try {
          parsed = JSON.parse(payload);
        } catch {
          setBad(true);
          throw new Error(s.common.invalidJson);
        }
      }
      setBad(false);
      // The scoped node id contains slashes; the client percent-encodes it.
      return unwrap(
        client.POST("/runs/{id}/nodes/{node}/resume", {
          params: { path: { id: run.id, node: node.id } },
          body: { key: node.suspendKey ?? "", ...(parsed === undefined ? {} : { payload: parsed }) },
        }),
      );
    },
    onSuccess: () => {
      toast.success(s.run.resumed);
      void qc.invalidateQueries({ queryKey: qk.run(run.id) });
      onClose();
    },
  });
  return (
    <Dialog
      title={s.run.resumeTitle}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="button" className="btn primary" disabled={m.isPending} onClick={() => m.mutate()}>
            {s.run.resume}
          </button>
        </>
      }
    >
      <div className="stack">
        <p>
          <code>{node.id}</code>
        </p>
        <div className="field">
          <label htmlFor="resume-payload">{s.run.resumePayload}</label>
          <textarea id="resume-payload" rows={4} value={payload} aria-invalid={bad || undefined} onChange={(e) => setPayload(e.target.value)} spellCheck={false} />
        </div>
        <ErrorBox error={m.error} />
      </div>
    </Dialog>
  );
}

/** What a node did: its timing, error, resolved props and output. */
function NodeBody({ run, node, onResume }: { run: Run; node: RunNode; onResume: () => void }) {
  return (
    <div className="stack">
      <dl className="kv">
        <dt>{s.editor.nodeType}</dt>
        <dd>
          <code>{node.type}</code>
        </dd>
        {node.attempts !== undefined && (
          <>
            <dt>{s.run.attempts}</dt>
            <dd>{node.attempts}</dd>
          </>
        )}
        {node.port && (
          <>
            <dt>{s.run.port}</dt>
            <dd>
              <code>{node.port}</code>
            </dd>
          </>
        )}
        {node.startedAt && (
          <>
            <dt>{s.run.started}</dt>
            <dd>{formatDateTime(node.startedAt)}</dd>
          </>
        )}
        {node.finishedAt && (
          <>
            <dt>{s.run.finished}</dt>
            <dd>
              {formatDateTime(node.finishedAt)} ({formatDuration(spanMs(node.startedAt, node.finishedAt))})
            </dd>
          </>
        )}
        {node.suspendKey && (
          <>
            <dt>{s.run.suspendKey}</dt>
            <dd>
              <code>{node.suspendKey}</code>
            </dd>
          </>
        )}
        {node.resumeAt && (
          <>
            <dt>{s.run.resumeAt}</dt>
            <dd>{formatDateTime(node.resumeAt)}</dd>
          </>
        )}
      </dl>
      {node.error && <ErrorBox error={new Error(node.error)} />}
      {node.status === "suspended" && node.suspendKey && RUN_ACTIVE.has(run.status) && (
        <div>
          <button type="button" className="btn primary" onClick={onResume}>
            {s.run.resume}
          </button>
        </div>
      )}
      {node.props !== undefined && (
        <div>
          <h3 className="flat-top">{s.run.props}</h3>
          <Json value={node.props} />
        </div>
      )}
      {node.output !== undefined && (
        <div>
          <h3 className="flat-top">{s.run.output}</h3>
          <Json value={node.output} />
        </div>
      )}
    </div>
  );
}

/** The side pane of the graph view: one selected node. */
function NodeDetail({ run, node, onResume }: { run: Run; node: RunNode; onResume: () => void }) {
  return (
    <div className="stack">
      <div className="row between">
        <h2 className="break-anywhere">{node.id}</h2>
        <Pill view={nodeStatusView(node.status)} />
      </div>
      <NodeBody run={run} node={node} onResume={onResume} />
    </div>
  );
}

/** One step: icon, name, duration; opens to what it did. A failed or waiting step starts open. */
function StepRow({ run, node, now, onResume }: { run: Run; node: RunNode; now: number; onResume: () => void }) {
  const view = nodeStatusView(node.status);
  const duration = node.startedAt ? formatDuration(spanMs(node.startedAt, node.finishedAt, now)) : "";
  return (
    <li className={`step-row ${view.tone}`}>
      <details open={node.status === "failed" || node.status === "suspended"}>
        <summary aria-label={[node.id, view.label, duration].filter(Boolean).join(s.punct.comma)}>
          <span className={`step-ic ${view.tone}`} aria-hidden="true">
            {view.icon}
          </span>
          <span className="step-name">
            <b>{node.id}</b> <span className="meta">{node.type}</span>
          </span>
          <span className="meta mono">{duration}</span>
        </summary>
        <div className="step-body">
          <NodeBody run={run} node={node} onResume={onResume} />
        </div>
      </details>
    </li>
  );
}

/** The run as a list of steps; nodes on branches the run did not take collapse into one line. */
function StepList({ run, now, onResume }: { run: Run; now: number; onResume: (node: RunNode) => void }) {
  const { steps, skipped } = splitSteps(run.nodes);
  if (steps.length === 0 && skipped.length === 0) return <p className="meta">{s.run.noSteps}</p>;
  return (
    <div className="card-list" aria-label={s.run.stepsLabel}>
      <ol className="step-list">
        {steps.map((n) => (
          <StepRow key={n.id} run={run} node={n} now={now} onResume={() => onResume(n)} />
        ))}
      </ol>
      {skipped.length > 0 && (
        <details className="step-skipped">
          <summary>{s.run.skipped(skipped.length, skipped.map((n) => n.id).join(s.punct.list), run.status === "succeeded")}</summary>
          <ul>
            {skipped.map((n) => (
              <li key={n.id}>
                <span className="step-ic neutral" aria-hidden="true">
                  {nodeStatusView(n.status).icon}
                </span>{" "}
                {n.id} <span className="meta">{n.type}</span> <Pill view={nodeStatusView(n.status)} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function RunDetailPage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "graph" ? "graph" : "steps";
  const runQ = useQuery(runQuery(id));
  const run = runQ.data;
  const now = useNow(!!run && RUN_ACTIVE.has(run.status));
  // The graph needs the policy version and node schemas; the step list does not.
  const version = useQuery({ ...policyVersionQuery(run?.policy ?? "", run?.version ?? 1), enabled: !!run && view === "graph" });
  const types = useQuery({ ...nodeTypesQuery(), enabled: view === "graph" });
  // undefined until the user picks: the first failed node is then shown, so a failure is visible without searching.
  const [picked, setSelected] = useState<string | null | undefined>(undefined);
  const selected = picked !== undefined ? picked : run ? firstFailedNode(run.nodes) : null;
  const [cancelling, setCancelling] = useState(false);
  const [resuming, setResuming] = useState<RunNode | null>(null);
  const qc = useQueryClient();
  const toast = useToast();

  const cancel = useMutation({
    mutationFn: () => unwrap(client.POST("/runs/{id}/cancel", { params: { path: { id } } })),
    onSuccess: () => {
      toast.success(s.run.cancelRequested);
      setCancelling(false);
      void qc.invalidateQueries({ queryKey: qk.run(id) });
    },
  });

  const model = useMemo(() => {
    const m = version.data ? buildModel(version.data.document) : undefined;
    return typeof m === "string" ? undefined : m;
  }, [version.data]);
  const positions = useMemo(() => (model ? { ...autoLayout(model), ...model.layout } : {}), [model]);
  const schemas = useMemo(() => new Map((types.data ?? []).map((t) => [t.type, t])), [types.data]);
  const statusById = useMemo(() => (model && run ? statusByTopLevelNode(model, run.nodes) : undefined), [model, run]);
  const taken = useMemo(() => (model && run ? takenEdgeIds(model, run.nodes) : undefined), [model, run]);

  function setView(next: "steps" | "graph") {
    const p = new URLSearchParams(params);
    if (next === "graph") p.set("view", "graph");
    else p.delete("view");
    setParams(p, { replace: true });
  }

  if (runQ.isPending) {
    return (
      <div className="page">
        <Spinner />
      </div>
    );
  }
  if (runQ.isError || !run) {
    const nf = isApiError(runQ.error) && runQ.error.status === 404;
    return (
      <div className="page">
        <ErrorBox error={nf ? new Error(s.run.notFound) : runQ.error} onRetry={() => void runQ.refetch()} />
      </div>
    );
  }

  const active = RUN_ACTIVE.has(run.status);
  const scoped = run.nodes.filter((n) => n.id.includes("/"));
  const node = run.nodes.find((n) => n.id === selected);
  // A module node has no entry of its own; show its parts instead.
  const parts = selected ? run.nodes.filter((n) => n.id.startsWith(`${selected}/`)) : [];
  const source = triggeredBy(run.nodes.find((n) => n.id === run.triggerNode)?.type, run.event);
  const facts = [
    whenLabel(run.createdAt),
    ...(run.startedAt ? [s.run.took(formatDuration(spanMs(run.startedAt, run.finishedAt, now)))] : []),
    ...(source ? [s.run.triggeredBy(source)] : []),
    ...(run.mode === "dry" ? [s.runMode["dry"]!] : []),
  ];

  return (
    <div className="page">
      <PageHead title={<Link to={`/automation/policies/${encodeURIComponent(run.policy)}`}>{run.policy}</Link>} meta={<StatusLine tone={runStatusView(run.status).tone} headline={s.run.headline[run.status]} facts={facts} />}>
        <div className="chip-row" role="group" aria-label={s.run.views.label}>
          {(["steps", "graph"] as const).map((v) => (
            <button key={v} type="button" className="chip" aria-pressed={view === v} onClick={() => setView(v)}>
              {s.run.views[v]}
            </button>
          ))}
        </div>
        {active && (
          <button type="button" className="btn danger" onClick={() => setCancelling(true)}>
            {s.run.cancel}
          </button>
        )}
      </PageHead>
      {run.error && <ErrorBox error={new Error(run.error)} />}

      {view === "steps" ? (
        <StepList run={run} now={now} onResume={setResuming} />
      ) : (
        <>
          <div className="run-grid">
            <div className="min-w-0">
              {version.isError ? (
                <ErrorBox error={version.error} onRetry={() => void version.refetch()} />
              ) : model ? (
                <PolicyGraph
                  model={model}
                  schemas={schemas}
                  positions={positions}
                  selected={selected}
                  onSelect={setSelected}
                  statusById={statusById}
                  takenEdges={taken}
                  fitMinZoom={RUN_FIT_MIN_ZOOM}
                />
              ) : (
                <Spinner />
              )}
            </div>
            <div className="panel side-pane">
              <div className="body">
                {node ? (
                  <NodeDetail run={run} node={node} onResume={() => setResuming(node)} />
                ) : parts.length > 0 ? (
                  <div className="stack">
                    <h2>{selected}</h2>
                    <p className="meta">{s.editor.moduleNote}</p>
                    <ul>
                      {parts.map((p) => (
                        <li key={p.id}>
                          <button type="button" className="btn link" onClick={() => setSelected(p.id)}>
                            {p.id}
                          </button>{" "}
                          <Pill view={nodeStatusView(p.status)} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="meta">{s.run.selectNode}</p>
                )}
                {scoped.length > 0 && !selected && (
                  <>
                    <h3>{s.editor.moduleNote}</h3>
                    <ul>
                      {scoped.map((p) => (
                        <li key={p.id}>
                          <button type="button" className="btn link" onClick={() => setSelected(p.id)}>
                            {p.id}
                          </button>{" "}
                          <Pill view={nodeStatusView(p.status)} />
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </div>
          </div>

          <section className="panel stack">
            <h2>{s.chart.gantt.title}</h2>
            <p className="meta">{s.chart.gantt.help}</p>
            <RunGantt nodes={run.nodes} selected={selected} onSelect={setSelected} now={now} />
          </section>
        </>
      )}

      <Disclosure>
        <dl className="kv">
          <dt>{s.run.runId}</dt>
          <dd>
            <code>{run.id}</code>
          </dd>
          <dt>{s.run.policyVersion}</dt>
          <dd>{run.version}</dd>
          <dt>{s.run.triggerNode}</dt>
          <dd>
            <code>{run.triggerNode}</code>
          </dd>
        </dl>
        <h3 className="flat-top">{s.run.event}</h3>
        <Json value={run.event} />
      </Disclosure>

      {cancelling && (
        <ConfirmDialog
          title={s.run.cancel}
          confirmLabel={s.run.cancel}
          body={s.run.confirmCancel}
          danger
          busy={cancel.isPending}
          error={cancel.error}
          onClose={() => setCancelling(false)}
          onConfirm={() => cancel.mutate()}
        />
      )}
      {resuming && <ResumeDialog run={run} node={resuming} onClose={() => setResuming(null)} />}
    </div>
  );
}
