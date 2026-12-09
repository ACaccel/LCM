import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { PolicySummary, RunSummary } from "../api/types";
import { Dialog } from "../components/dialog";
import { Async, Empty, ErrorBox, Field } from "../components/ui";
import { isFailedRun, triggersText, weekCells, whenLabel } from "../lib/automation";
import type { DayCell } from "../lib/automation";
import { s } from "../strings";

const NAME_RE = /^[a-z]([a-z0-9-]*[a-z0-9])?$/;

export function CreateDialog({ existing, onClose }: { existing: Set<string>; onClose: () => void }) {
  const [name, setName] = useState("");
  const navigate = useNavigate();
  const problem = name && !NAME_RE.test(name) ? s.policies.newNameHelp : existing.has(name) ? s.policies.exists : "";
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name || problem) return;
    onClose();
    void navigate(`/automation/policies/${encodeURIComponent(name)}?new=1`);
  }
  return (
    <Dialog title={s.policies.create} onClose={onClose} dirty={name !== ""}>
      <form className="stack" onSubmit={submit}>
        <Field label={s.policies.newName} htmlFor="p-name" hint={s.policies.newNameHelp}>
          <input id="p-name" type="text" value={name} onChange={(e) => setName(e.target.value)} data-autofocus required maxLength={63} />
        </Field>
        {problem && <div className="banner error">{problem}</div>}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="submit" className="btn primary" disabled={!name || !!problem}>
            {s.policies.createFromTemplate}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Failing policies first, then the ones that are running (newest run first), then those not enabled. */
function rank(p: PolicySummary): number {
  if (p.lastRun && isFailedRun(p.lastRun.status)) return 0;
  return p.deployed ? 1 : 2;
}

function byAttention(a: PolicySummary, b: PolicySummary): number {
  const r = rank(a) - rank(b);
  if (r !== 0) return r;
  const ta = a.lastRun ? Date.parse(a.lastRun.createdAt) : -Infinity;
  const tb = b.lastRun ? Date.parse(b.lastRun.createdAt) : -Infinity;
  return tb - ta || a.name.localeCompare(b.name);
}

function WeekStrip({ cells }: { cells: readonly DayCell[] }) {
  return (
    <span className="week" role="img" aria-label={s.automation.week.label}>
      {cells.map((c) => (
        <i key={c.day} className={c.failed > 0 ? "bad" : c.succeeded > 0 ? "ok" : "none"} title={s.automation.week.day(c.day, c.succeeded, c.failed)} />
      ))}
    </span>
  );
}

function PolicyRow({ policy: p, runs }: { policy: PolicySummary; runs: readonly RunSummary[] }) {
  const failed = !!p.lastRun && isFailedRun(p.lastRun.status);
  const tone = failed ? "bad" : !p.deployed ? "idle" : p.paused ? "warn" : "ok";
  const last = p.lastRun ? s.automation.lastRun(whenLabel(p.lastRun.createdAt), s.runStatus[p.lastRun.status]) : s.automation.neverRun;
  const parts = !p.deployed
    ? [s.automation.notEnabled(p.latestVersion)]
    : [triggersText(p.triggers), ...(p.paused ? [s.policies.paused] : []), last, ...(runs.length > 0 ? [s.automation.weekRuns(runs.length)] : [])];
  return (
    <li className={`policy-row${failed ? " crit" : ""}`}>
      <span className={`dot d-${tone}`} aria-hidden="true" />
      <div className="main">
        <Link className="name" to={`/automation/policies/${encodeURIComponent(p.name)}`}>
          {p.name}
        </Link>
        <div className="meta sub">{parts.join(" · ")}</div>
      </div>
      {p.deployed && <WeekStrip cells={weekCells(runs)} />}
      {failed && p.lastRun && (
        <Link className="btn small" to={`/automation/runs/${encodeURIComponent(p.lastRun.id)}`}>
          {s.automation.viewFailure}
        </Link>
      )}
    </li>
  );
}

/**
 * One row per policy: what starts it, how its last run went and a strip of
 * the last seven days. The strip and the weekly count come from the newest
 * runs, grouped by policy here.
 */
export function PolicyList({ query, recent }: { query: UseQueryResult<PolicySummary[]>; recent: { runs: readonly RunSummary[]; error: unknown; refetch: () => void } }) {
  return (
    <>
      <ErrorBox error={recent.error} onRetry={recent.refetch} />
      <Async q={query}>
        {(all) =>
          all.length === 0 ? (
            <Empty>{s.policies.empty}</Empty>
          ) : (
            <ul className="policy-list">
              {[...all].sort(byAttention).map((p) => (
                <PolicyRow key={p.name} policy={p} runs={recent.runs.filter((r) => r.policy === p.name)} />
              ))}
            </ul>
          )
        }
      </Async>
    </>
  );
}
