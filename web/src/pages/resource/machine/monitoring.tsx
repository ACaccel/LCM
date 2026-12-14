import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { historyQuery } from "../../../api/observations";
import { attentionQuery, resourcesQuery } from "../../../api/queries";
import type { MachineSnapshot, ResourceDetail } from "../../../api/types";
import { UsageBar } from "../../../components/chart";
import type { RangeKey } from "../../../components/chart";
import { Banner } from "../../../components/banner";
import { Card } from "../../../components/card";
import { ChartRange } from "../../../components/chart-range";
import { Fold } from "../../../components/fold";
import { Facts } from "../../../components/layout-blocks";
import { Stat } from "../../../components/stat";
import { ErrorBox, Spinner } from "../../../components/ui";
import { useNow } from "../../../hooks";
import { formatBytes } from "../../../lib/format";
import { formatAbsolute } from "../../../lib/time";
import { coverageView, isRemote, machineFresh, thresholdOf, usedPercent } from "../../../lib/machine";
import type { Observed } from "../../../lib/machine";
import { translate } from "../../../lib/messages";
import { factsOfSummary, resourceState } from "../../../lib/resource-status";
import { coverageSource, s } from "../../../strings";
import { DashboardCard, TechnicalDetails } from "../facts";
import type { CoverageRow } from "../coverage";
import { RelationsCard } from "../relations";
import { MachineTrafficCard } from "../../security/traffic-card";
import { previewQuery } from "./dialogs";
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

/**
 * Whether a data source answered. The server keys single sources by name (`cpu`, `memory`) and sources
 * with targets as `kind:target` (`filesystem:/`, `unit:cron.service`, `psi:cpu`); a kind counts as
 * available when at least one of its targets answered.
 */
const availableIn = (snapshot: MachineSnapshot, kind: string) => Object.entries(snapshot.coverage).some(([key, value]) => (key === kind || key.startsWith(`${kind}:`)) && value.state === "available");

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
          value: availableIn(snapshot, "filesystem") ? <UsageBar value={usedPercent(fs.inodes, fs.freeInodes)} label={`${s.machine.inodes} ${fs.path}`} threshold={limits.disk} /> : s.machine.unknown,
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
  // The sources every observation reports stay listed as unknown until one arrives; the rest are the ones the server
  // reported, one per filesystem, unit, interface and pressure resource it watches.
  const coverage = {
    identity: undefined,
    cpu: undefined,
    memory: undefined,
    ...status?.snapshot?.coverage,
    journal: status?.journal,
  };
  return Object.entries(coverage).map(([key, value]) => ({
    key,
    label: coverageSource(key),
    optional: ["interface", "psi", "journal"].includes(key.split(":")[0] ?? key),
    view: coverageView(value),
    available: value?.state === "available",
    reason: value?.reason ? (s.observation.reasons[value.reason] ?? value.reason) : "",
  }));
}

/** The data sources that did not answer, listed with their reason; the ones that did are one folded line. */
export function SourcesCard({ rows, note }: { rows: readonly CoverageRow[]; note?: string }) {
  const problems = rows.filter((r) => !r.available);
  const ok = rows.filter((r) => r.available);
  return (
    <Card title={s.rd.sources.title} note={s.rd.sources.note(ok.length, rows.length)} flush>
      {problems.length === 0 && <div className="rd-li muted">{s.rd.sources.allAvailable}</div>}
      {problems.map((r) => (
        <div key={r.key} className="rd-li">
          <span className="rd-dot" aria-hidden="true" />
          <div className="what">
            {r.label}
            {r.optional && <span className="muted small"> ({s.common.optional})</span>}
            {r.reason && <div className="sub">{r.reason}</div>}
          </div>
        </div>
      ))}
      {ok.length > 0 && (
        <Fold summary={s.rd.sources.available(ok.length)}>
          <div className="row tight">{ok.map((r) => r.label).join(s.punct.list)}</div>
          {note && <p className="muted small">{note}</p>}
        </Fold>
      )}
    </Card>
  );
}

function pct(v: number | null | undefined): number | null {
  return v == null || !Number.isFinite(v) ? null : v;
}

/** CPU, memory, the fullest watched disk and load as key figures with their limits. */
function UsageStats({ snapshot, limits }: { snapshot: MachineSnapshot; limits: UsageLimits }) {
  const cpu = availableIn(snapshot, "cpu") ? pct(snapshot.cpuPercent) : null;
  const memory = availableIn(snapshot, "memory") ? usedPercent(snapshot.memoryTotal, snapshot.memoryAvailable) : null;
  const disks = availableIn(snapshot, "filesystem")
    ? (snapshot.filesystems ?? []).flatMap((fs) => {
        const used = usedPercent(fs.total, fs.available);
        return used === null ? [] : [{ fs, used }];
      })
    : [];
  const disk = disks.sort((a, b) => b.used - a.used)[0];
  const load = availableIn(snapshot, "cpu") ? snapshot.load?.[0] : undefined;
  const round = (v: number) => Math.round(v);
  return (
    <div className="grid g4">
      <Stat label={s.machine.cpu} value={cpu === null ? "—" : round(cpu)} unit={cpu === null ? undefined : "%"} bar={cpu === null ? undefined : { value: cpu, threshold: limits.cpu }} detail={s.rd.machine.threshold(limits.cpu)} />
      <Stat
        label={s.machine.memory}
        value={memory === null ? "—" : round(memory)}
        unit={memory === null ? undefined : "%"}
        bar={memory === null ? undefined : { value: memory, threshold: limits.memory }}
        detail={memory === null ? undefined : `${formatBytes(snapshot.memoryTotal - snapshot.memoryAvailable)} / ${formatBytes(snapshot.memoryTotal)}`}
      />
      <Stat
        label={disk ? `${s.machine.disk} ${disk.fs.path}` : s.machine.disk}
        value={disk ? round(disk.used) : "—"}
        unit={disk ? "%" : undefined}
        bar={disk ? { value: disk.used, threshold: limits.disk } : undefined}
        detail={disk ? s.rd.machine.diskDetail(formatBytes(disk.fs.total - disk.fs.available), formatBytes(disk.fs.total), limits.disk) : undefined}
      />
      <Stat
        label={s.machine.load}
        value={load === undefined ? "—" : load.toFixed(2)}
        bar={load === undefined || snapshot.cpuCount <= 0 ? undefined : { value: Math.min(100, (load / snapshot.cpuCount) * 100) }}
        detail={snapshot.cpuCount > 0 ? s.rd.machine.cores(snapshot.cpuCount) : undefined}
      />
    </div>
  );
}

/** CPU and memory over a range the reader picks; each range is a request for that range. */
function TrendCard({ resource, selector }: { resource: Observed; selector: string }) {
  const [range, setRange] = useState<RangeKey>("24h");
  const q = useQuery(historyQuery(selector, range));
  const limits = limitsOf(resource);
  const snapshots = (q.data ?? []).flatMap((x) => (x.type === "machine" ? [x.data] : []));
  return (
    <Card title={s.rd.machine.trend} right={<ChartRange value={range} onChange={setRange} />}>
      <div className="stack">
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
        {q.isPending && <Spinner />}
        {q.data && snapshots.length === 0 && <p>{s.machine.trendEmpty}</p>}
        <MachineTrend range={range} thresholds={{ cpu: limits.cpu, memory: limits.memory }} snapshots={snapshots} />
      </div>
    </Card>
  );
}

/** The services that run on this machine as tiles, each with the state the list shows for it. */
function HostedServices({ resource }: { resource: ResourceDetail }) {
  const preview = useQuery({ ...previewQuery(resource.name, true) });
  const all = useQuery(resourcesQuery());
  const byName = new Map((all.data ?? []).map((r) => [r.name, r]));
  const workloads = preview.data?.workloads ?? [];
  if (!preview.data || workloads.length === 0) return null;
  const tiles = workloads.map((w) => {
    const r = byName.get(w.name);
    return { name: w.name, state: r ? resourceState(factsOfSummary(r)) : null };
  });
  const problems = tiles.filter((t) => t.state?.problem).length;
  return (
    <Card title={s.rd.machine.hosted} note={problems > 0 ? s.rd.machine.hostedNoteProblems(tiles.length, problems) : s.rd.machine.hostedNote(tiles.length)} right={<Link to="/resources">{s.rd.machine.inList}</Link>}>
      <div className="rd-tiles">
        {tiles.map((t) => (
          <Link key={t.name} to={`/resources/${encodeURIComponent(t.name)}`} className={`rd-tile ${t.state?.state === "bad" ? "bad" : t.state?.state === "warn" ? "warn" : ""}`}>
            <div className="n">
              {t.name}
              <span className={`rd-dot ${t.state?.state === "bad" ? "bad" : t.state?.state === "warn" ? "warn" : t.state?.state === "ok" ? "ok" : ""}`} aria-hidden="true" />
            </div>
            <div className="m">{t.state ? (t.state.label ?? s.ui.status[t.state.state]) : s.machine.unknown}</div>
          </Link>
        ))}
      </div>
    </Card>
  );
}

/** The pending security incidents of the machine and the way to the security tab. */
function SecurityCard({ resource, base }: { resource: ResourceDetail; base: string }) {
  const q = useQuery(attentionQuery());
  const items = (q.data?.items ?? []).filter((i) => i.kind === "security" && (i.machineId ? i.machineId === resource.id : !isRemote(resource)));
  return (
    <Card title={s.rd.security.title} right={<Link to={`${base}/security`}>{s.rd.security.tab}</Link>} flush>
      {items.length === 0 && <div className="rd-li muted">{s.rd.security.none}</div>}
      {items.slice(0, 3).map((i) => (
        <div key={i.id} className="rd-li">
          <span className={`rd-dot ${i.severity === "critical" ? "bad" : "warn"}`} aria-hidden="true" />
          <div className="what small">{translate(i.title)}</div>
        </div>
      ))}
      {items.length > 3 && <div className="rd-li muted small">{s.rd.security.more(items.length - 3)}</div>}
    </Card>
  );
}

/** Operating system, hardware and boot of the machine as the last observation reports them. */
function SystemCard({ snapshot }: { snapshot: MachineSnapshot }) {
  const boot = Date.parse(snapshot.observedAt) - snapshot.uptimeSeconds * 1000;
  const rows = [
    ...(snapshot.os ? [{ label: s.machine.os, value: snapshot.init ? `${snapshot.os}${s.punct.list}${snapshot.init}` : snapshot.os }] : []),
    ...(snapshot.cpuCount > 0 ? [{ label: s.rd.machine.hardware, value: s.rd.machine.hardwareValue(snapshot.cpuCount, formatBytes(snapshot.memoryTotal)) }] : []),
    ...(snapshot.uptimeSeconds > 0 ? [{ label: s.rd.machine.boot, value: formatAbsolute(new Date(boot).toISOString()) }] : []),
    { label: s.machine.observed, value: formatAbsolute(snapshot.observedAt) },
  ];
  return (
    <Card title={s.rd.machine.system}>
      <dl className="rd-facts">
        {rows.map((r) => (
          <div key={r.label}>
            <dt>{r.label}</dt>
            <dd>{r.value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

/**
 * The machine's overview: key figures against their limits, the trend, the
 * services it hosts (local machine) and, beside them, security, which data
 * sources answered, the system and the technical details. Identity, state
 * and health belong to the page header.
 */
export function MachineOverview({ resource, selector, base, securityCount }: { resource: ResourceDetail; selector: string; base: string; securityCount?: number }) {
  void securityCount;
  const now = useNow(true);
  const fresh = machineFresh(resource, now);
  const status = resource.machine?.status;
  const local = !isRemote(resource);
  if (!status) return <Banner tone="warn">{isRemote(resource) ? s.agent.overviewWaiting : s.machine.staleNote}</Banner>;
  const snapshot = status.snapshot ?? undefined;
  const limits = limitsOf(resource);
  const detailRows: ReactNode = snapshot ? <SnapshotDetails snapshot={snapshot} limits={limits} /> : null;
  return (
    <div className="grid g-main">
      <div className="rd-main">
        {!fresh && <Banner tone="warn">{s.machine.staleNote}</Banner>}
        {snapshot ? <UsageStats snapshot={snapshot} limits={limits} /> : <p>{s.machine.unknown}</p>}
        <TrendCard resource={resource} selector={selector} />
        <MachineTrafficCard detail={resource} />
        {local && <HostedServices resource={resource} />}
        {detailRows && (
          <section className="ui-card">
            <Fold summary={s.machine.moreDetails}>{detailRows}</Fold>
          </section>
        )}
      </div>
      <div className="rd-side">
        <SecurityCard resource={resource} base={base} />
        <SourcesCard rows={machineCoverageRows(resource)} note={s.machine.optionalCoverage} />
        {snapshot && <SystemCard snapshot={snapshot} />}
        <RelationsCard detail={resource} />
        <DashboardCard detail={resource} />
        <TechnicalDetails detail={resource} />
      </div>
    </div>
  );
}
