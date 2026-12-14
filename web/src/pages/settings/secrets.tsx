import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { client, unwrap } from "../../api/client";
import { qk, secretsQuery } from "../../api/queries";
import type { Secret, SecretReference } from "../../api/types";
import { Card } from "../../components/card";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { Dialog } from "../../components/dialog";
import { EmptyState } from "../../components/empty-state";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { Async, ErrorBox, Field } from "../../components/ui";
import { protectedSettings, secretError } from "../../lib/secret-errors";
import { s } from "../../strings";

const NAME_PATTERN = "[A-Za-z0-9][A-Za-z0-9._\\-]{0,63}";
const NAME_RE = new RegExp(`^${NAME_PATTERN}$`);

const t = () => s.settings.secrets;

/** Where a document that names a secret is edited; connections have no page of their own. */
function refPath(r: SecretReference): string | null {
  switch (r.kind) {
    case "policy":
      return `/automation/policies/${encodeURIComponent(r.name)}`;
    case "module":
      return `/automation/modules/${encodeURIComponent(r.name)}`;
    case "resource":
      return `/resources/${encodeURIComponent(r.name)}`;
    default:
      return null;
  }
}

function References({ refs }: { refs: readonly SecretReference[] }) {
  if (refs.length === 0) return <span className="muted">{t().usedByNothing}</span>;
  return (
    <ul className="secret-refs">
      {refs.map((r) => {
        const path = refPath(r);
        const label = t().usedByLabel(t().kinds[r.kind] ?? r.kind, r.name);
        return <li key={`${r.kind}:${r.name}`}>{path ? <Link to={path}>{label}</Link> : label}</li>;
      })}
    </ul>
  );
}

/** The password field that confirms a change; the console keeps it in memory only until the request is sent. */
function PasswordField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={t().password} hint={t().passwordHint} htmlFor={id}>
      <input id={id} type="password" name="account-password" autoComplete="current-password" value={value} onChange={(e) => onChange(e.target.value)} required />
    </Field>
  );
}

/**
 * Creates a secret or replaces the value of one. The value field is a
 * password field that never autocompletes, and nothing the user typed
 * survives the dialog: the server cannot give a value back either.
 */
function WriteDialog({ existing, names, initialName, onClose, onDone }: { existing?: Secret; names: ReadonlySet<string>; initialName: string; onClose: () => void; onDone: () => void }) {
  const replacing = existing !== undefined && existing.state !== "missing";
  const [name, setName] = useState(existing?.name ?? initialName);
  const [value, setValue] = useState("");
  const [password, setPassword] = useState("");
  const m = useMutation({
    mutationFn: () => unwrap(client.PUT("/secrets/{name}", { params: { path: { name } }, body: { value, password } })),
    onSuccess: onDone,
  });
  const taken = !existing && names.has(name);
  const valid = NAME_RE.test(name) && value.trim() !== "" && password !== "" && !taken;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (valid) m.mutate();
  }
  const title = replacing ? t().replaceTitle(name) : existing ? t().createMissingNamed(name) : t().createTitle;
  return (
    <Dialog title={title} onClose={onClose} dirty={value !== "" || password !== ""} pending={m.isPending}>
      <form className="stack" onSubmit={submit} autoComplete="off">
        <Field label={t().name} hint={t().nameHint} htmlFor="secret-name">
          <input
            id="secret-name"
            type="text"
            name="secret-name"
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
            pattern={NAME_PATTERN}
            value={name}
            readOnly={existing !== undefined}
            onChange={(e) => setName(e.target.value)}
            required
            data-autofocus={existing === undefined ? true : undefined}
          />
        </Field>
        {taken && <p className="error-text">{t().nameTaken}</p>}
        <Field label={t().value} hint={t().valueHint} htmlFor="secret-value">
          <input
            id="secret-value"
            type="password"
            name="secret-value"
            autoComplete="off"
            spellCheck={false}
            data-1p-ignore="true"
            data-lpignore="true"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            required
            data-autofocus={existing !== undefined ? true : undefined}
          />
        </Field>
        <PasswordField id="secret-account-password" value={password} onChange={setPassword} />
        <ErrorBox error={secretError(m.error)} />
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="submit" className="btn primary" disabled={m.isPending || !valid}>
            {t().save}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDialog({ secret, onClose, onDone }: { secret: Secret; onClose: () => void; onDone: () => void }) {
  const used = secret.usedBy.length > 0;
  const [password, setPassword] = useState("");
  const m = useMutation({
    mutationFn: (reason: string) =>
      unwrap(client.DELETE("/secrets/{name}", { params: { path: { name: secret.name } }, body: { password, force: used, ...(used && reason ? { reason } : {}) } })),
    onSuccess: onDone,
  });
  return (
    <ConfirmDialog
      title={t().deleteTitle(secret.name)}
      tier={used ? "typed" : "preview"}
      typedName={used ? secret.name : undefined}
      confirmLabel={t().deleteConfirm}
      danger
      busy={m.isPending}
      disabled={password === ""}
      error={secretError(m.error)}
      body={
        <div className="stack">
          <p>{used ? t().confirmDeleteUsed(secret.name, secret.usedBy.length) : t().confirmDelete(secret.name)}</p>
          {used && <References refs={secret.usedBy} />}
          <PasswordField id="secret-delete-password" value={password} onChange={setPassword} />
        </div>
      }
      onClose={onClose}
      onConfirm={({ reason }) => m.mutate(reason)}
    />
  );
}

function StatusCell({ secret }: { secret: Secret }) {
  if (secret.protected) {
    return (
      <>
        <StatusBadge tone="info" label={t().protected} title={t().protectedWhy(protectedSettings(secret.protectedBy))} />
        <span className="set-note">{t().protectedWhy(protectedSettings(secret.protectedBy))}</span>
      </>
    );
  }
  if (secret.state === "missing") {
    return (
      <>
        <StatusBadge tone="warn" label={t().states["missing"]} />
        <span className="set-note">{t().missingWhy}</span>
      </>
    );
  }
  if (secret.state === "unusable") {
    return (
      <>
        <StatusBadge tone="bad" label={t().states["unusable"]} />
        {secret.problem && <span className="set-note">{t().problems[secret.problem] ?? ""}</span>}
      </>
    );
  }
  if (secret.source === "environment") {
    return (
      <>
        <StatusBadge tone="ok" label={t().environment} />
        <span className="set-note">{t().environmentWhy}</span>
      </>
    );
  }
  return <StatusBadge tone="ok" label={t().states["set"]} />;
}

function SecretTable({ items, onReplace, onDelete }: { items: readonly Secret[]; onReplace: (s: Secret) => void; onDelete: (s: Secret) => void }) {
  return (
    <table className="t" aria-label={t().title}>
      <thead>
        <tr>
          <th>{t().heads.name}</th>
          <th>{t().heads.usedBy}</th>
          <th>{t().heads.modified}</th>
          <th>{t().heads.status}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {items.map((x) => {
          const readOnly = x.protected || x.source === "environment";
          return (
            <tr key={x.name}>
              <td className="name">
                <code>{x.name}</code>
              </td>
              <td className="small">
                <References refs={x.usedBy} />
              </td>
              <td className="small">{x.modified ? <Time at={x.modified} /> : <span className="muted">-</span>}</td>
              <td>
                <StatusCell secret={x} />
              </td>
              <td className="right">
                {!readOnly && (
                  <span className="set-acts">
                    <button type="button" className="btn small" aria-label={x.state === "missing" ? t().createMissingNamed(x.name) : t().replaceNamed(x.name)} onClick={() => onReplace(x)}>
                      {x.state === "missing" ? t().createMissing : t().replace}
                    </button>
                    {x.state !== "missing" && (
                      <button type="button" className="btn small" aria-label={t().deleteNamed(x.name)} onClick={() => onDelete(x)}>
                        {t().delete}
                      </button>
                    )}
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

type Dialogs = { kind: "create"; name: string } | { kind: "replace"; secret: Secret } | { kind: "delete"; secret: Secret };

/**
 * Secrets by name: where each is used, when it changed and who manages it.
 * Values are write-only: the console can create, replace and delete a secret
 * after the account password is asked for again, but never shows one. Secrets
 * that the server's own settings name stay on the host.
 */
export function SecretsPanel() {
  const q = useQuery(secretsQuery());
  const qc = useQueryClient();
  // A link from the policy editor opens the dialog with `?secret=new`.
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const fromLink = params.get("secret") === "new" ? { kind: "create" as const, name: params.get("name") ?? "" } : null;
  const open = dialog ?? fromLink;
  function close() {
    setDialog(null);
    if (params.has("secret")) {
      const next = new URLSearchParams(params);
      next.delete("secret");
      next.delete("name");
      setParams(next, { replace: true });
    }
  }
  function done() {
    close();
    void qc.invalidateQueries({ queryKey: qk.secrets() });
  }
  return (
    <>
      <Async q={q}>
        {(items) => (
          <Card
            title={t().title}
            note={t().about}
            right={
              <button type="button" className="btn primary" onClick={() => setDialog({ kind: "create", name: "" })}>
                {t().create}
              </button>
            }
            flush={items.length > 0}
          >
            {items.length > 0 ? (
              <SecretTable items={items} onReplace={(x) => setDialog({ kind: "replace", secret: x })} onDelete={(x) => setDialog({ kind: "delete", secret: x })} />
            ) : (
              <EmptyState title={t().empty} hint={t().emptyHint} />
            )}
          </Card>
        )}
      </Async>
      {open?.kind === "create" && <WriteDialog names={new Set(q.data?.map((x) => x.name))} initialName={open.name} onClose={close} onDone={done} />}
      {open?.kind === "replace" && <WriteDialog existing={open.secret} names={new Set()} initialName="" onClose={close} onDone={done} />}
      {open?.kind === "delete" && <DeleteDialog secret={open.secret} onClose={close} onDone={done} />}
    </>
  );
}
