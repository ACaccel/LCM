import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { client, unwrap } from "../api/client";
import { qk } from "../api/queries";
import type { ActionName, ResourceGroupAction, ResourceGroupPlan } from "../api/types";
import { ConfirmDialog } from "../components/confirm-dialog";
import type { ConfirmProgress } from "../components/confirm-dialog";
import { StatusBadge } from "../components/status-badge";
import type { Step, StepState } from "../components/step-list";
import { Spinner } from "../components/ui";
import { s } from "../strings";
import { ImpactList, impactCount } from "./resource/impact";

type PlanStep = ResourceGroupPlan["steps"][number];
type RunStep = ResourceGroupAction["steps"][number];

/** Bulk actions offered in the list: lifecycle actions that need no extra input. */
export const BULK_ACTIONS: readonly ActionName[] = ["start", "stop", "restart", "deploy", "rollback", "backup"];

/** The distinct resources the impacted steps of a plan reach. */
function impactedNames(steps: readonly PlanStep[]): number {
  const impacted = steps.filter((st) => st.impact.acknowledgementRequired);
  return impactCount({
    dependents: impacted.flatMap((st) => st.impact.dependents),
    controlDependents: impacted.flatMap((st) => st.impact.controlDependents),
  });
}

const STEP_STATE: Record<RunStep["status"], StepState> = {
  pending: "pending",
  running: "running",
  succeeded: "done",
  failed: "failed",
  notRun: "skipped",
};

function stepLine(st: PlanStep): string {
  if (st.error) return s.bulk.cannotRun(st.resource, st.error);
  if (st.plan) return s.bulk.step(st.resource, s.state[st.plan.from] ?? st.plan.from, s.state[st.plan.to] ?? st.plan.to);
  return s.bulk.stepNoPlan(st.resource);
}

/**
 * Runs one lifecycle action on the chosen services through the group action
 * API. The dry run comes first and the confirmation shows the ordered plan and
 * its impact; confirming runs exactly that plan, acknowledging the impact it
 * listed, and the same dialog then follows the steps one by one.
 */
export function BulkActionDialog({ names, action, onClose }: { names: string[]; action: ActionName; onClose: () => void }) {
  const qc = useQueryClient();
  const selector = useMemo(() => ({ names }), [names]);
  const [groupId, setGroupId] = useState<string | null>(null);
  const plan = useQuery({
    queryKey: ["resource-group-plan", action, names],
    queryFn: () => unwrap(client.POST("/resource-groups/actions", { body: { selector, action, dryRun: true, acknowledgeImpact: false } })) as Promise<ResourceGroupPlan>,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const run = useMutation({
    mutationFn: () =>
      unwrap(
        client.POST("/resource-groups/actions", {
          body: { selector, action, dryRun: false, acknowledgeImpact: plan.data?.acknowledgementRequired === true },
        }),
      ) as Promise<ResourceGroupAction>,
    onSuccess: (g) => setGroupId(g.id),
  });
  const group = useQuery({
    queryKey: ["resource-group-action", groupId],
    queryFn: () => unwrap(client.GET("/resource-groups/actions/{id}", { params: { path: { id: groupId ?? "" } } })),
    enabled: groupId !== null,
    refetchInterval: (query) => (query.state.data?.status === "running" ? 1000 : false),
  });
  const g = group.data;
  const finished = !!g && g.status !== "running";
  useEffect(() => {
    if (!finished) return;
    void qc.invalidateQueries({ queryKey: qk.resourcesAll() });
    void qc.invalidateQueries({ queryKey: qk.overviewAll() });
  }, [finished, qc]);

  const verb = s.actionName[action] ?? action;
  const steps = plan.data?.steps ?? [];
  const blocked = steps.some((st) => st.error);
  const required = plan.data?.acknowledgementRequired === true;
  const affected = required ? impactedNames(steps) : 0;
  const danger = action === "stop" || action === "rollback";

  const progress: ConfirmProgress | undefined =
    groupId === null
      ? undefined
      : {
          status: <StatusBadge pill outcome={g ? (g.status === "running" ? "running" : g.status) : "running"} />,
          note: s.bulk.startedNote,
          steps: (g?.steps ?? steps.map((st): RunStep => ({ resource: st.resource, status: "pending", actionId: "", result: null, error: "" }))).map(
            (st): Step => ({
              label: st.resource,
              state: STEP_STATE[st.status],
              detail: st.error || (st.status === "notRun" ? s.bulk.notRun : undefined),
            }),
          ),
          finished,
        };

  return (
    <ConfirmDialog
      title={s.bulk.title(verb, names.length)}
      tier="preview"
      body={plan.isPending ? <Spinner label={s.action.previewing} /> : <p className="muted">{s.bulk.planNote}</p>}
      steps={steps.map(stepLine)}
      impact={
        required && affected > 0
          ? {
              count: affected,
              tone: "warn",
              content: steps
                .filter((st) => st.impact.acknowledgementRequired)
                .map((st) => (
                  <div key={st.resource}>
                    <div className="muted small">{s.bulk.impactOf(st.resource)}</div>
                    <ImpactList impact={st.impact} />
                  </div>
                )),
            }
          : undefined
      }
      confirmLabel={s.bulk.confirm(verb)}
      danger={danger}
      disabled={!plan.data || blocked}
      busy={run.isPending}
      error={plan.error ?? run.error ?? group.error}
      progress={progress}
      onConfirm={() => run.mutate()}
      onClose={onClose}
    />
  );
}
