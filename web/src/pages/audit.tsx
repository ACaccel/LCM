import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { FormEvent, MouseEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { client, unwrap } from "../api/client";
import { auditQuery } from "../api/queries";
import type { AuditFilter } from "../api/queries";
import type { Actor, AuditEntry } from "../api/types";
import { Card } from "../components/card";
import { Drawer, useDrawerParam } from "../components/drawer";
import { EmptyState } from "../components/empty-state";
import { FilterChips } from "../components/filter-chips";
import { Fold } from "../components/fold";
import type { TimeRange } from "../components/range-switch";
import { StatusBadge } from "../components/status-badge";
import { ErrorBox, Field, Spinner, Tag } from "../components/ui";
import { formatAbsolute, formatFull } from "../lib/time";
import { dayLabel, localDay } from "../lib/timeline";
import { s } from "../strings";

/** The action in words; a code nobody has named yet stays as it is. */
export function actionLabel(action: string): string {
  return s.audit.actions[action] ?? action;
}

/** The actions LCM's components write on a schedule; the server leaves them out unless asked, and in a run they fold into one row. */
export const SYSTEM_ACTIONS: readonly string[] = ["security.ingest", "security.observe", "security.traffic", "security.prune"];
const SYSTEM_SET: ReadonlySet<string> = new Set(SYSTEM_ACTIONS);

/** The actor kinds of people and of what acts for them; LCM and its policy runs act as `system`. */
export const MANUAL_KINDS = ["user", "ai", "token"] as const;

/** Who acted, as the console groups it: a person, a policy run, an API token or LCM itself. */
export type ActorClass = "user" | "flow" | "token" | "system";

const CLASSES: readonly ActorClass[] = ["user", "flow", "token", "system"];

/** The server records a policy run as the system actor `run:<id>`. */
export function actorClass(actor: Actor): ActorClass {
  if (actor.kind === "user" || actor.kind === "ai") return "user";
  if (actor.kind === "token") return "token";
  if (actor.id.startsWith("run:")) return "flow";
  return "system";
}

/** The name of an actor without the prefix the server adds to policies. */
export function actorName(actor: Actor): string {
  switch (actorClass(actor)) {
    case "flow":
      return actor.name.replace(/^policy /, "");
    default:
      return actor.name;
  }
}

function actorTag(actor: Actor): string {
  return actor.kind === "ai" ? s.audit.kinds["ai"]! : s.audit.kinds[actorClass(actor)]!;
}

/** Entries in a row: the newest one stands for the run of identical system entries behind it. */
export interface AuditRow {
  entry: AuditEntry;
  count: number;
  /** Time of the oldest entry folded into the row. */
  since: string;
  /** Every entry of the row, newest first; the row can be opened to list them. */
  members: AuditEntry[];
}

/**
 * Folds consecutive entries of the same system actor, action and outcome
 * into one row with a count, so eight notifications sent in a row are one
 * line that opens to the eight. Each of them has its own target (an event,
 * an incident), so the target does not matter, except for the runs a policy
 * starts: those fold only on the same target.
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
      (actorClass(entry.actor) !== "flow" || entry.target === last.target);
    const row = rows.at(-1);
    if (same && row) {
      row.count += 1;
      row.since = entry.time;
      row.members.push(entry);
    } else {
      rows.push({ entry, count: 1, since: entry.time, members: [entry] });
    }
    last = entry;
  }
  return rows;
}

/** Actions on resources record the resource's name as their target. */
const RESOURCE_ACTION = /^(service|machine|router|resource|maintenance|operation)\./;

/** Incident ids are `sec-` and hex; the actions of handling and notifying name an incident as their target. */
const INCIDENT_ID = /^sec-[0-9a-f]+$/;
const INCIDENT_ACTION = /^security\.(notify|handling\.|incident\.)/;

const isIncident = (entry: Pick<AuditEntry, "action" | "target">) => INCIDENT_ID.test(entry.target) || (INCIDENT_ACTION.test(entry.action) && entry.target !== "");

/** Targets of other objects read `kind:name`; the kind is written out and the ones with a page link to it. */
const KIND_TARGET = /^([a-z]+):(.+)$/;

/** Where the target of an entry has its page, when it has one. */
function targetPath(entry: AuditEntry): string | null {
  if (!entry.target) return null;
  if (isIncident(entry)) return `/security/incidents?incident=${encodeURIComponent(entry.target)}`;
  if (RESOURCE_ACTION.test(entry.action) && !entry.target.includes(":")) return `/resources/${encodeURIComponent(entry.target)}`;
  const m = KIND_TARGET.exec(entry.target);
  if (!m) return null;
  const name = encodeURIComponent(m[2]!);
  if (m[1] === "policy") return `/automation/policies/${name}`;
  if (m[1] === "run") return `/automation/runs?run=${name}`;
  return null;
}

/** How much of a long incident id the table shows; the full id is the link's title. */
const INCIDENT_SHORT = 12;

function Target({ entry }: { entry: AuditEntry }) {
  if (!entry.target) return <span className="muted">—</span>;
  const path = targetPath(entry);
  if (isIncident(entry) && path) {
    return (
      <>
        <span className="muted">{s.audit.targetKinds["incident"]}</span>{" "}
        <Link to={path} title={entry.target}>
          {entry.target.slice(0, INCIDENT_SHORT)}
        </Link>
      </>
    );
  }
  const m = KIND_TARGET.exec(entry.target);
  const kind = m ? s.audit.targetKinds[m[1]!] : undefined;
  if (!m || !kind) return path ? <Link to={path}>{entry.target}</Link> : <code>{entry.target}</code>;
  return (
    <>
      <span className="muted">{kind}</span> {path ? <Link to={path}>{m[2]}</Link> : <code>{m[2]}</code>}
    </>
  );
}

function Outcome({ outcome }: { outcome: AuditEntry["outcome"] }) {
  if (outcome === "ok") return <StatusBadge outcome="succeeded" />;
  if (outcome === "error") return <StatusBadge outcome="failed" />;
  return <StatusBadge tone="warn" label={s.audit.outcomes[outcome]} />;
}

/** The target cell of a row that stands for several entries: their one target, or how many different ones there are. */
function RowTarget({ row }: { row: AuditRow }) {
  const targets = new Set(row.members.map((m) => m.target));
  if (row.count > 1 && targets.size > 1) return <span className="muted">{s.audit.targets(targets.size)}</span>;
  return <Target entry={row.entry} />;
}

/**
 * One row of the log. A row that stands for several entries has a count
 * that opens the entries behind it, each with its own target and a click
 * that opens it in the drawer.
 */
function AuditRowView({ row, selected, onOpen }: { row: AuditRow; selected: string | null; onOpen: (entry: AuditEntry) => void }) {
  const [expanded, setExpanded] = useState(false);
  const { entry: e, count, since } = row;
  // A link or button inside the row does its own thing.
  const click = (entry: AuditEntry) => (ev: MouseEvent) => {
    if ((ev.target as HTMLElement).closest("a, button, summary")) return;
    onOpen(entry);
  };
  return (
    <>
      <tr className={String(e.id) === selected ? "sel hist-row" : "hist-row"} onClick={click(e)}>
        <td className="small">
          <time dateTime={e.time} title={formatFull(e.time)}>
            {formatAbsolute(e.time)}
          </time>
        </td>
        <td>
          {e.actor.kind === "system" && actorClass(e.actor) === "flow" ? <Link to={`/automation/policies/${encodeURIComponent(actorName(e.actor))}`}>{actorName(e.actor)}</Link> : actorName(e.actor)}{" "}
          <Tag>{actorTag(e.actor)}</Tag>
        </td>
        <td>
          <button type="button" className="hist-open" title={e.action} onClick={() => onOpen(e)}>
            {actionLabel(e.action)}
          </button>
          {count > 1 && (
            <>
              {" "}
              <button type="button" className="hist-count" aria-expanded={expanded} aria-label={`${s.audit.expand}: ${actionLabel(e.action)}`} onClick={() => setExpanded(!expanded)}>
                {s.audit.repeated(count)}
              </button>
              <span className="muted small">{formatAbsolute(since) !== formatAbsolute(e.time) && ` · ${formatAbsolute(since)}${s.punct.range}${formatAbsolute(e.time)}`}</span>
            </>
          )}
        </td>
        <td>
          <RowTarget row={row} />
        </td>
        <td className="right">
          <Outcome outcome={e.outcome} />
        </td>
      </tr>
      {expanded &&
        row.members.map((m) => (
          <tr key={m.id} className={String(m.id) === selected ? "sel hist-row hist-member" : "hist-row hist-member"} onClick={click(m)}>
            <td className="small">
              <time dateTime={m.time} title={formatFull(m.time)}>
                {formatAbsolute(m.time)}
              </time>
            </td>
            <td />
            <td />
            <td>
              <Target entry={m} />
            </td>
            <td className="right">
              <Outcome outcome={m.outcome} />
            </td>
          </tr>
        ))}
    </>
  );
}

/** A detail value in words: booleans are translated, nested data stays as compact JSON. */
function detailValue(v: unknown): string {
  if (typeof v === "boolean") return v ? s.common.yes : s.common.no;
  if (typeof v === "string" || typeof v === "number") return String(v);
  return JSON.stringify(v);
}

/** One entry of the log in the drawer: what happened, who did it, the recorded details, then the raw action code. */
function AuditDrawer({ entry, count, since, onClose, onPrevious, onNext }: { entry: AuditEntry; count: number; since: string; onClose: () => void; onPrevious?: () => void; onNext?: () => void }) {
  const details = Object.entries(entry.details).filter(([, v]) => v !== null && v !== undefined && v !== "");
  const path = targetPath(entry);
  const folded = count > 1 ? `${s.audit.repeated(count)}${s.punct.colon}${formatAbsolute(since)}${s.punct.range}${formatAbsolute(entry.time)}` : "";
  return (
    <Drawer
      title={actionLabel(entry.action)}
      status={<Outcome outcome={entry.outcome} />}
      subtitle={[formatAbsolute(entry.time), `${actorName(entry.actor)} (${actorTag(entry.actor)})`, folded].filter(Boolean).join(" · ")}
      onClose={onClose}
      onPrevious={onPrevious}
      onNext={onNext}
      footer={
        path ? (
          <Link className="btn" to={path}>
            {s.audit.drawer.openTarget}
          </Link>
        ) : undefined
      }
    >
      <dl className="hist-facts">
        <dt>{s.audit.heads.actor}</dt>
        <dd>
          {actorName(entry.actor)} <Tag>{actorTag(entry.actor)}</Tag>
        </dd>
        <dt>{s.audit.heads.target}</dt>
        <dd>
          <Target entry={entry} />
        </dd>
        {details.map(([k, v]) => (
          <Fragment key={k}>
            <dt>
              <code>{k}</code>
            </dt>
            <dd>{detailValue(v)}</dd>
          </Fragment>
        ))}
      </dl>
      {details.length === 0 && <p className="muted">{s.audit.drawer.noDetails}</p>}
      <Fold summary={s.audit.drawer.raw}>
        <p className="small">
          {s.audit.actionCode} <code>{entry.action}</code>
        </p>
        <p className="small muted">
          {s.audit.drawer.entryId} <code>{entry.id}</code>
        </p>
      </Fold>
    </Drawer>
  );
}

/** The entry of the drawer when it is not among the loaded rows: the page of one entry that the `before` cursor gives. */
function useLoneEntry(id: number | null, enabled: boolean) {
  return useQuery({
    queryKey: ["audit-entry", id],
    enabled: enabled && id !== null,
    queryFn: async () => {
      const page = await unwrap(client.GET("/audit", { params: { query: { limit: 1, before: (id ?? 0) + 1 } } }));
      return page.items.find((e) => e.id === id) ?? null;
    },
  });
}

/** Loaded pages are searched first; chips and search narrow what the server returned. */
function matches(entry: AuditEntry, text: string): boolean {
  const needle = text.trim().toLowerCase();
  if (!needle) return true;
  return [actionLabel(entry.action), entry.action, entry.target, actorName(entry.actor)].some((x) => x.toLowerCase().includes(needle));
}

/** How many pages the list loads by itself while a chip or the search leaves few rows. */
const AUTO_PAGES = 10;
const MIN_ROWS = 20;

/**
 * The audit log: who did what to which object, in the shared time range,
 * grouped by day. It opens on what people and API tokens did: what LCM and
 * its policies did on their own is left out by the server and shown as one
 * folded line, and within it the scheduled collection as a second one;
 * shown entries fold into counted rows. A filter of the popover, an open
 * entry or the chip of an automatic actor lifts the restriction, so a link
 * to an entry always finds it. The applied filters are in the URL (`class`
 * and `q` for the chips and search, `actor`, `action`, `target` for the
 * popover, `auto=1`, `routine=1`, `entry` for the open record).
 */
export function AuditTab({ range }: { range: TimeRange }) {
  const [params, setParams] = useSearchParams();
  const applied = {
    actor: params.get("actor") ?? "",
    action: params.get("action") ?? "",
    target: params.get("target") ?? "",
  };
  const rawClass = params.get("class") ?? "";
  const chip: ActorClass | "all" = (CLASSES as readonly string[]).includes(rawClass) ? (rawClass as ActorClass) : "all";
  const text = params.get("q") ?? "";
  const auto = params.get("auto") === "1";
  const active = applied.actor !== "" || applied.action !== "" || applied.target !== "";
  const manualOnly = !auto && !active && chip !== "flow" && chip !== "system" && !params.has("entry");
  const system = params.get("routine") === "1" && !manualOnly;
  const filter: AuditFilter = {
    from: range.from,
    to: range.to,
    actor: applied.actor || undefined,
    action: applied.action || undefined,
    target: applied.target || undefined,
    actorKinds: manualOnly ? MANUAL_KINDS : undefined,
    excludeActions: system ? undefined : SYSTEM_ACTIONS,
  };
  const q = useInfiniteQuery(auditQuery(filter));
  // What LCM and its policies did on their own, counted from one wide read.
  const automatic = useQuery({
    queryKey: ["audit-automatic", range.from ?? "", range.to ?? ""],
    enabled: manualOnly,
    queryFn: async () => {
      const page = await unwrap(client.GET("/audit", { params: { query: { limit: 1000, actorKind: ["system"], excludeAction: [...SYSTEM_ACTIONS], from: range.from, to: range.to } } }));
      return { n: page.items.length, more: page.nextBefore !== null };
    },
  });
  // The hidden entries are counted from one wide read of the security actions.
  const hidden = useQuery({
    queryKey: ["audit-hidden", range.from ?? "", range.to ?? "", applied.actor, applied.target],
    enabled: !manualOnly && (!applied.action || applied.action.startsWith("security")),
    queryFn: async () => {
      const page = await unwrap(
        client.GET("/audit", { params: { query: { limit: 1000, action: "security", from: range.from, to: range.to, actor: applied.actor || undefined, target: applied.target || undefined } } }),
      );
      return { n: page.items.filter((e) => SYSTEM_SET.has(e.action)).length, more: page.nextBefore !== null };
    },
  });
  const drawer = useDrawerParam("entry");
  // The form keeps what was typed; only Apply moves it into the URL.
  const [form, setForm] = useState(applied);
  const loaded = useMemo(() => foldAudit(q.data?.pages.flatMap((p) => p.items) ?? []), [q.data]);
  const rows = useMemo(() => loaded.filter((r) => (chip === "all" || actorClass(r.entry.actor) === chip) && matches(r.entry, text)), [loaded, chip, text]);
  const days = useMemo(() => {
    const out: { day: string; rows: AuditRow[] }[] = [];
    for (const r of rows) {
      const day = localDay(r.entry.time);
      const last = out.at(-1);
      if (last && last.day === day) last.rows.push(r);
      else out.push({ day, rows: [r] });
    }
    return out;
  }, [rows]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const pages = q.data?.pages.length ?? 0;
  const narrowed = chip !== "all" || text.trim() !== "";

  // A chip or the search can leave a page nearly empty although more exists.
  useEffect(() => {
    if (narrowed && hasNextPage && !isFetchingNextPage && rows.length < MIN_ROWS && pages < AUTO_PAGES) void fetchNextPage();
  }, [narrowed, hasNextPage, isFetchingNextPage, rows.length, pages, fetchNextPage]);

  const openId = drawer.value !== null && /^\d+$/.test(drawer.value) ? Number(drawer.value) : null;
  const openIndex = rows.findIndex((r) => String(r.entry.id) === drawer.value);
  const shown = openIndex >= 0 ? rows[openIndex] : undefined;
  // An entry folded into a counted row opens from the row's list.
  const member = shown === undefined ? rows.flatMap((r) => r.members).find((m) => String(m.id) === drawer.value) : undefined;
  const lone = useLoneEntry(openId, drawer.open && shown === undefined && member === undefined);

  function update(change: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params);
    change(next);
    setParams(next, { replace: true });
  }
  function setValue(key: string, value: string) {
    update((next) => {
      if (value) next.set(key, value);
      else next.delete(key);
    });
  }
  function write(values: typeof applied) {
    update((next) => {
      for (const key of ["actor", "action", "target"] as const) {
        const v = values[key].trim();
        if (v) next.set(key, v);
        else next.delete(key);
      }
    });
  }
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    write(form);
    // Close the popover so the result is visible.
    const popover = e.currentTarget.closest("details");
    if (popover) popover.open = false;
  }
  function clear() {
    const empty = { actor: "", action: "", target: "" };
    setForm(empty);
    write(empty);
  }
  const field = (key: "actor" | "action" | "target") => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });

  const step = (delta: number) => {
    const next = rows[openIndex + delta];
    return openIndex >= 0 && next ? () => drawer.show(String(next.entry.id)) : undefined;
  };

  const classChips = [{ value: "all" as const, label: s.common.all }, ...CLASSES.map((c) => ({ value: c, label: s.audit.kinds[c]! }))];
  const counted = (data: { n: number; more: boolean } | undefined) => (data ? (data.more ? `${data.n}+` : String(data.n)) : null);
  const hiddenCount = manualOnly ? null : counted(hidden.data);
  const autoCount = manualOnly ? counted(automatic.data) : null;
  // The folded lines: automatic work first, and once it is shown the scheduled collection within it.
  const folds = (
    <>
      {((autoCount !== null && autoCount !== "0") || auto) && (
        <button
          type="button"
          className="hist-fold"
          aria-expanded={auto}
          onClick={() =>
            update((next) => {
              if (auto) {
                next.delete("auto");
                next.delete("routine");
              } else next.set("auto", "1");
            })
          }
        >
          {auto ? s.audit.hideAuto : s.audit.hiddenAuto(autoCount ?? "0")}
        </button>
      )}
      {hiddenCount !== null && hiddenCount !== "0" && !applied.action && (
        <button type="button" className="hist-fold" aria-expanded={system} onClick={() => setValue("routine", system ? "" : "1")}>
          {system ? s.audit.hideRoutine : s.audit.hidden(hiddenCount)}
        </button>
      )}
    </>
  );

  return (
    <>
      <div className="hist-bar">
        <input
          type="search"
          className="hist-search"
          aria-label={s.audit.search}
          placeholder={s.audit.search}
          value={text}
          onChange={(e) => setValue("q", e.target.value)}
        />
        <FilterChips<ActorClass | "all">
          label={s.audit.heads.actor}
          chips={classChips}
          value={chip}
          onChange={(v) => setValue("class", v === "all" ? "" : v)}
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
      </div>
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && rows.length === 0 && !hasNextPage && (
        <>
          <EmptyState
            title={s.audit.empty}
            hint={autoCount !== null && autoCount !== "0" ? s.audit.emptyAuto : !system && hiddenCount !== null && hiddenCount !== "0" ? s.audit.emptyHidden : undefined}
          />
          <Card flush>{folds}</Card>
        </>
      )}
      {rows.length > 0 && (
        <Card flush>
          <table className="t hist-table" aria-label={s.audit.title}>
            <thead>
              <tr>
                <th className="hist-time">{s.audit.heads.time}</th>
                <th>{s.audit.heads.actor}</th>
                <th>{s.audit.heads.action}</th>
                <th>{s.audit.heads.target}</th>
                <th className="right">{s.audit.heads.outcome}</th>
              </tr>
            </thead>
            {days.map((d) => (
              <tbody key={d.day}>
                <tr className="group">
                  <td colSpan={5}>{dayLabel(d.day, d.rows[0]!.entry.time, new Date())}</td>
                </tr>
                {d.rows.map((r) => (
                  <AuditRowView key={r.entry.id} row={r} selected={drawer.value} onOpen={(entry) => drawer.show(String(entry.id))} />
                ))}
              </tbody>
            ))}
          </table>
          {folds}
        </Card>
      )}
      {hasNextPage && (
        <p className="hist-more">
          <button type="button" className="btn" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? s.common.loading : s.common.more}
          </button>
        </p>
      )}
      {drawer.open && shown && <AuditDrawer entry={shown.entry} count={shown.count} since={shown.since} onClose={drawer.close} onPrevious={step(-1)} onNext={step(1)} />}
      {drawer.open && !shown && member && <AuditDrawer entry={member} count={1} since={member.time} onClose={drawer.close} />}
      {drawer.open && !shown && !member && lone.data && <AuditDrawer entry={lone.data} count={1} since={lone.data.time} onClose={drawer.close} />}
      {drawer.open && !shown && !member && !lone.data && !lone.isPending && (
        <Drawer title={s.audit.drawer.notFoundTitle} onClose={drawer.close}>
          <p className="muted">{s.audit.drawer.notFound}</p>
        </Drawer>
      )}
    </>
  );
}
