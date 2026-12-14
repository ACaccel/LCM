import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { client, unwrap, yamlBody } from "../api/client";
import { archivesQuery, overviewQuery, qk, resourceQuery, resourcesQuery, resourceTypesQuery } from "../api/queries";
import type { ActionName, ResourceSummary, ResourceType, ResourceTypeName } from "../api/types";
import { ActionMenu } from "../components/action-menu";
import type { MenuItem } from "../components/action-menu";
import { PhasePill, TypeTag } from "../components/badges";
import { ChipFilter } from "../components/chip-filter";
import type { Chip } from "../components/chip-filter";
import { Dialog } from "../components/dialog";
import { SortTh, useSort } from "../components/sort-header";
import { StatusLine } from "../components/status-line";
import { useToast } from "../components/toast";
import { Async, Empty, ErrorBox, Field, PageHead, Tag } from "../components/ui";
import { ValidationReport } from "../components/validation";
import { YamlEditor } from "../components/yaml-editor-lazy";
import { AddResourceDialog } from "./add-resource";
import { BULK_ACTIONS, BulkActionDialog } from "./bulk-action-dialog";
import { TopologyView } from "./topology";
import { actionLabel } from "../lib/actions";
import { formatDateTime, formatTime, shortVersion, startOfDay } from "../lib/format";
import { nameMatches, sortRows } from "../lib/list";
import { isRemote, usedPercent } from "../lib/machine";
import type { StatusView } from "../lib/status";
import { resourceSkeleton } from "../lib/templates";
import { s } from "../strings";
import { hasProblem, mergedStatus, monitorOnly, whenText } from "./resource/summary";

const DASH = "—";

type ChipValue = "all" | "problems" | ResourceTypeName;
type View = "list" | "topology";

const phases = ["retired"] as const;

const resourceSortKeys = ["name", "status", "version"] as const;
type ResourceSortKey = (typeof resourceSortKeys)[number];

/** Problems sort first: down and failed before degraded, then everything else. */
function statusRank(r: ResourceSummary): number {
  if (!hasProblem(r)) return 3;
  return r.health === "down" || r.state === "failed" || r.state === "offline" ? 0 : 1;
}

const resourceSort: Record<ResourceSortKey, (r: ResourceSummary) => string | number> = {
  name: (r) => r.name,
  // The name breaks ties, so the default order is problems first, then A to Z.
  status: (r) => `${statusRank(r)}:${r.name}`,
  version: (r) => r.deployedVersion,
};

function isType(types: readonly ResourceType[] | undefined, v: string): v is ResourceTypeName {
  return !!types?.some((t) => t.type === v);
}

const DOT: Record<StatusView["tone"], string> = { ok: "d-ok", warn: "d-warn", bad: "d-bad", info: "d-info", neutral: "d-neutral" };

/** One dot and one word; both a state and a health only when they disagree. */
function StatusCell({ r }: { r: ResourceSummary }) {
  return (
    <span className="status-cell">
      {mergedStatus(r).map((v) => (
        <span key={v.label} className="status-item">
          <span className={`dot ${DOT[v.tone]}`} aria-hidden="true" />
          {v.label}
        </span>
      ))}
    </span>
  );
}

/** Service actions the row menu opens on the detail page, where the confirmation and impact dialogs live. */
const ROW_ACTIONS: readonly ActionName[] = ["deploy", "restart", "stop", "backup"];

function ResourceRow({
  r,
  activity,
  batch,
  selected,
  onToggle,
}: {
  r: ResourceSummary;
  activity: string;
  batch: boolean;
  selected: boolean;
  onToggle: (name: string) => void;
}) {
  const navigate = useNavigate();
  const service = r.type === "service";
  const href = `/resources/${encodeURIComponent(r.name)}`;
  const items: MenuItem[] = [{ key: "open", label: s.resources.openDetails, onSelect: () => void navigate(href) }];
  if (service && r.phase === "managed" && !monitorOnly(r)) {
    for (const a of ROW_ACTIONS) {
      items.push({ key: a, label: `${actionLabel(a)}…`, onSelect: () => void navigate(`${href}/overview?action=${a}`) });
    }
  }
  return (
    <tr>
      {batch && (
        <td>
          <input
            type="checkbox"
            checked={selected}
            disabled={!service || r.phase !== "managed"}
            title={service ? undefined : s.bulk.onlyServices}
            aria-label={s.bulk.selectRow(r.name)}
            onChange={() => onToggle(r.name)}
          />
        </td>
      )}
      <td>
        <Link to={href}>{r.name}</Link>
        <span className="name-tags">
          {r.phase !== "managed" && <PhasePill phase={r.phase} />}
          {monitorOnly(r) && <Tag title={s.resources.monitorOnlyHint}>{s.resources.monitorOnly}</Tag>}
          {!service && <Tag>{s.resourceType[r.type]}</Tag>}
          {isRemote(r) && <Tag title={s.resources.remoteHint}>{s.resources.remote}</Tag>}
        </span>
      </td>
      <td>
        <StatusCell r={r} />
      </td>
      <td>{r.deployedVersion ? <code>{shortVersion(r.deployedVersion)}</code> : <span className="meta">{DASH}</span>}</td>
      <td>{activity || <span className="meta">{DASH}</span>}</td>
      <td className="row-menu">
        <ActionMenu compact items={items} label={s.resources.rowActions(r.name)} />
      </td>
    </tr>
  );
}

function ArchiveList({ type, search }: { type: ResourceTypeName | undefined; search: string }) {
  const q = useQuery(archivesQuery(type));
  return (
    <Async q={q}>
      {(items) => {
        const shown = items.filter((r) => nameMatches(r.name, search));
        return shown.length === 0 ? (
          <Empty>{s.resources.emptyArchives}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{s.resources.columns.name}</th>
                  <th>{s.resources.columns.type}</th>
                  <th>{s.common.version}</th>
                  <th>{s.resources.columns.archivedAt}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/resources/${encodeURIComponent(`@${r.id}`)}`}>{r.name}</Link>
                      <div className="meta">
                        <code>{r.id}</code>
                      </div>
                    </td>
                    <td>
                      <TypeTag type={r.type} adapter={r.adapter} />
                    </td>
                    <td>{s.config.version(r.version)}</td>
                    <td>{formatDateTime(r.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }}
    </Async>
  );
}

/**
 * Two steps: the type and adapter come from `/resource-types`, then the
 * document is edited as YAML and validated by the server. Nothing about the
 * config fields is decided here.
 */
function CreateDialog({ types, initialType, onClose }: { types: ResourceType[]; initialType: ResourceTypeName | undefined; onClose: () => void }) {
  const first = types.find((t) => t.type === initialType) ?? types[0];
  const [type, setType] = useState<ResourceTypeName | undefined>(first?.type);
  const [adapter, setAdapter] = useState(first?.adapters[0] ?? "");
  const [text, setText] = useState<string | null>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const descriptor = types.find((t) => t.type === type);

  const validate = useMutation({
    mutationFn: () => unwrap(client.POST("/validate", { body: (text ?? "") as never, ...yamlBody })),
  });
  const create = useMutation({
    mutationFn: () => unwrap(client.POST("/resources", { body: (text ?? "") as never, ...yamlBody })),
    onSuccess: (doc) => {
      void qc.invalidateQueries({ queryKey: qk.resourcesAll() });
      toast.success(s.resources.created);
      onClose();
      void navigate(`/resources/${encodeURIComponent(doc.name)}`);
    },
  });

  function pickType(next: string) {
    const t = types.find((x) => x.type === next);
    setType(t?.type);
    setAdapter(t?.adapters[0] ?? "");
  }

  const editing = text !== null;
  return (
    <Dialog
      title={s.resources.createTitle}
      wide
      onClose={onClose}
      dirty={editing || type !== first?.type || adapter !== (first?.adapters[0] ?? "")}
      pending={create.isPending}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          {editing ? (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setText(null);
                  validate.reset();
                  create.reset();
                }}
              >
                {s.common.back}
              </button>
              <button type="button" className="btn" disabled={validate.isPending} onClick={() => validate.mutate()}>
                {s.resources.validate}
              </button>
              <button type="button" className="btn primary" disabled={create.isPending} onClick={() => create.mutate()}>
                {s.common.create}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn primary"
              disabled={!descriptor || !adapter}
              onClick={() => descriptor && setText(resourceSkeleton(descriptor.type, adapter, descriptor.needsConnection))}
            >
              {s.common.next}
            </button>
          )}
        </>
      }
    >
      {editing ? (
        <div className="stack">
          {descriptor?.needsConnection && <p className="meta">{s.resources.connectionHelp}</p>}
          <YamlEditor value={text} onChange={setText} ariaLabel={s.common.resourceYaml} />
          {validate.data && <ValidationReport {...validate.data} />}
          <ErrorBox error={validate.error ?? create.error} />
        </div>
      ) : (
        <div className="stack">
          <Field label={s.resources.chooseType} htmlFor="new-type" hint={descriptor?.description}>
            <select id="new-type" value={type ?? ""} onChange={(e) => pickType(e.target.value)} data-autofocus>
              {types.map((t) => (
                <option key={t.type} value={t.type}>
                  {s.resourceType[t.type]} ({t.type})
                </option>
              ))}
            </select>
          </Field>
          <Field label={s.resources.chooseAdapter} htmlFor="new-adapter">
            <select id="new-adapter" value={adapter} onChange={(e) => setAdapter(e.target.value)}>
              {(descriptor?.adapters ?? []).map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
    </Dialog>
  );
}

/** Rows a bulk action can select: managed services, the only resources group actions run on. */
const selectable = (r: ResourceSummary) => r.type === "service" && r.phase === "managed";

/**
 * Selection and launcher of bulk actions. Services are checked in the table
 * or picked by a label; the dialog then previews the ordered plan before
 * anything runs.
 */
function BulkBar({ shown, selected, setSelected }: { shown: ResourceSummary[]; selected: Set<string>; setSelected: (next: Set<string>) => void }) {
  const [action, setAction] = useState<ActionName>(BULK_ACTIONS[0] ?? "start");
  const [labelText, setLabelText] = useState("");
  const [open, setOpen] = useState(false);
  const [labelError, setLabelError] = useState(false);

  function selectByLabel() {
    const [k, v] = labelText.trim().split("=", 2);
    if (!k || v === undefined) {
      setLabelError(true);
      return;
    }
    setLabelError(false);
    const next = new Set(selected);
    for (const r of shown) if (selectable(r) && r.labels[k] === v) next.add(r.name);
    setSelected(next);
  }

  return (
    <div className="bulk-bar row" role="group" aria-label={s.bulk.bar}>
      <div className="field">
        <label htmlFor="bulk-label">{s.bulk.byLabel}</label>
        <div className="row tight">
          <input
            id="bulk-label"
            type="text"
            value={labelText}
            placeholder="tier=web"
            aria-invalid={labelError || undefined}
            onChange={(e) => {
              setLabelText(e.target.value);
              setLabelError(false);
            }}
          />
          <button type="button" className="btn small" onClick={selectByLabel}>
            {s.bulk.selectByLabel}
          </button>
        </div>
        {labelError && <span className="hint">{s.bulk.labelHint}</span>}
      </div>
      {selected.size > 0 && (
        <>
          <span>{s.bulk.selected(selected.size)}</span>
          <div className="field">
            <label htmlFor="bulk-action">{s.bulk.action}</label>
            <select id="bulk-action" value={action} onChange={(e) => setAction(e.target.value as ActionName)}>
              {BULK_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {s.actionName[a] ?? a}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn primary" onClick={() => setOpen(true)}>
            {s.bulk.preview}
          </button>
          <button type="button" className="btn" onClick={() => setSelected(new Set())}>
            {s.bulk.clear}
          </button>
        </>
      )}
      {open && <BulkActionDialog names={[...selected].sort()} action={action} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function ResourcesPage() {
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const types = useQuery(resourceTypesQuery());
  const rawType = params.get("type") ?? "";
  const type = isType(types.data, rawType) ? rawType : undefined;
  const search = params.get("q") ?? "";
  const label = params.get("label") ?? "";
  const phase = (phases as readonly string[]).includes(params.get("phase") ?? "") ? (params.get("phase") as (typeof phases)[number]) : undefined;
  const onlyProblems = params.get("problems") === "1";
  const archived = params.get("archived") === "1";
  const view: View = params.get("view") === "topology" ? "topology" : "list";
  const create = params.get("create") ?? "";
  const { sort, toggle: toggleSort } = useSort(resourceSortKeys, { key: "status", dir: "asc" });

  const labels = label
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  // Type and problem filters run in the page, so the chips can count every type.
  const q = useQuery({
    ...resourcesQuery({ label: labels, phase }),
    enabled: !archived && view === "list",
  });
  // Latest deployment times come with the overview; a machine's usage from its own status.
  const overview = useQuery({ ...overviewQuery(startOfDay()), enabled: !archived && view === "list" });
  const machines = (q.data ?? []).filter((r) => r.type === "machine" && r.phase === "managed");
  const machineDetails = useQueries({ queries: machines.map((m) => resourceQuery(m.name)) });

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

  const lastDeployed = new Map((overview.data?.resources ?? []).map((r) => [r.name, r.lastDeployedAt]));
  const usage = new Map(
    machineDetails.flatMap((d, i) => {
      const snap = d.data?.machine?.status?.snapshot;
      const name = machines[i]?.name;
      if (!snap || !name || snap.cpuPercent === null) return [];
      const mem = usedPercent(snap.memoryTotal, snap.memoryAvailable);
      return mem === null ? [] : [[name, s.resources.activity.usage(`${Math.round(snap.cpuPercent)}%`, `${Math.round(mem)}%`)] as const];
    }),
  );
  const activityOf = (r: ResourceSummary): string => {
    if (r.type === "machine") return usage.get(r.name) ?? "";
    const at = lastDeployed.get(r.name);
    return at ? s.resources.activity.deployed(whenText(at, formatTime)) : "";
  };

  const createMenu: MenuItem[] = [
    { key: "wizard", label: s.onboard.title, onSelect: () => set("create", "1") },
    { key: "yaml", label: s.onboard.importYaml, onSelect: () => set("create", "yaml") },
  ];
  const filtersActive = !!label || !!phase || archived || batch;

  const chips = (items: readonly ResourceSummary[] | undefined): Chip<ChipValue>[] => {
    const count = (f: (r: ResourceSummary) => boolean) => (items ? items.filter(f).length : undefined);
    const typed = (types.data ?? []).map((t) => ({ value: t.type as ChipValue, label: s.resources.chips[t.type], count: count((r) => r.type === t.type) }));
    return [
      { value: "all", label: s.resources.chips.all, count: items?.length },
      // Only the types that have resources get a chip.
      ...typed.filter((c) => c.count === undefined || c.count > 0),
      ...(items ? [{ value: "problems" as ChipValue, label: s.resources.chips.problems, count: count(hasProblem) }] : []),
    ];
  };

  const more = (
    <div className="stack">
      {!archived && (
        <>
          <Field label={s.resources.filterLabel} htmlFor="f-label">
            <input id="f-label" type="search" value={label} placeholder="tier=web" onChange={(e) => set("label", e.target.value)} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={phase === "retired"} onChange={(e) => set("phase", e.target.checked ? "retired" : "")} />
            {s.resources.retiredOnly}
          </label>
        </>
      )}
      <label className="check">
        <input type="checkbox" checked={archived} onChange={(e) => set("archived", e.target.checked ? "1" : "")} />
        {s.resources.archived}
      </label>
      {!archived && (
        <label className="check" title={s.bulk.modeHint}>
          <input type="checkbox" checked={batch} onChange={(e) => setBatchMode(e.target.checked)} />
          {s.bulk.mode}
        </label>
      )}
    </div>
  );

  const viewToggle = (
    <div className="chip-row" role="group" aria-label={s.resources.view.label}>
      {(["list", "topology"] as const).map((v) => (
        <button key={v} type="button" className="chip" aria-pressed={view === v} onClick={() => set("view", v === "list" ? "" : v)}>
          {s.resources.view[v]}
        </button>
      ))}
    </div>
  );

  const active: ChipValue = onlyProblems ? "problems" : (type ?? "all");
  return (
    <div className="page">
      <PageHead title={s.resources.title}>
        <input ref={searchRef} className="head-search" type="search" aria-label={s.resources.search} placeholder={s.resources.searchPlaceholder} value={search} onChange={(e) => set("q", e.target.value)} />
        {types.isSuccess ? (
          <ActionMenu items={createMenu} label={s.resources.create} />
        ) : (
          <button type="button" className="btn" disabled>
            {s.resources.create} ▾
          </button>
        )}
      </PageHead>
      <ErrorBox error={types.error ? new Error(s.resources.typeLoadFailed) : null} onRetry={() => void types.refetch()} />
      {view === "topology" ? (
        <>
          <div className="chip-filter">
            <div className="chip-trailing">{viewToggle}</div>
          </div>
          <TopologyView />
        </>
      ) : (
        <>
          {!archived && q.data && <ListStatus items={q.data} />}
          <ChipFilter label={s.resources.filterType} chips={chips(archived ? undefined : q.data)} value={archived ? "all" : active} onChange={pick} more={more} moreActive={filtersActive} trailing={viewToggle} />
          {archived ? (
            <>
              <p className="meta">{s.resources.archivedNote}</p>
              <ArchiveList type={type} search={search} />
            </>
          ) : (
            <Async q={q}>
              {(items) => {
                const matching = items.filter((r) => nameMatches(r.name, search) && (!type || r.type === type) && (!onlyProblems || hasProblem(r)));
                const shown = sortRows(matching, sort, resourceSort);
                const th = (key: ResourceSortKey, text: string) => <SortTh sortKey={key} label={text} sort={sort} onSort={toggleSort} />;
                const rows = shown.filter(selectable);
                const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.name));
                const toggle = (name: string) => {
                  const next = new Set(selected);
                  if (!next.delete(name)) next.add(name);
                  setSelected(next);
                };
                return shown.length === 0 ? (
                  <Empty>{s.resources.empty}</Empty>
                ) : (
                  <div className="stack">
                    {batch && <BulkBar shown={shown} selected={selected} setSelected={setSelected} />}
                    <div className="table-wrap">
                      <table className="table resource-table">
                        <thead>
                          <tr>
                            {batch && (
                              <th>
                                <input
                                  type="checkbox"
                                  aria-label={s.bulk.selectAll}
                                  checked={allChecked}
                                  disabled={rows.length === 0}
                                  onChange={() => {
                                    const next = new Set(selected);
                                    for (const r of rows) {
                                      if (allChecked) next.delete(r.name);
                                      else next.add(r.name);
                                    }
                                    setSelected(next);
                                  }}
                                />
                              </th>
                            )}
                            {th("name", s.resources.columns.name)}
                            {th("status", s.resources.columns.status)}
                            {th("version", s.resources.columns.version)}
                            <th>{s.resources.columns.activity}</th>
                            <th aria-label={s.common.actions} />
                          </tr>
                        </thead>
                        <tbody>
                          {shown.map((r) => (
                            <ResourceRow key={r.id} r={r} activity={activityOf(r)} batch={batch} selected={selected.has(r.name)} onToggle={toggle} />
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              }}
            </Async>
          )}
        </>
      )}
      {create && types.data && (create === "yaml" || isType(types.data, create)) && <CreateDialog types={types.data} initialType={isType(types.data, create) ? create : type} onClose={() => set("create", "")} />}
      {create && create !== "yaml" && !(types.data && isType(types.data, create)) && <AddResourceDialog onClose={() => set("create", "")} onImportYaml={() => set("create", "yaml")} />}
    </div>
  );
}

/** One sentence on the list: how many resources there are and how many have problems. */
function ListStatus({ items }: { items: readonly ResourceSummary[] }) {
  const bad = items.filter(hasProblem);
  if (items.length === 0) return null;
  if (bad.length === 0) return <StatusLine tone="ok" headline={s.resources.status.ok(items.length)} />;
  const down = bad.some((r) => r.health === "down" || r.state === "failed" || r.state === "offline");
  return <StatusLine tone={down ? "bad" : "warn"} headline={s.resources.status.problems(bad.length, items.length)} />;
}
