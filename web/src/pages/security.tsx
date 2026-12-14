import { useQuery } from "@tanstack/react-query";
import { Navigate, useParams, useSearchParams } from "react-router";
import { attentionQuery } from "../api/queries";
import { EmptyState } from "../components/empty-state";
import { PageHeader } from "../components/page-header";
import { Tabs } from "../components/tabs";
import type { TabItem } from "../components/tabs";
import { sec } from "../strings";
import { SecurityHosts } from "./security/hosts";
import { IncidentsTab } from "./security/incidents";
import { MachineSelect } from "./security/shared";
import { SecuritySummary, pendingIncidents } from "./security/summary";
import { SecurityTraffic } from "./security/traffic";
import "../styles/security.css";

const TAB_IDS = ["incidents", "traffic", "hosts"] as const;
type TabId = (typeof TAB_IDS)[number];

/** The cross-host security area: incidents, traffic, and the protection of each machine. */
export function SecurityPage() {
  const { tab = "" } = useParams();
  const [params] = useSearchParams();
  const attention = useQuery(attentionQuery());
  const machineId = params.get("machineId") || "";
  if (tab === "") return <Navigate replace to={{ pathname: "/security/incidents", search: params.toString() }} />;
  const pending = pendingIncidents(attention.data?.items, machineId);
  const known = TAB_IDS.find((id) => id === tab);
  const tabs: TabItem<TabId>[] = TAB_IDS.map((id) => ({
    id,
    label: sec.area.tabs[id],
    ...(id === "incidents" && pending.length > 0 ? { count: pending.length, tone: pending.some((item) => item.severity === "critical") ? undefined : ("warn" as const) } : {}),
  }));
  // Only the machine filter follows the user from tab to tab; an open drawer or a filter belongs to its tab.
  const search = machineId ? `?machineId=${encodeURIComponent(machineId)}` : "";
  return (
    <div className="page security-console">
      <PageHeader title={sec.area.title} summary={<SecuritySummary machineId={machineId} />} actions={<MachineSelect />} />
      <Tabs label={sec.area.title} base="/security" active={known ?? "incidents"} search={search} tabs={tabs} />
      {known === "incidents" && <IncidentsTab machineId={machineId} />}
      {known === "traffic" && <SecurityTraffic machineId={machineId} />}
      {known === "hosts" && <SecurityHosts />}
      {!known && <EmptyState title={sec.area.unknownTab} />}
    </div>
  );
}
