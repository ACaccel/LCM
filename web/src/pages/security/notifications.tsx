import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { FormEvent } from "react";
import { isApiError } from "../../api/client";
import { notificationTestQuery, saveSettings, securitySettingsQuery, sendTestNotification, settingsHistoryQuery, sk } from "../../api/security";
import type { Preset, SecuritySettings, TestReceipt } from "../../api/security";
import { Dialog } from "../../components/dialog";
import { Disclosure } from "../../components/disclosure";
import { Card, CardGrid, Line, Lines } from "../../components/layout-blocks";
import type { LineControl, Tone } from "../../components/layout-blocks";
import { Async, ErrorBox, Field } from "../../components/ui";
import { docsUrl } from "../../lib/docs";
import { s, sec, secLabels } from "../../strings";
import { clearAttempt, readAttempt, saveAttempt } from "./attempts";
import type { Attempt } from "./attempts";
import { MutationError, severities, showTime } from "./shared";

/** The notification tab: what is sent where, one setting per line edited in a dialog, and the changes made to it. */
export function NotificationSettings() {
  const q = useQuery(securitySettingsQuery());
  const t = sec.ui.notify;
  return (
    <Async q={q}>
      {(value) => (
        <div className="notify-cards">
          <CardGrid min={360}>
            <Card title={t.cards.settings}>
              <SettingsLines settings={value} />
            </Card>
            <Card title={t.cards.history}>
              <SettingsHistory />
            </Card>
          </CardGrid>
        </div>
      )}
    </Async>
  );
}

const PRESETS = ["important", "all"] as const satisfies readonly Preset[];
const GRACE_MIN = 60;
const GRACE_MAX = 86_400;

// The security page owns each channel's contract, setup and removal.
const configurationGuide = docsUrl("docs/security.md#notification-channels");

/** The scope of notifications in one phrase. */
export function scopeText(settings: Pick<SecuritySettings, "preset" | "graceSeconds" | "cooldownSeconds" | "minimumSeverity">): string {
  const t = sec.ui.notify.scopeValue;
  return settings.preset === "important"
    ? t.important(sec.ui.duration(settings.graceSeconds))
    : t.all(secLabels.severity[settings.minimumSeverity], sec.ui.duration(settings.cooldownSeconds));
}

/** The setting in one phrase: off, or on with what it notifies about. */
export function settingText(settings: Pick<SecuritySettings, "notificationsEnabled" | "preset" | "graceSeconds" | "cooldownSeconds" | "minimumSeverity">): string {
  const t = sec.ui.notify;
  return settings.notificationsEnabled ? t.onWith(scopeText(settings)) : t.off;
}

/** The channels, the notification setting (on or off and its scope together) and the test, one line each. */
export function SettingsLines({ settings }: { settings: SecuritySettings }) {
  const [editing, setEditing] = useState(false);
  const t = sec.ui.notify;
  const configured = settings.notificationChannels.length > 0;
  const names = settings.notificationChannels.map((kind) => t.channels[kind] ?? kind).join(s.punct.list);
  // The host configuration can disable the module or leave no channel; either way nothing here can change.
  const refused = !settings.rootEnabled ? t.refusedRoot : !settings.notificationConfigured ? t.refusedChannel : "";
  const control: LineControl = refused ? { refused } : { label: t.change, onClick: () => setEditing(true) };
  return (
    <>
      <Lines>
        <Line
          label={t.lines.channels}
          value={
            <>
              <span>
                <span className={`dot d-${configured ? "ok" : "idle"}`} aria-hidden="true" /> {configured ? names : t.channelsNone}
              </span>
              <a className="meta" href={configurationGuide} target="_blank" rel="noreferrer">
                {t.channelsLink}
              </a>
            </>
          }
        />
        <Line
          label={t.lines.security}
          value={
            <span>
              <span className={`dot d-${settings.notificationsEnabled ? "ok" : "warn"}`} aria-hidden="true" /> {settingText(settings)}
            </span>
          }
          control={control}
        />
        <NotificationTest settings={settings} />
      </Lines>
      {editing && <SettingsDialog settings={settings} onClose={() => setEditing(false)} />}
    </>
  );
}

/** Edits the switch and, while it is on, the scope; the reviewed version travels with the save so another operator's change is never overwritten. */
function SettingsDialog({ settings, onClose }: { settings: SecuritySettings; onClose: () => void }) {
  const formId = useId();
  const [version] = useState(settings.version);
  const [enabled, setEnabled] = useState(settings.notificationsEnabled);
  const [preset, setPreset] = useState<Preset>(settings.preset);
  const [grace, setGrace] = useState(settings.graceSeconds);
  const [cooldown, setCooldown] = useState(settings.cooldownSeconds);
  const [severity, setSeverity] = useState(settings.minimumSeverity);
  const [reason, setReason] = useState("");
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: () =>
      saveSettings(version, {
        notificationsEnabled: enabled,
        // A scope that is hidden because notifications are off keeps its stored values.
        preset: enabled ? preset : settings.preset,
        graceSeconds: enabled ? grace : settings.graceSeconds,
        cooldownSeconds: enabled ? cooldown : settings.cooldownSeconds,
        minimumSeverity: enabled ? severity : settings.minimumSeverity,
        reason: reason.trim(),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: sk.all });
      onClose();
    },
  });
  const t = sec.ui.notify;
  const outdated = settings.version !== version;
  const graceValid = Number.isInteger(grace) && grace >= GRACE_MIN && grace <= GRACE_MAX;
  const valid = reason.trim() !== "" && !outdated && (!enabled || (!Number.isNaN(cooldown) && graceValid));
  function submit(e: FormEvent) {
    e.preventDefault();
    if (valid) mutation.mutate();
  }
  return (
    <Dialog
      title={t.titles.settings}
      onClose={onClose}
      pending={mutation.isPending}
      dirty={reason !== ""}
      footer={
        <>
          <button className="btn" type="button" disabled={mutation.isPending} onClick={onClose}>
            {sec.cancel}
          </button>
          <button className="btn primary" type="submit" form={formId} disabled={!valid || mutation.isPending}>
            {sec.saveSettings}
          </button>
        </>
      }
    >
      <form id={formId} className="setting-form" onSubmit={submit}>
        {outdated && <p className="banner warn">{sec.conflict}</p>}
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {t.enable}
        </label>
        {enabled && (
          <fieldset className="preset-choice">
            <legend>{t.preset}</legend>
            {PRESETS.map((value) => (
              <div key={value} className="stack tight">
                <label className="check">
                  <input type="radio" name="notify-preset" checked={preset === value} onChange={() => setPreset(value)} />
                  <span>
                    {t.presets[value]}
                    <span className="meta block">{t.presetHelp[value]}</span>
                  </span>
                </label>
                {/* Each preset shows only the settings it uses. */}
                {preset === value && value === "important" && (
                  <div className="preset-settings">
                    <Field label={t.grace} htmlFor="notify-grace" hint={t.graceHelp}>
                      <input
                        id="notify-grace"
                        type="number"
                        className="num-input"
                        step={1}
                        min={GRACE_MIN}
                        max={GRACE_MAX}
                        value={Number.isNaN(grace) ? "" : grace}
                        onChange={(e) => setGrace(e.target.valueAsNumber)}
                      />
                    </Field>
                  </div>
                )}
                {preset === value && value === "all" && (
                  <div className="preset-settings inline-fields">
                    <Field label={sec.cooldown} htmlFor="notify-cooldown">
                      <input
                        id="notify-cooldown"
                        type="number"
                        className="num-input"
                        step={1}
                        value={Number.isNaN(cooldown) ? "" : cooldown}
                        onChange={(e) => setCooldown(e.target.valueAsNumber)}
                      />
                    </Field>
                    <Field label={sec.minimumSeverity} htmlFor="notify-severity">
                      <select id="notify-severity" value={severity} onChange={(e) => setSeverity(severities.find((v) => v === e.target.value) ?? severity)}>
                        {severities.map((v) => (
                          <option key={v} value={v}>
                            {secLabels.severity[v]}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                )}
              </div>
            ))}
          </fieldset>
        )}
        <Field label={sec.reason} htmlFor="notify-reason">
          <input id="notify-reason" required value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <MutationError error={mutation.error} />
      </form>
    </Dialog>
  );
}

const TEST_KEY = "lcm:security:notification-test";

/** The server reports a test as `<detection state>-<delivery>`; this is that pair in words, and whether anything more will happen to it. */
export function testOutcome(receipt: TestReceipt): { tone: Tone; text: string; done: boolean } {
  const t = sec.ui.notify.testOutcome;
  const cut = receipt.state.indexOf("-");
  const state = cut < 0 ? receipt.state : receipt.state.slice(0, cut);
  const delivery = cut < 0 ? "" : receipt.state.slice(cut + 1);
  switch (delivery) {
    case "sent":
      return state === "resolved" ? { tone: "ok", text: t.done, done: true } : { tone: "idle", text: t.sent, done: false };
    case "pending":
      return { tone: "idle", text: t.pending, done: false };
    case "failed":
      return { tone: "bad", text: t.failed, done: true };
    case "overflow":
    case "expired":
      return { tone: "warn", text: t.dropped, done: true };
    case "disabled":
    case "filtered":
      return { tone: "warn", text: t.off, done: true };
    default:
      return { tone: "idle", text: t.unknown, done: false };
  }
}

/**
 * The test notification line. Its request is stored before it is sent, so a
 * lost response can be queried again, also after a reload, instead of being
 * sent twice.
 */
export function NotificationTest({ settings }: { settings: SecuritySettings }) {
  const [attempt, setAttempt] = useState<Attempt | null>(() => readAttempt(TEST_KEY));
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [storageError, setStorageError] = useState("");
  const query = useQuery({ ...notificationTestQuery(attempt?.requestId ?? ""), enabled: Boolean(attempt), retry: false });
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (value: Attempt) => sendTestNotification({ requestId: value.requestId, reason: value.reason }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: sk.all });
    },
    onError: (error) => {
      // A refused request created nothing to query, so the form can be used again.
      if (isApiError(error) && (error.status === 400 || error.status === 422)) discard();
    },
  });
  const t = sec.ui.notify;
  const formId = useId();
  const canTest = settings.rootEnabled && settings.notificationConfigured && settings.notificationsEnabled;
  const missing = isApiError(query.error) && query.error.status === 404;
  const outcome = query.data ? testOutcome(query.data) : null;

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!canTest || !confirmed || !reason.trim() || mutation.isPending) return;
    const value = { requestId: crypto.randomUUID(), reason: reason.trim() };
    try {
      saveAttempt(TEST_KEY, value);
    } catch {
      setStorageError(sec.storageError);
      return;
    }
    setAttempt(value);
    mutation.mutate(value);
  }
  function discard() {
    try {
      clearAttempt(TEST_KEY);
      setAttempt(null);
      setConfirmed(false);
    } catch {
      setStorageError(sec.storageError);
    }
  }
  function close() {
    // A finished test is done with; an unfinished one stays so it can be queried again.
    if (outcome?.done) {
      discard();
      setReason("");
      mutation.reset();
    }
    setOpen(false);
  }
  const control: LineControl | undefined =
    attempt || canTest ? { label: attempt ? t.viewTest : t.sendTest, onClick: () => setOpen(true) } : { refused: t.testRefused };
  return (
    <>
      <Line
        label={t.lines.test}
        value={
          outcome ? (
            <span>
              <span className={`dot d-${outcome.tone}`} aria-hidden="true" /> {outcome.text}
            </span>
          ) : attempt ? (
            sec.uncertain
          ) : (
            t.testNever
          )
        }
        control={control}
      />
      {open && (
        <Dialog
          title={t.titles.test}
          onClose={close}
          pending={mutation.isPending}
          dirty={!attempt && reason !== ""}
          footer={
            attempt ? (
              <>
                <button type="button" className="btn" disabled={query.isFetching} onClick={() => void query.refetch()}>
                  {sec.queryTest}
                </button>
                {missing && (
                  <button type="button" className="btn" disabled={!canTest || mutation.isPending} onClick={() => mutation.mutate(attempt)}>
                    {sec.test}
                  </button>
                )}
                <button type="button" className="btn primary" onClick={close}>
                  {sec.close}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn" onClick={close}>
                  {sec.cancel}
                </button>
                <button type="submit" form={formId} className="btn primary" disabled={!canTest || !confirmed || !reason.trim() || mutation.isPending}>
                  {sec.test}
                </button>
              </>
            )
          }
        >
          <div className="stack">
            {attempt ? (
              <>
                {outcome ? (
                  <p className="state-line" role="status">
                    <span className={`dot d-${outcome.tone}`} aria-hidden="true" /> <b>{outcome.text}</b>
                  </p>
                ) : (
                  <p className="banner warn">{sec.uncertain}</p>
                )}
                <ErrorBox error={query.error} />
                <MutationError error={mutation.error} />
                <Disclosure>
                  <p>
                    {t.testId}
                    {s.punct.colon}
                    <code>{attempt.requestId}</code>
                  </p>
                  {query.data && (
                    <p>
                      {sec.testReceipt}
                      {s.punct.colon}
                      <code>{query.data.incidentId}</code>
                    </p>
                  )}
                </Disclosure>
              </>
            ) : (
              <form id={formId} className="setting-form" onSubmit={submit}>
                <p className="meta">{t.testNote}</p>
                <Field label={sec.reason} htmlFor="test-reason">
                  <input id="test-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
                </Field>
                <label className="check">
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  {sec.confirmedTest}
                </label>
                <MutationError error={mutation.error} />
              </form>
            )}
            {storageError && (
              <p className="banner error" role="alert">
                {storageError}
              </p>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}

/** How many versions show before the rest wait behind a button. */
const HISTORY_SHOWN = 3;

/** The saved versions, newest first: who changed the setting, when, why and to what. */
export function SettingsHistory() {
  const q = useQuery(settingsHistoryQuery());
  const [all, setAll] = useState(false);
  const t = sec.ui.notify;
  return (
    <Async q={q}>
      {(data) => {
        if (data.items.length === 0) return <p className="meta">{t.historyNone}</p>;
        const shown = all ? data.items : data.items.slice(0, HISTORY_SHOWN);
        return (
          <div className="stack">
            <ol className="security-history">
              {shown.map((entry) => (
                <li key={entry.version}>
                  <strong>{t.historyLine(entry.version, showTime(entry.at))}</strong> · <span>{entry.actor}</span>
                  <p>{entry.reason}</p>
                  <p className="meta">{settingText(entry)}</p>
                </li>
              ))}
            </ol>
            {data.items.length > HISTORY_SHOWN && (
              <button type="button" className="btn small" aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? t.historyLess : t.historyAll(data.items.length)}
              </button>
            )}
          </div>
        );
      }}
    </Async>
  );
}
