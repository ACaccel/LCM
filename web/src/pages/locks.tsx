import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { client, unwrap } from "../api/client";
import { locksQuery, qk } from "../api/queries";
import type { LockInfo } from "../api/types";
import { ConfirmDialog } from "../components/confirm-dialog";
import { Time } from "../components/time";
import { useToast } from "../components/toast";
import { formatAbsolute } from "../lib/time";
import { s } from "../strings";

/**
 * The locks held now, as one folded line for the bottom of the run list.
 * Opening it lists them; releasing one by force asks first, because a holder
 * that is still running may then act at the same time as the next one.
 * `fold` is undefined while there is nothing to show; `none` is the quiet
 * line for "no locks held".
 */
export function useLocks(): { fold?: { summary: ReactNode; content: ReactNode }; none: boolean; dialog: ReactNode } {
  const q = useQuery(locksQuery());
  const qc = useQueryClient();
  const toast = useToast();
  const [target, setTarget] = useState<LockInfo | null>(null);
  const release = useMutation({
    // Lock names contain slashes; openapi-fetch percent-encodes path params.
    mutationFn: (name: string) => unwrap(client.DELETE("/locks/{name}", { params: { path: { name } } })),
    onSuccess: (_d, name) => {
      setTarget(null);
      toast.success(s.automation.locks.released(name));
      void qc.invalidateQueries({ queryKey: qk.locks() });
    },
  });
  const locks = q.data ?? [];
  const l = s.automation.locks;
  const dialog = target && (
    <ConfirmDialog
      title={l.title(target.name)}
      tier="preview"
      confirmLabel={l.confirm}
      body={l.body(target.name)}
      danger
      busy={release.isPending}
      error={release.error}
      onClose={() => setTarget(null)}
      onConfirm={() => release.mutate(target.name)}
    />
  );
  if (locks.length === 0) return { none: q.isSuccess, dialog };
  const first = locks[0]!;
  const text = [l.holder(first.name, first.owner), l.expiresAt(formatAbsolute(first.expiresAt))].join(s.punct.comma);
  const summary = locks.length === 1 ? l.summary(1, text) : l.summary(locks.length, locks.map((x) => x.name).join(s.punct.list));
  return {
    none: false,
    dialog,
    fold: {
      summary,
      content: (
        <table className="t au-locks">
          <thead>
            <tr>
              <th>{l.name}</th>
              <th>{l.owner}</th>
              <th>{l.acquired}</th>
              <th>{l.expires}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {locks.map((lock) => (
              <tr key={lock.name}>
                <td>
                  <code>{lock.name}</code>
                </td>
                <td>
                  <code>{lock.owner}</code>
                </td>
                <td>
                  <Time at={lock.acquiredAt} />
                </td>
                <td>
                  <Time at={lock.expiresAt} />
                </td>
                <td className="right">
                  <button type="button" className="btn small danger" onClick={() => setTarget(lock)}>
                    {l.release}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ),
    },
  };
}
