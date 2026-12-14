import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { client, unwrap } from "../../api/client";
import { policyStateQuery, qk } from "../../api/queries";
import type { StateEntry } from "../../api/types";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { Drawer } from "../../components/drawer";
import { EmptyState } from "../../components/empty-state";
import { Time } from "../../components/time";
import { useToast } from "../../components/toast";
import { Async } from "../../components/ui";
import { s } from "../../strings";

function DeleteDialog({ policy, entry, onClose }: { policy: string; entry: StateEntry; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => unwrap(client.DELETE("/policies/{p}/state/{key}", { params: { path: { p: policy, key: entry.key } } })),
    onSuccess: () => {
      toast.success(s.editor.state.deleted(entry.key));
      void qc.invalidateQueries({ queryKey: qk.policyState(policy) });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={s.editor.state.deleteTitle(entry.key)}
      tier="preview"
      confirmLabel={s.editor.state.deleteConfirm}
      body={s.editor.state.deleteBody(entry.key)}
      danger
      busy={m.isPending}
      error={m.error}
      onClose={onClose}
      onConfirm={() => m.mutate()}
    />
  );
}

/** The values a policy remembered between runs with its state nodes, listed with the means to delete one. */
export function StatePanel({ policy, onClose }: { policy: string; onClose: () => void }) {
  const q = useQuery(policyStateQuery(policy));
  const [deleting, setDeleting] = useState<StateEntry | null>(null);
  return (
    <>
      <Drawer title={s.editor.state.title} subtitle={policy} onClose={onClose}>
        <div className="stack">
          <p className="muted">{s.editor.state.intro}</p>
          <Async q={q}>
            {(entries) =>
              entries.length === 0 ? (
                <EmptyState title={s.editor.state.empty} />
              ) : (
                <ul className="plain-list au-state">
                  {entries.map((e) => (
                    <li key={e.key}>
                      <div className="row between">
                        <b>
                          <code>{e.key}</code>
                        </b>
                        <button type="button" className="btn small danger" onClick={() => setDeleting(e)}>
                          {s.editor.state.delete}
                        </button>
                      </div>
                      <pre className="block">{JSON.stringify(e.value, null, 2)}</pre>
                      <div className="muted small">
                        {s.editor.state.updated} <Time at={e.updatedAt} />
                      </div>
                    </li>
                  ))}
                </ul>
              )
            }
          </Async>
        </div>
      </Drawer>
      {deleting && <DeleteDialog policy={policy} entry={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}
