import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { PolicySummary, RunSummary } from "../api/types";
import { Dialog } from "../components/dialog";
import { Card, CardGrid, Facts, StateLine } from "../components/layout-blocks";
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

/** The policy's state as a sentence: a failed last run first, then whether it is enabled and paused. */
function policyState(p: PolicySummary): { tone: "ok" | "warn" | "bad" | "idle"; value: string } {
  if (p.lastRun && isFailedRun(p.lastRun.status)) return { tone: "bad", value: s.policies.states.failed };
  if (!p.deployed) return { tone: "idle", value: s.policies.states.draft };
  if (p.paused) return { tone: "warn", value: s.policies.paused };
  if (p.lastRun) return { tone: "ok", value: s.policies.states.lastRun(s.runStatus[p.lastRun.status]) };
  return { tone: "ok", value: s.policies.states.enabled };
}

function PolicyCard({ policy: p, runs }: { policy: PolicySummary; runs: readonly RunSummary[] }) {
  const state = policyState(p);
  const items = !p.deployed
    ? [{ label: s.policies.facts.version, value: s.policies.facts.draftVersion(p.latestVersion) }]
    : [
        { label: s.policies.facts.starts, value: triggersText(p.triggers) },
        {
          label: s.policies.facts.lastRun,
          value: p.lastRun ? <Link to={`/automation/runs/${encodeURIComponent(p.lastRun.id)}`}>{whenLabel(p.lastRun.createdAt)}</Link> : s.automation.neverRun,
        },
        {
          label: s.policies.facts.week,
          value: (
            <span>
              <WeekStrip cells={weekCells(runs)} /> {runs.length > 0 ? s.automation.weekRuns(runs.length) : s.policies.facts.noRuns}
            </span>
          ),
        },
      ];
  return (
    <Card
      title={<Link to={`/automation/policies/${encodeURIComponent(p.name)}`}>{p.name}</Link>}
      state={<StateLine tone={state.tone} value={state.value} />}
      actions={
        state.tone === "bad" && p.lastRun ? (
          <Link className="btn small" to={`/automation/runs/${encodeURIComponent(p.lastRun.id)}`}>
            {s.automation.viewFailure}
          </Link>
        ) : undefined
      }
    >
      <Facts items={items} />
    </Card>
  );
}

/**
 * One card per policy, failing ones first: its state in words, what starts
 * it, its last run and the last seven days. The strip and the weekly count
 * come from the newest runs, grouped by policy here.
 */
export function PolicyList({
  query,
  recent,
}: {
  query: UseQueryResult<PolicySummary[]>;
  recent: { runs: readonly RunSummary[]; error: unknown; refetch: () => void };
}) {
  return (
    <>
      <ErrorBox error={recent.error} onRetry={recent.refetch} />
      <Async q={query}>
        {(all) =>
          all.length === 0 ? (
            <Empty>{s.policies.empty}</Empty>
          ) : (
            <CardGrid min={420}>
              {[...all].sort(byAttention).map((p) => (
                <PolicyCard key={p.name} policy={p} runs={recent.runs.filter((r) => r.policy === p.name)} />
              ))}
            </CardGrid>
          )
        }
      </Async>
    </>
  );
}
