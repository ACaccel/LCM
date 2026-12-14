import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { parse } from "yaml";
import { ApiError, client, isApiError, unwrap, yamlBody } from "../api/client";
import { moduleQuery, moduleVersionQuery, moduleVersionsQuery, qk } from "../api/queries";
import type { ValidationResult } from "../api/types";
import { Banner } from "../components/banner";
import { Card } from "../components/card";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ConflictDialog } from "../components/conflict-dialog";
import { DiffView } from "../components/diff-view";
import { LeaveGuard } from "../components/leave-guard";
import { PageHeader } from "../components/page-header";
import { StatusBadge } from "../components/status-badge";
import { Time } from "../components/time";
import { useToast } from "../components/toast";
import { ErrorBox, Spinner } from "../components/ui";
import { ValidationReport } from "../components/validation";
import { YamlEditor } from "../components/yaml-editor-lazy";
import { moduleTemplate } from "../lib/templates";
import { docToYaml } from "../lib/yamldoc";
import { s } from "../strings";

interface Init {
  text: string;
  /** The stored version the text was loaded from; null for a module that does not exist yet. */
  version: number | null;
}

async function fetchModuleYaml(name: string): Promise<string> {
  return (await unwrap(client.GET("/export", { params: { query: { kind: "module", name } }, parseAs: "text" }))) as string;
}

/** The text in the content form the server stores, so a diff shows content and not YAML style. */
function normalized(text: string): string {
  try {
    return docToYaml(parse(text));
  } catch {
    return text;
  }
}

/** Loads a module (or starts a new one with `?new=1`) and hands its text to the editor once. */
export function ModulePage() {
  const { name = "" } = useParams();
  const [params] = useSearchParams();
  const isNew = params.get("new") === "1";
  const detail = useQuery({ ...moduleQuery(name), retry: false });
  const missing = detail.isError && isApiError(detail.error) && detail.error.status === 404;
  const yamlQ = useQuery({
    queryKey: ["module", name, "yaml", detail.data?.version ?? 0],
    queryFn: () => fetchModuleYaml(name),
    enabled: !!detail.data,
    staleTime: Infinity,
  });
  const [init, setInit] = useState<Init | null>(null);
  // Latch the loaded text once: a refetch must not replace what is being edited.
  if (!init) {
    if (detail.data && yamlQ.data !== undefined) setInit({ text: yamlQ.data, version: detail.data.version });
    else if (missing && isNew) setInit({ text: moduleTemplate(name), version: null });
  }
  if (init) return <ModuleEditor key={name} name={name} init={init} />;
  const crumbs = [{ label: s.nav.automation, to: "/automation/policies" }, { label: s.modules.page.breadcrumb, to: "/automation/modules" }];
  return (
    <div className="page">
      <PageHeader title={name} crumbs={crumbs} />
      {missing ? (
        <ErrorBox error={new Error(s.modules.page.notFound)} />
      ) : detail.isError ? (
        <ErrorBox error={detail.error} onRetry={() => void detail.refetch()} />
      ) : yamlQ.isError ? (
        <ErrorBox error={yamlQ.error} onRetry={() => void yamlQ.refetch()} />
      ) : (
        <Spinner />
      )}
    </div>
  );
}

function VersionPanel({ name, version, current, onLoad, onClose }: { name: string; version: number; current: string; onLoad: (text: string) => void; onClose: () => void }) {
  const q = useQuery(moduleVersionQuery(name, version));
  const [mode, setMode] = useState<"view" | "compare">("view");
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />;
  const text = docToYaml(q.data.document);
  return (
    <section className="au-version" aria-label={s.modules.page.viewing(version)}>
      <div className="row between">
        <h3 className="flat">{s.modules.page.viewing(version)}</h3>
        <div className="row">
          <button type="button" className="btn small" aria-pressed={mode === "view"} onClick={() => setMode("view")}>
            {s.modules.page.view}
          </button>
          <button type="button" className="btn small" aria-pressed={mode === "compare"} onClick={() => setMode("compare")}>
            {s.modules.page.compare}
          </button>
          <button type="button" className="btn small primary" onClick={() => onLoad(text)}>
            {s.modules.page.loadVersion}
          </button>
          <button type="button" className="btn small" onClick={onClose}>
            {s.common.close}
          </button>
        </div>
      </div>
      {mode === "view" ? <YamlEditor value={text} readOnly ariaLabel={s.modules.page.yamlLabel} minHeight={200} /> : <DiffView before={text} after={current} />}
    </section>
  );
}

function ModuleEditor({ name, init }: { name: string; init: Init }) {
  const qc = useQueryClient();
  const toast = useToast();
  const detail = useQuery({ ...moduleQuery(name), retry: false });
  const versions = useQuery({ ...moduleVersionsQuery(name), enabled: init.version !== null });
  const [text, setText] = useState(init.text);
  const [baseline, setBaseline] = useState(init.text);
  const [baseVersion, setBaseVersion] = useState<number | null>(init.version);
  const [result, setResult] = useState<Pick<ValidationResult, "valid" | "issues" | "warnings"> | null>(null);
  const [review, setReview] = useState(false);
  const [conflict, setConflict] = useState<{ current: number | undefined; stored: string } | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [load, setLoad] = useState<{ text: string; version: number } | null>(null);

  const dirty = text !== baseline;
  let parseError = "";
  try {
    parse(text);
  } catch (e) {
    parseError = e instanceof Error ? e.message : s.modules.page.yamlError;
  }
  const serverNewer = detail.data && baseVersion !== null && detail.data.version > baseVersion ? detail.data.version : null;

  const validate = useMutation({
    mutationFn: (): Promise<ValidationResult> => unwrap(client.POST("/validate", { body: text as never, ...yamlBody })),
    onSuccess: (r) => setResult(r),
  });

  const save = useMutation({
    mutationFn: (ifMatch: number | null) =>
      unwrap(client.PUT("/modules/{m}", { params: { path: { m: name }, header: { "If-Match": ifMatch === null ? "*" : String(ifMatch) } }, body: text as never, ...yamlBody })),
    onSuccess: (res) => {
      toast.success(baseVersion === null ? s.modules.page.created : s.modules.page.saved);
      setBaseline(text);
      setBaseVersion(res.version);
      setConflict(null);
      setReview(false);
      setResult(null);
      void qc.invalidateQueries({ queryKey: qk.modules() });
      void qc.invalidateQueries({ queryKey: qk.module(name) });
    },
    onError: async (e) => {
      if (!isApiError(e)) return;
      if (e.isConflict || e.issues.length > 0) setReview(false);
      if (e.isConflict) {
        try {
          setConflict({ current: e.currentVersion, stored: await fetchModuleYaml(name) });
        } catch (err) {
          setConflict({ current: e.currentVersion, stored: err instanceof ApiError ? err.message : "" });
        }
      } else if (e.issues.length > 0) {
        setResult({ valid: false, issues: e.issues, warnings: [] });
      }
    },
  });
  const saveError = save.error && !(isApiError(save.error) && (save.error.isConflict || save.error.issues.length > 0)) ? save.error : null;

  const latest = detail.data;
  const summary = baseVersion === null ? s.modules.page.summaryNew : s.modules.page.summary(baseVersion);
  const crumbs = [{ label: s.nav.automation, to: "/automation/policies" }, { label: s.modules.page.breadcrumb, to: "/automation/modules" }];

  return (
    <div className="page">
      <PageHeader
        title={name}
        crumbs={crumbs}
        status={dirty ? <StatusBadge pill tone="warn" label={s.modules.page.unsaved} /> : undefined}
        summary={summary}
        actions={
          <>
            <button type="button" className="btn" disabled={validate.isPending || !!parseError} onClick={() => validate.mutate()}>
              {validate.isPending ? s.modules.page.validating : s.modules.page.validate}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={save.isPending || !!parseError || (!dirty && baseVersion !== null)}
              onClick={() => {
                if (baseVersion === null) {
                  save.mutate(null);
                  return;
                }
                save.reset();
                setReview(true);
              }}
            >
              {save.isPending ? s.modules.page.saving : baseVersion === null ? s.modules.page.saveFirst : s.modules.page.save}
            </button>
          </>
        }
      />

      <div className="stack">
        {baseVersion === null && <Banner tone="info">{s.modules.page.newBanner}</Banner>}
        {serverNewer !== null && <Banner tone="warn">{s.modules.page.newerVersion(serverNewer)}</Banner>}
        {parseError && (
          <Banner tone="bad">
            {s.modules.page.yamlError} <code>{parseError}</code>
          </Banner>
        )}
        <ErrorBox error={saveError ?? validate.error} />
      </div>

      <div className="au-module">
        <div className="stack">
          <YamlEditor value={text} onChange={setText} ariaLabel={s.modules.page.yamlLabel} minHeight={420} />
          {result && <ValidationReport valid={result.valid} issues={result.issues} warnings={result.warnings} />}
        </div>
        <div className="stack">
          <Card title={s.modules.page.history} flush>
            {baseVersion === null ? (
              <p className="muted pad">{s.modules.page.historyEmpty}</p>
            ) : versions.isPending ? (
              <Spinner />
            ) : versions.isError ? (
              <ErrorBox error={versions.error} onRetry={() => void versions.refetch()} />
            ) : (
              <ul className="plain-list">
                {versions.data.items.map((v) => (
                  <li key={v.version} className="ui-row">
                    <span className="grow">
                      <b>{s.modules.versionOf(v.version)}</b> {v.version === latest?.version && <span className="muted">{s.modules.page.latest}</span>}
                      <div className="muted small">
                        <Time at={v.createdAt} /> {s.modules.updatedBy(v.createdBy.name)}
                      </div>
                    </span>
                    <button type="button" className="btn small" aria-pressed={picked === v.version} onClick={() => setPicked(picked === v.version ? null : v.version)}>
                      {s.modules.page.view}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <p className="muted small">{s.modules.page.reviewNote}</p>
        </div>
      </div>
      {picked !== null && (
        <VersionPanel
          key={picked}
          name={name}
          version={picked}
          current={normalized(text)}
          onClose={() => setPicked(null)}
          onLoad={(t) => setLoad({ text: t, version: picked })}
        />
      )}

      {review && latest && (
        <ConfirmDialog
          title={s.modules.page.reviewTitle(name)}
          tier="diff"
          confirmLabel={s.modules.page.reviewConfirm}
          body={s.modules.page.reviewNote}
          diff={<DiffView before={docToYaml(latest.document)} after={normalized(text)} />}
          busy={save.isPending}
          error={saveError}
          onClose={() => setReview(false)}
          onConfirm={() => save.mutate(baseVersion)}
        />
      )}
      {load && (
        <ConfirmDialog
          title={s.modules.page.loadVersion}
          confirmLabel={s.modules.page.loadVersion}
          body={s.modules.page.loadConfirm(load.version)}
          onClose={() => setLoad(null)}
          onConfirm={() => {
            // The loaded text becomes an unsaved edit on top of the current stored version.
            setText(load.text);
            setResult(null);
            setLoad(null);
            setPicked(null);
          }}
        />
      )}
      {conflict && (
        <ConflictDialog
          baseVersion={baseVersion ?? 0}
          currentVersion={conflict.current}
          stored={conflict.stored}
          mine={text}
          busy={save.isPending}
          error={saveError}
          onReload={() => {
            if (conflict.current === undefined) return;
            setText(conflict.stored);
            setBaseline(conflict.stored);
            setBaseVersion(conflict.current);
            setConflict(null);
            setResult(null);
            save.reset();
          }}
          onOverwrite={() => conflict.current !== undefined && save.mutate(conflict.current)}
          onClose={() => setConflict(null)}
        />
      )}
      <LeaveGuard when={dirty} />
    </div>
  );
}
