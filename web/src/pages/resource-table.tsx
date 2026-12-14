import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { archivesQuery } from "../api/queries";
import type { ActionName, Message, ResourceSummary, ResourceTypeName } from "../api/types";
import { Card } from "../components/card";
import { MoreMenu } from "../components/more-menu";
import type { MenuItem } from "../components/more-menu";
import { StatusBadge } from "../components/status-badge";
import { Time } from "../components/time";
import { EmptyState } from "../components/empty-state";
import { Async, Tag } from "../components/ui";
import { actionLabel } from "../lib/actions";
import { formatDateTime } from "../lib/format";
import { nameMatches } from "../lib/list";
import { isRemote } from "../lib/machine";
import { groupByType, monitorOnly } from "../lib/resource-list";
import type { Observation } from "../lib/resource-list";
import { translate } from "../lib/messages";
import type { ResourceState } from "../lib/resource-status";
import { s } from "../strings";
import { selectable } from "./bulk-bar";

/** Everything one row shows, computed by the page from the list, the overview and the observations. */
export interface ListRow {
  r: ResourceSummary;
  state: ResourceState;
  /** The findings behind a problem, translated; empty for a resource without one. */
  reason: string;
  metrics: string;
  /** The latest timeline entry, for a service. */
  last: { message: Message; time: string } | null;
  /** The latest observation, for a machine or router. */
  observation: Observation | null;
  /** Unacknowledged security incidents of a machine. */
  incidents: number;
}

/** Service actions the row menu opens on the detail page, where the confirmation and impact dialogs live. */
const ROW_ACTIONS: readonly ActionName[] = ["deploy", "restart", "stop", "backup"];

function Activity({ row }: { row: ListRow }) {
  const { r, observation, last } = row;
  if (r.type !== "service") {
    if (!observation?.at) return <span className="muted">—</span>;
    const what = isRemote(r) ? s.resources.activity.reported : s.resources.activity.observed;
    return (
      <>
        {what}
        {s.resources.metric.sep}
        <Time at={observation.at} />
      </>
    );
  }
  if (!last) return <span className="muted">—</span>;
  return (
    <>
      <span className="rl-act">{translate(last.message)}</span>
      {s.resources.metric.sep}
      <Time at={last.time} />
    </>
  );
}

function Row({ row, batch, selected, onToggle }: { row: ListRow; batch: boolean; selected: boolean; onToggle: (name: string) => void }) {
  const navigate = useNavigate();
  const { r, state } = row;
  const service = r.type === "service";
  const href = `/resources/${encodeURIComponent(r.name)}`;
  const items: MenuItem[] = [{ key: "open", label: s.resources.openDetails, onSelect: () => void navigate(href) }];
  if (service && r.phase === "managed" && !monitorOnly(r)) {
    for (const a of ROW_ACTIONS) items.push({ key: a, label: `${actionLabel(a)}…`, onSelect: () => void navigate(`${href}/overview?action=${a}`) });
  }
  const sub = row.reason || (row.incidents > 0 ? s.resources.security.hint(row.incidents) : "");
  return (
    <tr className={selected ? "sel" : state.state === "off" && r.phase !== "managed" ? "dim" : undefined}>
      {batch && (
        <td className="rl-check">
          <input
            type="checkbox"
            checked={selected}
            disabled={!selectable(r)}
            title={service ? undefined : s.bulk.onlyServices}
            aria-label={s.bulk.selectRow(r.name)}
            onChange={() => onToggle(r.name)}
          />
        </td>
      )}
      <td className="st-col">
        <StatusBadge state={state.state} label={state.label} />
      </td>
      <td>
        <div className="name">
          <Link to={href}>{r.name}</Link>
          {monitorOnly(r) && <Tag title={s.resources.monitorOnlyHint}>{s.resources.monitorOnly}</Tag>}
          {r.type === "machine" && <Tag title={isRemote(r) ? s.resources.remoteHint : undefined}>{isRemote(r) ? s.resources.remote : s.resources.local}</Tag>}
          {r.phase !== "managed" && <Tag>{s.resources.phaseTag[r.phase] ?? r.phase}</Tag>}
          {row.incidents > 0 && (
            <Link className="rl-sec" to={`${href}/security`} title={s.resources.security.hint(row.incidents)}>
              {s.resources.security.badge(row.incidents)}
            </Link>
          )}
        </div>
        {sub && <div className="sub">{sub}</div>}
      </td>
      <td className="rl-metric">{row.metrics || <span className="muted">—</span>}</td>
      <td className="right small muted">
        <Activity row={row} />
      </td>
      <td className="menu">
        <MoreMenu compact items={items} label={s.resources.rowActions(r.name)} />
      </td>
    </tr>
  );
}

/**
 * The resources grouped by type, problems first in each group. Group rows say
 * how many there are; every group has the same columns.
 */
export function ResourceTable({
  rows,
  order,
  batch,
  selected,
  onToggle,
  onToggleAll,
  footer,
}: {
  rows: readonly ListRow[];
  order: readonly ResourceTypeName[];
  batch: boolean;
  selected: ReadonlySet<string>;
  onToggle: (name: string) => void;
  onToggleAll: (names: string[], on: boolean) => void;
  footer?: ReactNode;
}) {
  const byName = new Map(rows.map((x) => [x.r.id, x]));
  const groups = groupByType(
    rows.map((x) => x.r),
    order,
  );
  const selectableNames = rows.filter((x) => selectable(x.r)).map((x) => x.r.name);
  const allChecked = selectableNames.length > 0 && selectableNames.every((n) => selected.has(n));
  const columns = batch ? 6 : 5;
  return (
    <Card flush>
      <table className="t rl-table">
        <thead>
          <tr>
            {batch && (
              <th className="rl-check">
                <input type="checkbox" aria-label={s.bulk.selectAll} checked={allChecked} disabled={selectableNames.length === 0} onChange={() => onToggleAll(selectableNames, !allChecked)} />
              </th>
            )}
            <th>{s.resources.columns.status}</th>
            <th>{s.resources.columns.name}</th>
            <th>{s.resources.columns.metric}</th>
            <th className="right">{s.resources.columns.activity}</th>
            <th aria-label={s.common.actions} />
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.type}>
              <tr className="group">
                <td colSpan={columns}>
                  {s.resourceType[g.type] ?? g.type} <span className="rl-n">{s.resources.groupCount(g.rows.length)}</span>
                </td>
              </tr>
              {g.rows.map((r) => {
                const row = byName.get(r.id);
                return row ? <Row key={r.id} row={row} batch={batch} selected={selected.has(r.name)} onToggle={onToggle} /> : null;
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
      {footer}
    </Card>
  );
}

/** Records of unmanaged resources: read-only, each opens its archived page by `@id`. */
export function ArchiveList({ type, search }: { type: ResourceTypeName | undefined; search: string }) {
  const q = useQuery(archivesQuery(type));
  return (
    <Async q={q}>
      {(items) => {
        const shown = items.filter((r) => nameMatches(r.name, search));
        return shown.length === 0 ? (
          <EmptyState title={s.resources.emptyArchives} />
        ) : (
          <Card flush>
            <table className="t">
              <thead>
                <tr>
                  <th>{s.resources.columns.name}</th>
                  <th>{s.resources.columns.type}</th>
                  <th>{s.resources.columns.version}</th>
                  <th>{s.resources.columns.archivedAt}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="name">
                        <Link to={`/resources/${encodeURIComponent(`@${r.id}`)}`}>{r.name}</Link>
                      </div>
                      <div className="sub">
                        <code>{r.id}</code>
                      </div>
                    </td>
                    <td>{s.resourceType[r.type]}</td>
                    <td>{s.config.version(r.version)}</td>
                    <td>{formatDateTime(r.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        );
      }}
    </Async>
  );
}
