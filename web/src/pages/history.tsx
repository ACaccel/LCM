import { Navigate, useParams, useSearchParams } from "react-router";
import { RangeSwitch, rangeSearch, useTimeRange } from "../components/range-switch";
import { SectionPage } from "../layout/section";
import { s } from "../strings";
import { AlertsTab } from "./alerts";
import { AuditTab } from "./audit";
import { ActivityTab } from "./timeline";

const TABS = ["timeline", "audit", "alerts"] as const;
type Tab = (typeof TABS)[number];

/**
 * History: what happened to resources (activity), who changed what (audit)
 * and the alerts external systems sent, over one time range the tabs share.
 * The activity tab keeps the URL id `timeline`.
 */
export function HistoryPage() {
  const { tab } = useParams();
  const [params] = useSearchParams();
  const range = useTimeRange();
  if (!(TABS as readonly string[]).includes(tab ?? "")) return <Navigate replace to="/history/timeline" />;
  const active = tab as Tab;
  return (
    <SectionPage
      title={s.nav.history}
      base="/history"
      active={active}
      search={rangeSearch(params)}
      actions={<RangeSwitch />}
      tabs={[
        { id: "timeline", label: s.timeline.title },
        { id: "audit", label: s.audit.title },
        { id: "alerts", label: s.alerts.title },
      ]}
    >
      {active === "timeline" && <ActivityTab range={range} />}
      {active === "audit" && <AuditTab range={range} />}
      {active === "alerts" && <AlertsTab range={range} />}
    </SectionPage>
  );
}
