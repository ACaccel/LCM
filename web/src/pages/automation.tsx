import { Navigate, useParams } from "react-router";
import { SectionPage } from "../layout/section";
import { s } from "../strings";
import { PoliciesPage } from "./policies";
import { RunsPage } from "./runs";

const TABS = ["policies", "runs"] as const;
type Tab = (typeof TABS)[number];

/** Automation: the policies and the runs they started. */
export function AutomationPage() {
  const { tab } = useParams();
  if (!(TABS as readonly string[]).includes(tab ?? "")) return <Navigate replace to="/automation/policies" />;
  const active = tab as Tab;
  return (
    <SectionPage
      title={s.nav.automation}
      base="/automation"
      active={active}
      tabs={[
        { id: "policies", label: s.policies.title },
        { id: "runs", label: s.runs.title },
      ]}
    >
      {active === "policies" ? <PoliciesPage /> : <RunsPage />}
    </SectionPage>
  );
}
