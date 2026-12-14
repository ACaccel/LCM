import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { client, isApiError, unwrap } from "../api/client";
import { nodeTypesQuery, policyQuery, policyVersionQuery, qk, runQuery } from "../api/queries";
import type { Run, RunNode } from "../api/types";
import { Banner } from "../components/banner";
import { ConfirmDialog } from "../components/confirm-dialog";
import { Drawer } from "../components/drawer";
import { Segmented } from "../components/filter-chips";
import { Fold } from "../components/fold";
import { PolicyGraph } from "../components/graph";
import { StatusBadge } from "../components/status-badge";
import { Duration, Time } from "../components/time";
import { useToast } from "../components/toast";
import { ErrorBox, Spinner, Tag } from "../components/ui";
import { useNow } from "../hooks";
import { firstWaitingNode, runOutcome, splitSteps, stepState, triggeredBy } from "../lib/automation";
import { formatDateTime } from "../lib/format";
import { firstFailedNode } from "../lib/gantt";
import { formatSpan } from "../lib/time";
import { RUN_ACTIVE } from "../lib/status";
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

function nodeSpan(node: RunNode, now: number): number | null {
  if (!node.startedAt) return null;
  const end = node.finishedAt ? Date.parse(node.finishedAt) : now;
  return Math.max(0, end - Date.parse(node.startedAt));
}

function StepRows({
  run,
  steps,
  selected,
  now,
  onSelect,
}: {
  run: Run;
  steps: readonly RunNode[];
  selected: string | null;
  now: number;
  onSelect: (id: string) => void;
}) {
  const { skipped } = splitSteps(run.nodes);
  return (
    <>
      <ol className="ui-steps au-steps" aria-label={s.run.steps}>
        {steps.map((n) => {
          const state = stepState(n.status);
          const span = nodeSpan(n, now);
          const ended = n.status === "completed" || n.status === "failed";
          return (
            <li key={n.id} className={`${state}${selected === n.id ? " sel" : ""}`}>
              <span className="ic" role="img" aria-label={s.run.stepResult[n.status] ?? n.status}>
                {{ done: "✓", running: "●", pending: "○", failed: "✕", skipped: "–" }[state]}
              </span>
              <button type="button" className="au-step-pick grow" aria-pressed={selected === n.id} onClick={() => onSelect(n.id)}>
                <b>{n.id}</b>
                <span className="sub">
                  {n.type}
                  {s.punct.comma}
                  {s.run.stepResult[n.status] ?? n.status}
                </span>
              </button>
              {span !== null && <span className="detail">{ended ? formatSpan(span) : <Duration ms={span} ongoing />}</span>}
            </li>
          );
        })}
      </ol>
      {skipped.length > 0 && (
        <Fold summary={s.run.skipped(skipped.length, skipped.map((n) => n.id).join(s.punct.list), run.status === "succeeded")}>
          <ul className="plain-list">
            {skipped.map((n) => (
              <li key={n.id}>
                <button type="button" className="au-link" onClick={() => onSelect(n.id)}>
                  {n.id}
                </button>{" "}
                <span className="muted">{n.type}</span>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </>
  );
}

/** What the selected step did: its facts in words, the original error folded away. */
function StepFacts({ run, node, number, now }: { run: Run; node: RunNode; number: number | null; now: number }) {
  const f = s.run.facts;
  const span = nodeSpan(node, now);
  const rows: [string, React.ReactNode][] = [
    [f.type, <code key="t">{node.type}</code>],
    [f.result, [s.run.stepResult[node.status] ?? node.status, node.port ? `${s.punct.comma}${f.port} ${node.port}` : ""].join("")],
    ...(node.startedAt ? ([[f.started, formatDateTime(node.startedAt)]] as [string, React.ReactNode][]) : []),
    ...(span !== null ? ([[f.took, node.finishedAt ? <Duration key="d" ms={span} /> : <Duration key="d" ms={span} ongoing />]] as [string, React.ReactNode][]) : []),
    ...(node.attempts !== undefined && node.attempts > 1 ? ([[f.attempts, node.attempts]] as [string, React.ReactNode][]) : []),
    ...(node.suspendKey ? ([[f.suspendKey, <code key="k">{node.suspendKey}</code>]] as [string, React.ReactNode][]) : []),
    ...(node.resumeAt ? ([[f.resumeAt, formatDateTime(node.resumeAt)]] as [string, React.ReactNode][]) : []),
  ];
  return (
    <section className="au-facts" aria-label={s.run.stepHead(number ?? 0)}>
      <h3>{number !== null ? s.run.stepHead(number) : s.run.nodeHead(node.id)}</h3>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {node.error && (
        <Fold summary={s.run.conclusion.original}>
          <pre className="block">{node.error}</pre>
        </Fold>
      )}
      {run.status === "failed" && !node.error && node.status === "failed" && run.error && (
        <Fold summary={s.run.conclusion.original}>
          <pre className="block">{run.error}</pre>
        </Fold>
      )}
    </section>
  );
}

/** Where the run failed or waits and why, in one banner; nothing for a run that is going well. */
function Conclusion({ run, steps }: { run: Run; steps: readonly RunNode[] }) {
  const c = s.run.conclusion;
  const original = (text: string | undefined) =>
    text ? (
      <Fold summary={c.original}>
        <pre className="block">{text}</pre>
      </Fold>
    ) : null;
  const numberOf = (n: RunNode) => steps.findIndex((x) => x.id === n.id) + 1;
  switch (run.status) {
    case "failed": {
      const failed = run.nodes.find((n) => n.status === "failed");
      return (
        <Banner tone="bad" status={s.ui.status.failed}>
          {failed ? c.failedAt(numberOf(failed), failed.id) : c.failedPlain}
          {original(failed?.error || run.error)}
        </Banner>
      );
    }
    case "interrupted":
      return (
        <Banner tone="bad" status={s.ui.status.failed}>
          {c.interrupted}
          {original(run.error)}
        </Banner>
      );
    case "suspended": {
      const waiting = run.nodes.find((n) => n.status === "suspended");
      return (
        <Banner tone="warn" status={s.ui.status.waiting}>
          {waiting ? c.waitingAt(numberOf(waiting), waiting.id) : c.waitingHint}
          {waiting && <div className="muted small">{c.waitingHint}</div>}
        </Banner>
      );
    }
    case "cancelled":
      return (
        <Banner tone="off" status={s.ui.status.cancelled}>
          {c.cancelled}
        </Banner>
      );
    case "dropped":
      return (
        <Banner tone="off" status={s.ui.status.ended}>
          {c.dropped}
        </Banner>
      );
    case "queued":
      return (
        <Banner tone="info" status={s.ui.status.waiting}>
          {c.queued}
        </Banner>
      );
    default:
      return null;
  }
}

function RerunDialog({ run, deployedVersion, onClose, onStarted }: { run: Run; deployedVersion: number | null; onClose: () => void; onStarted: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () =>
      unwrap(client.POST("/policies/{p}/runs", { params: { path: { p: run.policy } }, body: { mode: run.mode, trigger: run.triggerNode, event: run.event } })),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: qk.runsAll() });
      void qc.invalidateQueries({ queryKey: qk.policies() });
      toast.success(s.run.rerunStarted);
      onClose();
      onStarted(res.runId);
    },
  });
  const r = s.run;
  return (
    <ConfirmDialog
      title={r.rerunTitle(run.policy)}
      tier="preview"
      confirmLabel={r.rerunConfirm}
      body={
        <div className="stack">
          {deployedVersion === null ? (
            <p>{r.rerunNotDeployed}</p>
          ) : (
            <p>{deployedVersion === run.version ? r.rerunSame(deployedVersion) : r.rerunBody(deployedVersion, run.version)}</p>
          )}
          <p className="muted">{run.mode === "live" ? r.rerunLive : r.rerunDry}</p>
        </div>
      }
      disabled={deployedVersion === null}
      busy={m.isPending}
      error={m.error}
      onClose={onClose}
      onConfirm={() => m.mutate()}
    />
  );
}

function CancelDialog({ run, onClose }: { run: Run; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => unwrap(client.POST("/runs/{id}/cancel", { params: { path: { id: run.id } } })),
    onSuccess: () => {
      toast.success(s.run.cancelRequested);
      void qc.invalidateQueries({ queryKey: qk.run(run.id) });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={s.run.cancelTitle(run.policy)}
      tier="preview"
      confirmLabel={s.run.cancelConfirm}
      body={s.run.cancelBody}
      danger
      busy={m.isPending}
      error={m.error}
      onClose={onClose}
      onConfirm={() => m.mutate()}
    />
  );
}

function ResumeDialog({ run, node, onClose }: { run: Run; node: RunNode; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [payload, setPayload] = useState("");
  let parsed: unknown;
  let bad = false;
  if (payload.trim()) {
    try {
      parsed = JSON.parse(payload);
    } catch {
      bad = true;
    }
  }
  const m = useMutation({
    mutationFn: () =>
      // The scoped node id contains slashes; the client percent-encodes it.
      unwrap(
        client.POST("/runs/{id}/nodes/{node}/resume", {
          params: { path: { id: run.id, node: node.id } },
          body: { key: node.suspendKey ?? "", ...(parsed === undefined ? {} : { payload: parsed }) },
        }),
      ),
    onSuccess: () => {
      toast.success(s.run.resumed);
      void qc.invalidateQueries({ queryKey: qk.run(run.id) });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={s.run.resumeTitle(node.id)}
      tier="preview"
      confirmLabel={s.run.resumeConfirm}
      body={
        <div className="stack">
          <p>{s.run.resumeBody}</p>
          <div className="field">
            <label htmlFor="resume-payload">{s.run.resumePayload}</label>
            <textarea id="resume-payload" rows={4} value={payload} aria-invalid={bad || undefined} spellCheck={false} onChange={(e) => setPayload(e.target.value)} />
            {bad && <span className="hint error-text">{s.run.invalidJson}</span>}
          </div>
        </div>
      }
      disabled={bad}
      busy={m.isPending}
      error={m.error}
      onClose={onClose}
      onConfirm={() => m.mutate()}
    />
  );
}

function RunDrawerBody({
  run,
  onClose,
  onPrevious,
  onNext,
  onOpenRun,
}: {
  run: Run;
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onOpenRun: (id: string) => void;
}) {
  const active = RUN_ACTIVE.has(run.status);
  const now = useNow(active);
  const [view, setView] = useState<"list" | "graph">("list");
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [dialog, setDialog] = useState<"rerun" | "cancel" | "resume" | null>(null);
  const policy = useQuery({ ...policyQuery(run.policy), retry: false });
  const version = useQuery({ ...policyVersionQuery(run.policy, run.version), enabled: view === "graph" });
  const types = useQuery({ ...nodeTypesQuery(), enabled: view === "graph" });

  const { steps } = splitSteps(run.nodes);
  const waiting = firstWaitingNode(run.nodes);
  // Until the reader picks, the step that matters is shown: the failed one, or the one that waits.
  const selected = picked !== undefined ? picked : (firstFailedNode(run.nodes) ?? run.nodes.find((n) => n.status === "suspended" || n.status === "running")?.id ?? null);
  const node = run.nodes.find((n) => n.id === selected);
  const parts = selected ? run.nodes.filter((n) => n.id.startsWith(`${selected}/`)) : [];
  const number = node ? (steps.findIndex((x) => x.id === node.id) >= 0 ? steps.findIndex((x) => x.id === node.id) + 1 : null) : null;

  const model = useMemo(() => {
    const m = version.data ? buildModel(version.data.document) : undefined;
    return typeof m === "string" ? undefined : m;
  }, [version.data]);
  const positions = useMemo(() => (model ? { ...autoLayout(model), ...model.layout } : {}), [model]);
  const schemas = useMemo(() => new Map((types.data ?? []).map((t) => [t.type, t])), [types.data]);
  const statusById = useMemo(() => (model ? statusByTopLevelNode(model, run.nodes) : undefined), [model, run.nodes]);
  const taken = useMemo(() => (model ? takenEdgeIds(model, run.nodes) : undefined), [model, run.nodes]);

  const source = triggeredBy(run.nodes.find((n) => n.id === run.triggerNode)?.type, run.event);
  const took = run.startedAt ? Math.max(0, (run.finishedAt ? Date.parse(run.finishedAt) : now) - Date.parse(run.startedAt)) : null;
  const subtitle = [
    <Time key="t" at={run.createdAt} now={now} />,
    ...(source ? [<span key="s">{s.run.subtitle.triggeredBy(source)}</span>] : []),
    ...(took !== null ? [<span key="d">{run.finishedAt ? s.run.subtitle.took(formatSpan(took)) : <Duration ms={took} ongoing />}</span>] : []),
  ];
  const deployedVersion = policy.data?.deployed ? policy.data.deployedVersion : null;

  return (
    <>
      <Drawer
        title={run.policy}
        status={<StatusBadge pill outcome={runOutcome(run.status)} />}
        subtitle={
          <>
            {subtitle.map((part, i) => (
              <span key={i}>
                {i > 0 && s.run.join}
                {part}
              </span>
            ))}
            {run.mode === "dry" && (
              <>
                {" "}
                <Tag>{s.runs.dry}</Tag>
              </>
            )}
          </>
        }
        onClose={onClose}
        onPrevious={onPrevious}
        onNext={onNext}
        footer={
          <>
            <Link className="btn" to={`/automation/policies/${encodeURIComponent(run.policy)}`}>
              {s.run.open}
            </Link>
            <button type="button" className="btn" onClick={() => setDialog("rerun")}>
              {s.run.rerun}
            </button>
            {active && (
              <button type="button" className="btn danger" onClick={() => setDialog("cancel")}>
                {s.run.cancel}
              </button>
            )}
            {waiting && active && (
              <button type="button" className="btn primary" onClick={() => setDialog("resume")}>
                {s.run.resume}
              </button>
            )}
          </>
        }
      >
        <div className="au-drawer">
          <Conclusion run={run} steps={steps} />
          <section>
            <div className="au-steps-head">
              <h3>{s.run.steps}</h3>
              <Segmented<"list" | "graph">
                label={s.run.views.label}
                options={[
                  { value: "list", label: s.run.views.list },
                  { value: "graph", label: s.run.views.graph },
                ]}
                value={view}
                onChange={setView}
              />
            </div>
            {view === "list" ? (
              steps.length === 0 ? (
                <p className="muted">{s.run.noSteps}</p>
              ) : (
                <StepRows run={run} steps={steps} selected={selected} now={now} onSelect={setPicked} />
              )
            ) : version.isError ? (
              <ErrorBox error={version.error} onRetry={() => void version.refetch()} />
            ) : model ? (
              <div className="au-run-graph">
                <PolicyGraph
                  model={model}
                  schemas={schemas}
                  positions={positions}
                  selected={selected}
                  onSelect={setPicked}
                  statusById={statusById}
                  takenEdges={taken}
                  fitMinZoom={RUN_FIT_MIN_ZOOM}
                />
              </div>
            ) : (
              <Spinner />
            )}
          </section>
          {node ? (
            <StepFacts run={run} node={node} number={number} now={now} />
          ) : parts.length > 0 ? (
            <section className="au-facts">
              <h3>{selected}</h3>
              <p className="muted small">{s.run.moduleNote}</p>
              <ul className="plain-list">
                {parts.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="au-link" onClick={() => setPicked(p.id)}>
                      {p.id}
                    </button>{" "}
                    <span className="muted">{s.run.stepResult[p.status] ?? p.status}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : view === "graph" ? (
            <p className="muted small">{s.run.selectNode}</p>
          ) : null}
          <Fold summary={s.run.timing}>
            <RunGantt nodes={run.nodes} selected={selected} onSelect={setPicked} now={now} />
          </Fold>
          <Fold summary={s.run.raw}>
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
            {run.error && (
              <>
                <h3 className="flat-top">{s.run.facts.error}</h3>
                <pre className="block">{run.error}</pre>
              </>
            )}
            <h3 className="flat-top">{s.run.event}</h3>
            <Json value={run.event} />
            {node?.props !== undefined && (
              <>
                <h3 className="flat-top">{s.run.props}</h3>
                <Json value={node.props} />
              </>
            )}
            {node?.output !== undefined && (
              <>
                <h3 className="flat-top">{s.run.output}</h3>
                <Json value={node.output} />
              </>
            )}
          </Fold>
        </div>
      </Drawer>
      {dialog === "rerun" && <RerunDialog run={run} deployedVersion={deployedVersion} onClose={() => setDialog(null)} onStarted={onOpenRun} />}
      {dialog === "cancel" && <CancelDialog run={run} onClose={() => setDialog(null)} />}
      {dialog === "resume" && waiting && <ResumeDialog run={run} node={waiting} onClose={() => setDialog(null)} />}
    </>
  );
}

/**
 * One run in the right-side drawer (`?run=<id>`): its status, where it failed
 * and why, the steps (a list or the policy graph), then the original messages
 * folded away. The footer re-runs it, cancels it while it goes on and
 * continues a step that waits for input.
 */
export function RunDrawer({ id, onClose, onPrevious, onNext, onOpenRun }: { id: string; onClose: () => void; onPrevious?: () => void; onNext?: () => void; onOpenRun: (id: string) => void }) {
  const q = useQuery(runQuery(id));
  if (q.data) return <RunDrawerBody key={q.data.id} run={q.data} onClose={onClose} onPrevious={onPrevious} onNext={onNext} onOpenRun={onOpenRun} />;
  const notFound = q.isError && isApiError(q.error) && q.error.status === 404;
  return (
    <Drawer title={s.runs.title} onClose={onClose} onPrevious={onPrevious} onNext={onNext}>
      {q.isPending ? <Spinner /> : <ErrorBox error={notFound ? new Error(s.run.notFound) : q.error} onRetry={() => void q.refetch()} />}
    </Drawer>
  );
}
