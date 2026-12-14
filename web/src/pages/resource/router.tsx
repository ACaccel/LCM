import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { capabilitiesQuery, historyQuery } from "../../api/observations";
import type { ResourceCapability, ResourceDetail, RouterSnapshot, RouterStatus } from "../../api/types";
import { RANGE_MS, RangeSwitch, TimeSeriesChart, fmtCelsius, fmtCount, fmtRate, windowSeries } from "../../components/chart";
import type { RangeKey, XY } from "../../components/chart";
import { Card, CardGrid, Facts, StateLine } from "../../components/layout-blocks";
import { ErrorBox, Spinner } from "../../components/ui";
import { reasonText } from "../../lib/actions";
import { formatBytes, formatDateTime, formatDuration } from "../../lib/format";
import { capabilityReason, coverageView, cpuPercent, thresholdOf } from "../../lib/machine";
import { translate, translateAll } from "../../lib/messages";
import { routerOutcomeView } from "../../lib/status";
import { s } from "../../strings";
import { UsageTrend } from "./machine/trend";
import { CoverageSummary } from "./coverage";
import { AttemptPanel, OperationsList } from "./operations";
import { PowerLines, usePowerRequest } from "./power";
import type { PowerControl } from "./power";

function seconds(v: number | null): string {
  return v != null ? formatDuration(v * 1000) : s.machine.unknown;
}

function count(v: number | null): string {
  return v != null ? String(v) : s.machine.unknown;
}

function rate(v: number | null): string {
  return v != null ? `${formatBytes(v)}/s` : s.machine.unknown;
}

/** A fact only when the router reported the value: a source that did not answer is listed in the sources card instead. */
function known(items: readonly { key: string; label: string; value: ReactNode | null }[]) {
  return items.flatMap((i) => (i.value === null || i.value === "" ? [] : [{ key: i.key, label: i.label, value: i.value }]));
}

/**
 * One router observation attempt as three cards: the outcome with the
 * router's own measurements, the WAN link, and the coverage of each status
 * source. `status` adds what the observation as a whole knows.
 */
export function RouterSnapshotView({ snapshot, status }: { snapshot: RouterSnapshot; status?: RouterStatus }) {
  const wan = snapshot.wan;
  const sources = Object.entries(snapshot.sources ?? {});
  const outcome = routerOutcomeView(snapshot.outcome);
  const reasons = status ? translateAll(status.reasonMessages) : "";
  const router = known([
    { key: "observed", label: s.machine.observed, value: formatDateTime(snapshot.observedAt) },
    { key: "model", label: s.router.model, value: snapshot.model },
    { key: "firmware", label: s.router.firmware, value: snapshot.firmware },
    {
      key: "cpu",
      label: s.router.cpu,
      value:
        snapshot.cpuPercent === null ? null : (
          <>
            {cpuPercent(snapshot.cpuPercent)}
            {snapshot.cpuCores != null && <span className="meta"> ({s.router.cores(snapshot.cpuCores)})</span>}
          </>
        ),
    },
    { key: "memory", label: s.router.memory, value: snapshot.memoryPercent === null ? null : cpuPercent(snapshot.memoryPercent) },
    { key: "uptime", label: s.router.uptime, value: snapshot.uptimeSeconds === null ? null : seconds(snapshot.uptimeSeconds) },
    { key: "boot", label: s.router.bootAt, value: status?.bootAt ? formatDateTime(status.bootAt) : null },
    { key: "temperature", label: s.router.temperature, value: snapshot.temperatureC != null ? `${snapshot.temperatureC.toFixed(1)} °C` : null },
    { key: "clients", label: s.router.clients, value: snapshot.clients === null ? null : count(snapshot.clients) },
  ]);
  const hasWan = Object.values(wan).some((v) => v !== null && v !== "");
  const wanFacts = known([
    { key: "link", label: s.router.wanLink, value: wan.link == null ? null : wan.link ? s.router.linkUp : s.router.linkDown },
    { key: "status", label: s.router.wanStatus, value: wan.status == null ? null : count(wan.status) },
    { key: "type", label: s.router.wanType, value: wan.type },
    { key: "uptime", label: s.router.wanUptime, value: wan.uptimeSeconds == null ? null : seconds(wan.uptimeSeconds) },
    {
      key: "rate",
      label: s.router.wanRate,
      value: wan.upBytesPerSec == null && wan.downBytesPerSec == null ? null : `↑ ${rate(wan.upBytesPerSec)} / ↓ ${rate(wan.downBytesPerSec)}`,
    },
    {
      key: "total",
      label: s.router.wanTotal,
      value:
        wan.uploadedBytes == null && wan.downloadedBytes == null
          ? null
          : `↑ ${wan.uploadedBytes != null ? formatBytes(wan.uploadedBytes) : s.machine.unknown} / ↓ ${wan.downloadedBytes != null ? formatBytes(wan.downloadedBytes) : s.machine.unknown}`,
    },
  ]);
  return (
    <CardGrid min={320}>
      <Card
        title={s.router.status}
        state={
          <StateLine
            tone={outcome.tone === "ok" ? "ok" : outcome.tone === "bad" ? "bad" : "warn"}
            value={outcome.label}
            help={snapshot.reason ? (snapshot.reasonMessage ? translate(snapshot.reasonMessage) : snapshot.reason) : reasons || undefined}
          />
        }
      >
        <Facts items={router} />
      </Card>
      {hasWan && (
        <Card title={s.router.wan}>
          <Facts items={wanFacts} />
        </Card>
      )}
      <Card title={s.router.sources}>
        <CoverageSummary
          rows={sources.map(([name, c]) => ({
            key: name,
            label: name,
            view: coverageView(c),
            available: c.state === "available",
            reason: c.reason ? (c.reasonMessage ? translate(c.reasonMessage) : c.reason) : "",
          }))}
        />
      </Card>
    </CardGrid>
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
    { key: "wan", title: s.chart.wanTitle, show: has(up) || has(down), format: fmtRate, binary: true, series: [
      { name: s.chart.wanUp, color: "var(--chart-1)", points: win?.series[0] ?? [] },
      { name: s.chart.wanDown, color: "var(--chart-2)", dashed: true, points: win?.series[1] ?? [] },
    ] },
    { key: "clients", title: s.chart.clientsTitle, show: has(clients), format: fmtCount, binary: false, series: [{ name: s.router.clients, color: "var(--chart-4)", points: win?.series[2] ?? [] }] },
    { key: "temperature", title: s.chart.temperatureTitle, show: has(temperature), format: fmtCelsius, binary: false, series: [{ name: s.router.temperature, color: "var(--chart-3)", points: win?.series[3] ?? [] }] },
  ].filter((p) => p.show);
  return (
    <section className="panel stack">
      <div className="chart-title">
        <h2>{s.chart.usageTitle}</h2>
        <RangeSwitch value={range} onChange={setRange} />
      </div>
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
    </section>
  );
}

/** The router's overview: the latest status and charts over a chosen range. */
export function RouterOverview({ resource, selector }: { resource: ResourceDetail; selector: string }) {
  const status = resource.router?.status;
  return (
    <div className="stack">
      {resource.state !== "online" && <div className="banner warn">{s.router.staleNote}</div>}
      {status?.snapshot ? <RouterSnapshotView snapshot={status.snapshot} status={status} /> : <p>{s.router.noSnapshot}</p>}
      <RouterCharts selector={selector} resource={resource} />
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

export function RouterControls({ resource, selector, power }: { resource: ResourceDetail; selector: string; power: PowerControl }) {
  const caps = useQuery(capabilitiesQuery(selector));
  const { op } = power;
  return (
    <section className="panel stack narrow">
      <h2>{s.machine.controls}</h2>
      <ErrorBox error={caps.error} onRetry={() => void caps.refetch()} />
      <PowerLines power={power} />
      <ErrorBox error={op.storageError} />
      <ErrorBox error={op.mutation.error} />
      <AttemptPanel resource={resource.name} op={op} />
    </section>
  );
}

export function RouterOperationsTab({ resource, selector, power }: { resource: ResourceDetail; selector: string; power: PowerControl }) {
  return (
    <div className="stack">
      <div className="two">
        <RouterControls resource={resource} selector={selector} power={power} />
        <OperationsList resource={selector} />
      </div>
    </div>
  );
}
