import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { client, unwrap } from "../../api/client";
import { qk, sourcesQuery } from "../../api/queries";
import type { ConfigSource, ConfigSourceRequest } from "../../api/types";
import { ConfirmDialog, Dialog } from "../../components/dialog";
import { Card, CardGrid, Facts, StateLine } from "../../components/layout-blocks";
import { StatusLine } from "../../components/status-line";
import { useToast } from "../../components/toast";
import { Async, ErrorBox, Field } from "../../components/ui";
import { formatDateTime, formatDuration, shortVersion } from "../../lib/format";
import { formatAgo } from "../../lib/relative";
import { s } from "../../strings";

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
        ? unwrap(
            client.PUT("/config/sources/{name}", {
              params: { path: { name: source.name } },
              body: form,
            }),
          )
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

/** A Go duration such as 1m0s in the words the console uses elsewhere; anything else stays as written. */
function intervalText(interval: string): string {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(interval);
  if (!m || interval === "") return interval;
  return formatDuration((Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000);
}

function SourceState({ src }: { src: ConfigSource }) {
  if (src.syncing) return <StateLine tone="ok" value={s.settings.sources.syncing} />;
  if (src.lastError) return <StateLine tone="bad" value={s.settings.sources.syncFailed} help={src.lastError} />;
  if (!src.lastSyncAt) return <StateLine tone="warn" value={s.settings.sources.neverSynced} />;
  const synced = s.settings.sources.syncedAgo(formatAgo(src.lastSyncAt));
  return <StateLine tone={src.enabled ? "ok" : "idle"} value={src.enabled ? synced : s.settings.sources.disabled} help={src.enabled ? undefined : synced} />;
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
    mutationFn: (name: string) =>
      unwrap(
        client.POST("/config/sources/{name}/sync", {
          params: { path: { name } },
        }),
      ),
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
            <div className="row">
              <SourcesStatus items={items} />
              <button type="button" className="btn primary" onClick={() => setEditing("new")}>
                {s.settings.sources.add}
              </button>
            </div>
            <ErrorBox error={sync.error} />
            {items.length > 0 && (
              <div className="settings-cards">
                <CardGrid min={380}>
                  {items.map((src) => (
                    <Card key={src.name} title={src.name} about={<code>{src.repo}</code>} state={<SourceState src={src} />}>
                      <Facts
                        items={[
                          {
                            label: s.settings.sources.branch,
                            value: src.branch,
                          },
                          {
                            label: s.settings.sources.path,
                            value: <code>{src.path}</code>,
                          },
                          {
                            label: s.settings.sources.interval,
                            value: intervalText(src.interval),
                          },
                          {
                            label: s.settings.sources.lastSync,
                            value: src.lastSyncAt ? formatDateTime(src.lastSyncAt) : s.settings.sources.neverSynced,
                          },
                          {
                            label: s.settings.sources.lastCommit,
                            value: src.lastCommit ? <code title={src.lastCommit}>{shortVersion(src.lastCommit)}</code> : "-",
                          },
                        ]}
                      />
                      <div className="row card-buttons">
                        <button type="button" className="btn small" disabled={src.syncing || sync.isPending} onClick={() => sync.mutate(src.name)}>
                          {s.settings.sources.sync}
                        </button>
                        <button type="button" className="btn small" onClick={() => setEditing(src)}>
                          {s.common.edit}
                        </button>
                        <button type="button" className="btn small danger" onClick={() => setDeleting(src)}>
                          {s.common.delete}
                        </button>
                      </div>
                    </Card>
                  ))}
                </CardGrid>
              </div>
            )}
          </>
        )}
      </Async>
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
