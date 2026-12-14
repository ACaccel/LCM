import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { isApiError } from "../../api/client";
import { resourcesQuery } from "../../api/queries";
import type { Category, DetectionState, HostAction, HostStatus, Severity, Source } from "../../api/security";
import { Banner } from "../../components/banner";
import { ErrorBox } from "../../components/ui";
import { intlLocale } from "../../i18n/locale";
import { docsUrl } from "../../lib/docs";
import { sec, secLabels } from "../../strings";

/** A monitor older than this is shown as not updating. */
const STALE_AFTER_MS = 300_000;

/** Filter options, in label order; the label records are typed by the API enums. */
export const sources = Object.keys(secLabels.source) as Source[];
export const severities = Object.keys(secLabels.severity) as Severity[];
export const states = Object.keys(secLabels.state) as DetectionState[];
export const categories = Object.keys(secLabels.category) as Category[];

/** The value if it is one of the options, else undefined: URL parameters are untrusted. */
export function pickOption<T extends string>(options: readonly T[], value: string | null): T | undefined {
  return options.find((option) => option === value);
}

export const number = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value) ? sec.unknown : value.toLocaleString(intlLocale, { maximumFractionDigits: 2 });

export function stale(value: string | null | undefined, now: number = Date.now()): boolean {
  return !value || !Number.isFinite(Date.parse(value)) || now - Date.parse(value) > STALE_AFTER_MS;
}

/** The machines, by immutable ID: names for display, whether there are several, and which one reports through an agent. */
export function useMachines() {
  const q = useQuery(resourcesQuery({ type: "machine" }));
  const items = q.data ?? [];
  const byId = new Map(items.map((m) => [m.id, m]));
  return {
    items,
    pending: q.isPending,
    several: items.length > 1,
    name: (id: string): string | undefined => byId.get(id)?.name,
  };
}

/**
 * Machine filter of the security area, in the page header. Machines are
 * picked by name; the URL keeps the immutable ID the API filters on. With one
 * machine there is nothing to choose, so it shows nothing.
 */
export function MachineSelect() {
  const [params, setParams] = useSearchParams();
  const machines = useMachines();
  const value = params.get("machineId") || "";
  if (machines.items.length < 2) return null;
  function pick(id: string) {
    const next = new URLSearchParams(params);
    if (id) next.set("machineId", id);
    else next.delete("machineId");
    next.delete("incident");
    setParams(next, { replace: true });
  }
  return (
    <select className="sec-machine-select" aria-label={sec.area.machine} value={value} onChange={(e) => pick(e.target.value)}>
      <option value="">{sec.area.allMachines}</option>
      {value && !machines.items.some((m) => m.id === value) && <option value={value}>{value}</option>}
      {machines.items.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </select>
  );
}

/** A failed write; a 409 means someone else changed the record first. */
export function MutationError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <>
      {isApiError(error) && error.status === 409 && <Banner tone="warn">{sec.conflict}</Banner>}
      <ErrorBox error={error} />
    </>
  );
}

/** A helper's fixed English refusal in the console's language; unknown text is shown as it came. */
export function helperReason(reason: string | undefined): string {
  if (!reason) return "";
  return sec.machine.helperReasons[reason] ?? reason;
}

/** Why the helper refuses an action right now; "" when it is allowed. */
export function blockedReason(host: HostStatus, action: HostAction): string {
  if (!host.available) return helperReason(host.reason) || sec.machine.helperUnavailable;
  const cap = host.capabilities?.find((item) => item.action === action);
  return cap?.enabled ? "" : helperReason(cap?.reason) || sec.machine.noCapability;
}

/** The host components guide owns the installation of the security component and its channels. */
export const securityComponentGuide = docsUrl("docs/host-components.md#security-component");
/** The security page owns each notification channel's contract, setup and removal. */
export const notificationChannelsGuide = docsUrl("docs/security.md#notification-channels");
/** The services page owns the route section of a service document. */
export const routeGuide = docsUrl("docs/services.md#route");

/** A report the helper returns as free-form JSON or text. */
export function UnknownReport({ value }: { value: unknown }) {
  const empty = value === null || value === undefined || value === "" || (typeof value === "object" && Object.keys(value).length === 0);
  if (empty) return <p className="muted small">{sec.unknown}</p>;
  return <pre className="sec-report">{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre>;
}
