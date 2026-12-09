import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { client, unwrap } from "../../api/client";
import { qk, sourcesQuery } from "../../api/queries";
import type { ConfigSource, ConfigSourceRequest } from "../../api/types";
import { ActionMenu } from "../../components/action-menu";
import { ConfirmDialog, Dialog } from "../../components/dialog";
import { StatusLine } from "../../components/status-line";
import { useToast } from "../../components/toast";
import { Async, ErrorBox, Field, Pill } from "../../components/ui";
import { formatDateTime, shortVersion } from "../../lib/format";
import { formatAgo } from "../../lib/relative";
import { s } from "../../strings";
import { About, ItemList, ItemRow } from "./rows";

function SourceDialog({ source, onClose }: { source: ConfigSource | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<Required<ConfigSourceRequest>>({
    name: source?.name ?? "",
    repo: source?.repo ?? "",
    branch: source?.branch ?? "main",
    path: source?.path ?? ".",
    interval: source?.interval ?? "1m",
    enabled: source?.enabled ?? true,
  });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const m = useMutation({
    mutationFn: () =>
      source
        ? unwrap(client.PUT("/config/sources/{name}", { params: { path: { name: source.name } }, body: form }))
        : unwrap(client.POST("/config/sources", { body: form })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.sources() });
      onClose();
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    m.mutate();
  }
  return (
    <Dialog title={source ? s.settings.sources.edit : s.settings.sources.add} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label={s.settings.sources.name} htmlFor="src-name">
          <input id="src-name" type="text" value={form.name} disabled={!!source} onChange={(e) => set("name", e.target.value)} required data-autofocus />
        </Field>
        <Field label={s.settings.sources.repo} htmlFor="src-repo">
          <input id="src-repo" type="text" value={form.repo} onChange={(e) => set("repo", e.target.value)} required spellCheck={false} />
        </Field>
        <div className="row">
          <Field label={s.settings.sources.branch} htmlFor="src-branch">
            <input id="src-branch" type="text" value={form.branch} onChange={(e) => set("branch", e.target.value)} />
          </Field>
          <Field label={s.settings.sources.path} htmlFor="src-path">
            <input id="src-path" type="text" value={form.path} onChange={(e) => set("path", e.target.value)} />
          </Field>
          <Field label={s.settings.sources.interval} htmlFor="src-interval">
            <input id="src-interval" type="text" value={form.interval} onChange={(e) => set("interval", e.target.value)} />
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} />
          {s.settings.sources.enabled}
        </label>
        <ErrorBox error={m.error} />
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="submit" className="btn primary" disabled={m.isPending}>
            {source ? s.common.save : s.common.create}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The last path segment of a repository URL or path, which is what people recognise it by. */
function repoName(repo: string): string {
  const trimmed = repo.replace(/\/+$/, "").replace(/\.git$/, "");
  return trimmed.split(/[/:]/).pop() || repo;
}

function SourceState({ src }: { src: ConfigSource }) {
  if (src.syncing) return <Pill view={{ tone: "info", icon: "↻", label: s.settings.sources.syncing }} />;
  if (src.lastError) return <Pill view={{ tone: "bad", icon: "✕", label: s.settings.sources.syncFailed }} title={src.lastError} />;
  if (!src.lastSyncAt) return <Pill view={{ tone: "neutral", icon: "○", label: s.settings.sources.neverSynced }} />;
  return null;
}

/** "2 sources, all synced 3 minutes ago", or what is wrong instead. */
function SourcesStatus({ items }: { items: readonly ConfigSource[] }) {
  if (items.length === 0) return <StatusLine tone="neutral" headline={s.settings.sources.empty} />;
  const failed = items.filter((x) => x.lastError && !x.syncing).length;
  const syncing = items.some((x) => x.syncing);
  const unsynced = items.filter((x) => !x.lastSyncAt).length;
  const headline = s.settings.sources.count(items.length);
  if (failed > 0) return <StatusLine tone="bad" headline={headline} facts={[s.settings.sources.failedCount(failed)]} />;
  if (syncing) return <StatusLine tone="info" headline={headline} facts={[s.settings.sources.syncingNow]} />;
  if (unsynced > 0) return <StatusLine tone="warn" headline={headline} facts={[s.settings.sources.unsyncedCount(unsynced)]} />;
  // The oldest sync is the one "all synced" can honestly claim.
  const oldest = items.map((x) => x.lastSyncAt!).reduce((a, x) => (Date.parse(x) < Date.parse(a) ? x : a));
  return <StatusLine tone="ok" headline={headline} facts={[s.settings.sources.allSynced(formatAgo(oldest))]} />;
}

export function SourcesPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    ...sourcesQuery(),
    // A sync runs in the background and has no event; poll only while one is running.
    refetchInterval: (query) => (query.state.data?.some((x) => x.syncing) ? 1500 : false),
  });
  const [editing, setEditing] = useState<ConfigSource | "new" | null>(null);
  const [deleting, setDeleting] = useState<ConfigSource | null>(null);
  const requested = useRef(new Set<string>());

  const sync = useMutation({
    mutationFn: (name: string) => unwrap(client.POST("/config/sources/{name}/sync", { params: { path: { name } } })),
    onMutate: (name) => {
      requested.current.add(name);
    },
    onSuccess: (src) => qc.setQueryData<ConfigSource[]>(qk.sources(), (list) => list?.map((x) => (x.name === src.name ? src : x))),
  });
  const del = useMutation({
    mutationFn: (name: string) => unwrap(client.DELETE("/config/sources/{name}", { params: { path: { name } } })),
    onSuccess: () => {
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: qk.sources() });
      void qc.invalidateQueries({ queryKey: qk.ownership() });
    },
  });

  // Report the outcome of syncs started here once they stop running.
  useEffect(() => {
    for (const src of q.data ?? []) {
      if (!requested.current.has(src.name) || src.syncing) continue;
      requested.current.delete(src.name);
      if (src.lastError) toast.error(`${s.settings.sources.syncFailed}: ${src.lastError}`);
      else toast.success(s.settings.sources.syncDone);
      void qc.invalidateQueries({ queryKey: qk.ownership() });
      void qc.invalidateQueries({ queryKey: qk.resourcesAll() });
      void qc.invalidateQueries({ queryKey: qk.policies() });
    }
  }, [q.data, toast, qc]);

  return (
    <div className="stack">
      <Async q={q}>
        {(items) => (
          <>
            <div className="row between">
              <SourcesStatus items={items} />
              <button type="button" className="btn primary" onClick={() => setEditing("new")}>
                {s.settings.sources.add}
              </button>
            </div>
            <ErrorBox error={sync.error} />
            {items.length > 0 && (
              <ItemList label={s.settings.tabs.sources}>
                {items.map((src) => (
                  <ItemRow
                    key={src.name}
                    title={src.name}
                    badges={<SourceState src={src} />}
                    meta={
                      <>
                        <span title={src.repo}>{repoName(src.repo)}</span>
                        <span>{src.lastSyncAt ? s.settings.sources.syncedAgo(formatAgo(src.lastSyncAt)) : s.settings.sources.neverSynced}</span>
                        {!src.enabled && <span>{s.settings.sources.disabled}</span>}
                        {src.lastError && !src.syncing && <span className="error-text">{src.lastError}</span>}
                      </>
                    }
                    actions={
                      <>
                        <button type="button" className="btn small" disabled={src.syncing || sync.isPending} onClick={() => sync.mutate(src.name)}>
                          {s.settings.sources.sync}
                        </button>
                        <ActionMenu
                          compact
                          items={[
                            { key: "edit", label: s.common.edit, onSelect: () => setEditing(src) },
                            { key: "delete", label: s.common.delete, danger: true, onSelect: () => setDeleting(src) },
                          ]}
                        />
                      </>
                    }
                    details={
                      <dl className="kv">
                        <dt>{s.settings.sources.repo}</dt>
                        <dd>
                          <code>{src.repo}</code>
                        </dd>
                        <dt>{s.settings.sources.branch}</dt>
                        <dd>{src.branch}</dd>
                        <dt>{s.settings.sources.path}</dt>
                        <dd>
                          <code>{src.path}</code>
                        </dd>
                        <dt>{s.settings.sources.interval}</dt>
                        <dd>{src.interval}</dd>
                        <dt>{s.settings.sources.lastCommit}</dt>
                        <dd>
                          <code title={src.lastCommit}>{src.lastCommit ? shortVersion(src.lastCommit) : "-"}</code>
                        </dd>
                        <dt>{s.settings.sources.lastSync}</dt>
                        <dd>{src.lastSyncAt ? formatDateTime(src.lastSyncAt) : s.settings.sources.neverSynced}</dd>
                      </dl>
                    }
                  />
                ))}
              </ItemList>
            )}
          </>
        )}
      </Async>
      <About>{s.settings.sources.help}</About>
      {editing && <SourceDialog source={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmDialog
          title={s.common.delete}
          confirmLabel={s.common.delete}
          body={s.settings.sources.confirmDelete(deleting.name)}
          danger
          busy={del.isPending}
          error={del.error}
          onClose={() => setDeleting(null)}
          onConfirm={() => del.mutate(deleting.name)}
        />
      )}
    </div>
  );
}
