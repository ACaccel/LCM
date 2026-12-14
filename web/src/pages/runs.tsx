import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { resourcePoliciesQuery, runsQuery } from "../api/queries";
import type { PolicySummary, RunStatus, RunSummary } from "../api/types";
import { Card } from "../components/card";
import { useDrawerParam } from "../components/drawer";
import { EmptyState } from "../components/empty-state";
import { FilterChips, Segmented } from "../components/filter-chips";
import type { Chip } from "../components/filter-chips";
import { StatusBadge } from "../components/status-badge";
import { Duration, Time } from "../components/time";
import { ErrorBox, Spinner, Tag } from "../components/ui";
import { useNow } from "../hooks";
import { daysAgo, runOutcome, triggerText } from "../lib/automation";
import { foldRuns } from "../lib/fold";
import type { RunGroup } from "../lib/fold";
import { formatAbsolute } from "../lib/time";
import { s } from "../strings";
import { useLocks } from "./locks";
import { RunDrawer } from "./run-drawer";

const STATUSES: RunStatus[] = ["queued", "running", "suspended", "succeeded", "failed", "cancelled", "interrupted", "dropped"];
const FAILED: readonly RunStatus[] = ["failed", "interrupted"];
const RUNNING: readonly RunStatus[] = ["running"];
const WAITING: readonly RunStatus[] = ["queued", "suspended"];
const ACTIVE: ReadonlySet<RunStatus> = new Set(["queued", "running", "suspended"]);

type StatusChip = "all" | "failed" | "running" | "waiting" | "custom";
const RANGES = { today: 0, "7d": 6, "30d": 29 } as const;
type Range = keyof typeof RANGES;

/** Pages loaded to reach back to the start of a time range, at most. */
const RANGE_PAGES = 10;
const DASH = "—";

const sameSet = (a: readonly RunStatus[], b: readonly RunStatus[]) => a.length === b.length && a.every((x) => b.includes(x));

function chipOf(status: readonly RunStatus[]): StatusChip {
  if (status.length === 0) return "all";
  if (sameSet(status, FAILED)) return "failed";
  if (sameSet(status, RUNNING)) return "running";
  if (sameSet(status, WAITING)) return "waiting";
  return "custom";
}

const CHIP_STATUSES: Record<Exclude<StatusChip, "custom">, readonly RunStatus[]> = { all: [], failed: FAILED, running: RUNNING, waiting: WAITING };

/**
 * The trigger of a run in plain words, from the deployed policy's trigger nodes.
 * A manual trigger is not listed among them, so a node the policy does not
 * list was a manual start.
 */
function triggerOf(policies: readonly PolicySummary[], run: RunSummary): string {
  const policy = policies.find((p) => p.name === run.policy);
  if (!policy) return "";
  const trigger = policy.triggers.find((x) => x.id === run.triggerNode);
  return trigger ? triggerText(trigger) : s.automation.trigger.manual;
}

/** How long a run took; a run that has not ended says how long it has been going, never a duration from an unfinished end. */
function Took({ run, now }: { run: RunSummary; now: number }) {
  if (!run.startedAt) return <span className="muted">{DASH}</span>;
  const started = Date.parse(run.startedAt);
  if (run.finishedAt) return <Duration ms={Date.parse(run.finishedAt) - started} />;
  return ACTIVE.has(run.status) ? <Duration ms={now - started} ongoing /> : <span className="muted">{DASH}</span>;
}

/**
 * The policies that concern a resource (they act on it, or a trigger listens to it), or null without a
 * resource filter. The runs endpoint filters by policy only, so a resource is answered through its policies.
 */
function useResourcePolicies(resource: string): { names: ReadonlySet<string> | null; pending: boolean } {
  const q = useQuery({ ...resourcePoliciesQuery(resource), enabled: resource !== "" });
  const names = useMemo(() => (resource === "" ? null : new Set((q.data ?? []).filter((p) => p.relation).map((p) => p.name))), [resource, q.data]);
  return { names, pending: resource !== "" && q.isPending };
}

/** How many runs a chip would show, counted on the first page of the status query. */
function useCount(policy: string, statuses: readonly RunStatus[], since: number | undefined, names: ReadonlySet<string> | null): number {
  const q = useInfiniteQuery(runsQuery({ policy: policy || undefined, status: [...statuses] }));
  const items = (q.data?.pages[0]?.items ?? []).filter((r) => !names || names.has(r.policy));
  return since === undefined ? items.length : items.filter((r) => Date.parse(r.createdAt) >= since).length;
}

function RunRow({ run, policies, now, selected, onOpen, child }: { run: RunSummary; policies: readonly PolicySummary[]; now: number; selected: boolean; onOpen: (id: string) => void; child?: boolean }) {
  return (
    <tr className={`au-run${selected ? " sel" : ""}${child ? " au-child" : ""}`} onClick={() => onOpen(run.id)}>
      <td className="st-col">
        <StatusBadge outcome={runOutcome(run.status)} />
      </td>
      <td>
        <button type="button" className="au-link name" aria-label={s.runs.rowLabel(run.policy)} onClick={(e) => (e.stopPropagation(), onOpen(run.id))}>
          {run.policy}
        </button>
        {run.mode === "dry" && (
          <>
            {" "}
            <Tag>{s.runs.dry}</Tag>
          </>
        )}
        <div className="sub">{triggerOf(policies, run) || DASH}</div>
      </td>
      <td>
        <Time at={run.createdAt} now={now} />
      </td>
      <td className="right">
        <Took run={run} now={now} />
      </td>
    </tr>
  );
}

function GroupRow({ group, policies, open, onToggle }: { group: RunGroup; policies: readonly PolicySummary[]; open: boolean; onToggle: () => void }) {
  const newest = group.runs[0]!;
  const oldest = group.runs.at(-1)!;
  return (
    <tr className="au-run au-group" onClick={onToggle}>
      <td className="st-col">
        <StatusBadge outcome="succeeded" />
      </td>
      <td>
        <button
          type="button"
          className="au-link name"
          aria-expanded={open}
          aria-label={open ? s.runs.collapse(group.policy) : s.runs.expand(group.policy)}
          onClick={(e) => (e.stopPropagation(), onToggle())}
        >
          {open ? "▾" : "▸"} {group.policy}
        </button>{" "}
        <span className="au-count">{s.runs.streak(group.runs.length)}</span>
        <div className="sub">{s.runs.streakHint}</div>
      </td>
      <td title={triggerOf(policies, newest)}>
        {formatAbsolute(oldest.createdAt)}
        {s.punct.range.trim()}
        {formatAbsolute(newest.createdAt)}
      </td>
      <td className="right">
        <span className="muted">{DASH}</span>
      </td>
    </tr>
  );
}

/**
 * The runs, newest first, with consecutive successes of a policy folded into
 * one expandable row. The filters are kept in the URL (`policy`, `status`
 * once per selected status, `range`) so a filtered list can be linked; the
 * time range is applied here because the server pages only by cursor. A run
 * opens in the drawer (`?run=`).
 */
export function RunsTab({ policies }: { policies: readonly PolicySummary[] }) {
  const [params, setParams] = useSearchParams();
  const drawer = useDrawerParam("run");
  const locks = useLocks();
  const policy = params.get("policy") ?? "";
  const resource = params.get("resource") ?? "";
  const related = useResourcePolicies(resource);
  const status = STATUSES.filter((st) => params.getAll("status").includes(st));
  const rawRange = params.get("range") ?? "";
  const range: Range = rawRange in RANGES ? (rawRange as Range) : "today";
  const chip = chipOf(status);
  const q = useInfiniteQuery(runsQuery({ policy: policy || undefined, status }));
  const since = daysAgo(RANGES[range]).getTime();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const pageCount = q.data?.pages.length ?? 0;
  const loaded = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const oldest = loaded.at(-1);
  const reached = !!oldest && Date.parse(oldest.createdAt) < since;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !reached && pageCount < RANGE_PAGES) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, reached, pageCount, fetchNextPage]);

  const rows = useMemo(
    () => loaded.filter((r) => (!related.names || related.names.has(r.policy)) && (Date.parse(r.createdAt) >= since || ACTIVE.has(r.status))),
    [loaded, since, related.names],
  );
  const groups = useMemo(() => foldRuns(rows), [rows]);
  const now = useNow(rows.some((r) => ACTIVE.has(r.status)));
  const failedCount = useCount(policy, FAILED, since, related.names);
  const runningCount = useCount(policy, RUNNING, undefined, related.names);
  const waitingCount = useCount(policy, WAITING, undefined, related.names);

  // The order the drawer steps through: what the list shows, with opened groups unfolded.
  const order = groups.flatMap((g) => (g.runs.length > 1 && !expanded.has(g.key) ? [g.runs[0]!.id] : g.runs.map((r) => r.id)));
  const at = drawer.value ? order.indexOf(drawer.value) : -1;

  function update(change: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params);
    change(next);
    setParams(next, { replace: true });
  }
  function setStatuses(list: readonly RunStatus[]) {
    update((next) => {
      next.delete("status");
      for (const st of STATUSES) if (list.includes(st)) next.append("status", st);
    });
  }
  function toggle(st: RunStatus) {
    setStatuses(status.includes(st) ? status.filter((x) => x !== st) : [...status, st]);
  }
  function toggleGroup(key: string) {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  const chips: Chip<StatusChip>[] = [
    { value: "all", label: s.runs.chips.all, count: rows.length },
    { value: "failed", label: s.runs.chips.failed, count: failedCount },
    { value: "running", label: s.runs.chips.running, count: runningCount },
    { value: "waiting", label: s.runs.chips.waiting, count: waitingCount },
  ];
  const noRuns = q.data && !related.pending && groups.length === 0 && !hasNextPage;
  const filtered = policy !== "" || resource !== "" || status.length > 0;

  return (
    <>
      <FilterChips<StatusChip>
        label={s.runs.filterLabel}
        chips={chips}
        value={chip}
        onChange={(c) => c !== "custom" && setStatuses(CHIP_STATUSES[c])}
        moreActive={policy !== "" || chip === "custom"}
        more={
          <div className="stack">
            <div className="field">
              <label htmlFor="r-policy">{s.runs.filterPolicy}</label>
              <select id="r-policy" value={policy} onChange={(e) => update((next) => (e.target.value ? next.set("policy", e.target.value) : next.delete("policy")))}>
                <option value="">{s.common.all}</option>
                {policy && !policies.some((p) => p.name === policy) && <option value={policy}>{policy}</option>}
                {policies.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="r-range">{s.runs.filterRange}</label>
              <select id="r-range" value={range} onChange={(e) => update((next) => (e.target.value === "today" ? next.delete("range") : next.set("range", e.target.value)))}>
                {(["today", "7d", "30d"] as const).map((r) => (
                  <option key={r} value={r}>
                    {s.runs.rangeLong[r]}
                  </option>
                ))}
              </select>
            </div>
            <fieldset className="plain-fieldset">
              <legend className="meta">{s.runs.filterStatus}</legend>
              <div className="row">
                {STATUSES.map((st) => (
                  <label key={st} className="check">
                    <input type="checkbox" checked={status.includes(st)} onChange={() => toggle(st)} />
                    {s.runStatus[st]}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        }
        trailing={
          <Segmented<Range>
            label={s.runs.range.label}
            options={(["today", "7d", "30d"] as const).map((r) => ({ value: r, label: s.runs.range[r] }))}
            value={range}
            onChange={(r) => update((next) => (r === "today" ? next.delete("range") : next.set("range", r)))}
          />
        }
      />
      {resource !== "" && (
        <p className="muted small">
          {s.runs.forResource(resource)}{" "}
          <button type="button" className="btn link small" onClick={() => update((next) => next.delete("resource"))}>
            {s.runs.clearResource}
          </button>
        </p>
      )}
      {(q.isPending || related.pending) && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {noRuns ? (
        <EmptyState title={filtered || loaded.length > 0 ? s.runs.empty : s.runs.emptyNone} hint={filtered || loaded.length > 0 ? undefined : s.runs.emptyHint} />
      ) : (
        groups.length > 0 && (
          <Card flush fold={locks.fold}>
            <table className="t au-table">
              <thead>
                <tr>
                  <th>{s.runs.heads.result}</th>
                  <th>{s.runs.heads.policy}</th>
                  <th>{s.runs.heads.when}</th>
                  <th className="right">{s.runs.heads.took}</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) =>
                  g.runs.length === 1 ? (
                    <RunRow key={g.key} run={g.runs[0]!} policies={policies} now={now} selected={drawer.value === g.runs[0]!.id} onOpen={drawer.show} />
                  ) : (
                    [
                      <GroupRow key={g.key} group={g} policies={policies} open={expanded.has(g.key)} onToggle={() => toggleGroup(g.key)} />,
                      ...(expanded.has(g.key) ? g.runs.map((r) => <RunRow key={r.id} run={r} policies={policies} now={now} selected={drawer.value === r.id} onOpen={drawer.show} child />) : []),
                    ]
                  ),
                )}
              </tbody>
            </table>
          </Card>
        )
      )}
      {locks.none && <p className="au-locks-none muted small">{s.automation.locks.none}</p>}
      {hasNextPage && (
        <p>
          <button type="button" className="btn" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? s.common.loading : s.runs.loadMore}
          </button>
        </p>
      )}
      {locks.dialog}
      {drawer.open && (
        <RunDrawer
          id={drawer.value!}
          onClose={drawer.close}
          onPrevious={at > 0 ? () => drawer.show(order[at - 1]!) : undefined}
          onNext={at >= 0 && at < order.length - 1 ? () => drawer.show(order[at + 1]!) : undefined}
          onOpenRun={drawer.show}
        />
      )}
    </>
  );
}
