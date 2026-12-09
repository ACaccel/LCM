import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { auditQuery } from "../api/queries";
import type { AuditFilter } from "../api/queries";
import type { AuditEntry } from "../api/types";
import { ChipFilter } from "../components/chip-filter";
import type { TimeRange } from "../components/range-switch";
import { Empty, ErrorBox, Field, Spinner, Tag } from "../components/ui";
import { formatDateTime, formatTime } from "../lib/format";
import { s } from "../strings";

const OUTCOME_TONE: Record<AuditEntry["outcome"], "ok" | "warn" | "bad"> = { ok: "ok", denied: "warn", error: "bad" };

/** Actions on resources record the resource's name as their target. */
const RESOURCE_ACTION = /^(service|machine|router)\./;

function Target({ entry }: { entry: AuditEntry }) {
  if (!entry.target) return null;
  if (RESOURCE_ACTION.test(entry.action) && !entry.target.includes(":")) return <Link to={`/resources/${encodeURIComponent(entry.target)}`}>{entry.target}</Link>;
  return <code>{entry.target}</code>;
}

function Details({ details }: { details: AuditEntry["details"] }) {
  if (Object.keys(details).length === 0) return null;
  return (
    <details className="audit-details">
      <summary>{s.audit.showDetails}</summary>
      <pre className="block">{JSON.stringify(details, null, 2)}</pre>
    </details>
  );
}

/**
 * The audit log: who did what to which object, in the shared time range.
 * Actor, action and target are filtered by the server; routine collection
 * entries of the security component are left out unless asked for. The
 * applied filters are in the URL (`actor`, `action`, `target`, `routine=1`).
 */
export function AuditTab({ range }: { range: TimeRange }) {
  const [params, setParams] = useSearchParams();
  const applied = {
    actor: params.get("actor") ?? "",
    action: params.get("action") ?? "",
    target: params.get("target") ?? "",
    routine: params.get("routine") === "1",
  };
  const filter: AuditFilter = {
    from: range.from,
    to: range.to,
    actor: applied.actor || undefined,
    action: applied.action || undefined,
    target: applied.target || undefined,
    hideRoutine: !applied.routine,
  };
  const q = useInfiniteQuery(auditQuery(filter));
  // The form keeps what was typed; only Apply moves it into the URL.
  const [form, setForm] = useState(applied);
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const active = applied.actor !== "" || applied.action !== "" || applied.target !== "" || applied.routine;

  function write(values: typeof applied) {
    const next = new URLSearchParams(params);
    for (const key of ["actor", "action", "target"] as const) {
      const v = values[key].trim();
      if (v) next.set(key, v);
      else next.delete(key);
    }
    if (values.routine) next.set("routine", "1");
    else next.delete("routine");
    setParams(next, { replace: true });
  }
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    write(form);
    // Close the popover so the result is visible on a narrow screen.
    const popover = e.currentTarget.closest("details");
    if (popover) popover.open = false;
  }
  function clear() {
    const empty = { actor: "", action: "", target: "", routine: false };
    setForm(empty);
    write(empty);
  }
  const field = (key: "actor" | "action" | "target") => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });

  return (
    <>
      <p className="meta">{s.audit.help}</p>
      <ChipFilter<string>
        label={s.audit.title}
        chips={[]}
        value=""
        onChange={() => undefined}
        moreActive={active}
        more={
          <form className="stack" onSubmit={apply}>
            <Field label={s.audit.actor} htmlFor="au-actor">
              <input id="au-actor" type="search" value={form.actor} onChange={field("actor")} />
            </Field>
            <Field label={s.audit.action} htmlFor="au-action">
              <input id="au-action" type="search" value={form.action} placeholder="service.deploy" title={s.audit.actionHint} onChange={field("action")} />
            </Field>
            <Field label={s.audit.target} htmlFor="au-target">
              <input id="au-target" type="search" value={form.target} onChange={field("target")} />
            </Field>
            <label className="check" title={s.audit.routineHelp}>
              <input type="checkbox" checked={form.routine} onChange={(e) => setForm({ ...form, routine: e.target.checked })} />
              {s.audit.showRoutine}
            </label>
            <div className="row">
              <button type="submit" className="btn primary">
                {s.common.confirm}
              </button>
              <button type="button" className="btn" onClick={clear}>
                {s.audit.clear}
              </button>
            </div>
          </form>
        }
      />
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && rows.length === 0 && <Empty>{s.audit.empty}</Empty>}
      {rows.length > 0 && (
        <ul className="audit-list">
          {rows.map((e) => (
            <li key={e.id} className="audit-row">
              <span className={`dot d-${OUTCOME_TONE[e.outcome]}`} aria-hidden="true" />
              <div className="main">
                <div>
                  <b>{e.actor.name}</b> <Tag>{s.audit.kinds[e.actor.kind] ?? e.actor.kind}</Tag> <code>{e.action}</code> <Target entry={e} />
                </div>
                <div className="meta sub" title={formatDateTime(e.time)}>
                  {formatTime(e.time)}
                  {e.outcome !== "ok" && ` · ${s.audit.outcomes[e.outcome] ?? e.outcome}`}
                </div>
                <Details details={e.details} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {q.hasNextPage && (
        <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {s.common.more}
        </button>
      )}
    </>
  );
}
