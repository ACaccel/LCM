import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { client, unwrap } from "../../api/client";
import { actionQuery, backupsQuery, qk } from "../../api/queries";
import type { Action, ActionName, ActionPlan, ActionStarted } from "../../api/types";
import { ConfirmDialog } from "../../components/confirm-dialog";
import type { ConfirmProgress } from "../../components/confirm-dialog";
import type { Step } from "../../components/step-list";
import { StatusBadge } from "../../components/status-badge";
import { Field, Spinner } from "../../components/ui";
import { useNow } from "../../hooks";
import { shortVersion } from "../../lib/format";
import { translate } from "../../lib/messages";
import { formatSpan } from "../../lib/time";
import { useLiveState } from "../../live";
import { s } from "../../strings";
import { holdsUsers } from "./backups";
import { ImpactStatus, impactProp, useAck } from "./impact";

interface Props {
  /** Name of the service. */
  resource: string;
  action: ActionName;
  /** Preset commit, for "deploy this version" from the history. */
  version?: string;
  /** Preset backup set, for "restore this backup" from a record; the newest when absent. */
  backupId?: string;
  /** Job names of the service, offered by run-job. */
  jobs?: string[];
  /** One instance of a managed service to start, stop or restart. */
  instance?: string;
  /** An action that is already running: the dialog opens on its progress. */
  actionId?: string | null;
  /** The action started; the page keeps showing its progress when the dialog is closed. */
  onStarted?: (id: string) => void;
  onClose: () => void;
}

const DANGEROUS: ReadonlySet<ActionName> = new Set(["stop", "rollback", "restore"]);

/** How long the version field rests before the plan is asked for again. */
const REPLAN_MS = 350;

// One endpoint answers a dry run with the plan (200) and a real run with the
// started action (202); the generated type is their union.
function expectPlan(r: ActionPlan | ActionStarted): ActionPlan {
  if (!("impact" in r)) throw new Error("unexpected answer to a dry run");
  return r;
}

function expectStarted(r: ActionPlan | ActionStarted): ActionStarted {
  if (!("actionId" in r)) throw new Error("unexpected answer to a run");
  return r;
}

/** What the finished action did, in one line for the progress view. */
function resultNote(a: Action): string {
  const r = a.result;
  if (!r) return "";
  const parts: string[] = [];
  if (r.from !== r.to) parts.push(`${s.state[r.from] ?? r.from} → ${s.state[r.to] ?? r.to}`);
  if (r.version) parts.push(s.rd.dialog.version(shortVersion(r.version)));
  parts.push(s.rd.dialog.tookSeconds(formatSpan(r.durationMs)));
  return parts.join(s.rd.dot);
}

/**
 * Plan, confirmation and live progress of one lifecycle action of a service,
 * on the console's one confirmation dialog. The plan (a dry run) is asked for
 * as soon as the dialog opens and again when the input changes; the server
 * checks the same preconditions for the plan and the run. After confirming,
 * the same dialog shows the progress and can be closed without interrupting
 * it.
 */
export function ActionDialog({ resource, action, version: presetVersion, backupId, jobs, instance, actionId: resumed, onStarted, onClose }: Props) {
  const qc = useQueryClient();
  const live = useLiveState();
  const [version, setVersion] = useState(presetVersion ?? "");
  const [job, setJob] = useState(jobs?.[0] ?? "");
  const [plan, setPlan] = useState<{ plan: ActionPlan; key: string } | null>(null);
  const [actionId, setActionId] = useState<string | null>(resumed ?? null);
  const [restoreUsers, setRestoreUsers] = useState(false);
  const [typedName, setTypedName] = useState("");

  // Only a set that holds MongoDB users offers to restore them; the server
  // refuses the request for any other set.
  const sets = useQuery({ ...backupsQuery(resource), enabled: action === "restore" });
  const target = sets.data?.items.find((b) => (backupId ? b.backupId === backupId : b.kind === "backup" && b.restorable));
  const usersOffered = action === "restore" && !!target && holdsUsers(target.sources);
  const withUsers = usersOffered && restoreUsers;

  const body = {
    ...(action === "deploy" && version.trim() ? { version: version.trim() } : {}),
    ...(action === "run-job" ? { job } : {}),
    ...(action === "restore" && backupId ? { backupId } : {}),
    ...(instance ? { instance } : {}),
    ...(withUsers ? { restoreUsers: true } : {}),
  };
  const key = JSON.stringify(body);
  const current = plan?.key === key;
  // The plan carries the impact; confirming acknowledges what the dialog shows.
  const ack = useAck(current ? plan.plan.impact : undefined);

  const preview = useMutation({
    mutationFn: async () =>
      expectPlan(
        await unwrap(
          client.POST("/resources/{resource}/actions/{action}", { params: { path: { resource, action }, query: { dryRun: true } }, body: withUsers ? { ...body, confirm: resource } : body }),
        ),
      ),
    onSuccess: (p) => setPlan({ plan: p, key }),
  });
  const run = useMutation({
    mutationFn: async () =>
      expectStarted(
        await unwrap(
          client.POST("/resources/{resource}/actions/{action}", {
            params: { path: { resource, action } },
            body: { ...body, ...(withUsers ? { confirm: typedName } : {}), ...(ack.acknowledged ? { acknowledgeImpact: true } : {}) },
          }),
        ),
      ),
    onSuccess: (r) => {
      setActionId(r.actionId);
      onStarted?.(r.actionId);
      void qc.invalidateQueries({ queryKey: qk.resource(resource) });
    },
  });

  const { mutate: previewMutate } = preview;
  const first = useRef(true);
  useEffect(() => {
    if (actionId) return;
    // The steps show as soon as the dialog opens; typing waits for a pause.
    const wait = first.current ? 0 : REPLAN_MS;
    first.current = false;
    const id = setTimeout(() => previewMutate(), wait);
    return () => clearTimeout(id);
  }, [key, actionId, previewMutate]);

  const tracked = useQuery({
    ...actionQuery(actionId ?? ""),
    enabled: !!actionId,
    // The event stream patches this query; polling is only the fallback for when the stream is down.
    refetchInterval: (query) => (query.state.data?.status === "running" && live !== "open" ? 2000 : false),
  });
  const a = tracked.data;
  const running = !!actionId && (!a || a.status === "running");
  const now = useNow(running);

  const verb = s.actionName[action] ?? action;
  const planSteps = plan?.plan.stepMessages.map(translate) ?? [];
  const title = instance ? s.instances.confirmTitle(verb, resource, instance) : s.action.confirmTitle(verb, resource);

  let progress: ConfirmProgress | undefined;
  if (actionId) {
    const outcome = !a || a.status === "running" ? "running" : a.status;
    const label = planSteps.length > 0 ? planSteps : [verb];
    const steps: Step[] = label.map((l) => ({ label: l, ...(outcome === "succeeded" ? { state: "done" as const } : {}) }));
    progress = {
      status: <StatusBadge outcome={outcome} pill />,
      note: a ? (a.status === "running" ? s.rd.dialog.startedAgo(formatSpan(now - Date.parse(a.startedAt))) : resultNote(a)) : s.action.running,
      steps,
      output: a?.result?.output ? <pre className="ui-log">{a.result.output}</pre> : undefined,
      finished: !running,
    };
  }

  const confirmReady = current && ack.ready && (action !== "run-job" || !!job) && (!withUsers || typedName === resource);
  return (
    <ConfirmDialog
      title={title}
      tier="preview"
      confirmLabel={s.rd.dialog.confirmVerb(verb)}
      danger={DANGEROUS.has(action) || withUsers}
      busy={run.isPending}
      disabled={!confirmReady}
      error={actionId ? (a?.error ? new Error(a.error) : tracked.error) : (preview.error ?? run.error)}
      steps={current ? planSteps : undefined}
      impact={current ? impactProp(ack) : undefined}
      progress={progress}
      onConfirm={() => run.mutate()}
      onClose={onClose}
      body={
        <div className="stack">
          {action === "deploy" && (
            <Field label={s.action.versionLabel} htmlFor="act-version">
              <input id="act-version" type="text" value={version} onChange={(e) => setVersion(e.target.value)} placeholder={s.rd.dialog.versionPlaceholder} spellCheck={false} />
            </Field>
          )}
          {action === "restore" && (
            <p className="muted">
              {s.action.backupLabel}: {backupId ? <code>{backupId}</code> : s.action.backupNewest}
            </p>
          )}
          {usersOffered && (
            <div className="stack">
              <label className="check">
                <input
                  type="checkbox"
                  checked={restoreUsers}
                  onChange={(e) => {
                    setRestoreUsers(e.target.checked);
                    setTypedName("");
                  }}
                />{" "}
                {s.action.restoreUsers}
              </label>
              <p className="muted small">{s.action.restoreUsersHint}</p>
              {restoreUsers && (
                <Field label={s.action.restoreUsersConfirm(resource)} htmlFor="act-confirm-name">
                  <input id="act-confirm-name" type="text" value={typedName} onChange={(e) => setTypedName(e.target.value)} spellCheck={false} autoComplete="off" />
                </Field>
              )}
            </div>
          )}
          {action === "run-job" && (
            <Field label={s.action.jobLabel} htmlFor="act-job">
              <select id="act-job" value={job} onChange={(e) => setJob(e.target.value)}>
                {(jobs ?? []).map((j) => (
                  <option key={j} value={j}>
                    {j}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {!current && !preview.error && <Spinner label={s.rd.dialog.previewing} />}
          <ImpactStatus ack={ack} />
        </div>
      }
    />
  );
}
