import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate, useParams } from "react-router";
import { policiesQuery } from "../api/queries";
import { StatusLine } from "../components/status-line";
import { Spinner } from "../components/ui";
import { SectionPage } from "../layout/section";
import { isFailedRun, useRecentRuns } from "../lib/automation";
import { RUN_ACTIVE } from "../lib/status";
import { s } from "../strings";
import { CreateDialog, PolicyList } from "./policies";
import { RunList } from "./runs";
import { TemplateDialog } from "./template-dialog";

const TABS = ["policies", "runs"] as const;
type Tab = (typeof TABS)[number];

/** Automation: the policies, how their last week went, and the runs they started. */
export function AutomationPage() {
  const { tab } = useParams();
  const policies = useQuery(policiesQuery());
  const recent = useRecentRuns();
  const [dialog, setDialog] = useState<"create" | "template" | null>(null);
  if (!(TABS as readonly string[]).includes(tab ?? "")) return <Navigate replace to="/automation/policies" />;
  const active = tab as Tab;

  const status = s.automation.status;
  const failing = (policies.data ?? []).filter((p) => p.lastRun && isFailedRun(p.lastRun.status)).length;
  const weekFailures = recent.runs.filter((r) => isFailedRun(r.status)).length;
  const running = recent.runs.filter((r) => RUN_ACTIVE.has(r.status)).length;
  const headline = active === "policies" ? (failing > 0 ? status.failing(failing) : status.allGood) : weekFailures > 0 ? status.failures(weekFailures) : status.noFailures;
  const bad = active === "policies" ? failing > 0 : weekFailures > 0;
  const facts = [
    ...(active === "policies" ? [status.enabled((policies.data ?? []).filter((p) => p.deployed && !p.paused).length)] : []),
    recent.complete ? status.weekRuns(recent.runs.length) : status.weekRunsMore(recent.runs.length),
    ...(running > 0 ? [status.running(running)] : []),
  ];

  return (
    <SectionPage
      title={s.nav.automation}
      base="/automation"
      active={active}
      tabs={[
        { id: "policies", label: s.policies.title },
        { id: "runs", label: s.runs.title },
      ]}
      actions={
        <>
          <button type="button" className="btn" onClick={() => setDialog("template")}>
            {s.templates.fromTemplate}
          </button>
          <button type="button" className="btn primary" onClick={() => setDialog("create")}>
            {s.automation.create}
          </button>
        </>
      }
    >
      {policies.data && !recent.isPending ? <StatusLine tone={bad ? "bad" : "ok"} headline={headline} facts={facts} /> : <Spinner />}
      {active === "policies" ? <PolicyList query={policies} recent={recent} /> : <RunList policies={policies.data ?? []} />}
      {dialog === "template" && <TemplateDialog onClose={() => setDialog(null)} />}
      {dialog === "create" && <CreateDialog existing={new Set((policies.data ?? []).map((p) => p.name))} onClose={() => setDialog(null)} />}
    </SectionPage>
  );
}
