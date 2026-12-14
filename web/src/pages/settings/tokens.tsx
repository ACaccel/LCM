import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { useSearchParams } from "react-router";
import { client, unwrap } from "../../api/client";
import { qk, tokensQuery } from "../../api/queries";
import type { Token, TokenCreated, TokenScope } from "../../api/types";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { Dialog } from "../../components/dialog";
import { EmptyState } from "../../components/empty-state";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { Async, ErrorBox, Field } from "../../components/ui";
import { formatDateTime } from "../../lib/format";
import { s } from "../../strings";
import { CopyButton } from "./copy-button";

// The least privileged scope is the default; admin is an explicit choice.
const DEFAULT_SCOPE: TokenScope = "ingest";

const scopeText = (scope: TokenScope) => (scope === "admin" ? s.settings.tokens.scopeAdmin : s.settings.tokens.scopeIngest);

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (t: TokenCreated) => void }) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<TokenScope>(DEFAULT_SCOPE);
  const m = useMutation({
    mutationFn: () => unwrap(client.POST("/tokens", { body: { name: name.trim(), scope } })),
    onSuccess: onCreated,
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    m.mutate();
  }
  return (
    <Dialog title={s.settings.tokens.createTitle} onClose={onClose} dirty={name !== "" || scope !== DEFAULT_SCOPE} pending={m.isPending}>
      <form className="stack" onSubmit={submit}>
        <Field label={s.settings.tokens.name} htmlFor="tok-name">
          <input id="tok-name" type="text" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} required data-autofocus />
        </Field>
        <Field label={s.settings.tokens.scope} htmlFor="tok-scope">
          <select id="tok-scope" value={scope} onChange={(e) => setScope(e.target.value as TokenScope)}>
            <option value="admin">{s.settings.tokens.scopeAdmin}</option>
            <option value="ingest">{s.settings.tokens.scopeIngest}</option>
          </select>
        </Field>
        <ErrorBox error={m.error} />
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="submit" className="btn primary" disabled={m.isPending || !name.trim()}>
            {s.common.create}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The token's value, shown once: after the dialog closes the server cannot give it again. */
function ShownOnce({ token, onClose }: { token: TokenCreated; onClose: () => void }) {
  return (
    <Dialog
      title={s.settings.tokens.createdTitle(token.name)}
      onClose={onClose}
      footer={
        <button type="button" className="btn primary" onClick={onClose}>
          {s.settings.tokens.copiedClose}
        </button>
      }
    >
      <div className="stack">
        <Banner tone="warn">{s.settings.tokens.shownOnce}</Banner>
        <div className="set-secret">
          <input type="text" readOnly value={token.token} aria-label={s.settings.tokens.tokenValue} data-testid="token-value" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={token.token} />
        </div>
        <dl className="set-facts">
          <dt>{s.settings.tokens.scope}</dt>
          <dd>{scopeText(token.scope)}</dd>
          <dt>{s.settings.tokens.revokeLabel}</dt>
          <dd>{s.settings.tokens.revokeAnytime}</dd>
        </dl>
      </div>
    </Dialog>
  );
}

function TokenTable({ items, onRevoke }: { items: readonly Token[]; onRevoke?: (t: Token) => void }) {
  return (
    <table className="t" aria-label={s.settings.tabs.tokens}>
      <thead>
        <tr>
          <th>{s.common.status}</th>
          <th>{s.settings.tokens.name}</th>
          <th>{s.settings.tokens.scope}</th>
          <th>{s.settings.tokens.created}</th>
          <th>{s.settings.tokens.lastUsed}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {items.map((t) => (
          <tr key={t.id} className={t.revokedAt ? "dim" : undefined}>
            <td className="st-col">
              {t.revokedAt ? <StatusBadge tone="off" label={s.settings.tokens.revoked} title={formatDateTime(t.revokedAt)} /> : <StatusBadge tone="ok" label={s.settings.tokens.active} />}
            </td>
            <td className="name">{t.name}</td>
            <td>{scopeText(t.scope)}</td>
            <td className="small">
              <Time at={t.createdAt} />
            </td>
            <td className="small">{t.lastUsedAt ? <Time at={t.lastUsedAt} /> : <span className="muted">{s.settings.tokens.neverUsed}</span>}</td>
            <td className="right">
              {onRevoke && (
                <button type="button" className="btn small" aria-label={s.settings.tokens.revokeNamed(t.name)} onClick={() => onRevoke(t)}>
                  {s.settings.tokens.revoke}
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** API tokens: the active ones in a table, the revoked ones folded, a created token's value shown once, and a revoke that needs its confirmation. */
export function TokensPanel() {
  const q = useQuery(tokensQuery());
  const qc = useQueryClient();
  // A link from the endpoint list opens the dialog with `?create`.
  const [params, setParams] = useSearchParams();
  const [clicked, setCreating] = useState(false);
  const creating = clicked || params.has("create");
  const [shown, setShown] = useState<TokenCreated | null>(null);
  const [revoking, setRevoking] = useState<Token | null>(null);
  const revoke = useMutation({
    mutationFn: (id: number) => unwrap(client.DELETE("/tokens/{id}", { params: { path: { id } } })),
    onSuccess: () => {
      setRevoking(null);
      void qc.invalidateQueries({ queryKey: qk.tokens() });
    },
  });
  function closeCreate() {
    setCreating(false);
    if (params.has("create")) {
      const next = new URLSearchParams(params);
      next.delete("create");
      setParams(next, { replace: true });
    }
  }
  return (
    <>
      <Async q={q}>
        {(items) => {
          const active = items.filter((t) => !t.revokedAt);
          const revoked = items.filter((t) => t.revokedAt);
          return (
            <Card
              title={s.settings.tokens.title}
              note={s.settings.tokens.about}
              right={
                <button type="button" className="btn primary" onClick={() => setCreating(true)}>
                  {s.settings.tokens.create}
                </button>
              }
              flush={active.length > 0}
              fold={revoked.length > 0 ? { summary: s.settings.tokens.revokedGroup(revoked.length), content: <TokenTable items={revoked} /> } : undefined}
            >
              {active.length > 0 ? <TokenTable items={active} onRevoke={setRevoking} /> : <EmptyState title={s.settings.tokens.empty} hint={s.settings.tokens.emptyHint} />}
            </Card>
          );
        }}
      </Async>
      {creating && (
        <CreateDialog
          onClose={closeCreate}
          onCreated={(t) => {
            closeCreate();
            setShown(t);
            void qc.invalidateQueries({ queryKey: qk.tokens() });
          }}
        />
      )}
      {shown && <ShownOnce token={shown} onClose={() => setShown(null)} />}
      {revoking && (
        <ConfirmDialog
          title={s.settings.tokens.revokeTitle(revoking.name)}
          tier="preview"
          confirmLabel={s.settings.tokens.revokeConfirm}
          body={s.settings.tokens.confirmRevoke(revoking.name)}
          danger
          busy={revoke.isPending}
          error={revoke.error}
          onClose={() => setRevoking(null)}
          onConfirm={() => revoke.mutate(revoking.id)}
        />
      )}
    </>
  );
}
