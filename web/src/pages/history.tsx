import { useQuery } from "@tanstack/react-query";
import { Navigate, useParams, useSearchParams } from "react-router";
import { client, unwrap } from "../api/client";
import { PageHeader } from "../components/page-header";
import { RangeSwitch, rangeSearch, useTimeRange } from "../components/range-switch";
import type { TimeRange } from "../components/range-switch";
import { Tabs } from "../components/tabs";
import { s } from "../strings";
import { MANUAL_KINDS, SYSTEM_ACTIONS, AuditTab } from "./audit";
import { ActivityTab } from "./timeline";
import "../styles/history.css";

const TABS = ["activity", "audit"] as const;
type Tab = (typeof TABS)[number];

/** The most entries the head counts; a longer period shows as "500+". */
const COUNT_LIMIT = { activity: 500, audit: 1000 } as const;

/**
 * How many activity and audit entries the range holds, for the sentence under
 * the title. Both are read once with the widest page; the audit count is of
 * what people and API tokens did, like the tab as it opens. Not under the `timeline`
 * query prefix, whose caches the live stream edits page by page.
 */
function useCounts(range: TimeRange): { activity: string | null; audit: string | null } {
  const activity = useQuery({
    queryKey: ["history-count", "activity", range.from ?? "", range.to ?? ""],
    queryFn: async () => {
      const page = await unwrap(client.GET("/timeline", { params: { query: { limit: COUNT_LIMIT.activity, from: range.from, to: range.to } } }));
      return { n: page.items.length, more: page.nextCursor !== null };
    },
  });
  const audit = useQuery({
    queryKey: ["history-count", "audit", range.from ?? "", range.to ?? ""],
    queryFn: async () => {
      const page = await unwrap(client.GET("/audit", { params: { query: { limit: COUNT_LIMIT.audit, from: range.from, to: range.to, actorKind: [...MANUAL_KINDS], excludeAction: [...SYSTEM_ACTIONS] } } }));
      return { n: page.items.length, more: page.nextBefore !== null };
    },
  });
  const text = (d: { n: number; more: boolean } | undefined) => (d ? (d.more ? `${d.n}+` : String(d.n)) : null);
  return { activity: text(activity.data), audit: text(audit.data) };
}

/**
 * History: what happened to resources (activity) and who changed what
 * (audit), over one time range the tabs share. The alerts that external
 * systems send are a filter of the activity tab.
 */
export function HistoryPage() {
  const { tab } = useParams();
  const [params] = useSearchParams();
  const range = useTimeRange();
  const counts = useCounts(range);
  if (!(TABS as readonly string[]).includes(tab ?? "")) return <Navigate replace to="/history/activity" />;
  const active = tab as Tab;
  return (
    <div className="page history">
      <PageHeader
        title={s.nav.history}
        summary={counts.activity !== null && counts.audit !== null ? s.history.summary(s.history.periods[range.id]!, counts.activity, counts.audit) : undefined}
        actions={<RangeSwitch />}
      />
      <Tabs
        label={s.nav.history}
        base="/history"
        active={active}
        search={rangeSearch(params)}
        tabs={[
          { id: "activity", label: s.history.tabs.activity },
          { id: "audit", label: s.history.tabs.audit },
        ]}
      />
      {active === "activity" && <ActivityTab range={range} />}
      {active === "audit" && <AuditTab range={range} />}
    </div>
  );
}
