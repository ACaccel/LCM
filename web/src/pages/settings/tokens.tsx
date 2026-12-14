import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { client, unwrap } from "../../api/client";
import { qk, tokensQuery } from "../../api/queries";
import type { Token, TokenCreated, TokenScope } from "../../api/types";
import { ConfirmDialog, Dialog } from "../../components/dialog";
import { LogList, LogRow } from "../../components/log-list";
import { StatusLine } from "../../components/status-line";
import { useToast } from "../../components/toast";
import { Async, ErrorBox, Field, Pill, Tag } from "../../components/ui";
import { formatDateTime, formatTime } from "../../lib/format";
import { formatAgo } from "../../lib/relative";
import { s } from "../../strings";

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
    <Dialog
      title={s.settings.tokens.tokenValue}
      onClose={onClose}
      footer={
        <button type="button" className="btn primary" onClick={onClose}>
          {s.common.close}
        </button>
      }
    >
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

/** Name, scope, creation and last use in one row; an active token also carries its revoke button. */
function TokenRow({ token, onRevoke }: { token: Token; onRevoke?: (t: Token) => void }) {
  return (
    <LogRow
      cells={[
        <b key="n">{token.name}</b>,
        <Tag key="s" title={token.scope === "admin" ? s.settings.tokens.scopeAdmin : s.settings.tokens.scopeIngest}>
          {s.settings.tokens.scopeShort[token.scope]}
        </Tag>,
        <span key="c" title={formatDateTime(token.createdAt)}>
          {formatTime(token.createdAt)}
        </span>,
        token.revokedAt ? (
          <Pill
            key="l"
            view={{
              tone: "neutral",
              icon: "–",
              label: s.settings.tokens.revoked,
            }}
            title={formatDateTime(token.revokedAt)}
          />
        ) : (
          <span key="l" title={token.lastUsedAt ? formatDateTime(token.lastUsedAt) : undefined}>
            {token.lastUsedAt ? formatAgo(token.lastUsedAt) : s.settings.tokens.neverUsed}
          </span>
        ),
        onRevoke ? (
          <button key="r" type="button" className="btn small danger" onClick={() => onRevoke(token)}>
            {s.settings.tokens.revoke}
          </button>
        ) : null,
      ]}
    />
  );
}

function TokenList({ label, items, onRevoke }: { label: string; items: readonly Token[]; onRevoke?: (t: Token) => void }) {
  const heads = [s.settings.tokens.name, s.settings.tokens.scope, s.settings.tokens.created, s.settings.tokens.lastUsed, ""];
  return (
    <LogList label={label} columns="minmax(8em, 16em) auto auto auto auto" heads={heads} fit>
      {items.map((t) => (
        <TokenRow key={t.id} token={t} onRevoke={onRevoke} />
      ))}
    </LogList>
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
              <div className="row">
                {active.length === 0 ? (
                  <StatusLine tone="neutral" headline={s.settings.tokens.empty} />
                ) : (
                  <StatusLine tone="ok" headline={s.settings.tokens.count(active.length)} facts={unused > 0 ? [s.settings.tokens.unusedCount(unused)] : []} />
                )}
                <button type="button" className="btn primary" onClick={() => setCreating(true)}>
                  {s.settings.tokens.create}
                </button>
              </div>
              {active.length > 0 && <TokenList label={s.settings.tabs.tokens} items={active} onRevoke={setRevoking} />}
              {revoked.length > 0 && (
                <details className="disclosure">
                  <summary>{s.settings.tokens.revokedGroup(revoked.length)}</summary>
                  <div className="disclosure-body">
                    <TokenList label={s.settings.tokens.revoked} items={revoked} />
                  </div>
                </details>
              )}
            </>
          );
        }}
      </Async>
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
