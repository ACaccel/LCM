import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { capabilitiesQuery, historyQuery } from "../../api/observations";
import type { ResourceCapability, ResourceDetail, RouterSnapshot } from "../../api/types";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { RANGE_MS, TimeSeriesChart, fmtCelsius, fmtCount, fmtRate, windowSeries } from "../../components/chart";
import type { RangeKey, XY } from "../../components/chart";
import { ChartRange } from "../../components/chart-range";
import { Stat } from "../../components/stat";
import { ErrorBox, Spinner } from "../../components/ui";
import { reasonText } from "../../lib/actions";
import { formatBytes } from "../../lib/format";
import { formatAbsolute, formatSpan } from "../../lib/time";
import { capabilityReason, coverageView, thresholdOf } from "../../lib/machine";
import { translate } from "../../lib/messages";
import { s } from "../../strings";
import { DashboardCard, TechnicalDetails } from "./facts";
import { SourcesCard } from "./machine/monitoring";
import { RelationsCard } from "./relations";
import { UsageTrend } from "./machine/trend";
import { usePowerRequest } from "./power";
import type { PowerControl } from "./power";

const seconds = (v: number | null): string => (v != null ? formatSpan(v * 1000) : s.machine.unknown);
const rate = (v: number | null): string => (v != null ? `${formatBytes(v)}/s` : s.machine.unknown);

/** A fact only when the router reported the value: a source that did not answer is listed in the sources card instead. */
function known(items: readonly { label: string; value: ReactNode | null }[]) {
  return items.flatMap((i) => (i.value === null || i.value === "" ? [] : [{ label: i.label, value: i.value }]));
}

function FactCard({ title, rows }: { title: string; rows: readonly { label: string; value: ReactNode }[] }) {
  if (rows.length === 0) return null;
  return (
    <Card title={title}>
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

/** The router's own measurements as key figures: its load, the clients on it and its temperature. */
function RouterStats({ snapshot, resource }: { snapshot: RouterSnapshot; resource: ResourceDetail }) {
  const cpuLimit = thresholdOf(resource, "cpuPercent");
  const memLimit = thresholdOf(resource, "memoryPercent");
  return (
    <div className="grid g4">
      <Stat label={s.router.cpu} value={snapshot.cpuPercent === null ? "—" : Math.round(snapshot.cpuPercent)} unit={snapshot.cpuPercent === null ? undefined : "%"} bar={snapshot.cpuPercent === null ? undefined : { value: snapshot.cpuPercent, threshold: cpuLimit }} detail={snapshot.cpuCores != null ? s.router.cores(snapshot.cpuCores) : undefined} />
      <Stat label={s.router.memory} value={snapshot.memoryPercent === null ? "—" : Math.round(snapshot.memoryPercent)} unit={snapshot.memoryPercent === null ? undefined : "%"} bar={snapshot.memoryPercent === null ? undefined : { value: snapshot.memoryPercent, threshold: memLimit }} />
      <Stat label={s.router.clients} value={snapshot.clients === null ? "—" : snapshot.clients} />
      <Stat label={s.router.temperature} value={snapshot.temperatureC != null ? snapshot.temperatureC.toFixed(1) : "—"} unit={snapshot.temperatureC != null ? "°C" : undefined} />
    </div>
  );
}

/**
 * Stored router observations of a range the reader picks, as charts: CPU and
 * memory with their limits, WAN rates, connected clients and temperature. A
 * metric the router never reported is not drawn; unreachable attempts leave
 * gaps. Each range is a request for that range.
 */
export function RouterCharts({ selector, resource }: { selector: string; resource: ResourceDetail }) {
  const [range, setRange] = useState<RangeKey>("24h");
  const q = useQuery(historyQuery(selector, range));
  const rows = (q.data ?? []).flatMap((x) => (x.type === "router" ? [{ id: x.id, at: x.observedAt, t: Date.parse(x.observedAt), r: x.data }] : []));
  const metric = (read: (r: RouterSnapshot) => number | null | undefined): XY[] => rows.map((x) => ({ t: x.t, v: read(x.r) ?? null }));
  const has = (xy: XY[]) => xy.some((p) => p.v !== null);
  const up = metric((r) => r.wan.upBytesPerSec);
  const down = metric((r) => r.wan.downBytesPerSec);
  const clients = metric((r) => r.clients);
  const temperature = metric((r) => r.temperatureC);
  const win = windowSeries([up, down, clients, temperature], RANGE_MS[range]);
  const panels = [
    {
      key: "wan",
      title: s.chart.wanTitle,
      show: has(up) || has(down),
      format: fmtRate,
      binary: true,
      series: [
        { name: s.chart.wanUp, color: "var(--chart-1)", points: win?.series[0] ?? [] },
        { name: s.chart.wanDown, color: "var(--chart-2)", dashed: true, points: win?.series[1] ?? [] },
      ],
    },
    { key: "clients", title: s.chart.clientsTitle, show: has(clients), format: fmtCount, binary: false, series: [{ name: s.router.clients, color: "var(--chart-4)", points: win?.series[2] ?? [] }] },
    { key: "temperature", title: s.chart.temperatureTitle, show: has(temperature), format: fmtCelsius, binary: false, series: [{ name: s.router.temperature, color: "var(--chart-3)", points: win?.series[3] ?? [] }] },
  ].filter((p) => p.show);
  return (
    <Card title={s.chart.usageTitle} right={<ChartRange value={range} onChange={setRange} />}>
      <div className="stack">
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
        {q.isPending && <Spinner />}
        {q.data && rows.length === 0 && <p>{s.machine.trendEmpty}</p>}
        <UsageTrend
          range={range}
          thresholds={{ cpu: thresholdOf(resource, "cpuPercent"), memory: thresholdOf(resource, "memoryPercent") }}
          points={rows.map((x) => ({ id: x.id, observedAt: x.at, cpu: x.r.cpuPercent, memory: x.r.memoryPercent }))}
        />
        {win && panels.length > 0 && (
          <div className="chart-grid-2">
            {panels.map((p) => (
              <section key={p.key} className="stack">
                <h3>{p.title}</h3>
                <TimeSeriesChart name={p.title} from={win.from} to={win.to} format={p.format} binary={p.binary} gapMs={win.gapMs} series={p.series} height={140} />
              </section>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

/**
 * The router's overview: its measurements and charts in the wide column; its
 * identity, WAN link and which status sources answered beside them.
 */
export function RouterOverview({ resource, selector }: { resource: ResourceDetail; selector: string }) {
  const status = resource.router?.status;
  const snapshot = status?.snapshot;
  if (!snapshot) return <Banner tone="warn">{s.router.noSnapshot}</Banner>;
  const wan = snapshot.wan;
  const sources = Object.entries(snapshot.sources ?? {});
  const identity = known([
    { label: s.router.model, value: snapshot.model },
    { label: s.router.firmware, value: snapshot.firmware },
    { label: s.router.uptime, value: snapshot.uptimeSeconds === null ? null : seconds(snapshot.uptimeSeconds) },
    { label: s.router.bootAt, value: status?.bootAt ? formatAbsolute(status.bootAt) : null },
    { label: s.machine.observed, value: formatAbsolute(snapshot.observedAt) },
  ]);
  const wanRows = known([
    { label: s.router.wanLink, value: wan.link == null ? null : wan.link ? s.router.linkUp : s.router.linkDown },
    { label: s.router.wanType, value: wan.type },
    { label: s.router.wanUptime, value: wan.uptimeSeconds == null ? null : seconds(wan.uptimeSeconds) },
    { label: s.router.wanRate, value: wan.upBytesPerSec == null && wan.downBytesPerSec == null ? null : `↑ ${rate(wan.upBytesPerSec)} / ↓ ${rate(wan.downBytesPerSec)}` },
    {
      label: s.router.wanTotal,
      value:
        wan.uploadedBytes == null && wan.downloadedBytes == null
          ? null
          : `↑ ${wan.uploadedBytes != null ? formatBytes(wan.uploadedBytes) : s.machine.unknown} / ↓ ${wan.downloadedBytes != null ? formatBytes(wan.downloadedBytes) : s.machine.unknown}`,
    },
  ]);
  return (
    <div className="grid g-main">
      <div className="rd-main">
        {resource.state !== "online" && <Banner tone="warn">{s.router.staleNote}</Banner>}
        {snapshot.reason && <Banner tone="warn">{snapshot.reasonMessage ? translate(snapshot.reasonMessage) : snapshot.reason}</Banner>}
        <RouterStats snapshot={snapshot} resource={resource} />
        <RouterCharts selector={selector} resource={resource} />
      </div>
      <div className="rd-side">
        <FactCard title={s.router.status} rows={identity} />
        <FactCard title={s.router.wan} rows={wanRows} />
        <SourcesCard
          rows={sources.map(([name, c]) => ({
            key: name,
            label: name,
            view: coverageView(c),
            available: c.state === "available",
            reason: c.reason ? (c.reasonMessage ? translate(c.reasonMessage) : c.reason) : "",
          }))}
        />
        <RelationsCard detail={resource} />
        <DashboardCard detail={resource} />
        <TechnicalDetails detail={resource} />
      </div>
    </div>
  );
}

/** Durable router operations (reboot): administrator only, confirmed with a reason and the typed name. */
export function useRouterPower(resource: ResourceDetail, caps: UseQueryResult<{ items: ResourceCapability[] }>): PowerControl {
  const operations = resource.actions.filter((a) => a.kind === "operation");
  const unavailable = (name: string): string => {
    const a = operations.find((x) => x.name === name);
    if (!a) return s.action.unavailable.notOffered;
    if (!a.available) return reasonText(a, resource.state) || s.action.unavailable.notOffered;
    if (!caps.isSuccess) return s.machine.capabilityUnknown;
    const cap = caps.data.items.find((c) => c.action === name);
    return cap && !cap.available ? capabilityReason(cap) : "";
  };
  return usePowerRequest(resource, {
    offered: operations.map((a) => a.name),
    reason: unavailable,
    blocked: () => resource.phase !== "managed",
    unavailable,
    disclosure: s.router.rebootDisclosure,
  });
}

/** Reads what the router operations depend on and hands the control to a page. */
export function RouterPowerHost({
  resource,
  selector,
  children,
}: {
  resource: ResourceDetail;
  selector: string;
  children: (power: PowerControl) => ReactNode;
}) {
  const caps = useQuery(capabilitiesQuery(selector));
  const power = useRouterPower(resource, caps);
  return (
    <>
      {children(power)}
      {power.dialog}
    </>
  );
}
