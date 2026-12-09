import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { runsQuery } from "../api/queries";
import type { PolicySummary, RunStatus, RunSummary } from "../api/types";
import { ChipFilter } from "../components/chip-filter";
import { Empty, ErrorBox, Spinner, Tag } from "../components/ui";
import { daysAgo, triggerText, whenLabel } from "../lib/automation";
import { foldRuns } from "../lib/fold";
import type { RunGroup } from "../lib/fold";
import { formatDateTime, formatDuration, spanMs } from "../lib/format";
import { runStatusView } from "../lib/status";
import { s } from "../strings";

const STATUSES: RunStatus[] = ["queued", "running", "suspended", "succeeded", "failed", "cancelled", "interrupted", "dropped"];
const FAILED: readonly RunStatus[] = ["failed", "interrupted"];
const ACTIVE: readonly RunStatus[] = ["queued", "running", "suspended"];

type StatusChip = "all" | "failed" | "running" | "custom";
const RANGES = { today: 0, "7d": 6, "30d": 29 } as const;
type Range = "all" | keyof typeof RANGES;

/** Pages loaded to reach back to the start of a time range, at most. */
const RANGE_PAGES = 10;

function chipOf(status: readonly RunStatus[]): StatusChip {
  if (status.length === 0) return "all";
  if (status.every((st) => FAILED.includes(st))) return "failed";
  if (status.every((st) => ACTIVE.includes(st))) return "running";
  return "custom";
}

/** The trigger of a run in plain words, from the deployed policy's trigger nodes. */
function triggerOf(policies: readonly PolicySummary[], run: RunSummary): string {
  const t = policies.find((p) => p.name === run.policy)?.triggers.find((x) => x.id === run.triggerNode);
  return t ? triggerText(t) : "";
}

function RunMeta({ run, policies, withStatus }: { run: RunSummary; policies: readonly PolicySummary[]; withStatus?: boolean }) {
  const parts = [
    ...(withStatus ? [s.runStatus[run.status]] : []),
    whenLabel(run.createdAt),
    ...(run.startedAt ? [s.run.took(formatDuration(spanMs(run.startedAt, run.finishedAt)))] : []),
    triggerOf(policies, run),
  ].filter(Boolean);
  return (
    <div className="meta sub" title={formatDateTime(run.createdAt)}>
      {parts.join(" · ")}
      {run.mode === "dry" && (
        <>
          {" "}
          <Tag>{s.runMode["dry"]}</Tag>
        </>
      )}
    </div>
  );
}

function RunRow({ group, policies }: { group: RunGroup; policies: readonly PolicySummary[] }) {
  const first = group.runs[0]!;
  if (group.runs.length === 1) {
    const view = runStatusView(first.status);
    return (
      <li className="run-row single">
        <span className={`dot d-${view.tone === "neutral" ? "idle" : view.tone}`} aria-hidden="true" />
        <div className="main">
          <Link className="name" to={`/automation/runs/${encodeURIComponent(first.id)}`}>
            {first.policy}
          </Link>
          <RunMeta run={first} policies={policies} withStatus />
          {first.error && <div className="run-error clip" title={first.error}>{first.error}</div>}
        </div>
      </li>
    );
  }
  return (
    <li className="run-row">
      <details>
        <summary>
          <span className="dot d-ok" aria-hidden="true" />
          <div className="main">
            <span className="name">{group.policy}</span> <span>{s.runs.succeededTimes(group.runs.length)}</span>
            <RunMeta run={first} policies={policies} />
          </div>
          <span className="count">{group.runs.length}</span>
        </summary>
        <ul className="run-sub">
          {group.runs.map((r) => (
            <li key={r.id}>
              <Link to={`/automation/runs/${encodeURIComponent(r.id)}`}>{whenLabel(r.createdAt)}</Link>
              {r.startedAt && <span className="meta"> · {formatDuration(spanMs(r.startedAt, r.finishedAt))}</span>}
              <span className="meta"> · {triggerOf(policies, r)}</span>
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

/**
 * The runs, newest first, with consecutive successes of a policy folded into
 * one expandable row. The filters are kept in the URL (`policy`, `status`
 * once per selected status, `range`) so a filtered list can be linked; the
 * time range is applied here because the server pages only by cursor.
 */
export function RunList({ policies }: { policies: readonly PolicySummary[] }) {
  const [params, setParams] = useSearchParams();
  const policy = params.get("policy") ?? "";
  const status = STATUSES.filter((st) => params.getAll("status").includes(st));
  const rawRange = params.get("range") ?? "";
  const range: Range = rawRange in RANGES ? (rawRange as keyof typeof RANGES) : "all";
  const chip = chipOf(status);
  const q = useInfiniteQuery(runsQuery({ policy: policy || undefined, status }));
  const since = range === "all" ? undefined : daysAgo(RANGES[range]).getTime();

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const pageCount = q.data?.pages.length ?? 0;
  const loaded = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const oldest = loaded.at(-1);
  const reached = !!oldest && since !== undefined && Date.parse(oldest.createdAt) < since;
  useEffect(() => {
    if (since !== undefined && hasNextPage && !isFetchingNextPage && !reached && pageCount < RANGE_PAGES) void fetchNextPage();
  }, [since, hasNextPage, isFetchingNextPage, reached, pageCount, fetchNextPage]);

  const rows = useMemo(() => (since === undefined ? loaded : loaded.filter((r) => Date.parse(r.createdAt) >= since)), [loaded, since]);
  const groups = useMemo(() => foldRuns(rows), [rows]);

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
  function pickChip(c: StatusChip) {
    setStatuses(c === "failed" ? FAILED : c === "running" ? ACTIVE : []);
  }
  function toggle(st: RunStatus) {
    setStatuses(status.includes(st) ? status.filter((x) => x !== st) : [...status, st]);
  }

  return (
    <>
      <ChipFilter<StatusChip>
        label={s.runs.filterStatus}
        chips={[
          { value: "all", label: s.runs.chips.all },
          { value: "failed", label: s.runs.chips.failed },
          { value: "running", label: s.runs.chips.running },
        ]}
        value={chip}
        onChange={pickChip}
        moreActive={policy !== "" || range !== "all" || chip === "custom"}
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
              <select id="r-range" value={range} onChange={(e) => update((next) => (e.target.value === "all" ? next.delete("range") : next.set("range", e.target.value)))}>
                {(["all", "today", "7d", "30d"] as const).map((r) => (
                  <option key={r} value={r}>
                    {s.runs.ranges[r]}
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
      />
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && groups.length === 0 && !hasNextPage && <Empty>{s.runs.empty}</Empty>}
      {groups.length > 0 && (
        <ul className="run-list">
          {groups.map((g) => (
            <RunRow key={g.key} group={g} policies={policies} />
          ))}
        </ul>
      )}
      {hasNextPage && (
        <p>
          <button type="button" className="btn" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? s.common.loading : s.common.more}
          </button>
        </p>
      )}
    </>
  );
}
