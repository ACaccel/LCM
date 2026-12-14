import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { historyQuery } from "../../../api/observations";
import type { MachineSnapshot, ResourceDetail } from "../../../api/types";
import { RangeSwitch, UsageBar } from "../../../components/chart";
import type { RangeKey } from "../../../components/chart";
import { Card, CardGrid, Facts, Line, Lines } from "../../../components/layout-blocks";
import { ErrorBox, Spinner } from "../../../components/ui";
import { useNow } from "../../../hooks";
import { formatDateTime, formatDuration } from "../../../lib/format";
import { coverageView, isRemote, machineFresh, thresholdOf, usedPercent } from "../../../lib/machine";
import type { Observed } from "../../../lib/machine";
import { coverageSource, s } from "../../../strings";
import { CoverageSummary } from "../coverage";
import type { CoverageRow } from "../coverage";
import { MachineTrend } from "./trend";

export interface UsageLimits {
  cpu: number;
  memory: number;
  disk: number;
}

/** Limits of the machine document, which the usage bars mark. */
export function limitsOf(resource: Observed): UsageLimits {
  return { cpu: thresholdOf(resource, "cpuPercent"), memory: thresholdOf(resource, "memoryPercent"), disk: thresholdOf(resource, "diskPercent") };
}

const availableIn = (snapshot: MachineSnapshot, source: string) => snapshot.coverage[source]?.state === "available";

/** CPU, memory and every watched filesystem as bars marked with the configured limit. */
export function UsageBars({ snapshot, limits }: { snapshot: MachineSnapshot; limits: UsageLimits }) {
  return (
    <Lines>
      <Line
        label={s.machine.cpu}
        value={availableIn(snapshot, "cpu") ? <UsageBar value={snapshot.cpuPercent} label={s.machine.cpu} threshold={limits.cpu} /> : s.machine.unknown}
      />
      <Line
        label={s.machine.memory}
        value={
          availableIn(snapshot, "memory") ? <UsageBar value={usedPercent(snapshot.memoryTotal, snapshot.memoryAvailable)} label={s.machine.memory} threshold={limits.memory} /> : s.machine.unknown
        }
      />
      {(snapshot.filesystems ?? []).map((fs) => (
        <Line
          key={fs.path}
          label={
            <>
              {s.machine.disk} <code>{fs.path}</code>
            </>
          }
          value={
            availableIn(snapshot, "filesystems") ? (
              <UsageBar value={usedPercent(fs.total, fs.available)} label={`${s.machine.disk} ${fs.path}`} threshold={limits.disk} />
            ) : (
              s.machine.unknown
            )
          }
        />
      ))}
    </Lines>
  );
}

/** What the usage bars do not say about the machine's current condition: when it was observed, how long it has run, load and OS. */
export function SnapshotFacts({ snapshot }: { snapshot: MachineSnapshot }) {
  return (
    <Facts
      items={[
        { key: "observed", label: s.machine.observed, value: formatDateTime(snapshot.observedAt) },
        { key: "uptime", label: s.machine.uptime, value: formatDuration(snapshot.uptimeSeconds * 1000) },
        { key: "load", label: s.machine.load, value: availableIn(snapshot, "cpu") ? `${snapshot.load?.join(" / ") ?? s.machine.unknown} / ${snapshot.cpuCount}` : s.machine.unknown },
        { key: "os", label: s.machine.os, value: `${snapshot.os || s.machine.unknown} / ${snapshot.init || s.machine.unknown}` },
      ]}
    />
  );
}

/** What stays behind "more details": swap, inodes, boot identity, units, interfaces and pressure. */
export function SnapshotDetails({ snapshot, limits }: { snapshot: MachineSnapshot; limits: UsageLimits }) {
  const listed = (entries: Record<string, string | number> | undefined) =>
    !Object.keys(entries ?? {}).length
      ? s.machine.unknown
      : Object.entries(entries ?? {}).map(([name, value]) => (
          <div key={name}>
            <code>{name}</code>: {String(value)}
          </div>
        ));
  return (
    <Facts
      items={[
        {
          key: "swap",
          label: s.machine.swap,
          value: availableIn(snapshot, "memory") ? <UsageBar value={usedPercent(snapshot.swapTotal, snapshot.swapFree)} label={s.machine.swap} /> : s.machine.unknown,
        },
        ...(snapshot.filesystems ?? []).map((fs) => ({
          key: `inodes:${fs.path}`,
          label: (
            <>
              {s.machine.inodes} <code>{fs.path}</code>
            </>
          ),
          value: availableIn(snapshot, "filesystems") ? <UsageBar value={usedPercent(fs.inodes, fs.freeInodes)} label={`${s.machine.inodes} ${fs.path}`} threshold={limits.disk} /> : s.machine.unknown,
        })),
        { key: "boot", label: s.machine.bootId, value: <code>{snapshot.bootId || s.machine.unknown}</code> },
        { key: "units", label: s.machine.units, value: listed(snapshot.units) },
        { key: "interfaces", label: s.machine.interfaces, value: listed(snapshot.interfaces) },
        { key: "pressure", label: s.machine.pressure, value: listed(snapshot.pressure) },
      ]}
    />
  );
}

/** Whether each data source of the machine answered; optional sources are marked. */
export function machineCoverageRows(resource: Observed): CoverageRow[] {
  const status = resource.machine?.status;
  const coverage = {
    probe: undefined,
    identity: undefined,
    cpu: undefined,
    memory: undefined,
    filesystems: undefined,
    units: undefined,
    interfaces: undefined,
    psi: undefined,
    ...status?.snapshot?.coverage,
    journal: status?.journal,
  };
  return Object.entries(coverage).map(([key, value]) => ({
    key,
    label: coverageSource(key),
    optional: ["interfaces", "psi", "journal"].includes(key),
    view: coverageView(value),
    available: value?.state === "available",
    reason: value?.reason ? (s.observation.reasons[value.reason] ?? value.reason) : "",
  }));
}

/**
 * The observation results of the machine in one card: CPU and memory over a
 * range the reader picks (each range is a request for that range), and the
 * remaining measurements of the latest snapshot expandable underneath.
 */
export function MachineObservationCard({ resource, selector, snapshot }: { resource: Observed; selector: string; snapshot?: MachineSnapshot }) {
  const [range, setRange] = useState<RangeKey>("24h");
  const q = useQuery(historyQuery(selector, range));
  const limits = limitsOf(resource);
  const snapshots = (q.data ?? []).flatMap((x) => (x.type === "machine" ? [x.data] : []));
  return (
    <Card title={s.machine.observation} actions={<RangeSwitch value={range} onChange={setRange} />}>
      <div className="stack">
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
        {q.isPending && <Spinner />}
        {q.data && snapshots.length === 0 && <p>{s.machine.trendEmpty}</p>}
        <MachineTrend range={range} thresholds={{ cpu: limits.cpu, memory: limits.memory }} snapshots={snapshots} />
        {snapshot && (
          <details className="disclosure">
            <summary>{s.machine.moreDetails}</summary>
            <div className="disclosure-body">
              <SnapshotDetails snapshot={snapshot} limits={limits} />
            </div>
          </details>
        )}
      </div>
    </Card>
  );
}

/**
 * The machine's overview: current usage and condition beside the data
 * sources that answered, then one observation card with the trend and the
 * further details. Identity, state and health are the page header's.
 */
export function MachineOverview({ resource, selector }: { resource: ResourceDetail; selector: string }) {
  const now = useNow(true);
  const fresh = machineFresh(resource, now);
  const status = resource.machine?.status;
  if (!status) return <div className="banner warn">{isRemote(resource) ? s.agent.overviewWaiting : s.machine.staleNote}</div>;
  return (
    <div className="stack">
      {!fresh && <div className="banner warn">{s.machine.staleNote}</div>}
      <CardGrid min={380}>
        <Card title={<span title={s.machine.firstCpu}>{s.machine.usage}</span>}>
          {status.snapshot ? (
            <div className="stack">
              <UsageBars snapshot={status.snapshot} limits={limitsOf(resource)} />
              <SnapshotFacts snapshot={status.snapshot} />
            </div>
          ) : (
            <p>{s.machine.unknown}</p>
          )}
        </Card>
        <Card title={s.machine.sources}>
          <CoverageSummary rows={machineCoverageRows(resource)} note={s.machine.optionalCoverage} />
        </Card>
      </CardGrid>
      <MachineObservationCard resource={resource} selector={selector} snapshot={status.snapshot ?? undefined} />
    </div>
  );
}
