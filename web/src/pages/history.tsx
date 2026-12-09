import { Navigate, useParams } from "react-router";
import { SectionPage } from "../layout/section";
import { s } from "../strings";
import { AlertsPage } from "./alerts";
import { AuditPage } from "./audit";
import { TimelinePage } from "./timeline";

const TABS = ["timeline", "audit", "alerts"] as const;
type Tab = (typeof TABS)[number];

/** History: what happened to resources, who changed what, and the alerts external systems sent. */
export function HistoryPage() {
  const { tab } = useParams();
  if (!(TABS as readonly string[]).includes(tab ?? "")) return <Navigate replace to="/history/timeline" />;
  const active = tab as Tab;
  return (
    <SectionPage
      title={s.nav.history}
      base="/history"
      active={active}
      tabs={[
        { id: "timeline", label: s.timeline.title },
        { id: "audit", label: s.audit.title },
        { id: "alerts", label: s.alerts.title },
      ]}
    >
      {active === "timeline" && <TimelinePage />}
      {active === "audit" && <AuditPage />}
      {active === "alerts" && <AlertsPage />}
    </SectionPage>
  );
}
