import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { client, unwrap } from "../../api/client";
import { locksQuery, qk } from "../../api/queries";
import type { LockInfo } from "../../api/types";
import { ActionMenu } from "../../components/action-menu";
import { ConfirmDialog } from "../../components/dialog";
import { StatusLine } from "../../components/status-line";
import { Async } from "../../components/ui";
import { formatDateTime, formatTime } from "../../lib/format";
import { s } from "../../strings";
import { About, ItemList, ItemRow } from "./rows";

export function LocksPanel() {
  const q = useQuery(locksQuery());
  const qc = useQueryClient();
  const [target, setTarget] = useState<LockInfo | null>(null);
  const release = useMutation({
    // Lock names contain slashes; openapi-fetch percent-encodes path params.
    mutationFn: (name: string) => unwrap(client.DELETE("/locks/{name}", { params: { path: { name } } })),
    onSuccess: () => {
      setTarget(null);
      void qc.invalidateQueries({ queryKey: qk.locks() });
    },
  });
  return (
    <div className="stack">
      <Async q={q}>
        {(items) => (
          <>
            {items.length === 0 ? (
              <StatusLine tone="ok" headline={s.settings.locks.none} />
            ) : (
              <StatusLine tone="info" headline={s.settings.locks.count(items.length)} />
            )}
            {items.length > 0 && (
              <ItemList label={s.settings.tabs.locks}>
                {items.map((l) => (
                  <ItemRow
                    key={l.name}
                    title={<code>{l.name}</code>}
                    meta={<span title={formatDateTime(l.expiresAt)}>{s.settings.locks.expiresAt(formatTime(l.expiresAt))}</span>}
                    actions={<ActionMenu compact items={[{ key: "release", label: s.settings.locks.release, danger: true, onSelect: () => setTarget(l) }]} />}
                    details={
                      <dl className="kv">
                        <dt>{s.settings.locks.owner}</dt>
                        <dd>
                          <code>{l.owner}</code>
                        </dd>
                        <dt>{s.settings.locks.acquired}</dt>
                        <dd>{formatDateTime(l.acquiredAt)}</dd>
                        <dt>{s.settings.locks.expires}</dt>
                        <dd>{formatDateTime(l.expiresAt)}</dd>
                      </dl>
                    }
                  />
                ))}
              </ItemList>
            )}
          </>
        )}
      </Async>
      <About>{s.settings.locks.help}</About>
      {target && (
        <ConfirmDialog
          title={s.settings.locks.release}
          confirmLabel={s.settings.locks.release}
          body={s.settings.locks.confirmRelease(target.name)}
          danger
          busy={release.isPending}
          error={release.error}
          onClose={() => setTarget(null)}
          onConfirm={() => release.mutate(target.name)}
        />
      )}
    </div>
  );
}
