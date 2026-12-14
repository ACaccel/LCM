import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, client, isApiError, unwrap, yamlBody } from "../../api/client";
import { qk, resourceVersionQuery, resourceVersionsQuery, resourceYamlQuery } from "../../api/queries";
import type { ResourceDetail } from "../../api/types";
import { Card } from "../../components/card";
import { ConflictDialog } from "../../components/conflict-dialog";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { Dialog } from "../../components/dialog";
import { DiffView } from "../../components/diff-view";
import { Fold } from "../../components/fold";
import { LeaveGuard } from "../../components/leave-guard";
import { Time } from "../../components/time";
import { useToast } from "../../components/toast";
import { Async, ErrorBox, Spinner } from "../../components/ui";
import { ValidationReport } from "../../components/validation";
import { YamlEditor } from "../../components/yaml-editor-lazy";
import { isRemote } from "../../lib/machine";
import { docToYaml } from "../../lib/yamldoc";
import { s } from "../../strings";
import { AgentCard } from "./machine/agent";
import { GrantsCard } from "./grants";
import { ResourceConnectionCard } from "../settings/connections";
import { HostComponentsCard } from "../settings/host-components";

/** How the console addresses a resource: archives only by their immutable ID. */
export function resourceRef(detail: Pick<ResourceDetail, "id" | "name" | "phase">): string {
  return detail.phase === "unmanaged" ? `@${detail.id}` : detail.name;
}

function exportYaml(name: string): Promise<string> {
  return unwrap(client.GET("/export", { params: { query: { kind: "resource", name } }, parseAs: "text" })) as Promise<string>;
}

/** Exports the stored document as YAML in a dialog with a copy button. */
function ExportButton({ name }: { name: string }) {
  const toast = useToast();
  const [exported, setExported] = useState<string | null>(null);
  const exportM = useMutation({ mutationFn: () => exportYaml(name), onSuccess: setExported });
  return (
    <>
      <button type="button" className="btn small" disabled={exportM.isPending} onClick={() => exportM.mutate()}>
        {exportM.isPending ? s.config.exporting : s.config.exportYaml}
      </button>
      {exportM.error && <ErrorBox error={exportM.error} />}
      {exported !== null && (
        <Dialog
          title={s.config.exportYaml}
          wide
          onClose={() => setExported(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(exported).then(() => toast.success(s.common.copied))}>
                {s.common.copy}
              </button>
              <button type="button" className="btn primary" onClick={() => setExported(null)}>
                {s.common.close}
              </button>
            </>
          }
        >
          <pre className="block tall">{exported}</pre>
        </Dialog>
      )}
    </>
  );
}

/** Restoring an earlier version is a new version; the dialog shows the change it makes against the current document. */
function RestoreDialog({ detail, version, base, onDone, onClose }: { detail: ResourceDetail; version: number; base: number; onDone: () => void; onClose: () => void }) {
  const ref = resourceRef(detail);
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery(resourceVersionQuery(ref, version));
  // `base` is the version the confirmation was shown for: a change underneath it is a conflict, not a silent restore over it.
  const restore = useMutation({
    mutationFn: () => unwrap(client.POST("/resources/{resource}/restore", { params: { path: { resource: ref }, header: { "If-Match": String(base) } }, body: { version } })),
    onSuccess: () => {
      toast.success(s.config.restored);
      void qc.invalidateQueries({ queryKey: qk.resourceAll(ref) });
      void qc.invalidateQueries({ queryKey: qk.resourcesAll() });
      onDone();
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={s.rd.config.restoreTitle(version)}
      tier="diff"
      confirmLabel={s.config.restore}
      body={<p>{s.config.confirmRestore(version)}</p>}
      diff={q.isPending ? <Spinner /> : q.isError ? <ErrorBox error={q.error} /> : <DiffView before={docToYaml(detail.document)} after={docToYaml(q.data.document)} />}
      disabled={!q.data}
      busy={restore.isPending}
      error={restore.error}
      onClose={() => !restore.isPending && onClose()}
      onConfirm={() => restore.mutate()}
    />
  );
}

function CompareDialog({ resource, version, current, onClose }: { resource: string; version: number; current: ResourceDetail; onClose: () => void }) {
  const q = useQuery(resourceVersionQuery(resource, version));
  return (
    <Dialog
      title={s.config.diffAgainst(version)}
      wide
      onClose={onClose}
      footer={
        <button type="button" className="btn primary" onClick={onClose}>
          {s.common.close}
        </button>
      }
    >
      {q.isPending ? <Spinner /> : q.isError ? <ErrorBox error={q.error} /> : <DiffView before={docToYaml(q.data.document)} after={docToYaml(current.document)} />}
    </Dialog>
  );
}

const SHOWN_VERSIONS = 2;

/** The saved versions of the document; an older one can be compared and restored as a new version. */
function HistoryCard({ detail, readOnly, onRestored }: { detail: ResourceDetail; readOnly: boolean; onRestored: () => void }) {
  const ref = resourceRef(detail);
  const q = useQuery(resourceVersionsQuery(ref));
  const [compare, setCompare] = useState<number | null>(null);
  const [restore, setRestore] = useState<{ version: number; base: number } | null>(null);
  return (
    <Card title={s.config.history} flush>
      <Async q={q}>
        {(data) => {
          const row = (v: (typeof data.items)[number]) => (
            <div key={v.version} className="rd-li">
              <div className="what">
                <b>{s.rd.config.nth(v.version)}</b>
                {v.version === detail.version && <span className="muted">{s.rd.config.currentMark}</span>}
                <div className="sub">
                  <Time at={v.createdAt} />
                  {s.punct.list}
                  {v.createdBy.name}
                  {v.restoredFrom ? `${s.punct.list}${s.config.restoredFrom(v.restoredFrom)}` : ""}
                </div>
              </div>
              {v.version !== detail.version && (
                <>
                  <button type="button" className="btn small" onClick={() => setCompare(v.version)}>
                    {s.config.compare}
                  </button>
                  {!readOnly && detail.phase === "managed" && (
                    <button type="button" className="btn small" onClick={() => setRestore({ version: v.version, base: detail.version })}>
                      {s.rd.config.restoreAsk}
                    </button>
                  )}
                </>
              )}
            </div>
          );
          const shown = data.items.slice(0, SHOWN_VERSIONS);
          const older = data.items.slice(SHOWN_VERSIONS);
          return (
            <>
              {shown.map(row)}
              {older.length > 0 && <Fold summary={s.rd.config.older(older.length)}>{older.map(row)}</Fold>}
            </>
          );
        }}
      </Async>
      {compare !== null && <CompareDialog resource={ref} version={compare} current={detail} onClose={() => setCompare(null)} />}
      {restore !== null && <RestoreDialog detail={detail} version={restore.version} base={restore.base} onDone={onRestored} onClose={() => setRestore(null)} />}
    </Card>
  );
}

/** Read-only document of an archived resource. */
function ArchivedDefinition({ detail }: { detail: ResourceDetail }) {
  return (
    <Card title={s.rd.config.definition} note={`${s.config.version(detail.version)}${s.punct.list}${s.config.readOnly}`} right={<ExportButton name={detail.name} />}>
      <pre className="block">{docToYaml(detail.document)}</pre>
    </Card>
  );
}

/**
 * The document editor of any resource type: YAML validated by the server,
 * saved with If-Match against the version the draft started from. Saving
 * shows the change against the stored text first; a version saved by someone
 * else meanwhile opens the conflict dialog.
 */
function Definition({ detail }: { detail: ResourceDetail }) {
  const name = detail.name;
  const qc = useQueryClient();
  const toast = useToast();
  const yamlQ = useQuery(resourceYamlQuery(name, detail.version));
  // The version a draft started from is kept so that saving after someone
  // else's change is detected by the server instead of overwriting it.
  const [draft, setDraft] = useState<{ text: string; version: number } | null>(null);
  const [conflict, setConflict] = useState<{ current: number | undefined; stored: string } | null>(null);
  const [review, setReview] = useState(false);

  const base = yamlQ.data ?? "";
  const text = draft?.text ?? base;
  const baseVersion = draft?.version ?? detail.version;
  const dirty = draft !== null && (draft.text !== base || draft.version !== detail.version);

  const validate = useMutation({ mutationFn: () => unwrap(client.POST("/validate", { body: text as never, ...yamlBody })) });
  const save = useMutation({
    mutationFn: (ifMatch: number) =>
      unwrap(client.PUT("/resources/{resource}", { params: { path: { resource: name }, header: { "If-Match": String(ifMatch) } }, body: text as never, ...yamlBody })),
    onSuccess: () => {
      toast.success(s.config.saved);
      setDraft(null);
      setConflict(null);
      setReview(false);
      void qc.invalidateQueries({ queryKey: qk.resourceAll(name) });
      void qc.invalidateQueries({ queryKey: qk.resourcesAll() });
    },
    onError: async (e) => {
      if (isApiError(e) && e.isConflict) {
        setReview(false);
        // Fetch the stored text so the dialog can show what changed underneath the edit.
        try {
          setConflict({ current: e.currentVersion, stored: await exportYaml(name) });
        } catch (err) {
          setConflict({ current: e.currentVersion, stored: err instanceof ApiError ? err.message : "" });
        }
      }
    },
  });

  function reloadLatest() {
    setDraft(null);
    setConflict(null);
    save.reset();
    void qc.invalidateQueries({ queryKey: qk.resource(name) });
  }

  return (
    <>
      <Card
        title={s.rd.config.definition}
        note={dirty ? s.rd.config.noteUnsaved(detail.version) : s.rd.config.nth(detail.version)}
        right={
          <span className="row">
            <ExportButton name={name} />
            {dirty && (
              <button type="button" className="btn small" onClick={() => setDraft(null)}>
                {s.common.cancel}
              </button>
            )}
            <button type="button" className="btn small" disabled={!dirty || validate.isPending} onClick={() => validate.mutate()}>
              {s.resources.validate}
            </button>
            <button
              type="button"
              className="btn primary small"
              disabled={!dirty || save.isPending}
              onClick={() => {
                save.reset();
                setReview(true);
              }}
            >
              {s.rd.config.saveAsk}
            </button>
          </span>
        }
      >
        <div className="rd-editor">
          {yamlQ.isPending ? (
            <Spinner />
          ) : yamlQ.isError ? (
            <ErrorBox error={yamlQ.error} onRetry={() => void yamlQ.refetch()} />
          ) : (
            <YamlEditor value={text} onChange={(t) => setDraft((d) => ({ text: t, version: d?.version ?? detail.version }))} ariaLabel={s.common.resourceYaml} minHeight={320} />
          )}
          {validate.data && <ValidationReport {...validate.data} />}
          <ErrorBox error={validate.error ?? (conflict || review ? null : save.error)} />
          <p className="muted small">{s.rd.config.saveNote}</p>
        </div>
      </Card>
      {review && (
        <ConfirmDialog
          title={s.config.reviewSave(baseVersion)}
          tier="diff"
          confirmLabel={s.config.saveVersion}
          diff={<DiffView before={base} after={text} />}
          busy={save.isPending}
          error={save.error}
          onClose={() => !save.isPending && setReview(false)}
          onConfirm={() => save.mutate(baseVersion)}
        />
      )}
      <LeaveGuard when={dirty} />
      {conflict && (
        <ConflictDialog
          baseVersion={baseVersion}
          currentVersion={conflict.current}
          stored={conflict.stored}
          mine={text}
          busy={save.isPending}
          error={save.error && !(isApiError(save.error) && save.error.isConflict) ? save.error : undefined}
          onReload={reloadLatest}
          onOverwrite={() => conflict.current !== undefined && save.mutate(conflict.current)}
          onClose={() => setConflict(null)}
        />
      )}
    </>
  );
}

/**
 * The definition and permissions of a resource: its YAML document, the
 * host grants it waits for (a remote machine has its agent connection
 * instead) and its saved versions. Relations are edited in the definition;
 * the overview shows them. The machine LCM runs on also shows its host
 * components, a router the connection it uses.
 */
export function ConfigTab({ detail, selector }: { detail: ResourceDetail; selector: string }) {
  const archived = detail.phase === "unmanaged";
  const remote = detail.type === "machine" && isRemote(detail);
  const local = detail.type === "machine" && !remote;
  return (
    <div className="grid g-main">
      <div className="rd-main">
        {remote && !archived && <AgentCard detail={detail} selector={selector} />}
        {archived ? <ArchivedDefinition detail={detail} /> : <Definition detail={detail} />}
      </div>
      <div className="rd-side">
        {remote && !archived && (
          <Card title={s.rd.agent.afterRevoke}>
            <p className="small">{s.rd.agent.afterRevokeText}</p>
          </Card>
        )}
        {local && !archived && <HostComponentsCard compact />}
        {!remote && !archived && <GrantsCard detail={detail} selector={selector} />}
        {detail.type === "router" && detail.connection !== "" && <ResourceConnectionCard name={detail.connection} />}
        <HistoryCard detail={detail} readOnly={archived} onRestored={() => undefined} />
      </div>
    </div>
  );
}
