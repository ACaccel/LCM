import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { useMergedTimeline } from "../../api/merged-timeline";
import { deploymentsQuery } from "../../api/queries";
import type { ResourceDetail, TimelineEntry } from "../../api/types";
import { Card } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { FilterChips } from "../../components/filter-chips";
import { RangeSwitch, useTimeRange } from "../../components/range-switch";
import { StatusBadge } from "../../components/status-badge";
import type { StatusBadgeProps } from "../../components/status-badge";
import { ErrorBox, Spinner } from "../../components/ui";
import { useDrawerParam } from "../../components/drawer";
import { formatClock, formatDay, formatSpan } from "../../lib/time";
import { translate } from "../../lib/messages";
import { operationView } from "../../lib/operation";
import { OBSERVATION_KIND, OPERATION_KIND, groupByDay, localDay, timelineField } from "../../lib/timeline";
import { s } from "../../strings";
import { DeploymentSummary } from "./deployments";
import { ServiceOutputCard, hasOutput } from "./output";
import { RecordDrawer } from "./record-drawer";

type Chip = "all" | "deployment" | "backup" | "health" | "operation" | "config" | "alert";

/** What each chip shows: the timeline kinds, plus the observation and operation streams where they belong. */
const CHIP_KINDS: Record<Exclude<Chip, "all">, readonly string[]> = {
  deployment: ["deployment"],
  backup: ["backup"],
  health: ["health.changed", "check.changed", OBSERVATION_KIND],
  operation: ["action", "job", "lifecycle.changed", "route", OPERATION_KIND],
  config: ["config.changed"],
  alert: ["alert"],
};

const KIND_TAG: Record<string, string> = {
  deployment: "deployment",
  backup: "backup",
  "health.changed": "health",
  "check.changed": "health",
  observation: "health",
  action: "operation",
  job: "operation",
  "lifecycle.changed": "operation",
  route: "operation",
  operation: "operation",
  "config.changed": "config",
  alert: "alert",
};

/** The id of a record in the address: its kind and the reference the server gives it. */
export function recordId(e: Pick<TimelineEntry, "kind" | "ref" | "time" | "id">): string {
  return `${e.kind}:${e.ref || e.time}`;
}

const dayLabel = (day: string, sample: string): string => {
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day === localDay(now.toISOString())) return s.timeline.today;
  if (day === localDay(yesterday.toISOString())) return s.timeline.yesterday;
  return formatDay(sample);
};

/** The result word at the right of a row, when the entry has one. */
function rowStatus(e: TimelineEntry): StatusBadgeProps | null {
  const d = e.data ?? {};
  const outcome = timelineField(d, "outcome");
  if (e.kind === OPERATION_KIND) {
    const view = operationView({
      state: String(d["state"] ?? ""),
      unresolved: d["unresolved"] === true,
    } as Parameters<typeof operationView>[0]);
    return { tone: view.tone === "ok" ? "ok" : view.tone === "bad" ? "bad" : view.tone === "warn" ? "warn" : "info", label: view.label };
  }
  if (outcome === "succeeded" || outcome === "failed" || outcome === "running") return { outcome };
  if (outcome === "interrupted") return { outcome: "failed", label: s.deployments.outcomes.interrupted };
  if (e.kind === "health.changed") {
    const h = timelineField(d, "health");
    if (h === "healthy") return { tone: "done", label: s.rd.record.recovered };
    if (h === "down") return { state: "bad" };
    if (h === "degraded") return { state: "warn" };
  }
  if (e.kind === "alert") {
    return timelineField(d, "status") === "resolved" ? { tone: "done", label: s.rd.record.resolved } : { state: timelineField(d, "severity") === "critical" ? "bad" : "warn" };
  }
  return null;
}

/** The second line of a row: who did it and how long it took. */
function rowSub(e: TimelineEntry): string {
  const d = e.data ?? {};
  const parts: string[] = [];
  const actor = timelineField(d, "actor");
  const ms = timelineField(d, "durationMs");
  if (typeof actor === "string" && actor) parts.push(actor);
  if (typeof ms === "number") parts.push(formatSpan(ms));
  return parts.join(s.punct.list);
}

/**
 * The records of a resource on one timeline: deployments, backups, health
 * episodes, operations, config changes and alerts, filtered by kind and a
 * shared time range (both in the address). A row opens its record in a drawer
 * (`?record=<kind>:<ref>`) without leaving the list.
 */
export function RecordsTab({ detail, selector, onRollback, onRestore }: { detail: ResourceDetail; selector: string; onRollback: (version: string) => void; onRestore: (backupId: string) => void }) {
  const [params, setParams] = useSearchParams();
  const range = useTimeRange();
  const drawer = useDrawerParam("record");
  const service = detail.type === "service";
  const archived = detail.phase === "unmanaged";
  const durable = detail.type !== "service" && !archived;
  const chips: { value: Chip; label: string }[] = [
    { value: "all", label: s.rd.records.chips.all },
    ...(service ? ([{ value: "deployment", label: s.rd.records.chips.deployment }, { value: "backup", label: s.rd.records.chips.backup }] as const) : []),
    { value: "health", label: s.rd.records.chips.health },
    { value: "operation", label: s.rd.records.chips.operation },
    { value: "config", label: s.rd.records.chips.config },
    { value: "alert", label: s.rd.records.chips.alert },
  ];
  const requested = params.get("kind");
  const chip: Chip = chips.some((c) => c.value === requested) ? (requested as Chip) : "all";
  const kinds = chip === "all" ? [] : CHIP_KINDS[chip];
  // Machines and routers add their observation events and durable operations to the same list.
  const q = useMergedTimeline({
    resource: detail.name,
    kinds,
    from: range.from,
    to: range.to,
    observations: service ? undefined : selector,
    operations: durable ? selector : undefined,
  });
  const deployments = useQuery({ ...deploymentsQuery(selector), enabled: service && chip === "deployment" });

  function pickChip(next: Chip) {
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === "all") out.delete("kind");
        else out.set("kind", next);
        out.delete("record");
        return out;
      },
      { replace: true },
    );
  }

  const entries = q.entries;
  const index = drawer.value ? entries.findIndex((e) => recordId(e) === drawer.value) : -1;
  const open = drawer.value ? (entries[index] ?? null) : null;
  const groups = useMemo(() => groupByDay(entries), [entries]);

  return (
    <div className="rd-main">
      {hasOutput(detail) && <ServiceOutputCard detail={detail} selector={selector} />}
      <div className="rd-toolbar">
        <FilterChips label={s.rd.records.kinds} chips={chips} value={chip} onChange={pickChip} />
        <RangeSwitch />
      </div>
      {service && chip === "deployment" && deployments.data && deployments.data.items.length > 0 && <DeploymentSummary items={deployments.data.items} />}
      {detail.type === "machine" && (chip === "all" || chip === "health") && <p className="muted small">{s.machine.journalNote}</p>}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.isPending && <Spinner />}
      {q.isLoaded && entries.length === 0 && !q.hasNextPage ? (
        <EmptyState title={s.rd.records.empty} hint={s.rd.records.emptyHint} />
      ) : (
        entries.length > 0 && (
          <Card flush>
            {groups.map((g) => (
              <section key={g.day} aria-label={dayLabel(g.day, g.entries[0]!.time)}>
                <div className="rd-day">
                  <time dateTime={g.day}>{dayLabel(g.day, g.entries[0]!.time)}</time>
                </div>
                {g.entries.map((e, i) => {
                  const status = rowStatus(e);
                  const sub = rowSub(e);
                  const selected = drawer.value === recordId(e);
                  return (
                    <button key={`${recordId(e)}-${i}`} type="button" className={`rd-li rd-li-button${selected ? " sel" : ""}`} aria-pressed={selected} onClick={() => drawer.show(recordId(e))}>
                      <span className="time">{formatClock(e.time)}</span>
                      <span className="kind">{s.rd.records.chips[(KIND_TAG[e.kind] ?? "all") as Chip] ?? s.timeline.kindNames[e.kind] ?? e.kind}</span>
                      <span className="what">
                        {e.kind === "deployment" ? <b>{translate(e.summaryMessage)}</b> : translate(e.summaryMessage)}
                        {sub && <div className="sub">{sub}</div>}
                      </span>
                      {status && <StatusBadge {...status} />}
                    </button>
                  );
                })}
              </section>
            ))}
            {q.hasNextPage && (
              <button type="button" className="rd-more" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                {q.isFetchingNextPage ? s.common.loading : s.rd.records.older}
              </button>
            )}
          </Card>
        )
      )}
      {open && (
        <RecordDrawer
          detail={detail}
          selector={selector}
          entry={open}
          status={rowStatus(open)}
          onClose={drawer.close}
          onPrevious={index > 0 ? () => drawer.show(recordId(entries[index - 1]!)) : undefined}
          onNext={index >= 0 && index < entries.length - 1 ? () => drawer.show(recordId(entries[index + 1]!)) : undefined}
          onRollback={(v) => {
            drawer.close();
            onRollback(v);
          }}
          onRestore={(id) => {
            drawer.close();
            onRestore(id);
          }}
        />
      )}
    </div>
  );
}
