import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { auditQuery } from "../api/queries";
import type { AuditFilter } from "../api/queries";
import type { AuditEntry } from "../api/types";
import { ChipFilter } from "../components/chip-filter";
import { Facts } from "../components/layout-blocks";
import { LogList, LogRow } from "../components/log-list";
import type { TimeRange } from "../components/range-switch";
import { Empty, ErrorBox, Field, Pill, Spinner, Tag } from "../components/ui";
import { formatDateTime, formatTime } from "../lib/format";
import { s } from "../strings";

const OUTCOME_VIEW: Record<Exclude<AuditEntry["outcome"], "ok">, { tone: "warn" | "bad"; icon: string }> = {
  denied: { tone: "warn", icon: "▲" },
  error: { tone: "bad", icon: "✕" },
};

/** The action in words; a code nobody has named yet stays as it is. */
export function actionLabel(action: string): string {
  return s.audit.actions[action] ?? action;
}

/** The actions LCM's components write on a schedule; the server leaves them out unless asked, and in a run they fold into one row. */
const SYSTEM_ACTIONS: ReadonlySet<string> = new Set(["security.ingest", "security.observe", "security.traffic", "security.prune"]);

/** Entries in a row: the newest one stands for the run of identical system entries behind it. */
export interface AuditRow {
  entry: AuditEntry;
  count: number;
  /** Time of the oldest entry folded into the row. */
  since: string;
}

/**
 * Folds consecutive entries of the same system actor, action and outcome
 * into one row, so an hourly cleanup is one line with a count. A routine
 * action ignores its target (each ingested event has its own); other
 * system actions, such as runs started by a policy, fold only on the same target.
 */
export function foldAudit(entries: readonly AuditEntry[]): AuditRow[] {
  const rows: AuditRow[] = [];
  let last: AuditEntry | undefined;
  for (const entry of entries) {
    const same =
      last !== undefined &&
      entry.actor.kind === "system" &&
      last.actor.kind === "system" &&
      entry.actor.id === last.actor.id &&
      entry.action === last.action &&
      entry.outcome === last.outcome &&
      (SYSTEM_ACTIONS.has(entry.action) || entry.target === last.target);
    const row = rows.at(-1);
    if (same && row) {
      row.count += 1;
      row.since = entry.time;
    } else {
      rows.push({ entry, count: 1, since: entry.time });
    }
    last = entry;
  }
  return rows;
}

/** Actions on resources record the resource's name as their target. */
const RESOURCE_ACTION = /^(service|machine|router)\./;

/** Targets of other objects read `kind:name`; the kind is written out and the ones with a page link to it. */
const KIND_TARGET = /^([a-z]+):(.+)$/;

function Target({ entry }: { entry: AuditEntry }) {
  if (!entry.target) return null;
  if (RESOURCE_ACTION.test(entry.action) && !entry.target.includes(":"))
    return <Link to={`/resources/${encodeURIComponent(entry.target)}`}>{entry.target}</Link>;
  const m = KIND_TARGET.exec(entry.target);
  const kind = m ? s.audit.targetKinds[m[1]!] : undefined;
  if (!m || !kind) return <code>{entry.target}</code>;
  const name = m[2]!;
  const path = m[1] === "policy" ? `/automation/policies/${encodeURIComponent(name)}` : m[1] === "run" ? `/automation/runs/${encodeURIComponent(name)}` : null;
  return (
    <>
      <span className="meta">{kind}</span> {path ? <Link to={path}>{name}</Link> : <code>{name}</code>}
    </>
  );
}

/** A detail value in words: booleans are translated, nested data stays as compact JSON. */
function detailValue(v: unknown): string {
  if (typeof v === "boolean") return v ? s.common.yes : s.common.no;
  if (typeof v === "string" || typeof v === "number") return String(v);
  return JSON.stringify(v);
}

/** What the entry recorded, open under its row: its details as facts, then the action code. */
function Expansion({ entry }: { entry: AuditEntry }) {
  const items = Object.entries(entry.details)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => ({ key: k, label: <code>{k}</code>, value: detailValue(v) }));
  return (
    <>
      {items.length > 0 && <Facts items={items} />}
      <p className="meta">
        {s.audit.actionCode} <code>{entry.action}</code>
      </p>
    </>
  );
}

/**
 * The operation log: who did what to which object, in the shared time range.
 * Actor, action and target are filtered by the server; the automatic work of
 * LCM's own components is left out unless the chip asks for it, and folds into
 * counted rows when it shows. The applied filters are in the URL (`actor`,
 * `action`, `target`, `routine=1`).
 */
export function AuditTab({ range }: { range: TimeRange }) {
  const [params, setParams] = useSearchParams();
  const applied = {
    actor: params.get("actor") ?? "",
    action: params.get("action") ?? "",
    target: params.get("target") ?? "",
  };
  const system = params.get("routine") === "1";
  const filter: AuditFilter = {
    from: range.from,
    to: range.to,
    actor: applied.actor || undefined,
    action: applied.action || undefined,
    target: applied.target || undefined,
    hideRoutine: !system,
  };
  const q = useInfiniteQuery(auditQuery(filter));
  // The form keeps what was typed; only Apply moves it into the URL.
  const [form, setForm] = useState(applied);
  const rows = useMemo(() => foldAudit(q.data?.pages.flatMap((p) => p.items) ?? []), [q.data]);
  const active = applied.actor !== "" || applied.action !== "" || applied.target !== "";
  // A column nobody fills in is not shown.
  const withTarget = rows.some((row) => row.entry.target !== "");

  function toggleSystem() {
    const next = new URLSearchParams(params);
    if (system) next.delete("routine");
    else next.set("routine", "1");
    setParams(next, { replace: true });
  }
  function write(values: typeof applied) {
    const next = new URLSearchParams(params);
    for (const key of ["actor", "action", "target"] as const) {
      const v = values[key].trim();
      if (v) next.set(key, v);
      else next.delete(key);
    }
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
    const empty = { actor: "", action: "", target: "" };
    setForm(empty);
    write(empty);
  }
  const field = (key: "actor" | "action" | "target") => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });

  return (
    <>
      <p className="meta">{s.audit.about}</p>
      <ChipFilter<"system" | "">
        label={s.audit.title}
        chips={[{ value: "system", label: s.audit.includeSystem }]}
        value={system ? "system" : ""}
        onChange={toggleSystem}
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
      {q.data && rows.length === 0 && (
        <Empty>
          {s.audit.empty}
          {!system && ` ${s.audit.emptyHidden}`}
        </Empty>
      )}
      {rows.length > 0 && (
        <LogList
          label={s.audit.title}
          columns={withTarget ? "7.5em 13em minmax(12em, 1.4fr) minmax(8em, 1fr)" : "7.5em 13em minmax(12em, 1fr)"}
          expandable
          heads={withTarget ? [s.audit.heads.time, s.audit.heads.actor, s.audit.heads.action, s.audit.heads.target] : [s.audit.heads.time, s.audit.heads.actor, s.audit.heads.action]}
        >
          {rows.map(({ entry: e, count, since }) => (
            <LogRow
              key={e.id}
              cells={[
                <time key="t" dateTime={e.time} title={formatDateTime(e.time)}>
                  {formatTime(e.time)}
                </time>,
                <>
                  <b>{e.actor.name}</b> <Tag>{s.audit.kinds[e.actor.kind] ?? e.actor.kind}</Tag>
                </>,
                <>
                  <span title={e.action}>{actionLabel(e.action)}</span>
                  {count > 1 && (
                    <span className="meta">
                      {" "}
                      {s.audit.repeated(count)}
                      {formatTime(since) !== formatTime(e.time) && ` · ${formatTime(since)}${s.punct.range}${formatTime(e.time)}`}
                    </span>
                  )}
                  {e.outcome !== "ok" && (
                    <>
                      {" "}
                      <Pill view={{ ...OUTCOME_VIEW[e.outcome], label: s.audit.outcomes[e.outcome] ?? e.outcome }} />
                    </>
                  )}
                </>,
                ...(withTarget ? [<Target key="g" entry={e} />] : []),
              ]}
              expand={count === 1 && Object.keys(e.details).length > 0 ? <Expansion entry={e} /> : undefined}
            />
          ))}
        </LogList>
      )}
      {q.hasNextPage && (
        <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {s.common.more}
        </button>
      )}
    </>
  );
}
