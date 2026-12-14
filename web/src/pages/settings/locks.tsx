import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { client, unwrap } from "../../api/client";
import { locksQuery, qk } from "../../api/queries";
import type { LockInfo } from "../../api/types";
import { ConfirmDialog } from "../../components/dialog";
import { LogList, LogRow } from "../../components/log-list";
import { StatusLine } from "../../components/status-line";
import { Async } from "../../components/ui";
import { formatDateTime, formatTime } from "../../lib/format";
import { s } from "../../strings";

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
              <LogList
                label={s.settings.tabs.locks}
                columns="minmax(8em, 16em) auto auto auto auto"
                heads={[s.settings.locks.name, s.settings.locks.owner, s.settings.locks.acquired, s.settings.locks.expires, ""]}
                fit
              >
                {items.map((l) => (
                  <LogRow
                    key={l.name}
                    cells={[
                      <code key="n">{l.name}</code>,
                      <code key="o">{l.owner}</code>,
                      <span key="a" title={formatDateTime(l.acquiredAt)}>
                        {formatTime(l.acquiredAt)}
                      </span>,
                      <span key="e" title={formatDateTime(l.expiresAt)}>
                        {formatTime(l.expiresAt)}
                      </span>,
                      <button key="r" type="button" className="btn small danger" onClick={() => setTarget(l)}>
                        {s.settings.locks.release}
                      </button>,
                    ]}
                  />
                ))}
              </LogList>
            )}
          </>
        )}
      </Async>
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
