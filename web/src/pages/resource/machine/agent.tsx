import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { client, unwrap } from "../../../api/client";
import { agentQuery, qk } from "../../../api/queries";
import type { AgentState, EnrollmentCreated, ResourceDetail } from "../../../api/types";
import { ConfirmDialog } from "../../../components/confirm-dialog";
import { Card } from "../../../components/card";
import type { Tone } from "../../../components/layout-blocks";
import { SettingRow } from "../../../components/setting-row";
import { StatusBadge } from "../../../components/status-badge";
import { Time } from "../../../components/time";
import { useToast } from "../../../components/toast";
import { ErrorBox } from "../../../components/ui";
import { useTick } from "../../../hooks";
import { formatAbsolute, formatFull } from "../../../lib/time";
import { machineFresh } from "../../../lib/machine";
import { s } from "../../../strings";
import { Banner } from "../../../components/banner";
import { CommandLine, itemName } from "../grants";

/** Issues a new join code for a remote machine; an open code of the machine stops working. */
export function enrollMachine(name: string, security: boolean): Promise<EnrollmentCreated> {
  return unwrap(client.POST("/resources/{resource}/enrollments", { params: { path: { resource: name } }, body: { security } }));
}

interface AgentView {
  tone: Tone;
  label: string;
  help: string;
  /** The agent reported at least once: the machine's data is arriving. */
  reporting: boolean;
}

/**
 * The connection of an agent in words. `fresh` is whether the machine's last
 * observation is within its stale limit; pass undefined where that is not
 * known (the wizard), which counts any report as connected.
 */
export function agentView(agent: Pick<AgentState, "state" | "credential">, fresh?: boolean): AgentView {
  const t = s.agent;
  switch (agent.state) {
    case "notEnrolled":
      return { tone: "idle", label: t.state.notEnrolled, help: t.help.notEnrolled, reporting: false };
    case "pending":
      return { tone: "warn", label: t.state.waiting, help: t.help.pending, reporting: false };
    case "revoked":
      return { tone: "bad", label: t.state.revoked, help: t.help.revoked, reporting: false };
    case "active":
      if (!agent.credential?.lastSeenAt) return { tone: "warn", label: t.state.waiting, help: t.help.noReport, reporting: false };
      return fresh === false ? { tone: "warn", label: t.state.stale, help: t.help.stale, reporting: true } : { tone: "ok", label: t.state.connected, help: "", reporting: true };
  }
}

/**
 * The one line to run as root on the new machine, with where to run it and how
 * long the code lasts. The code is shown once and works once.
 */
export function JoinCommand({ enrollment }: { enrollment: EnrollmentCreated }) {
  const now = useTick(15_000);
  const left = Date.parse(enrollment.enrollment.expiresAt) - now;
  const expired = left <= 0;
  return (
    <div className="stack tight">
      <p>{s.agent.join.runAs}</p>
      <CommandLine text={enrollment.command} />
      {expired ? (
        <Banner tone="warn">{s.agent.join.expired}</Banner>
      ) : (
        <p className="meta" title={formatFull(enrollment.enrollment.expiresAt)}>
          {s.agent.join.expires(formatAbsolute(enrollment.enrollment.expiresAt), Math.ceil(left / 60_000))}
        </p>
      )}
    </div>
  );
}

/** A new join command for a machine that is not connected: asks whether to install the security component, then shows the command. */
function EnrollDialog({ machine, security, onClose }: { machine: string; security: boolean; onClose: () => void }) {
  const [withSecurity, setWithSecurity] = useState(security);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => enrollMachine(machine, withSecurity),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.resourceAgent(machine) }),
  });
  const issued = mutation.data;
  return (
    <ConfirmDialog
      title={s.agent.enroll.title(machine)}
      tier="preview"
      confirmLabel={s.agent.enroll.create}
      busy={mutation.isPending}
      error={mutation.error}
      onClose={() => !mutation.isPending && onClose()}
      onConfirm={() => mutation.mutate()}
      body={
        <div className="stack">
          <p>{s.agent.enroll.about}</p>
          <label className="check">
            <input type="checkbox" checked={withSecurity} onChange={(e) => setWithSecurity(e.target.checked)} />
            {s.agent.enroll.security}
          </label>
        </div>
      }
      progress={
        issued
          ? { status: <StatusBadge pill outcome="succeeded" />, steps: [{ label: s.rd.agent.issued, state: "done" }], output: <JoinCommand enrollment={issued} />, finished: true }
          : undefined
      }
    />
  );
}

/** Revoking needs a reason; the machine's credential and any open join code stop working at once. */
function RevokeDialog({ machine, onClose }: { machine: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: (reason: string) => unwrap(client.POST("/resources/{resource}/agent/revoke", { params: { path: { resource: machine } }, body: { reason: reason.trim() } })),
    onSuccess: () => {
      toast.success(s.agent.revoke.done);
      void qc.invalidateQueries({ queryKey: qk.resourceAll(machine) });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={s.agent.revoke.title(machine)}
      tier="reason"
      confirmLabel={s.agent.revoke.action}
      danger
      busy={mutation.isPending}
      error={mutation.error}
      reasonPlaceholder={s.agent.revoke.reasonHint}
      onClose={() => !mutation.isPending && onClose()}
      onConfirm={({ reason }) => mutation.mutate(reason)}
      body={<p>{s.agent.revoke.about}</p>}
    />
  );
}

/**
 * The agent of a remote machine on its config tab: whether it reports, which
 * build it runs, what the machine granted, and the two things an operator does
 * with it: a new join command and revoking its credential.
 */
export function AgentCard({ detail, selector }: { detail: ResourceDetail; selector: string }) {
  const q = useQuery(agentQuery(selector));
  const now = useTick(5000);
  const [dialog, setDialog] = useState<"enroll" | "revoke" | null>(null);
  if (detail.phase !== "managed") return null;
  const agent = q.data;
  const view = agent && agentView(agent, agent.credential?.lastSeenAt ? machineFresh(detail, now) : undefined);
  const mismatch = agent?.versionMatches === false;
  const info = agent?.credential?.agent;
  const last = agent?.credential?.lastSeenAt;
  const grants = info?.grants.map(itemName).join(s.punct.list);
  const connected = agent?.state === "active" && !!last;
  return (
    <Card title={s.agent.title} right={view ? <StatusBadge tone={view.tone === "idle" ? "off" : view.tone} label={view.label} /> : undefined} flush>
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {agent && view && (
        <>
          {(view.help || agent.state === "revoked") && (
            <div className="rd-li muted small">{agent.state === "revoked" ? s.agent.revokedAt(formatAbsolute(agent.credential?.revokedAt), agent.credential?.revokeReason ?? "") : view.help}</div>
          )}
          {mismatch && (
            <div className="rd-li">
              <div className="rd-notice warn">{s.agent.mismatch(info?.version ?? "", agent.server.version)}</div>
            </div>
          )}
          {last && info && (
            <>
              <SettingRow label={s.agent.lastReport} value={<><Time at={last} />{" "}<span className="muted small">{s.rd.agent.staleNote}</span></>} />
              <SettingRow label={s.agent.version} value={`${info.version || s.machine.unknown}${s.punct.list}${info.platform || s.machine.unknown}`} />
              {grants && <SettingRow label={s.agent.grants} value={grants} />}
              <SettingRow label={s.agent.dropped} value={<span title={s.agent.droppedHint}>{info.dropped}</span>} />
            </>
          )}
          <SettingRow
              label={s.agent.enroll.label}
              value={agent.state === "pending" && agent.enrollment ? s.agent.enroll.open(formatAbsolute(agent.enrollment.expiresAt)) : connected ? <span className="muted">{s.rd.agent.joinBlocked}</span> : s.agent.enroll.help}
              action={
                <button type="button" className="btn small" disabled={connected} title={connected ? s.rd.agent.joinBlocked : undefined} onClick={() => setDialog("enroll")}>
                  {s.rd.agent.enrollAsk}
                </button>
              }
            />
          {(agent.state === "active" || agent.state === "pending") && (
            <SettingRow
              label={s.agent.revoke.label}
              value={agent.credential?.createdAt ? s.rd.agent.issuedAt(formatAbsolute(agent.credential.createdAt)) : s.agent.revoke.valid}
              action={
                <button type="button" className="btn small danger" onClick={() => setDialog("revoke")}>
                  {s.rd.agent.revokeAsk}
                </button>
              }
            />
          )}
        </>
      )}
      {dialog === "enroll" && <EnrollDialog machine={detail.name} security={info?.grants.includes("security") ?? false} onClose={() => setDialog(null)} />}
      {dialog === "revoke" && <RevokeDialog machine={detail.name} onClose={() => setDialog(null)} />}
    </Card>
  );
}
