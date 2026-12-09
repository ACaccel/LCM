import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { qk } from "../../api/queries";
import { incidentQuery, saveHandling, securitySettingsQuery, sk } from "../../api/security";
import type { HandlingInput, Incident, Tier } from "../../api/security";
import { Dialog } from "../../components/dialog";
import { Disclosure } from "../../components/disclosure";
import { Async, ErrorBox, Field } from "../../components/ui";
import { translate } from "../../lib/messages";
import { s, sec, secLabels } from "../../strings";
import { MutationError, showTime, useMachineName } from "./shared";

const HANDLING_ACTIONS = ["acknowledge", "note", "silence", "unsilence"] as const satisfies readonly HandlingInput["action"][];
const HANDLING_LABELS: Record<HandlingInput["action"], string> = {
  acknowledge: sec.acknowledge,
  note: sec.note,
  silence: sec.silence,
  unsilence: sec.unsilence,
};
const DEFAULT_SILENCE_MINUTES = 60;
/** Shown until the settings load; the server's default grace period. */
const DEFAULT_GRACE_SECONDS = 900;
/** Delivery states worth showing; sent, disabled and filtered ones are the normal case. */
const DELIVERY_PROBLEMS: ReadonlySet<Incident["delivery"]> = new Set(["failed", "overflow", "expired", "pending"]);

/** What the incident's tier means for notifications, under the default preset. */
export function tierExplanation(tier: Tier, graceSeconds: number): string {
  if (tier === "immediate") return sec.ui.tier.immediate;
  if (tier === "sustained") return sec.ui.tier.sustained(sec.ui.duration(graceSeconds));
  return sec.ui.tier.record;
}

/** The state of an incident in words: recovered and ended ones are not alarms. */
export function StateMark({ incident }: { incident: Pick<Incident, "state" | "severity"> }) {
  if (incident.state === "firing") return <span className={`dot ${incident.severity === "critical" ? "d-bad" : "d-warn"}`} aria-hidden="true" />;
  return (
    <span className="ck" aria-hidden="true">
      ✓
    </span>
  );
}

export function IncidentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  return (
    <Dialog
      title={sec.incidents}
      wide
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          {sec.close}
        </button>
      }
    >
      <IncidentDetails key={id} id={id} />
    </Dialog>
  );
}

export function IncidentDetails({ id }: { id: string }) {
  const q = useQuery(incidentQuery(id));
  const settings = useQuery(securitySettingsQuery());
  const machineName = useMachineName();
  return (
    <Async q={q}>
      {({ incident, history }) => {
        const detail = incident.detail.code || incident.detail.message ? translate(incident.detail) : "";
        const handling = incident.handling;
        return (
          <div className="stack">
            <h3>{translate(incident.title)}</h3>
            <p className="state-line">
              <StateMark incident={incident} /> {secLabels.state[incident.state]}
              {incident.endedAt && (
                <span className="meta">
                  {" "}
                  · {showTime(incident.endedAt)}
                </span>
              )}
            </p>
            <p className="meta">{tierExplanation(incident.tier, settings.data?.graceSeconds ?? DEFAULT_GRACE_SECONDS)}</p>
            {detail && <p>{detail}</p>}
            <dl className="kv">
              <dt>{sec.opened}</dt>
              <dd>{showTime(incident.openedAt)}</dd>
              <dt>{sec.occurrences}</dt>
              <dd>{incident.occurrences}</dd>
              {incident.service && (
                <>
                  <dt>{sec.service}</dt>
                  <dd>{incident.service}</dd>
                </>
              )}
              <dt>{sec.machine}</dt>
              <dd>{machineName(incident.machineId) ?? <code>{incident.machineId}</code>}</dd>
              {DELIVERY_PROBLEMS.has(incident.delivery) && (
                <>
                  <dt>{sec.delivery}</dt>
                  <dd>{secLabels.delivery[incident.delivery]}</dd>
                </>
              )}
              <dt>{sec.handling}</dt>
              <dd>
                {handling.acknowledged ? sec.acknowledged : sec.notAcknowledged}
                {handling.silenceUntil && (
                  <>
                    {s.punct.comma}
                    {sec.silenceUntil} {showTime(handling.silenceUntil)}
                  </>
                )}
                {handling.note && <span className="meta block">{handling.note}</span>}
              </dd>
            </dl>
            {incident.lastError && <p className="banner error">{incident.lastError}</p>}
            <HandlingForm incident={incident} />
            <Disclosure>
              <dl className="kv">
                <dt>{sec.ui.summaryEnglish}</dt>
                <dd>{incident.summary}</dd>
                <dt>{sec.ui.incidentId}</dt>
                <dd>
                  <code>{incident.id}</code>
                </dd>
                <dt>{sec.ui.machineId}</dt>
                <dd>
                  <code>{incident.machineId}</code>
                </dd>
                <dt>{sec.ui.fingerprint}</dt>
                <dd>
                  <code>{incident.fingerprint}</code>
                </dd>
                <dt>{sec.severity}</dt>
                <dd>{secLabels.severity[incident.severity]}</dd>
                <dt>{sec.source}</dt>
                <dd>{secLabels.source[incident.source]}</dd>
                <dt>{sec.observed}</dt>
                <dd>{showTime(incident.observedAt)}</dd>
                <dt>{sec.updated}</dt>
                <dd>{showTime(incident.updatedAt)}</dd>
              </dl>
              <h4>{sec.history}</h4>
              {history?.length ? (
                <ol className="security-history">
                  {history.map((item) => (
                    <li key={item.id}>
                      <strong>{item.action}</strong> · {item.actor} · {showTime(item.at)}
                      <p>{item.reason}</p>
                      {item.silenceUntil && (
                        <p>
                          {sec.silenceUntil}
                          {s.punct.colon}
                          {showTime(item.silenceUntil)}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="meta">{sec.noHistory}</p>
              )}
            </Disclosure>
          </div>
        );
      }}
    </Async>
  );
}

export function HandlingForm({ incident }: { incident: Incident }) {
  const [reason, setReason] = useState("");
  const [version, setVersion] = useState(incident.handling.version);
  const [action, setAction] = useState<HandlingInput["action"]>("acknowledge");
  const [minutes, setMinutes] = useState(DEFAULT_SILENCE_MINUTES);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (input: HandlingInput) => saveHandling(incident.id, version, input),
    onSuccess: (handling) => {
      setVersion(handling.version);
      setReason("");
      void qc.invalidateQueries({ queryKey: sk.all });
      void qc.invalidateQueries({ queryKey: qk.attention() });
    },
  });
  const outdated = incident.handling.version !== version;
  const valid = reason.trim() !== "" && (action !== "silence" || Number.isFinite(minutes));
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    mutation.mutate({
      action,
      reason: reason.trim(),
      ...(action === "silence" ? { silenceUntil: new Date(Date.now() + minutes * 60_000).toISOString() } : {}),
    });
  }
  return (
    <form className="stack" onSubmit={submit}>
      <p className="meta">{sec.detectionHelp}</p>
      {outdated && (
        <p className="banner warn">
          {sec.conflict}
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setVersion(incident.handling.version);
              mutation.reset();
            }}
          >
            {sec.refresh}
          </button>
        </p>
      )}
      <Field label={sec.handling} htmlFor="handling-action">
        <select
          id="handling-action"
          value={action}
          onChange={(e) => setAction(HANDLING_ACTIONS.find((a) => a === e.target.value) ?? "acknowledge")}
        >
          {HANDLING_ACTIONS.map((value) => (
            <option key={value} value={value}>
              {HANDLING_LABELS[value]}
            </option>
          ))}
        </select>
      </Field>
      <Field label={sec.reason} htmlFor="handling-reason" hint={sec.reasonHelp}>
        <input id="handling-reason" value={reason} required onChange={(e) => setReason(e.target.value)} />
      </Field>
      {action === "silence" && (
        <Field label={sec.silenceMinutes} htmlFor="handling-minutes">
          <input id="handling-minutes" type="number" step={1} value={minutes} onChange={(e) => setMinutes(e.target.valueAsNumber)} />
        </Field>
      )}
      <MutationError error={mutation.error} />
      {mutation.isSuccess && <p role="status">{sec.saved}</p>}
      <button className="btn primary" type="submit" disabled={!valid || mutation.isPending || outdated}>
        {mutation.isPending ? "…" : sec.saveHandling}
      </button>
    </form>
  );
}

/** Acknowledges an incident from the attention list: the reason is required and the stored handling version is the If-Match. */
export function AcknowledgeDialog({ id, title, detail, onClose }: { id: string; title: string; detail: string; onClose: () => void }) {
  const incident = useQuery(incidentQuery(id));
  const [reason, setReason] = useState("");
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (version: number) => saveHandling(id, version, { action: "acknowledge", reason: reason.trim() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.attention() });
      void qc.invalidateQueries({ queryKey: sk.all });
      onClose();
    },
  });
  const version = incident.data?.incident.handling.version;
  return (
    <Dialog
      title={sec.ui.ack.title}
      onClose={onClose}
      dirty={reason.trim() !== ""}
      pending={save.isPending}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {sec.cancel}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={version === undefined || reason.trim() === "" || save.isPending}
            onClick={() => version !== undefined && save.mutate(version)}
          >
            {sec.acknowledge}
          </button>
        </>
      }
    >
      <div className="stack">
        <p>
          <b>{title}</b>
          {detail && <span className="meta block">{detail}</span>}
        </p>
        <p className="meta">{sec.ui.ack.help}</p>
        <Field label={sec.ui.ack.reason} htmlFor="security-ack-reason">
          <textarea id="security-ack-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus />
        </Field>
        {incident.isError && <ErrorBox error={incident.error} onRetry={() => void incident.refetch()} />}
        <ErrorBox error={save.error} />
      </div>
    </Dialog>
  );
}
