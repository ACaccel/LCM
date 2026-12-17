import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { attentionQuery, resourcesQuery } from "../../api/queries";
import { incidentGroupsQuery, incidentsQuery, securitySettingsQuery } from "../../api/security";
import type { IncidentFilter, IncidentGroup } from "../../api/security";
import { Card } from "../../components/card";
import { useDrawerParam } from "../../components/drawer";
import { EmptyState } from "../../components/empty-state";
import { FilterChips } from "../../components/filter-chips";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { ErrorBox, Field, Spinner, Tag } from "../../components/ui";
import { useTick } from "../../hooks";
import { toLocalInput } from "../../lib/time";
import { translate } from "../../lib/messages";
import { sec, secLabels } from "../../strings";
import { IncidentDrawer } from "./incident-drawer";
import { DEFAULT_GRACE_SECONDS, IncidentBadge, groupTag, incidentStatus, tierText } from "./incident-status";
import { pickOption, severities, sources, states, useMachines } from "./shared";
import { pendingIncidents } from "./summary";

/** The records cover this long unless a time range is chosen. */
const DEFAULT_RANGE_MS = 7 * 86_400_000;
const HOUR_MS = 3_600_000;

type Chip = "all" | "important" | "routine";

const toISO = (value: string): string | undefined => (value ? new Date(value).toISOString() : undefined);

export function filterFromParams(params: URLSearchParams, machineId: string, service?: string): IncidentFilter {
  return {
    machineId: machineId || undefined,
    service: service ?? (params.get("service") || undefined),
    source: pickOption(sources, params.get("source")),
    severity: pickOption(severities, params.get("severity")),
    state: pickOption(states, params.get("state")),
    from: params.get("from") || undefined,
    to: params.get("to") || undefined,
  };
}

/** Whether a group passes the filters the groups endpoint does not take itself (the time range, machine and service it does). */
export function matchesFilter(group: IncidentGroup, filter: IncidentFilter): boolean {
  const latest = group.latest;
  if (filter.source && group.source !== filter.source) return false;
  if (filter.severity && latest.severity !== filter.severity) return false;
  if (filter.state && (filter.state === "firing" ? group.firing === 0 : latest.state !== filter.state)) return false;
  return true;
}

/** The grace period the server applies, for telling which incidents still need handling. */
function useGraceSeconds(): number {
  const settings = useQuery(securitySettingsQuery());
  return settings.data?.graceSeconds ?? DEFAULT_GRACE_SECONDS;
}

/** The incidents tab of the area: what waits for handling, then the records of the last week. */
export function IncidentsTab({ machineId }: { machineId: string }) {
  return (
    <div className="stack">
      <PendingIncidents machineId={machineId} title={sec.incidents.pendingTitle} />
      <RecentIncidents machineId={machineId} />
      <DrawerHost />
    </div>
  );
}

/** The incident drawer of the page; it opens from `?incident=`. */
export function DrawerHost() {
  const drawer = useDrawerParam("incident");
  if (!drawer.value) return null;
  return <IncidentDrawer key={drawer.value} id={drawer.value} onClose={drawer.close} />;
}

/** Incidents waiting for handling, from the server's attention list, each with the button that opens the drawer. */
export function PendingIncidents({ machineId, service, title, note }: { machineId: string; service?: string; title: string; note?: ReactNode }) {
  const q = useQuery(attentionQuery());
  const drawer = useDrawerParam("incident");
  const machines = useMachines();
  const items = pendingIncidents(q.data?.items, machineId, service);
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />;
  if (items.length === 0) return null;
  return (
    <Card title={title} right={note} flush>
      <ul className="sec-list" aria-label={title}>
        {items.map((item) => {
          const detail = item.detail.message ? translate(item.detail) : "";
          const place = machines.several && !machineId && item.machineId ? machines.name(item.machineId) : undefined;
          return (
            <li key={item.id} className={drawer.value === item.ref ? "sel" : undefined}>
              <StatusBadge state={item.severity === "critical" ? "bad" : "warn"} label={sec.incidents.status.pending} />
              <div className="what">
                <b>{translate(item.title)}</b>
                <div className="sub">{[place, detail].filter(Boolean).join(sec.area.sep)}</div>
              </div>
              {item.source && <Tag>{secLabels.source[item.source]}</Tag>}
              <Time at={item.since} />
              <button type="button" className="btn small" onClick={() => drawer.show(item.ref)}>
                {sec.incidents.handle}
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/**
 * The records of the last week, grouped per condition, with the quick filters
 * and the advanced popover. One component for the area (every machine) and
 * for one machine or one service: only the filter differs. A condition whose
 * latest incident waits for handling is listed once, in the pending card
 * above, so it is left out here.
 */
export function RecentIncidents({ machineId, service, title = sec.incidents.recordsTitle }: { machineId: string; service?: string; title?: string }) {
  const [params, setParams] = useSearchParams();
  const filter = filterFromParams(params, machineId, service);
  const [chip, setChip] = useState<Chip>("important");
  // The default window ends now and starts a week earlier; rounding to the hour keeps the query key stable between polls.
  const now = useTick(60_000);
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const range = { from: filter.from ?? new Date(hour - DEFAULT_RANGE_MS).toISOString(), to: filter.to, machineId: filter.machineId, service: filter.service };
  const q = useQuery(incidentGroupsQuery(range));
  const grace = useGraceSeconds();
  const machines = useMachines();
  const drawer = useDrawerParam("incident");
  const attention = useQuery(attentionQuery());
  const pending = new Set(pendingIncidents(attention.data?.items, "").map((item) => item.ref));

  // Firing conditions first, then the most recently active.
  const groups = (q.data ?? [])
    .filter((g) => matchesFilter(g, filter) && !pending.has(g.latest.id))
    .sort((a, b) => Number(b.firing > 0) - Number(a.firing > 0) || Date.parse(b.latest.updatedAt) - Date.parse(a.latest.updatedAt));
  const important = groups.filter((g) => groupTag(g) === "important").length;
  const routine = groups.length - important;
  const shown = groups.filter((g) => chip === "all" || (chip === "important") === (groupTag(g) === "important"));
  const advanced = Boolean(filter.source || filter.severity || filter.state || filter.from || filter.to || (!service && filter.service));
  const hiddenRoutine = chip === "important" ? routine : 0;

  return (
    <Card
      title={title}
      flush
      right={
        <FilterChips
          label={title}
          value={chip}
          onChange={setChip}
          chips={[
            { value: "important", label: sec.incidents.chips.important, count: important },
            { value: "routine", label: sec.incidents.chips.routine, count: routine },
            { value: "all", label: sec.incidents.chips.all, count: groups.length },
          ]}
          moreActive={advanced}
          more={<AdvancedFilters showService={service === undefined} params={params} setParams={setParams} filter={filter} />}
        />
      }
    >
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && shown.length === 0 && <EmptyState title={sec.incidents.empty} hint={sec.incidents.emptyHint} />}
      {shown.length > 0 && (
        <table className="t sec-table" aria-label={title}>
          <thead>
            <tr>
              <th>{sec.incidents.heads.status}</th>
              <th>{sec.incidents.heads.event}</th>
              <th className="right">{sec.incidents.heads.count}</th>
              <th className="right">{sec.incidents.heads.last}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((group) => (
              <GroupRow
                key={`${group.latest.machineId}|${group.source}|${group.fingerprint}|${group.service}`}
                group={group}
                range={range}
                grace={grace}
                machine={machines.several && !machineId ? machines.name(group.latest.machineId) : undefined}
                selected={drawer.value}
                onOpen={drawer.show}
              />
            ))}
          </tbody>
        </table>
      )}
      {hiddenRoutine > 0 && (
        <button type="button" className="sec-fold-line" onClick={() => setChip("routine")}>
          {sec.incidents.routineFold(hiddenRoutine)}
        </button>
      )}
    </Card>
  );
}

function AdvancedFilters({
  showService,
  params,
  setParams,
  filter,
}: {
  showService: boolean;
  params: URLSearchParams;
  setParams: (next: URLSearchParams, options?: { replace?: boolean }) => void;
  filter: IncidentFilter;
}) {
  const services = useQuery(resourcesQuery({ type: "service" }));
  // The time inputs keep what was typed; only a valid, ordered range reaches the URL.
  const [typed, setTyped] = useState(() => ({ from: toLocalInput(filter.from), to: toLocalInput(filter.to) }));
  const [rangeError, setRangeError] = useState(false);
  const f = sec.incidents.filters;

  function apply(values: Record<string, string | undefined>) {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(values)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    next.delete("incident");
    setParams(next, { replace: true });
  }
  function setTime(name: "from" | "to", value: string) {
    const draft = { ...typed, [name]: value };
    setTyped(draft);
    let from: string | undefined;
    let to: string | undefined;
    try {
      from = toISO(draft.from);
      to = toISO(draft.to);
    } catch {
      setRangeError(true);
      return;
    }
    if (from && to && Date.parse(from) >= Date.parse(to)) {
      setRangeError(true);
      return;
    }
    setRangeError(false);
    apply({ from, to });
  }
  const select = (id: string, label: string, value: string, options: readonly (readonly [string, string])[], name: string) => (
    <Field label={label} htmlFor={id}>
      <select id={id} value={value} onChange={(e) => apply({ [name]: e.target.value })}>
        <option value="">{f.all}</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </Field>
  );
  return (
    <div className="stack">
      {showService &&
        select("si-service", f.service, filter.service ?? "", [["__unassigned__", f.unassigned], ...(services.data ?? []).map((m) => [m.name, m.name] as const)], "service")}
      {select("si-source", f.source, filter.source ?? "", sources.map((v) => [v, secLabels.source[v]] as const), "source")}
      {select("si-severity", f.severity, filter.severity ?? "", severities.map((v) => [v, secLabels.severity[v]] as const), "severity")}
      {select("si-state", f.state, filter.state ?? "", states.map((v) => [v, secLabels.state[v]] as const), "state")}
      <Field label={f.from} htmlFor="si-from">
        <input id="si-from" type="datetime-local" value={typed.from} onChange={(e) => setTime("from", e.target.value)} />
      </Field>
      <Field label={f.to} htmlFor="si-to">
        <input id="si-to" type="datetime-local" value={typed.to} onChange={(e) => setTime("to", e.target.value)} />
      </Field>
      {rangeError && (
        <p className="sec-error" role="alert">
          {sec.incidents.filterInvalid}
        </p>
      )}
    </div>
  );
}

/** The reason line under a condition's title: where, when it notifies and, if someone handled it, who and why. */
function reasonLine(group: IncidentGroup, machine: string | undefined, grace: number): string {
  const handling = group.latest.handling;
  const handled = handling.acknowledged ? sec.incidents.acknowledgedBy(handling.updatedBy, handling.note) : "";
  return [machine, handled || tierText(group, grace)].filter(Boolean).join(sec.area.sep);
}

/** The monitoring layer of a group, by its label; an unknown one by its name. */
function sourceLabel(source: string): string {
  const known = pickOption(sources, source);
  return known ? secLabels.source[known] : source;
}

function GroupRow({
  group,
  range,
  grace,
  machine,
  selected,
  onOpen,
}: {
  group: IncidentGroup;
  range: { from: string; to?: string };
  grace: number;
  machine: string | undefined;
  selected: string | null;
  onOpen: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const status = incidentStatus({ ...group.latest, tier: group.tier, state: group.firing > 0 ? "firing" : group.latest.state }, grace);
  // A condition seen once has nothing to expand: it opens its only incident.
  const single = group.count === 1;
  function toggle() {
    if (single) onOpen(group.latest.id);
    else setOpen(!open);
  }
  const title = translate(group.title);
  return (
    <>
      <tr className={selected === group.latest.id ? "sel" : undefined}>
        <td className="st-col">
          <IncidentBadge status={status} />
        </td>
        <td>
          <button type="button" className="sec-row-open" aria-expanded={single ? undefined : open} aria-label={single ? title : `${sec.incidents.expand}: ${title}`} onClick={toggle}>
            <span className="name">{title}</span>
          </button>{" "}
          <Tag>{sourceLabel(group.source)}</Tag>
          <div className="sub">{[reasonLine(group, machine, grace), status.note].filter(Boolean).join(sec.area.sep)}</div>
        </td>
        <td className="right">{group.count}</td>
        <td className="right small muted">
          <Time at={group.latest.observedAt} />
        </td>
      </tr>
      {open && (
        <tr className="sec-members">
          <td colSpan={4}>
            <GroupIncidents group={group} range={range} grace={grace} selected={selected} onOpen={onOpen} />
          </td>
        </tr>
      )}
    </>
  );
}

/** The incidents of one condition, fetched when the row opens. The list endpoint has no fingerprint filter, so its pages are narrowed here. */
function GroupIncidents({ group, range, grace, selected, onOpen }: { group: IncidentGroup; range: { from: string; to?: string }; grace: number; selected: string | null; onOpen: (id: string) => void }) {
  const q = useInfiniteQuery(incidentsQuery({ ...range, machineId: group.latest.machineId, source: pickOption(sources, group.source), service: group.service || "__unassigned__" }));
  const rows = (q.data?.pages.flatMap((page) => page.items) ?? []).filter((item) => item.fingerprint === group.fingerprint);
  return (
    <div className="sec-member-list">
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && rows.length === 0 && !q.hasNextPage && <p className="muted small">{sec.incidents.noMembers}</p>}
      <ul>
        {rows.map((item) => (
          <li key={item.id} className={selected === item.id ? "sel" : undefined}>
            <IncidentBadge status={incidentStatus(item, grace)} />
            <Time at={item.openedAt} />
            {item.occurrences > 1 && <span className="muted small">{sec.incidents.times(item.occurrences)}</span>}
            <button type="button" className="btn small" onClick={() => onOpen(item.id)}>
              {sec.incidents.view}
            </button>
          </li>
        ))}
      </ul>
      {q.hasNextPage && (
        <button className="btn small" type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {sec.more}
        </button>
      )}
    </div>
  );
}
