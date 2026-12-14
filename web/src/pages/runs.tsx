import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { runsQuery } from "../api/queries";
import type { PolicySummary, RunStatus, RunSummary } from "../api/types";
import { ChipFilter } from "../components/chip-filter";
import { LogList, LogRow } from "../components/log-list";
import { Empty, ErrorBox, Pill, Spinner, Tag } from "../components/ui";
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

/**
 * The trigger of a run in plain words, from the deployed policy's trigger nodes.
 * A manual trigger is not listed among them, so a node the policy does not
 * list was a manual start.
 */
function triggerOf(policies: readonly PolicySummary[], run: RunSummary): string {
  const policy = policies.find((p) => p.name === run.policy);
  if (!policy) return "";
  const t = policy.triggers.find((x) => x.id === run.triggerNode);
  return t ? triggerText(t) : s.automation.trigger.manual;
}

function RunWhen({ run }: { run: RunSummary }) {
  return (
    <time dateTime={run.createdAt} title={formatDateTime(run.createdAt)}>
      {whenLabel(run.createdAt)}
    </time>
  );
}

const took = (run: RunSummary) => (run.startedAt ? formatDuration(spanMs(run.startedAt, run.finishedAt)) : "-");

/** A run is one row; consecutive successes of a policy are one row that opens to its runs. */
function RunRow({ group, policies }: { group: RunGroup; policies: readonly PolicySummary[] }) {
  const first = group.runs[0]!;
  if (group.runs.length === 1) {
    const view = runStatusView(first.status);
    return (
      <LogRow
        cells={[
          <RunWhen key="w" run={first} />,
          <>
            <Link className="name" to={`/automation/runs/${encodeURIComponent(first.id)}`}>
              {first.policy}
            </Link>
            {first.mode === "dry" && (
              <>
                {" "}
                <Tag>{s.runMode["dry"]}</Tag>
              </>
            )}
            {first.error && (
              <span className="log-clip error-text" title={first.error}>
                {" "}
                {first.error}
              </span>
            )}
          </>,
          <Pill key="s" view={view} />,
          took(first),
          triggerOf(policies, first),
        ]}
      />
    );
  }
  return (
    <LogRow
      cells={[
        <RunWhen key="w" run={first} />,
        <b key="n">{group.policy}</b>,
        <Pill key="s" view={{ tone: "ok", icon: "✓", label: s.runs.succeededTimes(group.runs.length) }} />,
        took(first),
        triggerOf(policies, first),
      ]}
      expand={
        <ul className="run-sub">
          {group.runs.map((r) => (
            <li key={r.id}>
              <Link to={`/automation/runs/${encodeURIComponent(r.id)}`}>{whenLabel(r.createdAt)}</Link>
              <span className="meta">
                {s.punct.comma}
                {[took(r), triggerOf(policies, r)].filter(Boolean).join(s.punct.comma)}
              </span>
            </li>
          ))}
        </ul>
      }
    />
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
              <select
                id="r-policy"
                value={policy}
                onChange={(e) => update((next) => (e.target.value ? next.set("policy", e.target.value) : next.delete("policy")))}
              >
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
              <select
                id="r-range"
                value={range}
                onChange={(e) => update((next) => (e.target.value === "all" ? next.delete("range") : next.set("range", e.target.value)))}
              >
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
        <LogList
          label={s.runs.title}
          columns="8.5em minmax(10em, 1.4fr) 12em 5em minmax(8em, 1fr)"
          heads={[s.runs.heads.when, s.runs.heads.policy, s.runs.heads.result, s.runs.heads.took, s.runs.heads.trigger]}
          expandable
        >
          {groups.map((g) => (
            <RunRow key={g.key} group={g} policies={policies} />
          ))}
        </LogList>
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
