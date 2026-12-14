import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { client, unwrap } from "../../api/client";
import { qk, sessionsQuery } from "../../api/queries";
import type { Session } from "../../api/types";
import { Card } from "../../components/card";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { EmptyState } from "../../components/empty-state";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { useToast } from "../../components/toast";
import { Async } from "../../components/ui";
import { formatAbsolute, formatFull } from "../../lib/time";
import { s } from "../../strings";

type Pending = { kind: "one"; session: Session } | { kind: "others"; count: number };

/**
 * The sessions of the account: when each browser logged in and when it
 * expires, the one asking marked. The server stores nothing more about a
 * session, so nothing more is shown. Others can be ended one by one or all
 * at once; the current one ends by signing out.
 */
export function SessionsCard() {
  const q = useQuery(sessionsQuery());
  const qc = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState<Pending | null>(null);
  const done = () => {
    setPending(null);
    void qc.invalidateQueries({ queryKey: qk.sessions() });
  };
  const revokeOne = useMutation({
    mutationFn: (id: number) => unwrap(client.DELETE("/auth/sessions/{id}", { params: { path: { id } } })),
    onSuccess: () => {
      toast.success(s.settings.sessions.revoked);
      done();
    },
  });
  const revokeOthers = useMutation({
    mutationFn: () => unwrap(client.POST("/auth/revoke-other-sessions")),
    onSuccess: (r) => {
      toast.success(s.settings.sessions.revokedOthers(r.revoked));
      done();
    },
  });
  const busy = revokeOne.isPending || revokeOthers.isPending;
  return (
    <Async q={q}>
      {(items) => {
        const others = items.filter((x) => !x.current);
        return (
          <>
            <Card
              title={s.settings.sessions.title}
              note={s.settings.sessions.about}
              right={
                <button type="button" className="btn" disabled={others.length === 0} title={others.length === 0 ? s.settings.sessions.noOthers : undefined} onClick={() => setPending({ kind: "others", count: others.length })}>
                  {s.settings.sessions.revokeOthers}
                </button>
              }
              flush={items.length > 0}
            >
              {items.length === 0 ? (
                <EmptyState title={s.settings.sessions.empty} />
              ) : (
                <table className="t" aria-label={s.settings.sessions.title}>
                  <thead>
                    <tr>
                      <th>{s.settings.sessions.created}</th>
                      <th>{s.settings.sessions.expires}</th>
                      <th />
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((x) => (
                      <tr key={x.id}>
                        <td>
                          <Time at={x.createdAt} />
                        </td>
                        <td className="small">
                          <time dateTime={x.expiresAt} title={formatFull(x.expiresAt)}>{formatAbsolute(x.expiresAt)}</time>
                        </td>
                        <td>{x.current && <StatusBadge tone="info" label={s.settings.sessions.current} />}</td>
                        <td className="right">
                          {!x.current && (
                            <button type="button" className="btn small" aria-label={s.settings.sessions.revokeNamed(formatAbsolute(x.createdAt))} onClick={() => setPending({ kind: "one", session: x })}>
                              {s.settings.sessions.revoke}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            {pending?.kind === "one" && (
              <ConfirmDialog
                title={s.settings.sessions.revokeTitle}
                tier="preview"
                confirmLabel={s.settings.sessions.revoke}
                body={s.settings.sessions.revokeBody(formatAbsolute(pending.session.createdAt))}
                busy={busy}
                error={revokeOne.error}
                onClose={() => setPending(null)}
                onConfirm={() => revokeOne.mutate(pending.session.id)}
              />
            )}
            {pending?.kind === "others" && (
              <ConfirmDialog
                title={s.settings.sessions.revokeOthers}
                tier="preview"
                confirmLabel={s.settings.sessions.revokeOthers}
                body={s.settings.sessions.revokeOthersBody(pending.count)}
                busy={busy}
                error={revokeOthers.error}
                onClose={() => setPending(null)}
                onConfirm={() => revokeOthers.mutate()}
              />
            )}
          </>
        );
      }}
    </Async>
  );
}
