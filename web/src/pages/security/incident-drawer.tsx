import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { qk } from "../../api/queries";
import { incidentQuery, saveHandling, securitySettingsQuery, sk } from "../../api/security";
import type { HandlingHistoryEntry, HandlingInput, Incident } from "../../api/security";
import { Banner } from "../../components/banner";
import { Drawer } from "../../components/drawer";
import { Fold } from "../../components/fold";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { ErrorBox, Spinner } from "../../components/ui";
import { formatAbsolute } from "../../lib/time";
import { translate } from "../../lib/messages";
import { sec, secLabels } from "../../strings";
import { DEFAULT_GRACE_SECONDS, IncidentBadge, incidentStatus, tierText } from "./incident-status";
import { MutationError, useMachines } from "./shared";

const HANDLING_ACTIONS = ["acknowledge", "note", "silence", "unsilence"] as const satisfies readonly HandlingInput["action"][];
type HandlingAction = HandlingInput["action"];
const DEFAULT_SILENCE_MINUTES = 60;
const REASON_MAX = 500;
/** Delivery states worth showing; sent, disabled and filtered ones are the normal case. */
const DELIVERY_PROBLEMS: ReadonlySet<Incident["delivery"]> = new Set(["failed", "overflow", "expired", "pending"]);

/** The kind of an incident as the key of its explanation. */
export function incidentKind(incident: Pick<Incident, "source" | "fingerprint" | "title">): string {
  const fingerprint = incident.fingerprint;
  const head = fingerprint.split(":")[0] ?? "";
  switch (incident.source) {
    case "auditd":
      return fingerprint.endsWith(":lcm") ? "auditLcm" : fingerprint.endsWith(":recorded") ? "auditRecorded" : "auditChange";
    case "aide":
      return ({ "security.aideError": "aideError", "security.aideBaselineMissing": "aideBaselineMissing", "security.aideClean": "aideClean", "security.aideAccepted": "aideAccepted", "security.aideExplained": "aideExplained" } as Record<string, string>)[incident.title.code] ?? "aideChanged";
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
/**
 * What accounts for a change auditd or AIDE reported, as a key of
 * sec.drawer.explainedBy; null for incidents that are not about a change.
 * It mirrors ExplainedBy of the server's notification text.
 */
export function incidentExplainedBy(incident: Pick<Incident, "source" | "fingerprint" | "title" | "summary">): string | null {
  if (incident.source === "auditd") {
    if (!incident.fingerprint.startsWith("change:") || incident.fingerprint.startsWith("change:probe")) return null;
    if (incident.fingerprint.endsWith(":lcm")) return "helper";
    if (incident.fingerprint.endsWith(":recorded")) return "records";
    return incident.summary.includes("origin=package,") ? "package" : "nothing";
  }
  if (incident.source === "aide") {
    const code = incident.title.code;
    if (code === "security.aideAccepted" || code === "security.aideExplained") return "recordsAndPackages";
    if (code === "security.aideChanged") return "nothing";
  }
  return null;
}

export const incidentMeaning = (incident: Pick<Incident, "source" | "fingerprint" | "title">): string => sec.drawer.kinds[incidentKind(incident)] ?? sec.drawer.kinds.other ?? "";

/** The operation log filtered to this incident: every handling action of it is recorded there under its ID. */
export function auditLink(incident: Pick<Incident, "id" | "openedAt">): string {
  const params = new URLSearchParams({ target: incident.id, range: "custom", from: incident.openedAt });
  return `/history/audit?${params.toString()}`;
}

/** The actions that change something for this incident: acknowledging once, resuming only a pause that is still running. */
export function availableActions(handling: Incident["handling"], now: number): HandlingAction[] {
  const silenced = handling.silenceUntil !== null && handling.silenceUntil !== undefined && Date.parse(handling.silenceUntil) > now;
  return HANDLING_ACTIONS.filter((a) => (a === "acknowledge" ? !handling.acknowledged : a === "unsilence" ? silenced : true));
}

/** The handling history's action name, translated when it is one the console knows. */
function historyLabel(action: string): string {
  const known = HANDLING_ACTIONS.find((a) => a === action);
  return known ? sec.drawer.historyActions[known] : action;
}

const HANDLING_FORM = "incident-handling-form";

/**
 * One incident in the right-side drawer: what happened in plain words, what to
 * do about it, who did what before. Everything needed to decide is open; only
 * the raw ids and the collector's English summary are folded.
 */
export function IncidentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery(incidentQuery(id));
  const settings = useQuery(securitySettingsQuery());
  // A pause that ends while the drawer is open still reads as running until it is reopened.
  const [openedAt] = useState(() => Date.now());
  if (q.isPending) {
    return (
      <Drawer title={sec.drawer.title} onClose={onClose}>
        <Spinner />
      </Drawer>
    );
  }
  if (q.isError) {
    return (
      <Drawer title={sec.drawer.title} onClose={onClose}>
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      </Drawer>
    );
  }
  return <LoadedDrawer incident={q.data.incident} history={q.data.history} grace={settings.data?.graceSeconds ?? DEFAULT_GRACE_SECONDS} openedAt={openedAt} onClose={onClose} />;
}

function LoadedDrawer({ incident, history, grace, openedAt, onClose }: { incident: Incident; history: HandlingHistoryEntry[] | undefined; grace: number; openedAt: number; onClose: () => void }) {
  const machines = useMachines();
  const form = useHandling(incident, openedAt);
  const status = incidentStatus(incident, grace, openedAt);
  const machine = machines.name(incident.machineId) ?? incident.machineId;
  const detail = incident.detail.code || incident.detail.message ? translate(incident.detail) : "";
  const explainedBy = incidentExplainedBy(incident);
  return (
    <Drawer
      title={translate(incident.title)}
      status={<IncidentBadge status={status} pill />}
      subtitle={
        <>
          {machine}
          {sec.area.sep}
          <Time at={incident.openedAt} />
          {sec.area.sep}
          {tierText(incident, grace)}
        </>
      }
      onClose={onClose}
      footer={
        <>
          <Link className="btn ghost" to={auditLink(incident)}>
            {sec.drawer.auditLink}
          </Link>
          <button type="submit" form={HANDLING_FORM} className="btn primary" disabled={form.actions.length === 0 || !form.valid || form.mutation.isPending}>
            {form.mutation.isPending ? sec.drawer.saving : sec.drawer.save}
          </button>
        </>
      }
    >
      <div className="sec-drawer">
        <section>
          <h3>{sec.drawer.what}</h3>
          <p>{incidentMeaning(incident)}</p>
          {detail && <p className="muted">{detail}</p>}
          {incident.lastError && <Banner tone="bad">{incident.lastError}</Banner>}
          <dl className="sec-facts">
            <dt>{sec.drawer.facts.machine}</dt>
            <dd>{machine}</dd>
            {incident.service && (
              <>
                <dt>{sec.drawer.facts.service}</dt>
                <dd>{incident.service}</dd>
              </>
            )}
            <dt>{sec.drawer.facts.count}</dt>
            <dd>{sec.drawer.countValue(incident.occurrences)}</dd>
            <dt>{sec.drawer.facts.source}</dt>
            <dd>{secLabels.source[incident.source]}</dd>
            {explainedBy && (
              <>
                <dt>{sec.drawer.facts.explainedBy}</dt>
                <dd>{sec.drawer.explainedBy[explainedBy]}</dd>
              </>
            )}
            <dt>{sec.drawer.facts.first}</dt>
            <dd>{formatAbsolute(incident.openedAt)}</dd>
            <dt>{sec.drawer.facts.last}</dt>
            <dd>{formatAbsolute(incident.observedAt)}</dd>
            {incident.endedAt && (
              <>
                <dt>{sec.drawer.facts.ended}</dt>
                <dd>{formatAbsolute(incident.endedAt)}</dd>
              </>
            )}
            {DELIVERY_PROBLEMS.has(incident.delivery) && (
              <>
                <dt>{sec.drawer.facts.delivery}</dt>
                <dd>{secLabels.delivery[incident.delivery]}</dd>
              </>
            )}
          </dl>
        </section>
        <HandlingForm incident={incident} form={form} />
        <section>
          <h3>{sec.drawer.history}</h3>
          {history && history.length > 0 ? (
            <ol className="sec-history">
              {history.map((item) => (
                <li key={item.id}>
                  <div>
                    <b>{historyLabel(item.action)}</b>
                    <span className="muted">
                      {sec.area.sep}
                      {item.actor}
                      {sec.area.sep}
                      <Time at={item.at} />
                    </span>
                  </div>
                  {item.reason && <p>{item.reason}</p>}
                  {item.silenceUntil && <p className="muted small">{sec.drawer.silenceUntil(formatAbsolute(item.silenceUntil))}</p>}
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted small">{sec.drawer.historyNone}</p>
          )}
        </section>
        <Fold summary={sec.drawer.raw}>
          <dl className="sec-facts">
            <dt>{sec.drawer.summaryEnglish}</dt>
            <dd>{incident.summary}</dd>
            <dt>{sec.drawer.incidentId}</dt>
            <dd>
              <code>{incident.id}</code>
            </dd>
            <dt>{sec.drawer.machineId}</dt>
            <dd>
              <code>{incident.machineId}</code>
            </dd>
            <dt>{sec.drawer.fingerprint}</dt>
            <dd>
              <code>{incident.fingerprint}</code>
            </dd>
            <dt>{sec.drawer.updated}</dt>
            <dd>{formatAbsolute(incident.updatedAt)}</dd>
          </dl>
        </Fold>
      </div>
    </Drawer>
  );
}

/** What a successful save reports until the form is edited again. */
type Saved = { action: HandlingAction; at: string; silenceUntil?: string };

/** The form state is kept per incident in the drawer; the footer button submits it through the form attribute. */
function useHandling(incident: Incident, openedAt: number) {
  const [reason, setReason] = useState("");
  const [version, setVersion] = useState(incident.handling.version);
  const actions = availableActions(incident.handling, openedAt);
  const [chosen, setChosen] = useState<HandlingAction>(actions[0] ?? "note");
  const action = actions.includes(chosen) ? chosen : (actions[0] ?? "note");
  const [minutes, setMinutes] = useState(DEFAULT_SILENCE_MINUTES);
  const [saved, setSaved] = useState<Saved | null>(null);
  const settings = useQuery(securitySettingsQuery());
  const maxMinutes = Math.floor((settings.data?.maxSilenceSeconds ?? 86_400) / 60);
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
  const minutesValid = Number.isInteger(minutes) && minutes >= 1 && minutes <= maxMinutes;
  const reasonValid = reason.trim() !== "" && reason.trim().length <= REASON_MAX;
  const valid = reasonValid && (action !== "silence" || minutesValid) && !outdated;
  return { reason, setReason, version, setVersion, actions, action, setChosen, minutes, setMinutes, maxMinutes, minutesValid, saved, setSaved, mutation, outdated, valid };
}

type Handling = ReturnType<typeof useHandling>;

/** The handling options, the reason and the confirmation of a save; the save button is the drawer's footer button. */
function HandlingForm({ incident, form }: { incident: Incident; form: Handling }) {
  const radioName = useId();
  function edited() {
    form.setSaved(null);
    form.mutation.reset();
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form.valid) return;
    form.setSaved(null);
    form.mutation.mutate({
      action: form.action,
      reason: form.reason.trim(),
      ...(form.action === "silence" ? { silenceUntil: new Date(Date.now() + form.minutes * 60_000).toISOString() } : {}),
    });
  }
  const o = sec.drawer.options;
  const done = form.saved && (form.saved.action === "silence" ? sec.drawer.saved.silence(formatAbsolute(form.saved.silenceUntil ?? "")) : sec.drawer.saved[form.saved.action]);
  return (
    <form id={HANDLING_FORM} onSubmit={submit}>
      <section>
        <h3>{sec.drawer.handle}</h3>
        {form.outdated && (
          <Banner
            tone="warn"
            actions={
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  form.setVersion(incident.handling.version);
                  edited();
                }}
              >
                {sec.refresh}
              </button>
            }
          >
            {sec.conflict}
          </Banner>
        )}
        <div className="sec-options" role="radiogroup" aria-label={sec.drawer.handlingLabel}>
          {form.actions.map((value) => (
            <label key={value} className={`sec-opt${form.action === value ? " on" : ""}`}>
              <input
                type="radio"
                name={radioName}
                checked={form.action === value}
                onChange={() => {
                  form.setChosen(value);
                  edited();
                }}
              />
              <span>
                <b>{o[value].title}</b>
                <span className="sub">{o[value].help}</span>
              </span>
            </label>
          ))}
        </div>
        {form.action === "silence" && (
          <div className="field">
            <label htmlFor="handling-minutes">{sec.drawer.silenceMinutes}</label>
            <input
              id="handling-minutes"
              className="sec-num"
              type="number"
              step={1}
              min={1}
              max={form.maxMinutes}
              value={Number.isNaN(form.minutes) ? "" : form.minutes}
              onChange={(e) => form.setMinutes(e.target.valueAsNumber)}
            />
          </div>
        )}
        <div className="field">
          <label htmlFor="handling-reason">{sec.drawer.reason}</label>
          <textarea
            id="handling-reason"
            rows={3}
            maxLength={REASON_MAX}
            required
            placeholder={sec.drawer.reasonPlaceholder}
            value={form.reason}
            onChange={(e) => {
              form.setReason(e.target.value);
              if (form.saved) edited();
            }}
          />
          <span className="hint">{sec.drawer.reasonHint}</span>
        </div>
        <MutationError error={form.mutation.error} />
        {form.saved && done && (
          <p className="sec-saved" role="status">
            <StatusBadge outcome="succeeded" label={done} /> <span className="muted small">{sec.drawer.savedAt(formatAbsolute(form.saved.at))}</span>
          </p>
        )}
      </section>
    </form>
  );
}
