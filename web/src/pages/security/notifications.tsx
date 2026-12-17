import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { isApiError } from "../../api/client";
import { lastTestQuery, notificationTestQuery, saveSettings, securitySettingsQuery, securityStatusQuery, sendTestNotification, settingsHistoryQuery, sk } from "../../api/security";
import type { Preset, SecuritySettings, SettingsHistoryEntry, TestReceipt } from "../../api/security";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { SettingRow } from "../../components/setting-row";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../components/status-badge";
import { Time } from "../../components/time";
import { Async, ErrorBox, Field, Spinner } from "../../components/ui";
import { newRequestId } from "../../lib/request-id";
import { s, sec, secLabels } from "../../strings";
import { clearAttempt, readAttempt, saveAttempt } from "./attempts";
import type { Attempt } from "./attempts";
import { HeartbeatCard } from "../settings/heartbeat";
import { OtherNotifications } from "./other-notifications";
import { MutationError, notificationChannelsGuide, severities } from "./shared";
import "../../styles/security.css";

/** The notifications page body: the security incident notifications (settings, test, change history) and the notifications of policies. */
export function Notifications() {
  const q = useQuery(securitySettingsQuery());
  return (
    <div className="stack">
      <Async q={q}>
        {(settings) => (
          <div className="sec-split">
            <Card title={sec.notify.settingsTitle} flush>
              <SettingsRows settings={settings} />
            </Card>
            <SettingsHistory />
          </div>
        )}
      </Async>
      <HeartbeatCard />
      <OtherNotifications />
    </div>
  );
}

const PRESETS = ["important", "all"] as const satisfies readonly Preset[];
const GRACE_MIN = 60;
const GRACE_MAX = 86_400;
/** The server's bounds of the quiet time that separates two bursts of audited changes. */
const BURST_MIN = 300;
const BURST_MAX = 86_400;

/** The scope of notifications in one phrase. */
export function scopeText(settings: Pick<SecuritySettings, "preset" | "graceSeconds" | "cooldownSeconds" | "minimumSeverity">): string {
  const t = sec.notify.scope;
  return settings.preset === "important" ? t.important(sec.duration(settings.graceSeconds)) : t.all(secLabels.severity[settings.minimumSeverity], sec.duration(settings.cooldownSeconds));
}

/** The setting in one phrase: off, or on with what it notifies about. */
export function settingText(settings: Pick<SecuritySettings, "notificationsEnabled" | "preset" | "graceSeconds" | "cooldownSeconds" | "minimumSeverity">): string {
  return settings.notificationsEnabled ? sec.notify.on(scopeText(settings)) : sec.notify.off;
}

/** A waiting item is normal; a failed one is a notification nobody got, and dropped or expired ones were lost. */
const QUEUE_TONE = { pending: "info", failed: "bad", overflow: "warn", expired: "warn" } as const satisfies Record<string, StatusTone>;

/** The four rows: the setting, the channels, the queue and the test. */
function SettingsRows({ settings }: { settings: SecuritySettings }) {
  const [editing, setEditing] = useState(false);
  const status = useQuery(securityStatusQuery());
  const t = sec.notify;
  const configured = settings.notificationChannels.length > 0;
  const names = settings.notificationChannels.map((kind) => t.channels[kind] ?? kind).join(s.punct.list);
  // The host configuration can disable the module or leave no channel; either way nothing here can change.
  const refused = !settings.rootEnabled ? t.refusedRoot : !settings.notificationConfigured ? t.refusedChannel : "";
  const counters = status.data
    ? ([
        ["pending", status.data.pending],
        ["failed", status.data.failed],
        ["overflow", status.data.overflow],
        ["expired", status.data.expired],
      ] as const).filter(([, n]) => n > 0)
    : [];
  return (
    <>
      <SettingRow
        label={t.rows.security}
        value={<StatusBadge tone={settings.notificationsEnabled ? "ok" : "warn"} label={settingText(settings)} />}
        action={
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            {t.change}
          </button>
        }
        unavailable={refused || undefined}
      />
      <SettingRow
        label={t.rows.channels}
        value={
          <>
            <StatusBadge tone={configured ? "ok" : "off"} label={configured ? names : t.channelsNone} />
            <span className="muted small"> {t.channelsHost}</span>
          </>
        }
        action={
          <a className="btn small ghost" href={notificationChannelsGuide} target="_blank" rel="noreferrer">
            {t.channelsLink}
          </a>
        }
      />
      <SettingRow
        label={t.rows.queue}
        value={
          counters.length === 0 ? (
            <span className="muted">{status.isPending ? <Spinner /> : t.queueIdle}</span>
          ) : (
            <>
              {counters.map(([key, n]) => (
                <span key={key} className="sec-queue-item">
                  <StatusBadge tone={QUEUE_TONE[key]} label={`${t.queueItems[key]} ${n}`} />
                </span>
              ))}
              {status.data?.lastError && (
                <div className="muted small">
                  {t.queueLastError}{s.punct.colon}{status.data.lastError}
                </div>
              )}
            </>
          )
        }
      />
      <NotificationTest settings={settings} />
      {editing && <SettingsDialog settings={settings} onClose={() => setEditing(false)} />}
    </>
  );
}

/** Edits the switch and, while it is on, the scope; the reviewed version travels with the save so another operator's change is never overwritten. */
function SettingsDialog({ settings, onClose }: { settings: SecuritySettings; onClose: () => void }) {
  const t = sec.notify;
  const [version] = useState(settings.version);
  const [enabled, setEnabled] = useState(settings.notificationsEnabled);
  const [preset, setPreset] = useState<Preset>(settings.preset);
  const [grace, setGrace] = useState(settings.graceSeconds);
  const [burst, setBurst] = useState(settings.changeBurstSeconds);
  const [cooldown, setCooldown] = useState(settings.cooldownSeconds);
  const [severity, setSeverity] = useState(settings.minimumSeverity);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (reason: string) =>
      saveSettings(version, {
        notificationsEnabled: enabled,
        // A scope that is hidden because notifications are off keeps its stored values.
        preset: enabled ? preset : settings.preset,
        graceSeconds: enabled ? grace : settings.graceSeconds,
        changeBurstSeconds: enabled ? burst : settings.changeBurstSeconds,
        cooldownSeconds: enabled ? cooldown : settings.cooldownSeconds,
        minimumSeverity: enabled ? severity : settings.minimumSeverity,
        reason,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: sk.all });
      onClose();
    },
  });
  const outdated = settings.version !== version;
  const graceValid = Number.isInteger(grace) && grace >= GRACE_MIN && grace <= GRACE_MAX;
  const burstValid = Number.isInteger(burst) && burst >= BURST_MIN && burst <= BURST_MAX;
  const valid = !outdated && (!enabled || (!Number.isNaN(cooldown) && graceValid && burstValid));
  return (
    <ConfirmDialog
      title={t.settingsDialog}
      tier="reason"
      confirmLabel={t.save}
      busy={mutation.isPending}
      disabled={!valid}
      onConfirm={({ reason }) => mutation.mutate(reason)}
      onClose={onClose}
      body={
        <div className="stack">
          <p className="muted small">{t.settingsBody}</p>
          {outdated && <Banner tone="warn">{sec.conflict}</Banner>}
          <MutationError error={mutation.error} />
          <label className="check">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            {t.enable}
          </label>
          {enabled && (
            <fieldset className="sec-options">
              <legend>{t.preset}</legend>
              {PRESETS.map((value) => (
                <div key={value} className="stack">
                  <label className="sec-opt">
                    <input type="radio" name="notify-preset" checked={preset === value} onChange={() => setPreset(value)} />
                    <span>
                      <b>{t.presets[value]}</b>
                      <span className="muted small block">{t.presetHelp[value]}</span>
                    </span>
                  </label>
                  {preset === value && value === "important" && (
                    <Field label={t.grace} htmlFor="notify-grace">
                      <input
                        id="notify-grace"
                        type="number"
                        step={1}
                        min={GRACE_MIN}
                        max={GRACE_MAX}
                        value={Number.isNaN(grace) ? "" : grace}
                        onChange={(e) => setGrace(e.target.valueAsNumber)}
                      />
                    </Field>
                  )}
                  {preset === value && value === "all" && (
                    <div className="grid g2">
                      <Field label={t.cooldown} htmlFor="notify-cooldown">
                        <input id="notify-cooldown" type="number" step={1} value={Number.isNaN(cooldown) ? "" : cooldown} onChange={(e) => setCooldown(e.target.valueAsNumber)} />
                      </Field>
                      <Field label={t.minimumSeverity} htmlFor="notify-severity">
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
          {enabled && (
            <Field label={t.burst} htmlFor="notify-burst" hint={t.burstHint}>
              <input id="notify-burst" type="number" step={1} min={BURST_MIN} max={BURST_MAX} value={Number.isNaN(burst) ? "" : burst} onChange={(e) => setBurst(e.target.valueAsNumber)} />
            </Field>
          )}
        </div>
      }
    />
  );
}

const TEST_KEY = "lcm:security:notification-test";

/** The server reports a test as `<detection state>-<delivery>`; this is that pair in words, and whether anything more will happen to it. */
export function testOutcome(receipt: TestReceipt): { tone: StatusTone; text: string; done: boolean } {
  const t = sec.notify.testOutcome;
  const cut = receipt.state.indexOf("-");
  const state = cut < 0 ? receipt.state : receipt.state.slice(0, cut);
  const delivery = cut < 0 ? "" : receipt.state.slice(cut + 1);
  switch (delivery) {
    case "sent":
      return state === "resolved" ? { tone: "ok", text: t.done, done: true } : { tone: "info", text: t.sent, done: false };
    case "pending":
      return { tone: "info", text: t.pending, done: false };
    case "failed":
      return { tone: "bad", text: t.failed, done: true };
    case "overflow":
    case "expired":
      return { tone: "warn", text: t.dropped, done: true };
    case "disabled":
    case "filtered":
      return { tone: "warn", text: t.off, done: true };
    default:
      return { tone: "off", text: t.unknown, done: false };
  }
}

/**
 * The test notification row. Its request is stored before it is sent, so a
 * lost response can be queried again, also after a reload, instead of being
 * sent twice. The row keeps the last result in words.
 */
export function NotificationTest({ settings }: { settings: SecuritySettings }) {
  const t = sec.notify;
  const [attempt, setAttempt] = useState<Attempt | null>(() => readAttempt(TEST_KEY));
  const [open, setOpen] = useState(false);
  const [storageError, setStorageError] = useState("");
  // The last test of anyone, from the audit log, when this browser has not sent one itself.
  const last = useQuery(lastTestQuery());
  const requestId = attempt?.requestId ?? last.data?.target ?? "";
  const query = useQuery({ ...notificationTestQuery(requestId), enabled: requestId !== "", retry: false });
  const sentAt = last.data?.target === requestId ? last.data.time : null;
  const qc = useQueryClient();
  const canTest = settings.rootEnabled && settings.notificationConfigured && settings.notificationsEnabled;
  const missing = isApiError(query.error) && query.error.status === 404;
  const outcome = query.data ? testOutcome(query.data) : null;
  const mutation = useMutation({
    mutationFn: (value: Attempt) => sendTestNotification({ requestId: value.requestId, reason: value.reason }),
    onSuccess: () => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: sk.all });
    },
    onError: (error) => {
      // A refused request created nothing to query, so the row can be used again.
      if (isApiError(error) && (error.status === 400 || error.status === 422)) discard();
    },
  });

  function send(reason: string) {
    const value = { requestId: newRequestId(), reason };
    try {
      saveAttempt(TEST_KEY, value);
    } catch {
      setStorageError(sec.storageError);
      return;
    }
    setStorageError("");
    setAttempt(value);
    mutation.mutate(value);
  }
  function discard() {
    try {
      clearAttempt(TEST_KEY);
      setAttempt(null);
    } catch {
      setStorageError(sec.storageError);
    }
  }
  // An unfinished test stays until it is queried; a finished one is only replaced by a new one.
  const pendingTest = attempt !== null && !outcome?.done;
  return (
    <>
      <SettingRow
        label={t.rows.test}
        value={
          outcome ? (
            <>
              <StatusBadge tone={outcome.tone} label={outcome.text} />
              {sentAt && (
                <span className="muted small">
                  {" "}
                  <Time at={sentAt} />
                </span>
              )}
            </>
          ) : attempt ? (
            <span className="muted">{query.isFetching ? t.testChecking : sec.uncertain}</span>
          ) : (
            <span className="muted">{t.testNever}</span>
          )
        }
        action={
          pendingTest ? (
            <>
              <button type="button" className="btn small" disabled={query.isFetching} onClick={() => void query.refetch()}>
                {t.testQuery}
              </button>
              {missing && (
                <button type="button" className="btn small" disabled={!canTest || mutation.isPending} onClick={() => mutation.mutate(attempt)}>
                  {t.testResend}
                </button>
              )}
            </>
          ) : (
            <button type="button" className="btn small" onClick={() => setOpen(true)}>
              {attempt || outcome ? t.testAgain : t.testSend}
            </button>
          )
        }
        unavailable={!pendingTest && !canTest ? t.testRefused : undefined}
      />
      {(storageError || mutation.error || query.error) && !open && (
        <div className="sec-row-note">
          {storageError && <Banner tone="bad">{storageError}</Banner>}
          <ErrorBox error={query.error} />
          <MutationError error={mutation.error} />
        </div>
      )}
      {open && (
        <ConfirmDialog
          title={t.testDialog}
          tier="reason"
          confirmLabel={t.testSendConfirm}
          busy={mutation.isPending}
          disabled={!canTest}
          body={
            <div className="stack">
              <p className="muted small">{t.testBody}</p>
              {storageError && <Banner tone="bad">{storageError}</Banner>}
              <MutationError error={mutation.error} />
            </div>
          }
          onConfirm={({ reason }) => send(reason)}
          onClose={() => {
            if (!mutation.isPending) setOpen(false);
          }}
        />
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
  const t = sec.notify;
  const items: SettingsHistoryEntry[] = q.data?.items ?? [];
  const shown = all ? items : items.slice(0, HISTORY_SHOWN);
  return (
    <Card
      title={t.historyTitle}
      right={
        items.length > HISTORY_SHOWN ? (
          <button type="button" className="btn small ghost" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t.historyLess : t.historyAll}
          </button>
        ) : undefined
      }
      flush
    >
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && items.length === 0 && <p className="muted sec-pad">{t.historyNone}</p>}
      {shown.length > 0 && (
        <ul className="sec-list">
          {shown.map((entry) => (
            <li key={entry.version}>
              <div className="grow">
                <div className="name">{t.historyLine(entry.version)}</div>
                <div className="muted small">{t.historyBy(entry.actor, entry.reason)}</div>
                <div className="muted small">{settingText(entry)}</div>
              </div>
              <Time at={entry.at} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
