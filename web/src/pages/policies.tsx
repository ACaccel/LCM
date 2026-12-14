import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { PolicySummary } from "../api/types";
import { Card } from "../components/card";
import { Dialog } from "../components/dialog";
import { EmptyState } from "../components/empty-state";
import { FilterChips } from "../components/filter-chips";
import type { Chip } from "../components/filter-chips";
import { MoreMenu } from "../components/more-menu";
import type { MenuItem } from "../components/more-menu";
import { StatusBadge } from "../components/status-badge";
import { Time } from "../components/time";
import { Field } from "../components/ui";
import { byAttention, notificationTargets, policyStanding, policyTargets, runOutcome, STANDING_STATE, triggersText } from "../lib/automation";
import type { PolicyStanding } from "../lib/automation";
import { nameMatches } from "../lib/list";
import { s } from "../strings";
import { usePolicyPause } from "./policy/use-pause";

const NAME_RE = /^[a-z]([a-z0-9-]*[a-z0-9])?$/;
const DASH = "—";

type FilterValue = "all" | "problems" | "paused" | "draft" | "notifies";

/** Asks for a name and opens the editor on a new, unsaved policy of that name. */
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
    <Dialog
      title={s.policies.create}
      onClose={onClose}
      dirty={name !== ""}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="submit" form="policy-create" className="btn primary" disabled={!name || !!problem}>
            {s.policies.createFromTemplate}
          </button>
        </>
      }
    >
      <form id="policy-create" className="stack" onSubmit={submit}>
        <Field label={s.policies.newName} htmlFor="p-name" hint={problem ? <span className="error-text">{problem}</span> : s.policies.newNameHelp}>
          <input id="p-name" type="text" value={name} onChange={(e) => setName(e.target.value)} data-autofocus required maxLength={63} />
        </Field>
      </form>
    </Dialog>
  );
}

/** Seven small bars, oldest first: green for a day of successes, red for a day with a failure, grey for no runs. */
export function WeekStrip({ days }: { days: PolicySummary["recentRuns"] }) {
  return (
    <span className="au-week" role="img" aria-label={s.automation.week.label}>
      {days.map((d) => (
        <i key={d.day} className={d.failed > 0 ? "bad" : d.succeeded > 0 ? "ok" : "none"} title={s.automation.week.day(d.day, d.succeeded, d.failed)} />
      ))}
    </span>
  );
}

function StatusCell({ standing }: { standing: PolicyStanding }) {
  if (standing === "paused") return <StatusBadge state="off" label={s.policies.status.paused} />;
  if (standing === "draft") return <StatusBadge state="off" label={s.policies.status.draft} />;
  return <StatusBadge state={STANDING_STATE[standing]} />;
}

/** The line under the name: why the status is what it is, then where notifications go. */
function reasonOf(p: PolicySummary, standing: PolicyStanding): string {
  const kinds = [...new Set(notificationTargets(p.notifications).map((n) => n.label))].join(s.punct.list);
  switch (standing) {
    case "failed":
      return s.policies.reason.failed;
    case "paused":
      return s.policies.reason.paused;
    case "draft":
      return s.policies.reason.draft;
    default: {
      const version = s.policies.reason.version(p.deployedVersion ?? p.latestVersion);
      return kinds ? `${version}${s.punct.comma}${s.policies.reason.notifies(kinds)}` : version;
    }
  }
}

function Targets({ policy }: { policy: PolicySummary }) {
  const { names, dynamic } = policyTargets(policy);
  if (names.length === 0) return dynamic ? <span className="muted">{s.policies.targets.dynamic}</span> : <span className="muted">{DASH}</span>;
  const shown = names.slice(0, 2);
  return (
    <>
      {shown.map((n, i) => (
        <span key={n}>
          {i > 0 && s.punct.list}
          <Link to={`/resources/${encodeURIComponent(n)}`}>{n}</Link>
        </span>
      ))}
      {names.length > shown.length && <span className="muted"> {s.policies.targets.more(names.length - shown.length)}</span>}
    </>
  );
}

function LastRun({ policy }: { policy: PolicySummary }) {
  const run = policy.lastRun;
  if (!run) return <span className="muted">{s.policies.neverRun}</span>;
  return (
    <Link className="au-last" to={`/automation/runs?run=${encodeURIComponent(run.id)}`}>
      <StatusBadge outcome={runOutcome(run.status)} /> <Time at={run.createdAt} />
    </Link>
  );
}

function PolicyRow({ policy: p }: { policy: PolicySummary }) {
  const navigate = useNavigate();
  const pause = usePolicyPause();
  const standing = policyStanding(p);
  const href = `/automation/policies/${encodeURIComponent(p.name)}`;
  const items: MenuItem[] = [
    { key: "open", label: s.policies.row.open, onSelect: () => void navigate(href) },
    { key: "runs", label: s.policies.row.runs, onSelect: () => void navigate(`/automation/runs?policy=${encodeURIComponent(p.name)}&range=30d`) },
    {
      key: "run",
      label: s.policies.row.run,
      onSelect: () => void navigate(`${href}?action=run`),
      ...(p.deployed ? {} : { disabledReason: s.editor.runNotDeployed }),
    },
    ...(p.deployed
      ? [{ key: "pause", label: p.paused ? s.policies.row.resume : s.policies.row.pause, onSelect: () => !pause.isPending && pause.mutate({ name: p.name, paused: p.paused }) }]
      : []),
  ];
  return (
    <tr className={standing === "paused" || standing === "draft" ? "dim" : undefined}>
      <td className="st-col">
        <StatusCell standing={standing} />
      </td>
      <td>
        <Link className="name" to={href}>
          {p.name}
        </Link>
        <div className="sub">{reasonOf(p, standing)}</div>
      </td>
      <td>{p.deployed ? triggersText(p.triggers) : <span className="muted">{DASH}</span>}</td>
      <td>{p.deployed ? <Targets policy={p} /> : <span className="muted">{DASH}</span>}</td>
      <td>
        <LastRun policy={p} />
      </td>
      <td>
        <WeekStrip days={p.recentRuns} />
      </td>
      <td className="menu">
        <MoreMenu compact items={items} label={s.policies.row.label(p.name)} />
      </td>
    </tr>
  );
}

const FILTERS: Record<FilterValue, (p: PolicySummary) => boolean> = {
  all: () => true,
  problems: (p) => policyStanding(p) === "failed",
  paused: (p) => policyStanding(p) === "paused",
  draft: (p) => policyStanding(p) === "draft",
  notifies: (p) => p.notifications.length > 0,
};

function isFilter(v: string | null): v is FilterValue {
  return v !== null && v in FILTERS;
}

/**
 * Policies as a table, problems first. The search text and the filter chip
 * live in the URL (`q`, `filter`) so a filtered list can be linked.
 */
export function PolicyList({ policies, onCreate, onTemplate }: { policies: readonly PolicySummary[]; onCreate: () => void; onTemplate: () => void }) {
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const rawFilter = params.get("filter");
  const filter: FilterValue = isFilter(rawFilter) ? rawFilter : "all";

  function update(name: string, value: string | null) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  }

  if (policies.length === 0) {
    return (
      <EmptyState title={s.policies.empty.title} hint={s.policies.empty.hint}>
        <button type="button" className="btn" onClick={onTemplate}>
          {s.templates.fromTemplate}
        </button>
        <button type="button" className="btn primary" onClick={onCreate}>
          {s.policies.createAction}
        </button>
      </EmptyState>
    );
  }

  const chips: Chip<FilterValue>[] = (["all", "problems", "paused", "draft", "notifies"] as const).map((value) => ({
    value,
    label: s.policies.chips[value],
    count: policies.filter(FILTERS[value]).length,
  }));
  const rows = policies.filter((p) => FILTERS[filter](p) && nameMatches(p.name, search)).sort(byAttention);

  return (
    <>
      <FilterChips<FilterValue>
        label={s.policies.filterLabel}
        chips={chips}
        value={filter}
        onChange={(v) => update("filter", v === "all" ? null : v)}
        leading={
          <input type="search" className="au-search" aria-label={s.policies.search} placeholder={s.policies.search} value={search} onChange={(e) => update("q", e.target.value || null)} />
        }
      />
      {rows.length === 0 ? (
        <EmptyState title={s.policies.empty.noMatch} />
      ) : (
        <Card flush>
          <table className="t au-table">
            <thead>
              <tr>
                <th>{s.policies.heads.state}</th>
                <th>{s.policies.heads.policy}</th>
                <th>{s.policies.heads.trigger}</th>
                <th>{s.policies.heads.targets}</th>
                <th>{s.policies.heads.lastRun}</th>
                <th>{s.policies.heads.week}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <PolicyRow key={p.name} policy={p} />
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
