import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { client, unwrap } from "../../../api/client";
import { agentQuery, qk } from "../../../api/queries";
import type { AgentState, EnrollmentCreated, ResourceDetail } from "../../../api/types";
import { ConfirmDialog, Dialog } from "../../../components/dialog";
import { Facts, Line, Lines, StateLine } from "../../../components/layout-blocks";
import type { Tone } from "../../../components/layout-blocks";
import { useToast } from "../../../components/toast";
import { ErrorBox } from "../../../components/ui";
import { useTick } from "../../../hooks";
import { formatDateTime, formatTime } from "../../../lib/format";
import { machineFresh } from "../../../lib/machine";
import { s } from "../../../strings";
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
        <p className="banner warn">{s.agent.join.expired}</p>
      ) : (
        <p className="meta" title={formatDateTime(enrollment.enrollment.expiresAt)}>
          {s.agent.join.expires(formatTime(enrollment.enrollment.expiresAt), Math.ceil(left / 60_000))}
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
    <Dialog
      title={s.agent.enroll.title(machine)}
      onClose={onClose}
      pending={mutation.isPending}
      footer={
        issued ? (
          <button type="button" className="btn primary" onClick={onClose}>
            {s.common.close}
          </button>
        ) : (
          <>
            <button type="button" className="btn" onClick={onClose}>
              {s.common.cancel}
            </button>
            <button type="button" className="btn primary" disabled={mutation.isPending} onClick={() => mutation.mutate()}>
              {s.agent.enroll.create}
            </button>
          </>
        )
      }
    >
      <div className="stack">
        {issued ? (
          <JoinCommand enrollment={issued} />
        ) : (
          <>
            <p>{s.agent.enroll.about}</p>
            <label className="check">
              <input type="checkbox" checked={withSecurity} onChange={(e) => setWithSecurity(e.target.checked)} />
              {s.agent.enroll.security}
            </label>
          </>
        )}
        <ErrorBox error={mutation.error} />
      </div>
    </Dialog>
  );
}

/** Revoking needs a reason; the machine's credential and any open join code stop working at once. */
function RevokeDialog({ machine, onClose }: { machine: string; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const qc = useQueryClient();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: () => unwrap(client.POST("/resources/{resource}/agent/revoke", { params: { path: { resource: machine } }, body: { reason: reason.trim() } })),
    onSuccess: () => {
      toast.success(s.agent.revoke.done);
      void qc.invalidateQueries({ queryKey: qk.resourceAll(machine) });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={s.agent.revoke.title(machine)}
      confirmLabel={s.agent.revoke.action}
      danger
      busy={mutation.isPending}
      disabled={reason.trim() === ""}
      error={mutation.error}
      onClose={() => !mutation.isPending && onClose()}
      onConfirm={() => mutation.mutate()}
      body={
        <div className="stack">
          <p>{s.agent.revoke.about}</p>
          <div className="field">
            <label htmlFor="agent-revoke-reason">{s.agent.revoke.reason}</label>
            <textarea id="agent-revoke-reason" maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus />
            <span className="hint">{s.agent.revoke.reasonHint}</span>
          </div>
        </div>
      }
    />
  );
}

function AgentFacts({ agent }: { agent: AgentState }) {
  const info = agent.credential?.agent;
  const last = agent.credential?.lastSeenAt;
  if (!info || !last) return null;
  const grants = info.grants.map(itemName).join(s.punct.list);
  return (
    <Facts
      items={[
        { key: "last", label: s.agent.lastReport, value: formatDateTime(last) },
        { key: "version", label: s.agent.version, value: <code>{info.version || s.machine.unknown}</code> },
        { key: "platform", label: s.agent.platform, value: info.platform || s.machine.unknown },
        ...(grants ? [{ key: "grants", label: s.agent.grants, value: grants }] : []),
        ...(info.dropped > 0 ? [{ key: "dropped", label: s.agent.dropped, value: <span title={s.agent.droppedHint}>{info.dropped}</span> }] : []),
      ]}
    />
  );
}

/**
 * The agent of a remote machine on its manage tab: whether it reports, which
 * build it runs, what the machine granted, and the two things an operator does
 * with it: a new join command and revoking its credential.
 */
export function AgentPanel({ detail, selector }: { detail: ResourceDetail; selector: string }) {
  const q = useQuery(agentQuery(selector));
  const now = useTick(5000);
  const [dialog, setDialog] = useState<"enroll" | "revoke" | null>(null);
  if (detail.phase !== "managed") return null;
  const agent = q.data;
  const view = agent && agentView(agent, agent.credential?.lastSeenAt ? machineFresh(detail, now) : undefined);
  const mismatch = agent?.versionMatches === false;
  return (
    <section className="panel stack">
      <h2>{s.agent.title}</h2>
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {agent && view && (
        <>
          <div className="stack">
            <StateLine tone={view.tone} value={view.label} help={agent.state === "revoked" ? s.agent.revokedAt(formatDateTime(agent.credential?.revokedAt), agent.credential?.revokeReason ?? "") : view.help} />
            {mismatch && <div className="banner warn">{s.agent.mismatch(agent.credential?.agent.version ?? "", agent.server.version)}</div>}
            <AgentFacts agent={agent} />
            {/* A narrow block keeps each button next to its label. */}
            <div className="narrow">
              <Lines>
                {agent.state !== "active" && (
                  <Line
                    label={s.agent.enroll.label}
                    value={agent.state === "pending" && agent.enrollment ? s.agent.enroll.open(formatTime(agent.enrollment.expiresAt)) : s.agent.enroll.help}
                    control={{ label: s.agent.enroll.action, onClick: () => setDialog("enroll") }}
                  />
                )}
                {(agent.state === "active" || agent.state === "pending") && (
                  <Line label={s.agent.revoke.label} value={s.agent.revoke.valid} control={{ label: s.agent.revoke.action, danger: true, onClick: () => setDialog("revoke") }} />
                )}
              </Lines>
            </div>
          </div>
        </>
      )}
      {dialog === "enroll" && <EnrollDialog machine={detail.name} security={agent?.credential?.agent.grants.includes("security") ?? false} onClose={() => setDialog(null)} />}
      {dialog === "revoke" && <RevokeDialog machine={detail.name} onClose={() => setDialog(null)} />}
    </section>
  );
}
