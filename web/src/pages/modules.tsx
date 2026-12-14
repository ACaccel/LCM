import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { modulesQuery } from "../api/queries";
import { Card } from "../components/card";
import { Dialog } from "../components/dialog";
import { EmptyState } from "../components/empty-state";
import { Time } from "../components/time";
import { Async, Field } from "../components/ui";
import { s } from "../strings";

const NAME_RE = /^[a-z]([a-z0-9-]*[a-z0-9])?$/;

/** Asks for a name and opens the module page on a new, unsaved module of that name. */
export function CreateModuleDialog({ existing, onClose }: { existing: ReadonlySet<string>; onClose: () => void }) {
  const [name, setName] = useState("");
  const navigate = useNavigate();
  const problem = name && !NAME_RE.test(name) ? s.modules.newNameHelp : existing.has(name) ? s.modules.exists : "";
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name || problem) return;
    onClose();
    void navigate(`/automation/modules/${encodeURIComponent(name)}?new=1`);
  }
  return (
    <Dialog
      title={s.modules.createTitle}
      onClose={onClose}
      dirty={name !== ""}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="submit" form="module-create" className="btn primary" disabled={!name || !!problem}>
            {s.modules.createOpen}
          </button>
        </>
      }
    >
      <form id="module-create" className="stack" onSubmit={submit}>
        <Field label={s.modules.newName} htmlFor="m-name" hint={problem ? <span className="error-text">{problem}</span> : s.modules.newNameHelp}>
          <input id="m-name" type="text" value={name} onChange={(e) => setName(e.target.value)} data-autofocus required maxLength={63} />
        </Field>
      </form>
    </Dialog>
  );
}

/** The modules a policy can include: name, latest version, parameters and who changed it last. */
export function ModulesTab({ onCreate }: { onCreate: () => void }) {
  const q = useQuery(modulesQuery());
  return (
    <Async q={q}>
      {(items) =>
        items.length === 0 ? (
          <EmptyState title={s.modules.empty.title} hint={s.modules.empty.hint}>
            <button type="button" className="btn primary" onClick={onCreate}>
              {s.modules.create}
            </button>
          </EmptyState>
        ) : (
          <>
            <p className="muted">{s.modules.intro}</p>
            <Card flush>
              <table className="t au-table">
                <thead>
                  <tr>
                    <th>{s.modules.heads.name}</th>
                    <th>{s.modules.heads.version}</th>
                    <th>{s.modules.heads.params}</th>
                    <th>{s.modules.heads.updated}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((m) => (
                    <tr key={m.name}>
                      <td>
                        <Link className="name" to={`/automation/modules/${encodeURIComponent(m.name)}`}>
                          {m.name}
                        </Link>
                      </td>
                      <td>{s.modules.versionOf(m.version)}</td>
                      <td>{s.modules.paramCount(m.params.length)}</td>
                      <td>
                        <Time at={m.updatedAt} /> <span className="muted">{s.modules.updatedBy(m.updatedBy.name)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </>
        )
      }
    </Async>
  );
}
