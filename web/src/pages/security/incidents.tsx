import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { attentionQuery } from "../../api/queries";
import { incidentGroupsQuery, incidentsQuery, securitySettingsQuery } from "../../api/security";
import type { IncidentFilter, IncidentGroup } from "../../api/security";
import type { AttentionItem } from "../../api/types";
import { AttentionList } from "../../components/attention-list";
import { ChipFilter } from "../../components/chip-filter";
import { Empty, ErrorBox, Field, Spinner, Tag } from "../../components/ui";
import { useTick } from "../../hooks";
import { formatTime, toLocalInput } from "../../lib/format";
import { translate } from "../../lib/messages";
import { sec, secLabels } from "../../strings";
import { AcknowledgeDialog, IncidentDialog, StateWord } from "./incident-details";
import { DEFAULT_GRACE_SECONDS, incidentStatus } from "./incident-status";
import { MachineSelect, pickOption, severities, sources, states, useMachineNames } from "./shared";

/** The records cover this long unless a time range is chosen. */
const DEFAULT_RANGE_MS = 7 * 86_400_000;
const HOUR_MS = 3_600_000;

type Chip = "all" | "important" | "routine";
type RecordTag = "important" | "routine" | "expected";
type TagText = keyof typeof sec.ui.records.tags;

/** What a row's tag says: when the condition notifies, so the tag explains itself. */
export function tagText(group: Pick<IncidentGroup, "tier" | "fingerprint">): TagText {
  if (group.tier === "immediate") return "important";
  if (group.tier === "sustained") return "sustained";
  return group.fingerprint.endsWith(":lcm") ? "expected" : "record";
}

/** Important ones notify when they open; LCM's own changes are expected, everything else is routine. */
export function groupTag(group: Pick<IncidentGroup, "tier" | "fingerprint">): RecordTag {
  const text = tagText(group);
  return text === "important" ? "important" : text === "expected" ? "expected" : "routine";
}

const toISO = (value: string): string | undefined => (value ? new Date(value).toISOString() : undefined);

function filterFromParams(params: URLSearchParams, machineId: string): IncidentFilter {
  return {
    machineId: machineId || undefined,
    service: params.get("service") || undefined,
    source: pickOption(sources, params.get("source")),
    severity: pickOption(severities, params.get("severity")),
    state: pickOption(states, params.get("state")),
    from: params.get("from") || undefined,
    to: params.get("to") || undefined,
  };
}

/** Whether a group passes the advanced filters; the groups endpoint only takes the time range itself. */
export function matchesFilter(group: IncidentGroup, filter: IncidentFilter): boolean {
  const latest = group.latest;
  if (filter.source && group.source !== filter.source) return false;
  if (filter.service) {
    if (filter.service === "__unassigned__" ? group.service !== "" : !group.service.includes(filter.service)) return false;
  }
  if (filter.machineId && latest.machineId !== filter.machineId) return false;
  if (filter.severity && latest.severity !== filter.severity) return false;
  if (filter.state && (filter.state === "firing" ? group.firing === 0 : latest.state !== filter.state)) return false;
  return true;
}

export function SecurityIncidents({ machineId }: { machineId: string }) {
  const [params, setParams] = useSearchParams();
  const id = params.get("incident");
  function closeDetails() {
    const next = new URLSearchParams(params);
    next.delete("incident");
    setParams(next);
  }
  return (
    <div className="stack">
      <NeedsAttention />
      <RecentRecords machineId={machineId} />
      {id && <IncidentDialog id={id} onClose={closeDetails} />}
    </div>
  );
}

function NeedsAttention() {
  const q = useQuery(attentionQuery());
  const [acknowledging, setAcknowledging] = useState<AttentionItem | null>(null);
  const items = (q.data?.items ?? []).filter((item) => item.kind === "security");
  const machines = useMachineNames();
  const t = sec.ui.attention;
  return (
    <section aria-labelledby="security-attention">
      <h3 id="security-attention">
        {t.title} {items.length > 0 && <span className="count">{items.length}</span>}
      </h3>
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && items.length === 0 && <p className="banner ok">{t.empty}</p>}
      {items.length > 0 && (
        <AttentionList
          items={items}
          href={(item) => `/security/incidents?incident=${encodeURIComponent(item.ref)}`}
          where={(item) => (machines.several && item.machineId ? machines.name(item.machineId) : undefined)}
          actions={(item) => (
            <button type="button" className="btn small" onClick={() => setAcknowledging(item)}>
              {sec.acknowledge}
            </button>
          )}
        />
      )}
      {acknowledging && (
        <AcknowledgeDialog
          id={acknowledging.ref}
          title={translate(acknowledging.title)}
          detail={acknowledging.detail.message ? translate(acknowledging.detail) : ""}
          onClose={() => setAcknowledging(null)}
        />
      )}
    </section>
  );
}

function RecentRecords({ machineId }: { machineId: string }) {
  const [params, setParams] = useSearchParams();
  const filter = filterFromParams(params, machineId);
  const [chip, setChip] = useState<Chip>("all");
  // The default window ends now and starts a week earlier; rounding to the hour keeps the query key stable between polls.
  const now = useTick(60_000);
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const range = { from: filter.from ?? new Date(hour - DEFAULT_RANGE_MS).toISOString(), to: filter.to, machineId: filter.machineId };
  const q = useQuery(incidentGroupsQuery(range));
  // The time inputs keep what was typed; only a valid, ordered range reaches the URL.
  const [typed, setTyped] = useState(() => ({ from: toLocalInput(filter.from), to: toLocalInput(filter.to) }));
  const [rangeError, setRangeError] = useState(false);
  const t = sec.ui.records;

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

  // Firing conditions first, then the most recently active.
  const groups = (q.data ?? [])
    .filter((g) => matchesFilter(g, filter))
    .sort((a, b) => Number(b.firing > 0) - Number(a.firing > 0) || Date.parse(b.latest.updatedAt) - Date.parse(a.latest.updatedAt));
  const important = groups.filter((g) => groupTag(g) === "important").length;
  const shown = groups.filter((g) => chip === "all" || (chip === "important") === (groupTag(g) === "important"));
  const advanced = Boolean(filter.service || filter.source || filter.severity || filter.state || filter.from || filter.to);

  return (
    <section aria-labelledby="security-records">
      <h3 id="security-records">{t.title}</h3>
      <ChipFilter
        label={t.title}
        value={chip}
        onChange={setChip}
        chips={[
          { value: "all", label: t.chips.all, count: groups.length },
          { value: "important", label: t.chips.important, count: important },
          { value: "routine", label: t.chips.routine, count: groups.length - important },
        ]}
        moreActive={advanced}
        trailing={<MachineSelect />}
        more={
          <div className="stack">
            <Field label={sec.service} htmlFor="si-service">
              <input
                id="si-service"
                type="search"
                value={filter.service ?? ""}
                placeholder={sec.all}
                list="security-service-options"
                onChange={(e) => apply({ service: e.target.value })}
              />
              <datalist id="security-service-options">
                <option value="__unassigned__">{sec.unassigned}</option>
              </datalist>
            </Field>
            <Field label={sec.source} htmlFor="si-source">
              <select id="si-source" value={filter.source ?? ""} onChange={(e) => apply({ source: e.target.value })}>
                <option value="">{sec.all}</option>
                {sources.map((value) => (
                  <option key={value} value={value}>
                    {secLabels.source[value]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={sec.severity} htmlFor="si-severity">
              <select id="si-severity" value={filter.severity ?? ""} onChange={(e) => apply({ severity: e.target.value })}>
                <option value="">{sec.all}</option>
                {severities.map((value) => (
                  <option key={value} value={value}>
                    {secLabels.severity[value]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={sec.state} htmlFor="si-state">
              <select id="si-state" value={filter.state ?? ""} onChange={(e) => apply({ state: e.target.value })}>
                <option value="">{sec.all}</option>
                {states.map((value) => (
                  <option key={value} value={value}>
                    {secLabels.state[value]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={sec.from} htmlFor="si-from">
              <input id="si-from" type="datetime-local" value={typed.from} onChange={(e) => setTime("from", e.target.value)} />
            </Field>
            <Field label={sec.to} htmlFor="si-to">
              <input id="si-to" type="datetime-local" value={typed.to} onChange={(e) => setTime("to", e.target.value)} />
            </Field>
            {rangeError && (
              <p className="banner error" role="alert">
                {sec.filterInvalid}
              </p>
            )}
          </div>
        }
      />
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && shown.length === 0 && <Empty>{sec.emptyIncidents}</Empty>}
      {shown.length > 0 && (
        <ul className="record-list" aria-label={t.title}>
          {shown.map((group) => (
            <GroupRow key={`${group.latest.machineId}|${group.source}|${group.fingerprint}|${group.service}`} group={group} range={range} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** "last 24 h 4 · total 40", or the time of the only occurrence. */
function counts(group: IncidentGroup): string {
  const t = sec.ui.records;
  if (group.count === 1) return formatTime(group.latest.openedAt);
  return group.recent > 0 && group.recent < group.count ? t.countsBoth(group.recent, group.count) : group.recent > 0 ? t.countsRecent(group.recent) : t.countsTotal(group.count);
}

/** The grace period the server applies, for telling which incidents still need handling. */
function useGraceSeconds(): number {
  const settings = useQuery(securitySettingsQuery());
  return settings.data?.graceSeconds ?? DEFAULT_GRACE_SECONDS;
}

function GroupRow({ group, range }: { group: IncidentGroup; range: { from: string; to?: string } }) {
  const [open, setOpen] = useState(false);
  const grace = useGraceSeconds();
  const machines = useMachineNames();
  const t = sec.ui.records;
  const status = incidentStatus({ ...group.latest, tier: group.tier, state: group.firing > 0 ? "firing" : group.latest.state }, grace);
  return (
    <li>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          <StateWord status={status} />
          <span className="title">{translate(group.title)}</span>
          <Tag>{t.tags[tagText(group)]}</Tag>
          {machines.several && <Tag title={sec.machine}>{machines.name(group.latest.machineId) ?? group.latest.machineId}</Tag>}
          <span className="meta counts">{counts(group)}</span>
        </summary>
        {open && <GroupIncidents group={group} range={range} />}
      </details>
    </li>
  );
}

/** The incidents of one condition, fetched when the row opens. The list endpoint has no fingerprint filter, so its pages are narrowed here. */
function GroupIncidents({ group, range }: { group: IncidentGroup; range: { from: string; to?: string } }) {
  const [params] = useSearchParams();
  const grace = useGraceSeconds();
  const q = useInfiniteQuery(incidentsQuery({ ...range, machineId: group.latest.machineId, source: pickOption(sources, group.source), service: group.service || "__unassigned__" }));
  const rows = (q.data?.pages.flatMap((page) => page.items) ?? []).filter((item) => item.fingerprint === group.fingerprint);
  return (
    <div className="record-incidents">
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && rows.length === 0 && !q.hasNextPage && <p className="meta">{sec.emptyIncidents}</p>}
      <ul>
        {rows.map((item) => {
          const next = new URLSearchParams(params);
          next.set("incident", item.id);
          return (
            <li key={item.id}>
              <StateWord status={incidentStatus(item, grace)} />
              <time dateTime={item.openedAt}>{formatTime(item.openedAt)}</time>
              {item.occurrences > 1 && <span className="meta">{sec.ui.records.times(item.occurrences)}</span>}
              <Link className="btn small link" to={{ search: next.toString() }}>
                {sec.ui.attention.view}
              </Link>
            </li>
          );
        })}
      </ul>
      {q.hasNextPage && (
        <button className="btn small" type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {sec.more}
        </button>
      )}
    </div>
  );
}
