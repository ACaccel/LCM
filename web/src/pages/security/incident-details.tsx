import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { qk } from "../../api/queries";
import { incidentQuery, saveHandling, securitySettingsQuery, sk } from "../../api/security";
import type { HandlingInput, Incident, Tier } from "../../api/security";
import { Dialog } from "../../components/dialog";
import { Disclosure } from "../../components/disclosure";
import { Card, Facts, StateLine } from "../../components/layout-blocks";
import { Async, ErrorBox, Field } from "../../components/ui";
import { translate } from "../../lib/messages";
import { s, sec, secLabels } from "../../strings";
import { DEFAULT_GRACE_SECONDS, incidentStatus } from "./incident-status";
import type { IncidentStatus } from "./incident-status";
import { MutationError, showTime, useMachineName } from "./shared";

const HANDLING_ACTIONS = ["acknowledge", "note", "silence", "unsilence"] as const satisfies readonly HandlingInput["action"][];
type HandlingAction = HandlingInput["action"];
const DEFAULT_SILENCE_MINUTES = 60;
/** Delivery states worth showing; sent, disabled and filtered ones are the normal case. */
const DELIVERY_PROBLEMS: ReadonlySet<Incident["delivery"]> = new Set(["failed", "overflow", "expired", "pending"]);

/** What the incident's tier means for notifications, under the default preset. */
export function tierExplanation(tier: Tier, graceSeconds: number): string {
  if (tier === "immediate") return sec.ui.tier.immediate;
  if (tier === "sustained") return sec.ui.tier.sustained(sec.ui.duration(graceSeconds));
  return sec.ui.tier.record;
}

/** The mark of an incident: a coloured dot while something is left to do, a check mark once nothing is. */
export function StateMark({ status }: { status: IncidentStatus }) {
  if (status.done)
    return (
      <span className="ck" aria-hidden="true">
        ✓
      </span>
    );
  return <span className={`dot d-${status.tone}`} aria-hidden="true" />;
}

/** The mark with its word and, after a dot, what the word leaves out. */
export function StateWord({ status }: { status: IncidentStatus }) {
  return (
    <span className="state-word">
      <StateMark status={status} />
      <b>{status.word}</b>
      {status.note && <span className="meta">· {status.note}</span>}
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

/** The kind of an incident as the key of its explanation. */
export function incidentKind(incident: Pick<Incident, "source" | "fingerprint" | "title">): string {
  const fingerprint = incident.fingerprint;
  const head = fingerprint.split(":")[0] ?? "";
  switch (incident.source) {
    case "auditd":
      return fingerprint.endsWith(":lcm") ? "auditLcm" : "auditChange";
    case "aide":
      return ({ "security.aideError": "aideError", "security.aideBaselineMissing": "aideBaselineMissing", "security.aideClean": "aideClean" } as Record<string, string>)[incident.title.code] ?? "aideChanged";
    case "collector":
      if (head === "notification-test") return "test";
      if (fingerprint === "audit:loss") return "auditLoss";
      if (fingerprint === "audit:disabled") return "auditDisabled";
      if (fingerprint === "audit:backlog") return "auditBacklog";
      if (fingerprint === "queue:loss") return "queueLoss";
      if (["backlog", "stale", "missing", "input", "read"].includes(head)) return "collectorService";
      if (["truncate", "rotation", "capacity", "parse", "oversize", "partial", "traffic"].includes(head)) return "collectorGap";
      return "other";
    case "nginx":
      return head === "limit-observation" ? "nginxLimit" : head === "server-error" ? "nginxErrors" : "other";
    case "machine":
      return fingerprint === "resource-pressure" ? "resourcePressure" : fingerprint === "observation-gap" ? "machineGap" : "other";
    case "service":
      return fingerprint === "observation-gap" ? "serviceGap" : fingerprint === "health" ? "serviceHealth" : "other";
    default:
      return "other";
  }
}

/** One sentence on what this kind of incident means and how to handle it. */
export const incidentMeaning = (incident: Pick<Incident, "source" | "fingerprint" | "title">): string =>
  sec.ui.incident.kinds[incidentKind(incident)] ?? sec.ui.incident.kinds.other ?? "";

/**
 * Two columns: what happened, with what it means, on the left; the handling
 * on the right. Everything needed to decide is open; only the raw ids and the
 * collector's English summary are folded.
 */
export function IncidentDetails({ id }: { id: string }) {
  const q = useQuery(incidentQuery(id));
  const settings = useQuery(securitySettingsQuery());
  const machineName = useMachineName();
  // A pause that ends while the dialog is open still reads as running until it is reopened.
  const [openedAt] = useState(() => Date.now());
  const t = sec.ui.incident;
  return (
    <Async q={q}>
      {({ incident, history }) => {
        const detail = incident.detail.code || incident.detail.message ? translate(incident.detail) : "";
        const handling = incident.handling;
        const grace = settings.data?.graceSeconds ?? DEFAULT_GRACE_SECONDS;
        const status = incidentStatus(incident, grace, openedAt);
        const stateHelp = [
          status.open ? "" : secLabels.severity[incident.severity],
          incident.endedAt ? showTime(incident.endedAt) : "",
          tierExplanation(incident.tier, grace),
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <div className="incident-view">
            <section className="incident-what stack" aria-label={t.what}>
              <h3>{translate(incident.title)}</h3>
              <StateLine tone={status.tone} value={status.text} help={stateHelp} />
              <p className="incident-meaning">
                <b>{t.meaning}</b>
                <span>{incidentMeaning(incident)}</span>
              </p>
              {detail && (
                <p>
                  <span className="meta block">{t.content}</span>
                  {detail}
                </p>
              )}
              {incident.lastError && <p className="banner error">{incident.lastError}</p>}
              <Facts
                items={[
                  { label: sec.opened, value: showTime(incident.openedAt) },
                  { label: t.lastSeen, value: showTime(incident.observedAt) },
                  { label: sec.occurrences, value: incident.occurrences },
                  { label: sec.machine, value: machineName(incident.machineId) ?? <code>{incident.machineId}</code> },
                  ...(incident.service ? [{ label: sec.service, value: incident.service }] : []),
                  { label: sec.source, value: secLabels.source[incident.source] },
                  ...(DELIVERY_PROBLEMS.has(incident.delivery) ? [{ label: sec.delivery, value: secLabels.delivery[incident.delivery] }] : []),
                ]}
              />
              <Disclosure>
                <Facts
                  items={[
                    { label: sec.ui.summaryEnglish, value: incident.summary },
                    { label: sec.ui.incidentId, value: <code>{incident.id}</code> },
                    { label: sec.ui.machineId, value: <code>{incident.machineId}</code> },
                    { label: sec.ui.fingerprint, value: <code>{incident.fingerprint}</code> },
                    { label: sec.updated, value: showTime(incident.updatedAt) },
                  ]}
                />
              </Disclosure>
            </section>
            <Card
              title={t.handle}
              state={
                <StateLine
                  tone={handling.acknowledged ? "ok" : "idle"}
                  value={handling.acknowledged ? sec.acknowledged : sec.notAcknowledged}
                  help={
                    handling.silenceUntil && Date.parse(handling.silenceUntil) > openedAt
                      ? `${sec.silenceUntil} ${showTime(handling.silenceUntil)}`
                      : handling.acknowledged
                        ? [handling.updatedBy, handling.updatedAt ? showTime(handling.updatedAt) : ""].filter(Boolean).join(" · ")
                        : undefined
                  }
                />
              }
            >
              <HandlingForm incident={incident} />
              {history?.length ? (
                <section className="stack tight" aria-label={sec.history}>
                  <h4>{sec.history}</h4>
                  <ol className="security-history">
                    {history.map((item) => (
                      <li key={item.id}>
                        <strong>{historyLabel(item.action)}</strong> · {item.actor} · {showTime(item.at)}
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
                  <Link className="meta" to={auditLink(incident)}>
                    {t.auditLink}
                  </Link>
                </section>
              ) : null}
            </Card>
          </div>
        );
      }}
    </Async>
  );
}

/** The operation log filtered to this incident: every handling action of it is recorded there under its ID. */
export function auditLink(incident: Pick<Incident, "id" | "openedAt">): string {
  const params = new URLSearchParams({ target: incident.id, range: "custom", from: incident.openedAt });
  return `/history/audit?${params.toString()}`;
}

/** The handling history's action name, translated when it is one the console knows. */
function historyLabel(action: string): string {
  const known = HANDLING_ACTIONS.find((a) => a === action);
  return known ? sec.ui.handling.history[known] : action;
}

/** The actions that change something for this incident: acknowledging once, resuming only a pause that is still running. */
export function availableActions(handling: Incident["handling"], now: number): HandlingAction[] {
  const silenced = handling.silenceUntil !== null && handling.silenceUntil !== undefined && Date.parse(handling.silenceUntil) > now;
  return HANDLING_ACTIONS.filter((a) => (a === "acknowledge" ? !handling.acknowledged : a === "unsilence" ? silenced : true));
}

/** What a successful save reports until the form is edited again. */
type Saved = { action: HandlingAction; at: string; silenceUntil?: string };

export function HandlingForm({ incident }: { incident: Incident }) {
  const [reason, setReason] = useState("");
  const [version, setVersion] = useState(incident.handling.version);
  // A pause that ends while the form is open still offers resuming; saving it then changes nothing harmful.
  const [openedAt] = useState(() => Date.now());
  const actions = availableActions(incident.handling, openedAt);
  const [chosen, setChosen] = useState<HandlingAction>(actions[0] ?? "note");
  const action = actions.includes(chosen) ? chosen : (actions[0] ?? "note");
  const [minutes, setMinutes] = useState(DEFAULT_SILENCE_MINUTES);
  const [saved, setSaved] = useState<Saved | null>(null);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (input: HandlingInput) => saveHandling(incident.id, version, input),
    onSuccess: (handling, input) => {
      setVersion(handling.version);
      setReason("");
      setSaved({ action: input.action, at: new Date().toISOString(), silenceUntil: input.silenceUntil });
      void qc.invalidateQueries({ queryKey: sk.all });
      void qc.invalidateQueries({ queryKey: qk.attention() });
    },
  });
  const outdated = incident.handling.version !== version;
  const valid = reason.trim() !== "" && (action !== "silence" || Number.isFinite(minutes));
  function edited() {
    setSaved(null);
    mutation.reset();
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setSaved(null);
    mutation.mutate({
      action,
      reason: reason.trim(),
      ...(action === "silence" ? { silenceUntil: new Date(Date.now() + minutes * 60_000).toISOString() } : {}),
    });
  }
  const done = saved && (saved.action === "silence" ? sec.ui.handling.done.silence(showTime(saved.silenceUntil ?? "")) : sec.ui.handling.done[saved.action]);
  return (
    <form className="stack tight" onSubmit={submit}>
      {outdated && (
        <p className="banner warn">
          {sec.conflict}
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setVersion(incident.handling.version);
              edited();
            }}
          >
            {sec.refresh}
          </button>
        </p>
      )}
      <fieldset className="handling-choice">
        <legend>{sec.ui.handling.label}</legend>
        {actions.map((value) => (
          <label className="check" key={value}>
            <input
              type="radio"
              name="handling-action"
              checked={action === value}
              onChange={() => {
                setChosen(value);
                edited();
              }}
            />
            {sec.ui.handling.actions[value]}
          </label>
        ))}
      </fieldset>
      <p className="meta">{sec.ui.handling.help[action]}</p>
      {action === "silence" && (
        <Field label={sec.silenceMinutes} htmlFor="handling-minutes">
          <input id="handling-minutes" className="num-input" type="number" step={1} value={minutes} onChange={(e) => setMinutes(e.target.valueAsNumber)} />
        </Field>
      )}
      <Field label={sec.reason} htmlFor="handling-reason">
        <input
          id="handling-reason"
          value={reason}
          required
          maxLength={500}
          onChange={(e) => {
            setReason(e.target.value);
            if (saved) edited();
          }}
        />
      </Field>
      <MutationError error={mutation.error} />
      <button className="btn primary" type="submit" disabled={!valid || mutation.isPending || outdated}>
        {mutation.isPending ? "…" : sec.saveHandling}
      </button>
      {saved && done && (
        <div className="banner ok" role="status">
          <strong>✓ {done}</strong> <span className="meta">{sec.ui.handling.savedAt(showTime(saved.at))}</span>
        </div>
      )}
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
