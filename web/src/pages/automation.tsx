import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate, useParams } from "react-router";
import { modulesQuery, policiesQuery } from "../api/queries";
import { PageHeader } from "../components/page-header";
import { Tabs } from "../components/tabs";
import { Spinner } from "../components/ui";
import { isFailedRun } from "../lib/automation";
import { s } from "../strings";
import { CreateModuleDialog, ModulesTab } from "./modules";
import { CreateDialog, PolicyList } from "./policies";
import { RunsTab } from "./runs";
import { TemplateDialog } from "./template-dialog";

const TABS = ["policies", "runs", "modules"] as const;
type Tab = (typeof TABS)[number];

/** Automation: the policies, the runs they started and the modules they share. */
export function AutomationPage() {
  const { tab } = useParams();
  const policies = useQuery(policiesQuery());
  const modules = useQuery(modulesQuery());
  const [dialog, setDialog] = useState<"create" | "template" | "module" | null>(null);
  const modulesTab = tab === "modules";
  if (!(TABS as readonly string[]).includes(tab ?? "")) return <Navigate replace to="/automation/policies" />;
  const active = tab as Tab;

  const list = policies.data ?? [];
  const failing = list.filter((p) => p.lastRun && isFailedRun(p.lastRun.status)).length;
  const weekRuns = list.reduce((sum, p) => sum + p.recentRuns.reduce((n, d) => n + d.succeeded + d.failed, 0), 0);
  const status = s.automation.status;
  const summary = policies.data ? (
    <>
      {status.policies(list.length)}
      {failing > 0 && (
        <>
          {s.punct.comma}
          <span className="au-bad">{status.failing(failing)}</span>
        </>
      )}
      {s.punct.clauses}
      {status.weekRuns(weekRuns)}
    </>
  ) : undefined;

  return (
    <div className="page">
      <PageHeader
        title={s.nav.automation}
        summary={summary}
        actions={
          modulesTab ? (
            <button type="button" className="btn primary" onClick={() => setDialog("module")}>
              {s.modules.create}
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={() => setDialog("template")}>
                {s.templates.fromTemplate}
              </button>
              <button type="button" className="btn primary" onClick={() => setDialog("create")}>
                {s.policies.createAction}
              </button>
            </>
          )
        }
      />
      <Tabs
        label={s.nav.automation}
        base="/automation"
        active={active}
        tabs={[
          { id: "policies", label: s.policies.title },
          { id: "runs", label: s.runs.title },
          { id: "modules", label: s.automation.modules },
        ]}
      />
      {active === "modules" ? (
        <ModulesTab onCreate={() => setDialog("module")} />
      ) : !policies.data ? (
        policies.isError ? null : <Spinner />
      ) : active === "policies" ? (
        <PolicyList policies={list} onCreate={() => setDialog("create")} onTemplate={() => setDialog("template")} />
      ) : (
        <RunsTab policies={list} />
      )}
      {dialog === "template" && <TemplateDialog onClose={() => setDialog(null)} />}
      {dialog === "create" && <CreateDialog existing={new Set(list.map((p) => p.name))} onClose={() => setDialog(null)} />}
      {dialog === "module" && <CreateModuleDialog existing={new Set((modules.data ?? []).map((m) => m.name))} onClose={() => setDialog(null)} />}
    </div>
  );
}
