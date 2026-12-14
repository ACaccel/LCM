import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { attentionQuery, overviewQuery, resourceQuery, resourcesQuery, resourceTypesQuery } from "../api/queries";
import type { ResourceType, ResourceTypeName } from "../api/types";
import { EmptyState } from "../components/empty-state";
import { FilterChips, Segmented } from "../components/filter-chips";
import type { Chip } from "../components/filter-chips";
import { MoreMenu } from "../components/more-menu";
import { PageHeader } from "../components/page-header";
import { Async, ErrorBox, Field } from "../components/ui";
import { hostFlagOf, useHostDrift } from "../lib/host-components";
import { translate } from "../lib/messages";
import { matchesQuery, observationOf, serviceMetrics } from "../lib/resource-list";
import { countProblems, factsOfSummary, resourceState, withHostFlag } from "../lib/resource-status";
import { startOfDay } from "../lib/time";
import { s } from "../strings";
import { AddResourceDialog } from "./add-resource";
import { BulkBar } from "./bulk-bar";
import { ImportYamlDialog } from "./import-yaml-dialog";
import { ArchiveList, ResourceTable } from "./resource-table";
import type { ListRow } from "./resource-table";
import { TopologyView } from "./topology";

type ChipValue = "all" | "problems" | ResourceTypeName;
type View = "list" | "graph";

/** The order groups take when the server has not described the types yet. */
const DEFAULT_ORDER: readonly ResourceTypeName[] = ["service", "machine", "router"];

function isType(types: readonly ResourceType[] | undefined, v: string): v is ResourceTypeName {
  return !!types?.some((t) => t.type === v);
}

/** How many retired names the closed line spells out before it says "…". */
const FOLD_NAMES = 3;

export function ResourcesPage() {
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  // The graph view was once `view=topology`; old links keep working.
  const legacyView = params.get("view") === "topology";
  useEffect(() => {
    if (!legacyView) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("view", "graph");
        return next;
      },
      { replace: true },
    );
  }, [legacyView, setParams]);

  const types = useQuery(resourceTypesQuery());
  const rawType = params.get("type") ?? "";
  const type = isType(types.data, rawType) ? rawType : undefined;
  const search = params.get("q") ?? "";
  const label = params.get("label") ?? "";
  const retiredView = params.get("phase") === "retired";
  const onlyProblems = params.get("problems") === "1";
  const archived = params.get("archived") === "1";
  const view: View = params.get("view") === "graph" ? "graph" : "list";
  const create = params.get("create") ?? "";
  const listing = !archived && view === "list";

  const labels = label
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  // Type and problem filters run in the page, so the chips can count every type.
  const list = useQuery({ ...resourcesQuery({ label: labels }), enabled: listing });
  // Availability and the latest activity of every resource come in one request.
  const overview = useQuery({ ...overviewQuery(startOfDay()), enabled: listing });
  const attention = useQuery({ ...attentionQuery(), enabled: listing });
  // Host files behind this build make the local machine a problem, as in the navigation and the overview.
  const host = hostFlagOf(useHostDrift());

  const items = list.data;
  const managed = useMemo(() => (items ?? []).filter((r) => r.phase === "managed"), [items]);
  const retired = useMemo(() => (items ?? []).filter((r) => r.phase === "retired"), [items]);
  const scope = retiredView ? retired : managed;
  // A machine's or router's figures come from its own status; the list summary has none.
  const observed = managed.filter((r) => r.type === "machine" || r.type === "router");
  const details = useQueries({ queries: observed.map((r) => resourceQuery(r.name)) });

  const rowsOf = (): ListRow[] => {
    const cards = new Map((overview.data?.resources ?? []).map((c) => [c.name, c]));
    const reasons = new Map((overview.data?.attention ?? []).map((a) => [a.name, a.reasons.map(translate).join(s.punct.clauses)]));
    const incidents = new Map<string, number>();
    for (const item of attention.data?.items ?? []) {
      if (item.kind === "security" && item.machineId) incidents.set(item.machineId, (incidents.get(item.machineId) ?? 0) + 1);
    }
    const detailOf = new Map(observed.map((r, i) => [r.name, details[i]?.data]));
    return scope.map((r): ListRow => {
      const found = reasons.get(r.name) ?? "";
      const state = withHostFlag(resourceState({ ...factsOfSummary(r), reasons: found ? [found] : undefined }), r.name, host);
      const card = cards.get(r.name);
      const observation = observationOf(detailOf.get(r.name));
      return {
        r,
        state,
        reason: state.problem ? state.reason : "",
        metrics: r.type === "service" ? serviceMetrics(r.deployedVersion, card?.uptime) : (observation?.metrics ?? ""),
        last: card?.lastActivity ? { message: card.lastActivity.summaryMessage, time: card.lastActivity.time } : null,
        observation,
        incidents: r.type === "machine" ? (incidents.get(r.id) ?? 0) : 0,
      };
    });
  };
  const rows = rowsOf();

  function set(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  function pick(v: ChipValue) {
    const next = new URLSearchParams(params);
    next.delete("type");
    next.delete("problems");
    if (v === "problems") next.set("problems", "1");
    else if (v !== "all") next.set("type", v);
    setParams(next, { replace: true });
  }

  function setBatchMode(on: boolean) {
    setBatch(on);
    if (!on) setSelected(new Set());
  }

  // "/" jumps to the search box, unless the reader is typing somewhere or a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const problems = countProblems(
    managed.map((r) => ({ ...factsOfSummary(r), name: r.name })),
    host,
  );
  const summary = items && (
    <>
      {s.resources.summary.total(managed.length)}
      {s.punct.comma}
      {problems.problems > 0 ? <b className={problems.bad > 0 ? "rl-bad" : "rl-warn"}>{s.resources.summary.problems(problems.problems)}</b> : s.resources.summary.none}
    </>
  );

  const chips = (): Chip<ChipValue>[] => {
    const count = (f: (x: ListRow) => boolean) => (list.data ? rows.filter(f).length : undefined);
    const typed = (types.data ?? []).map((t) => ({ value: t.type as ChipValue, label: s.resources.chips[t.type], count: count((x) => x.r.type === t.type) }));
    return [
      { value: "all", label: s.resources.chips.all, count: list.data ? rows.length : undefined },
      ...(list.data ? [{ value: "problems" as ChipValue, label: s.resources.chips.problems, count: count((x) => x.state.problem) }] : []),
      // Only the types that have resources get a chip.
      ...typed.filter((c) => c.count === undefined || c.count > 0),
    ];
  };

  const filtersActive = !!label || retiredView || archived;
  const more = (
    <div className="stack">
      {!archived && (
        <>
          <Field label={s.resources.filterLabel} htmlFor="f-label">
            <input id="f-label" type="search" value={label} placeholder="tier=web" onChange={(e) => set("label", e.target.value)} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={retiredView} onChange={(e) => set("phase", e.target.checked ? "retired" : "")} />
            {s.resources.retiredOnly}
          </label>
        </>
      )}
      <label className="check">
        <input type="checkbox" checked={archived} onChange={(e) => set("archived", e.target.checked ? "1" : "")} />
        {s.resources.archived}
      </label>
    </div>
  );

  const switcher = (
    <Segmented
      label={s.resources.view.label}
      value={view}
      options={[
        { value: "list", label: s.resources.view.list },
        { value: "graph", label: s.resources.view.graph },
      ]}
      onChange={(v) => set("view", v === "list" ? "" : v)}
    />
  );

  const active: ChipValue = onlyProblems ? "problems" : (type ?? "all");
  const retiredFold = (
    <div className="rl-foot">
      {retiredView ? (
        <>
          <span className="muted">{s.resources.retired.showing(retired.length)}</span>
          <button type="button" className="btn link small" onClick={() => set("phase", "")}>
            {s.resources.retired.back}
          </button>
        </>
      ) : (
        retired.length > 0 && (
          <button type="button" className="rl-fold" aria-expanded="false" onClick={() => set("phase", "retired")}>
            {s.resources.retired.fold(retired.length, retired.slice(0, FOLD_NAMES).map((r) => r.name).join(s.punct.list) + (retired.length > FOLD_NAMES ? "…" : ""))}
          </button>
        )
      )}
      <span className="grow" />
      <button type="button" className="btn link small" onClick={() => set("archived", "1")}>
        {s.resources.retired.archives}
      </button>
    </div>
  );

  return (
    <div className="page rl">
      <PageHeader
        title={s.resources.title}
        summary={view === "graph" ? undefined : summary}
        actions={
          <>
            <MoreMenu items={[{ key: "yaml", label: s.resources.importYaml, onSelect: () => set("create", "yaml") }]} />
            <button type="button" className="btn primary" disabled={!types.isSuccess} onClick={() => set("create", "1")}>
              {s.resources.create}
            </button>
          </>
        }
      />
      <ErrorBox error={types.error ? new Error(s.resources.typeLoadFailed) : null} onRetry={() => void types.refetch()} />
      {view === "graph" ? (
        <>
          <div className="rl-toolbar">
            <span className="grow" />
            {switcher}
          </div>
          <TopologyView />
        </>
      ) : (
        <>
          <div className="rl-toolbar">
            <input
              ref={searchRef}
              className="rl-search"
              type="search"
              aria-label={s.resources.search}
              placeholder={s.resources.searchPlaceholder}
              value={search}
              onChange={(e) => set("q", e.target.value)}
            />
            <FilterChips
              label={s.resources.filterType}
              chips={archived ? [] : chips()}
              value={archived ? "all" : active}
              onChange={pick}
              more={more}
              moreActive={filtersActive}
              trailing={
                <>
                  {!archived && (
                    <button type="button" className="btn small" aria-pressed={batch} title={s.bulk.modeHint} onClick={() => setBatchMode(!batch)}>
                      {s.bulk.mode}
                    </button>
                  )}
                  {switcher}
                </>
              }
            />
          </div>
          {archived ? (
            <>
              <p className="meta">{s.resources.archivedNote}</p>
              <ArchiveList type={type} search={search} />
              <p>
                <button type="button" className="btn link small" onClick={() => set("archived", "")}>
                  {s.resources.retired.back}
                </button>
              </p>
            </>
          ) : (
            <Async q={list}>
              {() => {
                const shown = rows.filter((x) => matchesQuery(x.r, search) && (!type || x.r.type === type) && (!onlyProblems || x.state.problem));
                const toggle = (name: string) => {
                  const next = new Set(selected);
                  if (!next.delete(name)) next.add(name);
                  setSelected(next);
                };
                const toggleAll = (names: string[], on: boolean) => {
                  const next = new Set(selected);
                  for (const n of names) {
                    if (on) next.add(n);
                    else next.delete(n);
                  }
                  setSelected(next);
                };
                return (
                  <div className="stack">
                    {batch && <BulkBar shown={shown.map((x) => x.r)} selected={selected} setSelected={setSelected} onCancel={() => setBatchMode(false)} />}
                    {shown.length === 0 ? (
                      items?.length === 0 ? (
                        <EmptyState title={s.resources.emptyAll}>
                          <button type="button" className="btn primary" onClick={() => set("create", "1")}>
                            {s.resources.create}
                          </button>
                        </EmptyState>
                      ) : (
                        <EmptyState title={s.resources.empty}>{retiredFold}</EmptyState>
                      )
                    ) : (
                      <ResourceTable rows={shown} order={types.data?.map((t) => t.type) ?? DEFAULT_ORDER} batch={batch} selected={selected} onToggle={toggle} onToggleAll={toggleAll} footer={retiredFold} />
                    )}
                  </div>
                );
              }}
            </Async>
          )}
        </>
      )}
      {create && types.data && (create === "yaml" || isType(types.data, create)) && <ImportYamlDialog types={types.data} initialType={isType(types.data, create) ? create : type} onClose={() => set("create", "")} />}
      {create && create !== "yaml" && !(types.data && isType(types.data, create)) && <AddResourceDialog onClose={() => set("create", "")} />}
    </div>
  );
}
