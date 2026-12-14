import { useQuery } from "@tanstack/react-query";
import { systemNotificationsQuery } from "../../api/system-notifications";
import type { SystemNotifications } from "../../api/system-notifications";
import { Card } from "../../components/card";
import { SettingRow } from "../../components/setting-row";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { Async } from "../../components/ui";
import { s, sec } from "../../strings";
import "../../styles/security.css";

type Heartbeat = SystemNotifications["heartbeat"];

/** The state of the heartbeat in one word: not set, working, or failing since its last success. */
export function heartbeatState(beat: Heartbeat): "off" | "ok" | "bad" | "waiting" {
  if (!beat.configured) return "off";
  if (beat.lastFailureAt && (!beat.lastSuccessAt || beat.lastFailureAt > beat.lastSuccessAt)) return "bad";
  return beat.lastSuccessAt ? "ok" : "waiting";
}

/**
 * The outbound heartbeat, read-only, and, only when something is wrong, the
 * queue of the messages policies send to the server channels. LCM sends
 * nothing else on its own, so there is nothing to switch here.
 */
export function HeartbeatCard() {
  const q = useQuery(systemNotificationsQuery());
  const t = s.settings.heartbeat;
  return (
    <Card title={t.title} note={t.note} flush>
      <Async q={q}>{(state) => <Rows state={state} />}</Async>
    </Card>
  );
}

function Rows({ state }: { state: SystemNotifications }) {
  const t = s.settings.heartbeat;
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
      <SettingRow
        label={t.state}
        value={
          <>
            <StatusBadge tone={beatState === "ok" ? "ok" : beatState === "bad" ? "bad" : beatState === "waiting" ? "info" : "off"} label={t.states[beatState]} />
            {beat.configured && (
              <span className="muted small">
                {" "}
                {t.every(sec.duration(beat.intervalSeconds))}
                {beat.lastSuccessAt && (
                  <>
                    {s.punct.list}
                    {t.lastSuccess}{s.punct.colon}
                    <Time at={beat.lastSuccessAt} />
                  </>
                )}
              </span>
            )}
            {beat.lastFailure && beatState === "bad" && (
              <div className="muted small">
                {t.lastFailure}{s.punct.colon}{beat.lastFailure}
              </div>
            )}
          </>
        }
        unavailable={beat.configured ? undefined : t.setup}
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
              <div className="muted small">{t.queueMeaning}</div>
            </>
          }
        />
      )}
    </>
  );
}
