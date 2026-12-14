import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { saveSystemNotifications, systemNotificationsKey, systemNotificationsQuery } from "../../api/system-notifications";
import type { SystemNoticeKind, SystemNotifications } from "../../api/system-notifications";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { SettingRow } from "../../components/setting-row";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { Async } from "../../components/ui";
import { s, sec } from "../../strings";
import { MutationError } from "../security/shared";
import "../../styles/security.css";

type Heartbeat = SystemNotifications["heartbeat"];

/** The state of the heartbeat in one word: not set, working, or failing since its last success. */
export function heartbeatState(beat: Heartbeat): "off" | "ok" | "bad" | "waiting" {
  if (!beat.configured) return "off";
  if (beat.lastFailureAt && (!beat.lastSuccessAt || beat.lastFailureAt > beat.lastSuccessAt)) return "bad";
  return beat.lastSuccessAt ? "ok" : "waiting";
}

/**
 * The system notifications: the four kinds LCM sends on its own, each with a
 * switch and the last time one went out, and the read-only state of the
 * outbound heartbeat. The channels are the ones of the security
 * notifications, so there is nothing to set here but the switches.
 */
export function SystemNotificationsCard() {
  const q = useQuery(systemNotificationsQuery());
  const t = s.settings.systemNotifications;
  return (
    <Card title={t.title} note={t.note} flush>
      <Async q={q}>{(state) => <Rows state={state} />}</Async>
    </Card>
  );
}

function Rows({ state }: { state: SystemNotifications }) {
  const t = s.settings.systemNotifications;
  const [changing, setChanging] = useState<{ kind: SystemNoticeKind; enabled: boolean } | null>(null);
  const names = state.channels.map((kind) => sec.notify.channels[kind] ?? kind).join(s.punct.list);
  const beat = state.heartbeat;
  const beatState = heartbeatState(beat);
  const queue = [
    ["pending", state.pending],
    ["expired", state.expired],
    ["dropped", state.dropped],
  ] as const;
  const counters = queue.filter(([, n]) => n > 0);
  return (
    <>
      {!state.configured && <Banner tone="warn">{t.noChannel}</Banner>}
      {state.kinds.map((k) => (
        <SettingRow
          key={k.kind}
          label={t.kinds[k.kind].name}
          value={
            <>
              <StatusBadge tone={k.enabled ? "ok" : "warn"} label={k.enabled ? t.on : t.off} />
              <span className="muted small"> {t.lastSent}{s.punct.colon}</span>
              {k.lastSentAt ? <Time at={k.lastSentAt} /> : <span className="muted">{t.never}</span>}
              <div className="muted small">{t.kinds[k.kind].meaning}</div>
            </>
          }
          action={
            <button type="button" className="btn small" onClick={() => setChanging({ kind: k.kind, enabled: !k.enabled })}>
              {k.enabled ? t.turnOff : t.turnOn}
            </button>
          }
        />
      ))}
      <SettingRow
        label={t.channels}
        value={
          <>
            <StatusBadge tone={state.configured ? "ok" : "off"} label={state.configured ? names : t.channelsNone} />
            {state.policyLastSentAt && (
              <span className="muted small">
                {" "}
                {t.policyLastSent}{s.punct.colon}
                <Time at={state.policyLastSentAt} />
              </span>
            )}
          </>
        }
      />
      {(counters.length > 0 || state.lastError) && (
        <SettingRow
          label={t.queue}
          value={
            <>
              {counters.map(([key, n], i) => (
                <span key={key}>
                  {i > 0 && s.punct.list}
                  <b className={key === "pending" ? undefined : "sec-tone warn"}>{t.queueItems[key]} {n}</b>
                </span>
              ))}
              {state.lastError && (
                <div className="muted small">
                  {sec.notify.queueLastError}{s.punct.colon}{state.lastError}
                </div>
              )}
            </>
          }
        />
      )}
      <SettingRow
        label={t.heartbeat.name}
        value={
          <>
            <StatusBadge tone={beatState === "ok" ? "ok" : beatState === "bad" ? "bad" : beatState === "waiting" ? "info" : "off"} label={t.heartbeat.states[beatState]} />
            {beat.configured && (
              <span className="muted small">
                {" "}
                {t.heartbeat.every(sec.duration(beat.intervalSeconds))}
                {beat.lastSuccessAt && (
                  <>
                    {s.punct.list}
                    {t.heartbeat.lastSuccess}{s.punct.colon}
                    <Time at={beat.lastSuccessAt} />
                  </>
                )}
              </span>
            )}
            <div className="muted small">{t.heartbeat.meaning}</div>
            {beat.lastFailure && beatState === "bad" && (
              <div className="muted small">
                {t.heartbeat.lastFailure}{s.punct.colon}{beat.lastFailure}
              </div>
            )}
          </>
        }
        unavailable={beat.configured ? undefined : t.heartbeat.setup}
      />
      {changing && <SwitchDialog state={state} change={changing} onClose={() => setChanging(null)} />}
    </>
  );
}

/** Switches one kind; turning a kind off is announced to the channels, which the dialog says. */
function SwitchDialog({ state, change, onClose }: { state: SystemNotifications; change: { kind: SystemNoticeKind; enabled: boolean }; onClose: () => void }) {
  const t = s.settings.systemNotifications;
  const [version] = useState(state.version);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (reason: string) => saveSystemNotifications(version, { kinds: { [change.kind]: change.enabled }, reason }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: systemNotificationsKey });
      onClose();
    },
  });
  const outdated = state.version !== version;
  return (
    <ConfirmDialog
      title={change.enabled ? t.turnOnTitle(t.kinds[change.kind].name) : t.turnOffTitle(t.kinds[change.kind].name)}
      tier="reason"
      confirmLabel={change.enabled ? t.turnOn : t.turnOff}
      busy={mutation.isPending}
      disabled={outdated}
      danger={!change.enabled}
      onConfirm={({ reason }) => mutation.mutate(reason)}
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
      body={
        <div className="stack">
          <p className="muted small">{t.kinds[change.kind].meaning}</p>
          <p className="muted small">{change.enabled ? t.turnOnBody : t.turnOffBody}</p>
          {outdated && <Banner tone="warn">{sec.conflict}</Banner>}
          <MutationError error={mutation.error} />
        </div>
      }
    />
  );
}
