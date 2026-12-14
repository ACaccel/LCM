import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ApiError, client, isApiError, unwrap, yamlBody } from "../api/client";
import { modulesQuery, nodeTypesQuery, policyQuery, policyVersionQuery, qk, runQuery, secretsQuery } from "../api/queries";
import type { Issue, PolicyDetail, ValidationResult } from "../api/types";
import { Banner } from "../components/banner";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ConflictDialog } from "../components/conflict-dialog";
import { DiffView } from "../components/diff-view";
import { useDrawerParam } from "../components/drawer";
import { Segmented } from "../components/filter-chips";
import { PolicyGraph } from "../components/graph";
import { LeaveGuard } from "../components/leave-guard";
import { MoreMenu } from "../components/more-menu";
import type { MenuItem } from "../components/more-menu";
import { PageHeader } from "../components/page-header";
import { StatusBadge } from "../components/status-badge";
import { useToast } from "../components/toast";
import { ErrorBox, Spinner } from "../components/ui";
import { IssueList } from "../components/validation";
import { YamlEditor } from "../components/yaml-editor-lazy";
import { notificationText, policyStanding, runOutcome, STANDING_STATE, triggersText } from "../lib/automation";
import { formatWhen } from "../lib/time";
import { policyTemplate } from "../lib/templates";
import { docToYaml } from "../lib/yamldoc";
import { addNode, connect, disconnect, removeNode, setLayout, uniqueNodeId } from "../policy/edit";
import { autoLayout, mapIssues, nextPosition } from "../policy/issues";
import type { ModelEdge, Position } from "../policy/model";
import { s } from "../strings";
import { useEditorText } from "./policy/editor-state";
import { HistoryDialog } from "./policy/history-dialog";
import { NodePanel, PolicySettings } from "./policy/node-panel";
import { NodePicker } from "./policy/node-picker";
import { ManualRunDialog } from "./policy/run-dialog";
import { StatePanel } from "./policy/state-panel";
import { usePolicyPause } from "./policy/use-pause";

const NO_ISSUES: Issue[] = [];

interface Init {
  text: string;
  /** Stored version the text was loaded from; null for a policy that does not exist yet. */
  version: number | null;
}

async function fetchPolicyYaml(name: string): Promise<string> {
  return (await unwrap(client.GET("/export", { params: { query: { kind: "policy", name } }, parseAs: "text" }))) as string;
}

/** The editor of one policy: loads the stored text once, then hands it to the editor body. */
export function PolicyEditorPage() {
  const { name = "" } = useParams();
  const [params] = useSearchParams();
  const isNew = params.get("new") === "1";
  const detail = useQuery({ ...policyQuery(name), retry: false });
  const missing = detail.isError && isApiError(detail.error) && detail.error.status === 404;
  const yamlQ = useQuery({
    queryKey: ["policy", name, "yaml", detail.data?.version ?? 0],
    queryFn: () => fetchPolicyYaml(name),
    enabled: !!detail.data,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  const [init, setInit] = useState<Init | null>(null);

  // Latch the loaded text once: later refetches (after a save, or a change by
  // someone else) must not replace what is being edited.
  if (!init) {
    if (detail.data && yamlQ.data !== undefined) setInit({ text: yamlQ.data, version: detail.data.version });
    else if (missing && isNew) setInit({ text: policyTemplate(name), version: null });
  }

  if (init) return <EditorBody key={name} name={name} init={init} />;
  if (detail.isError && !missing) {
    return (
      <div className="page">
        <ErrorBox error={detail.error} onRetry={() => void detail.refetch()} />
      </div>
    );
  }
  if (missing) {
    return (
      <div className="page">
        <ErrorBox error={new Error(s.editor.notFound)} />
        <p>
          <Link to="/automation/policies">{s.policies.title}</Link>
        </p>
      </div>
    );
  }
  return <div className="page">{yamlQ.isError ? <ErrorBox error={yamlQ.error} onRetry={() => void yamlQ.refetch()} /> : <Spinner />}</div>;
}

/** The pill beside the title: where the policy stands in its life. */
function standingPill(detail: PolicyDetail | undefined, version: number | null): ReactNode {
  if (version === null) return <StatusBadge pill state="off" label={s.policies.status.unsaved} />;
  if (!detail?.deployed) return <StatusBadge pill state="off" label={s.policies.status.draft} />;
  const standing = policyStanding(detail);
  if (standing === "paused") return <StatusBadge pill state="off" label={s.policies.paused} />;
  return <StatusBadge pill state={STANDING_STATE[standing]} />;
}

/** One sentence on the policy: deployed version, what starts it, how it last went and where it notifies. */
function Summary({ detail, version, dirty }: { detail: PolicyDetail | undefined; version: number | null; dirty: boolean }) {
  const e = s.editor.summary;
  const parts: ReactNode[] = [];
  if (version === null) {
    parts.push(e.new);
  } else if (!detail?.deployed || detail.deployedVersion === null) {
    parts.push(e.draft(version));
  } else {
    parts.push(detail.paused ? e.paused(detail.deployedVersion) : e.deployed(detail.deployedVersion));
    parts.push(triggersText(detail.triggers));
    parts.push(detail.lastRun ? e.lastRun(s.ui.status[runOutcome(detail.lastRun.status)], formatWhen(detail.lastRun.createdAt)) : e.neverRun);
    if (detail.notifications.length > 0) parts.push(e.notifies(notificationText(detail.notifications)));
  }
  if (dirty) parts.push(<span key="dirty" className="au-unsaved">{s.editor.unsaved}</span>);
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && s.punct.clauses}
          {p}
        </span>
      ))}
    </>
  );
}

/** What the last run of the deployed version did at the selected node, with the way to its run. */
function LastRunNote({ detail, node }: { detail: PolicyDetail | undefined; node: string }) {
  const lastId = detail?.lastRun?.id;
  const run = useQuery({ ...runQuery(lastId ?? ""), enabled: !!lastId });
  // A run of an older version says nothing about the nodes of this one.
  if (!run.data || run.data.version !== detail?.deployedVersion) return null;
  const step = run.data.nodes.find((n) => n.id === node);
  if (!step) return null;
  return (
    <p className="au-lastnode">
      {s.editor.nodeLastRun}
      {s.punct.colon}
      <b>{s.run.stepResult[step.status] ?? step.status}</b>{" "}
      <Link to={`/automation/runs?run=${encodeURIComponent(run.data.id)}`}>{s.editor.viewRun}</Link>
    </p>
  );
}

function EditorBody({ name, init }: { name: string; init: Init }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const panel = useDrawerParam("panel");
  const types = useQuery(nodeTypesQuery());
  // Warm the module list so module nodes validate without a later request.
  useQuery(modulesQuery());
  const secrets = useQuery(secretsQuery());
  const detail = useQuery({ ...policyQuery(name), retry: false });
  const pause = usePolicyPause();

  const { state, setText, apply, undo, canUndo } = useEditorText(init.text);
  const [baseline, setBaseline] = useState(init.text);
  const [baseVersion, setBaseVersion] = useState<number | null>(init.version);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<"props" | "yaml">("props");
  const [result, setResult] = useState<{ issues: Issue[]; warnings: Issue[]; valid?: boolean; sig: string } | null>(null);
  const [dialog, setDialog] = useState<"run" | "history" | "undeploy" | "review" | null>(params.get("action") === "run" ? "run" : null);
  const [conflict, setConflict] = useState<{ current: number | undefined; stored: string } | null>(null);
  const [loadVersion, setLoadVersion] = useState<{ text: string; version: number } | null>(null);

  // `?action=run` opens the manual run once; the address then goes back to the plain page.
  useEffect(() => {
    if (params.get("action") !== "run") return;
    const next = new URLSearchParams(params);
    next.delete("action");
    setParams(next, { replace: true });
  }, [params, setParams]);

  const dirty = state.text !== baseline;
  const model = useDeferredValue(state.model);
  const schemas = useMemo(() => new Map((types.data ?? []).map((t) => [t.type, t])), [types.data]);
  const positions = useMemo(() => (model ? { ...autoLayout(model), ...model.layout } : {}), [model]);

  // Server findings point into the node list by index, so they only apply
  // while the list is unchanged.
  const sig = model?.nodes.map((n) => n.id).join("\u0000") ?? "";
  const shown = result && result.sig === sig ? result : null;
  const compileWarnings = detail.data?.warnings ?? NO_ISSUES;
  const issueMap = useMemo(() => mapIssues(shown?.issues ?? [], model), [shown, model]);
  const warningMap = useMemo(() => mapIssues([...(shown?.warnings ?? []), ...compileWarnings], model), [shown, compileWarnings, model]);

  const validate = useMutation({
    mutationFn: (): Promise<ValidationResult> => unwrap(client.POST("/validate", { body: state.text as never, ...yamlBody })),
    onSuccess: (r) => {
      setResult({ issues: r.issues, warnings: r.warnings, valid: r.valid, sig });
      if (r.valid && r.warnings.length === 0) toast.success(s.editor.valid);
    },
  });

  const save = useMutation({
    mutationFn: (ifMatch: number | null) =>
      unwrap(
        client.PUT("/policies/{p}", {
          params: { path: { p: name }, header: ifMatch === null ? {} : { "If-Match": String(ifMatch) } },
          body: state.text as never,
          ...yamlBody,
        }),
      ),
    onSuccess: (res) => {
      toast.success(s.editor.saved);
      setBaseline(state.text);
      setBaseVersion(res.version);
      setConflict(null);
      setDialog((d) => (d === "review" ? null : d));
      setResult({ issues: [], warnings: res.warnings, valid: true, sig });
      void qc.invalidateQueries({ queryKey: qk.policies() });
      void qc.invalidateQueries({ queryKey: qk.policy(name) });
      void qc.invalidateQueries({ queryKey: qk.policyVersions(name) });
    },
    onError: async (e) => {
      if (isApiError(e) && (e.isConflict || e.issues.length > 0)) setDialog((d) => (d === "review" ? null : d));
      if (isApiError(e) && e.isConflict) {
        try {
          setConflict({ current: e.currentVersion, stored: await fetchPolicyYaml(name) });
        } catch (err) {
          setConflict({ current: e.currentVersion, stored: err instanceof ApiError ? err.message : "" });
        }
      } else if (isApiError(e) && e.issues.length > 0) {
        setResult({ issues: e.issues, warnings: [], valid: false, sig });
      }
    },
  });

  const undeploy = useMutation({
    mutationFn: () => unwrap(client.DELETE("/policies/{p}/deployment", { params: { path: { p: name } } })),
    onSuccess: () => {
      setDialog(null);
      void qc.invalidateQueries({ queryKey: qk.policy(name) });
      void qc.invalidateQueries({ queryKey: qk.policies() });
    },
  });

  function loadStored(text: string, version: number) {
    setText(text);
    setBaseline(text);
    setBaseVersion(version);
    setConflict(null);
    setResult(null);
    setSelected(null);
    save.reset();
  }

  /** One deletion gesture is one undo step: edges between kept nodes are disconnected, removed nodes take their edges along. */
  function deleteElements(ids: string[], edges: ModelEdge[]) {
    apply(
      (t) => {
        let out = t;
        for (const e of edges) if (!ids.includes(e.from) && !ids.includes(e.to)) out = disconnect(out, e.from, e.port, e.to);
        for (const id of ids) out = removeNode(out, id);
        return out;
      },
      { undoable: true },
    );
    setSelected((cur) => (cur !== null && ids.includes(cur) ? null : cur));
  }

  // Ctrl+Z on the canvas takes back the last deletion; text fields keep their own undo.
  useEffect(() => {
    if (!canUndo) return;
    const h = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
      if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      undo();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [canUndo, undo]);

  function addNodeOf(type: string, at?: Position) {
    if (!model) return;
    const id = uniqueNodeId(type, model.nodes.map((n) => n.id));
    const pos = at ?? nextPosition(positions, selected ?? undefined);
    apply((t) => setLayout(addNode(t, { id, type }), { ...positions, [id]: pos }));
    setSelected(id);
    setTab("props");
  }

  const spec = state.parsed.ok ? ((state.parsed.doc.toJS() as { spec?: Record<string, unknown> }).spec ?? {}) : {};
  const selectedNode = model?.nodes.find((n) => n.id === selected);
  const triggers = model?.nodes.filter((n) => schemas.get(n.type)?.category === "trigger").map((n) => n.id) ?? [];
  const serverNewer = detail.data && baseVersion !== null && detail.data.version > baseVersion ? detail.data.version : null;
  const current = state.parsed.ok ? docToYaml(state.parsed.doc.toJS()) : "";

  const saveError = save.error && !(isApiError(save.error) && (save.error.isConflict || save.error.issues.length > 0)) ? save.error : null;
  // Saving deploys: over a running version, the change is reviewed as a diff first.
  const deployedVersion = detail.data?.deployed ? detail.data.deployedVersion : null;
  const deployed = !!detail.data?.deployed;

  const moreItems: MenuItem[] = [
    { key: "run", label: s.editor.run, onSelect: () => setDialog("run"), ...(deployed ? {} : { disabledReason: s.editor.runNotDeployed }) },
    { key: "history", label: s.editor.history, onSelect: () => setDialog("history") },
    { key: "state", label: s.editor.state.menu, onSelect: () => panel.show("state") },
    ...(detail.data?.deployed
      ? [
          { key: "pause", label: detail.data.paused ? s.editor.resume : s.editor.pause, onSelect: () => !pause.isPending && pause.mutate({ name, paused: detail.data.paused }) },
          { key: "undeploy", label: s.editor.undeploy, danger: true, onSelect: () => setDialog("undeploy") },
        ]
      : []),
  ];

  const crumbs = [{ label: s.nav.automation, to: "/automation/policies" }, { label: s.policies.title, to: "/automation/policies" }];

  return (
    <div className="page">
      <PageHeader
        title={name}
        crumbs={crumbs}
        status={standingPill(detail.data, baseVersion)}
        summary={<Summary detail={detail.data} version={baseVersion} dirty={dirty} />}
        actions={
          <>
            {canUndo && (
              <button type="button" className="btn" title={s.editor.undoHint} onClick={undo}>
                {s.editor.undoDelete}
              </button>
            )}
            {types.isPending ? <Spinner label={s.editor.schemaLoading} /> : <NodePicker types={types.data ?? []} onAdd={(t) => addNodeOf(t)} />}
            <button type="button" className="btn" disabled={validate.isPending || !state.parsed.ok} onClick={() => validate.mutate()}>
              {validate.isPending ? s.editor.validating : s.editor.validate}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={save.isPending || !state.parsed.ok || (!dirty && baseVersion !== null && deployed)}
              onClick={() => {
                save.reset();
                setDialog("review");
              }}
            >
              {save.isPending ? s.editor.saving : s.editor.save}
            </button>
            {baseVersion !== null && <MoreMenu items={moreItems} />}
          </>
        }
      />

      <div className="stack">
        {baseVersion === null && <Banner tone="info">{s.editor.newBanner}</Banner>}
        {serverNewer !== null && <Banner tone="warn">{s.editor.newerVersion(serverNewer)}</Banner>}
        {!state.parsed.ok && (
          <Banner tone="bad">
            {s.editor.yamlError} <code>{state.parsed.error}</code>
          </Banner>
        )}
        {shown && shown.valid === false && issueMap.all.length === 0 && <Banner tone="bad">{s.editor.invalid}</Banner>}
        {issueMap.all.length > 0 && (
          <Banner tone="bad" status={s.editor.issues}>
            <ul>
              {issueMap.all.map((m, i) => (
                <li key={i}>
                  {m.nodeId && (
                    <button type="button" className="btn link" title={s.editor.clickToSelect} onClick={() => setSelected(m.nodeId ?? null)}>
                      {m.nodeId}
                    </button>
                  )}{" "}
                  {m.issue.path && <code>{m.issue.path}</code>}
                  {m.issue.path ? ": " : ""}
                  {m.issue.message}
                </li>
              ))}
            </ul>
          </Banner>
        )}
        {warningMap.all.length > 0 && (
          <Banner tone="warn" status={s.editor.warnings}>
            <IssueList issues={warningMap.all.map((m) => m.issue)} />
          </Banner>
        )}
        <ErrorBox error={saveError ?? validate.error ?? pause.error ?? undeploy.error} />
      </div>

      <div className="au-editor">
        <div className="au-canvas">
          {model ? (
            <PolicyGraph
              model={model}
              schemas={schemas}
              positions={positions}
              selected={selected}
              onSelect={setSelected}
              issuesByNode={issueMap.byNode}
              onMove={(moved) => apply((t) => setLayout(t, { ...positions, ...moved }))}
              onConnect={(from, port, to) => apply((t) => connect(t, from, port, to))}
              onDelete={deleteElements}
              onDropType={(type, at) => addNodeOf(type, at)}
            />
          ) : (
            <ErrorBox error={new Error(state.parsed.ok ? s.editor.yamlError : state.parsed.error)} />
          )}
          <p className="muted small">{s.editor.canvasHint}</p>
        </div>
        <section className="au-side" aria-label={s.editor.props}>
          <div className="au-side-h">
            <Segmented<"props" | "yaml">
              label={s.editor.props}
              options={[
                { value: "props", label: s.editor.tabProps },
                { value: "yaml", label: s.editor.tabYaml },
              ]}
              value={tab}
              onChange={setTab}
            />
          </div>
          <div className="au-side-b">
            {tab === "yaml" ? (
              <YamlEditor value={state.text} onChange={setText} ariaLabel={s.common.policyYaml} minHeight={380} />
            ) : selectedNode ? (
              <>
                <LastRunNote detail={detail.data} node={selectedNode.id} />
                <NodePanel
                  node={selectedNode}
                  schema={schemas.get(selectedNode.type)}
                  issues={issueMap.byNode.get(selectedNode.id) ?? []}
                  allIds={model?.nodes.map((n) => n.id) ?? []}
                  apply={apply}
                  onRename={(from, to) => setSelected((cur) => (cur === from ? to : cur))}
                  onDelete={() => deleteElements([selectedNode.id], [])}
                  secretNames={secrets.data?.filter((x) => x.state !== "missing").map((x) => x.name)}
                />
              </>
            ) : model ? (
              <PolicySettings model={model} spec={spec} apply={apply} issues={issueMap.document} />
            ) : null}
          </div>
        </section>
      </div>

      {dialog === "run" && <ManualRunDialog policy={name} triggers={triggers} deployed={deployed} onClose={() => setDialog(null)} />}
      {dialog === "history" && (
        <HistoryDialog
          name={name}
          deployedVersion={detail.data?.deployedVersion ?? null}
          current={current}
          onClose={() => setDialog(null)}
          onLoad={(text, version) => {
            setLoadVersion({ text, version });
            setDialog(null);
          }}
        />
      )}
      {dialog === "review" && (
        <DeployDialog
          name={name}
          deployedVersion={deployedVersion}
          current={current}
          busy={save.isPending}
          error={saveError}
          onConfirm={() => save.mutate(baseVersion)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "undeploy" && (
        <ConfirmDialog
          title={s.editor.undeployTitle(name)}
          tier="preview"
          confirmLabel={s.editor.undeployConfirm}
          body={s.editor.confirmUndeploy}
          danger
          busy={undeploy.isPending}
          error={undeploy.error}
          onClose={() => setDialog(null)}
          onConfirm={() => undeploy.mutate()}
        />
      )}
      {loadVersion && (
        <ConfirmDialog
          title={s.editor.loadVersion}
          confirmLabel={s.editor.loadVersion}
          body={s.editor.loadConfirm(loadVersion.version)}
          onClose={() => setLoadVersion(null)}
          onConfirm={() => {
            // The loaded text becomes an unsaved edit on top of the current stored version.
            setText(loadVersion.text);
            setSelected(null);
            setLoadVersion(null);
          }}
        />
      )}
      {conflict && (
        <ConflictDialog
          baseVersion={baseVersion ?? 0}
          currentVersion={conflict.current}
          stored={conflict.stored}
          mine={state.text}
          busy={save.isPending}
          error={saveError}
          onReload={() => conflict.current !== undefined && loadStored(conflict.stored, conflict.current)}
          onOverwrite={() => conflict.current !== undefined && save.mutate(conflict.current)}
          onClose={() => setConflict(null)}
        />
      )}
      {panel.value === "state" && <StatePanel policy={name} onClose={panel.close} />}
      <LeaveGuard when={dirty} />
    </div>
  );
}

/**
 * The confirmation of "Save and deploy": over a running version it shows
 * what changes against that version; a first deployment says what happens.
 * `current` is in docToYaml form, so the diff shows content and not YAML style.
 */
function DeployDialog({
  name,
  deployedVersion,
  current,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  name: string;
  deployedVersion: number | null;
  current: string;
  busy: boolean;
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const q = useQuery({ ...policyVersionQuery(name, deployedVersion ?? 0), enabled: deployedVersion !== null });
  if (deployedVersion === null) {
    return (
      <ConfirmDialog
        title={s.editor.deployTitle(name)}
        tier="preview"
        confirmLabel={s.editor.deployConfirm}
        body={s.editor.deployFirstNote}
        busy={busy}
        error={error}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    );
  }
  return (
    <ConfirmDialog
      title={s.editor.reviewDeploy(deployedVersion)}
      tier="diff"
      confirmLabel={s.editor.deployConfirm}
      body={s.editor.reviewDeployNote}
      diff={q.isPending ? <Spinner /> : q.isError ? <ErrorBox error={q.error} onRetry={() => void q.refetch()} /> : <DiffView before={docToYaml(q.data.document)} after={current} />}
      disabled={q.isPending || q.isError}
      busy={busy}
      error={error}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}
