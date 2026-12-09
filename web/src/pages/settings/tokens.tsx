import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { client, unwrap } from "../../api/client";
import { qk, tokensQuery } from "../../api/queries";
import type { Token, TokenCreated, TokenScope } from "../../api/types";
import { ActionMenu } from "../../components/action-menu";
import { ConfirmDialog, Dialog } from "../../components/dialog";
import { StatusLine } from "../../components/status-line";
import { useToast } from "../../components/toast";
import { Async, ErrorBox, Field, Pill, Tag } from "../../components/ui";
import { formatDateTime, formatTime } from "../../lib/format";
import { formatAgo } from "../../lib/relative";
import { s } from "../../strings";
import { About, ItemList, ItemRow } from "./rows";

// The least privileged scope is the default; admin is an explicit choice.
const DEFAULT_SCOPE: TokenScope = "ingest";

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
    <Dialog title={s.settings.tokens.create} onClose={onClose} dirty={name !== "" || scope !== DEFAULT_SCOPE} pending={m.isPending}>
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

function ShownOnce({ token, onClose }: { token: TokenCreated; onClose: () => void }) {
  const toast = useToast();
  return (
    <Dialog title={s.settings.tokens.tokenValue} onClose={onClose} footer={<button type="button" className="btn primary" onClick={onClose}>{s.common.close}</button>}>
      <div className="stack">
        <div className="banner warn">{s.settings.tokens.shownOnce}</div>
        <pre className="block" data-testid="token-value">
          {token.token}
        </pre>
        <div>
          <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(token.token).then(() => toast.success(s.common.copied))}>
            {s.common.copy}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function TokenRow({ token, onRevoke }: { token: Token; onRevoke?: (t: Token) => void }) {
  return (
    <ItemRow
      title={token.name}
      badges={
        <>
          <Tag>{token.scope}</Tag>
          {token.revokedAt && <Pill view={{ tone: "neutral", icon: "–", label: s.settings.tokens.revoked }} title={formatDateTime(token.revokedAt)} />}
        </>
      }
      meta={
        <>
          <span title={formatDateTime(token.createdAt)}>
            {s.settings.tokens.created} {formatTime(token.createdAt)}
          </span>
          <span title={token.lastUsedAt ? formatDateTime(token.lastUsedAt) : undefined}>
            {s.settings.tokens.lastUsed} {token.lastUsedAt ? formatAgo(token.lastUsedAt) : s.settings.tokens.neverUsed}
          </span>
        </>
      }
      actions={onRevoke && <ActionMenu compact items={[{ key: "revoke", label: s.settings.tokens.revoke, danger: true, onSelect: () => onRevoke(token) }]} />}
    />
  );
}

export function TokensPanel() {
  const q = useQuery(tokensQuery());
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<TokenCreated | null>(null);
  const [revoking, setRevoking] = useState<Token | null>(null);
  const revoke = useMutation({
    mutationFn: (id: number) => unwrap(client.DELETE("/tokens/{id}", { params: { path: { id } } })),
    onSuccess: () => {
      setRevoking(null);
      void qc.invalidateQueries({ queryKey: qk.tokens() });
    },
  });
  return (
    <div className="stack">
      <Async q={q}>
        {(items) => {
          const active = items.filter((t) => !t.revokedAt);
          const revoked = items.filter((t) => t.revokedAt);
          const unused = active.filter((t) => !t.lastUsedAt).length;
          return (
            <>
              <div className="row between">
                {active.length === 0 ? (
                  <StatusLine tone="neutral" headline={s.settings.tokens.empty} />
                ) : (
                  <StatusLine tone="ok" headline={s.settings.tokens.count(active.length)} facts={unused > 0 ? [s.settings.tokens.unusedCount(unused)] : []} />
                )}
                <button type="button" className="btn primary" onClick={() => setCreating(true)}>
                  {s.settings.tokens.create}
                </button>
              </div>
              {active.length > 0 && (
                <ItemList label={s.settings.tabs.tokens}>
                  {active.map((t) => (
                    <TokenRow key={t.id} token={t} onRevoke={setRevoking} />
                  ))}
                </ItemList>
              )}
              {revoked.length > 0 && (
                <details className="disclosure">
                  <summary>{s.settings.tokens.revokedGroup(revoked.length)}</summary>
                  <div className="disclosure-body">
                    <ItemList label={s.settings.tokens.revoked}>
                      {revoked.map((t) => (
                        <TokenRow key={t.id} token={t} />
                      ))}
                    </ItemList>
                  </div>
                </details>
              )}
            </>
          );
        }}
      </Async>
      <About>{s.settings.tokens.help}</About>
      {creating && (
        <CreateDialog
          onClose={() => setCreating(false)}
          onCreated={(t) => {
            setCreating(false);
            setShown(t);
            void qc.invalidateQueries({ queryKey: qk.tokens() });
          }}
        />
      )}
      {shown && <ShownOnce token={shown} onClose={() => setShown(null)} />}
      {revoking && (
        <ConfirmDialog
          title={s.settings.tokens.revoke}
          confirmLabel={s.settings.tokens.revoke}
          body={s.settings.tokens.confirmRevoke(revoking.name)}
          danger
          busy={revoke.isPending}
          error={revoke.error}
          onClose={() => setRevoking(null)}
          onConfirm={() => revoke.mutate(revoking.id)}
        />
      )}
    </div>
  );
}
