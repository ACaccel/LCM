import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { hostStatusQuery, trafficSeriesQuery } from "../../api/security";
import type { Category, HostAction, HostSettings, HostStatus, NginxLimit, Profile } from "../../api/security";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { Fold } from "../../components/fold";
import { SettingRow } from "../../components/setting-row";
import { HealthWord, StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { Field } from "../../components/ui";
import { s, sec, secLabels } from "../../strings";
import { HostActions } from "./host-actions";
import type { BeginHostAction, HostControls } from "./host-actions";
import { aideState, auditState, collectionState, describeHealth, hasProblem, healthAdvice, nginxState, problemSources } from "./host-state";
import type { Conclusion } from "./host-state";
import { MutationError, blockedReason, helperReason, number } from "./shared";
import { trafficTotals } from "./traffic";

const names = (list: readonly Profile[]) =>
  list
    .filter((p) => p.enabled)
    .map((p) => p.name)
    .join(s.punct.list) || s.common.none;
const optionalCount = (list: readonly Profile[]) => list.filter((p) => !p.required).length;
const clock = (hour: number, minute: number) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

/** The data collection: what the collector delivers and which sources have a problem. A problem means data may be missing, not that a protection failed. */
export function CollectionBanner({ host }: { host: HostStatus }) {
  const t = sec.machine.collection;
  const collection = collectionState(host);
  const entries = Object.entries(host.collector.health);
  const problems = problemSources(host);
  const tone = collection.total === 0 ? "off" : collection.problems === 0 ? "ok" : "warn";
  const title = collection.total === 0 ? t.none : collection.problems === 0 ? t.ok : t.problems;
  const detail =
    collection.total === 0 ? (
      t.about
    ) : collection.problems === 0 ? (
      <>
        {t.okSources(collection.total, "")}
        <Time at={host.collector.observedAt} />
      </>
    ) : (
      t.problemSources(collection.problems, collection.total)
    );
  return (
    <Banner tone={tone === "ok" ? "info" : tone} status={title}>
      <div>{detail}</div>
      {host.collector.deliveryError && <div className="sec-error">{t.deliveryError}</div>}
      {problems.length > 0 && (
        <ul className="sec-problems">
          {problems.map((key) => (
            <li key={key}>
              {describeHealth(key)}
              <span className="muted small block">{sec.machine.advice[healthAdvice(key)]}</span>
            </li>
          ))}
        </ul>
      )}
      {entries.length > 0 && (
        <Fold summary={t.sources}>
          <ul className="sec-sources">
            {entries.map(([key, entry]) => (
              <li key={key}>
                <StatusBadge tone={hasProblem(entry) ? "warn" : "ok"} label={hasProblem(entry) ? t.sourceProblem : t.sourceOk} /> <code>{key}</code>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </Banner>
  );
}

/** A protection component: what it does, whether it works, and its settings. */
function Protection({ title, about, conclusion, children }: { title: string; about: string; conclusion: Conclusion; children: ReactNode }) {
  return (
    <Card title={title} right={<HealthWord tone={conclusion.tone} label={conclusion.word} />} flush>
      <p className="muted small sec-pad sec-about">{about}</p>
      {conclusion.help && <p className="muted small sec-pad">{conclusion.help}</p>}
      {children}
    </Card>
  );
}

interface Editing {
  action: HostAction;
  snapshot: HostStatus;
}

/** How many requests went over the limits in the last 24 hours, as the Nginx card shows it. */
function useOverLimit(machineId: string) {
  const [end] = useState(() => Math.floor(Date.now() / 3_600_000) * 3_600_000);
  const q = useQuery(trafficSeriesQuery({ machineId, from: new Date(end - 86_400_000).toISOString(), to: new Date(end + 3_600_000).toISOString() }, 3600));
  return q.data ? trafficTotals(q.data.items).dryRunHits : null;
}

/**
 * The three protection cards of a machine. Every change goes preview →
 * confirm → apply through the host actions; a setting the helper refuses
 * shows its reason where the button would be.
 */
export function Protections({ host }: { host: HostStatus }) {
  return <HostActions host={host}>{(controls) => <ProtectionCards host={host} controls={controls} />}</HostActions>;
}

function ProtectionCards({ host, controls }: { host: HostStatus; controls: HostControls }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const t = sec.machine;
  const overLimit = useOverLimit(host.machineId);
  const audit = auditState(host);
  const aide = aideState(host);
  const nginx = nginxState(host);

  // Without the helper the banner above says why, so rows carry no buttons.
  const control = (action: HostAction, label: string): Pick<ComponentProps<typeof SettingRow>, "action" | "unavailable"> => {
    if (!host.available) return {};
    const refused = blockedReason(host, action);
    if (refused) return { unavailable: refused };
    const run = action === "aide.check" ? () => void controls.direct(action) : () => setEditing({ action, snapshot: host });
    return {
      action: (
        <button type="button" className="btn small" disabled={controls.busy} onClick={run}>
          {label}
        </button>
      ),
    };
  };
  // Required profiles cannot change: a list without optional ones has nothing to offer.
  const profiles = (type: "audit" | "aide") => (optionalCount(host[type].profiles) > 0 ? control(`${type}.profile`, t.buttons.change) : {});
  const schedule = host.aide.schedule;
  const aideWord = aide.word;
  return (
    <div className="stack sec-protections">
      <Protection title={t.cards.audit.title} about={t.cards.audit.about} conclusion={audit}>
        <SettingRow label={t.rows.watched} value={t.watchedValue(host.audit.profiles.filter((p) => p.enabled).length, optionalCount(host.audit.profiles))} {...profiles("audit")} />
      </Protection>
      <Protection title={t.cards.aide.title} about={t.cards.aide.about} conclusion={aide}>
        <SettingRow
          label={t.rows.schedule}
          value={schedule ? t.scheduleValue(clock(schedule.hour, schedule.minute)) : sec.unknown}
          {...control("aide.schedule", t.buttons.change)}
        />
        <SettingRow
          label={t.rows.lastCheck}
          value={host.aide.lastRunAt ? <><Time at={host.aide.lastRunAt} />{sec.area.sep}{aideWord}</> : <span className="muted">{aideWord}</span>}
          {...control("aide.check", t.buttons.checkNow)}
        />
        {optionalCount(host.aide.profiles) > 0 && <SettingRow label={t.rows.watched} value={names(host.aide.profiles)} {...profiles("aide")} />}
        <SettingRow
          label={t.rows.baseline}
          value={host.aide.baselineCreatedAt ? <><Time at={host.aide.baselineCreatedAt} /> {t.baselineSuffix}</> : <span className="muted">{sec.unknown}</span>}
          {...control("baseline.request", t.buttons.requestUpdate)}
        />
      </Protection>
      <Protection title={t.cards.nginx.title} about={t.cards.nginx.about} conclusion={{ ...nginx, help: "" }}>
        <SettingRow label={t.rows.mode} value={nginx.help || sec.unknown} />
        <SettingRow label={t.rows.limits} value={t.limitsValue(host.nginx.limits.length)} {...control("nginx.configure", t.buttons.adjust)} />
        {overLimit !== null && <SettingRow label={t.rows.overLimit} value={t.overLimitValue(number(overLimit))} />}
      </Protection>
      {editing && <EditorDialog {...editing} host={host} begin={controls.begin} onClose={() => setEditing(null)} />}
    </div>
  );
}

/** The settings an editor starts from, or null while they are incomplete. */
function initialSettings(action: HostAction, host: HostStatus): HostSettings | null {
  switch (action) {
    case "aide.schedule":
      return host.aide.schedule ? { hour: host.aide.schedule.hour, minute: host.aide.schedule.minute } : null;
    case "audit.profile":
    case "aide.profile": {
      const profiles = action === "audit.profile" ? host.audit.profiles : host.aide.profiles;
      return { profiles: profiles.map((profile) => ({ name: profile.name, enabled: profile.enabled })) };
    }
    case "nginx.configure":
      return host.nginx.limits.length ? { limits: host.nginx.limits.map((limit) => ({ ...limit })) } : null;
    default:
      return {};
  }
}

/**
 * The editor of one host action: the fields and the reason in one dialog.
 * Confirming it requests the preview, which opens the review dialog; a failed
 * preview stays here with the input intact.
 */
function EditorDialog({ action, snapshot, host, begin, onClose }: Editing & { host: HostStatus; begin: BeginHostAction; onClose: () => void }) {
  const t = sec.machine.editor;
  const [settings, setSettings] = useState<HostSettings | null>(() => initialSettings(action, snapshot));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const conflict = host.effectiveDigest !== snapshot.effectiveDigest;
  async function submit(reason: string) {
    if (!settings || conflict) return;
    setPending(true);
    const failure = await begin(action, settings, reason);
    setPending(false);
    if (failure) setError(failure);
    else onClose();
  }
  return (
    <ConfirmDialog
      title={t.titles[action]}
      tier="reason"
      confirmLabel={t.preview}
      busy={pending}
      disabled={!settings || conflict}
      onConfirm={({ reason }) => void submit(reason)}
      onClose={() => {
        if (!pending) onClose();
      }}
      body={
        <div className="stack">
          {conflict && <Banner tone="warn">{sec.conflict}</Banner>}
          {action === "aide.schedule" && <ScheduleFields host={snapshot} onChange={setSettings} />}
          {(action === "audit.profile" || action === "aide.profile") && <ProfileFields profiles={action === "audit.profile" ? snapshot.audit.profiles : snapshot.aide.profiles} onChange={setSettings} />}
          {action === "nginx.configure" && <NginxFields host={snapshot} onChange={setSettings} />}
          {action === "baseline.request" && <p>{t.baselineNote}</p>}
          <MutationError error={error} />
        </div>
      }
    />
  );
}

type OnSettings = (settings: HostSettings | null) => void;

/** The number a number input holds, or "" while it is empty. */
const numberInput = (e: { target: HTMLInputElement }): number | "" => (e.target.value === "" ? "" : e.target.valueAsNumber);

function ScheduleFields({ host, onChange }: { host: HostStatus; onChange: OnSettings }) {
  const [hour, setHour] = useState<number | "">(host.aide.schedule?.hour ?? "");
  const [minute, setMinute] = useState<number | "">(host.aide.schedule?.minute ?? "");
  function update(nextHour: number | "", nextMinute: number | "") {
    setHour(nextHour);
    setMinute(nextMinute);
    const complete = typeof nextHour === "number" && typeof nextMinute === "number" && Number.isFinite(nextHour) && Number.isFinite(nextMinute);
    onChange(complete ? { hour: nextHour, minute: nextMinute } : null);
  }
  return (
    <div className="grid g2">
      <Field label={sec.machine.editor.hour} htmlFor="schedule-hour">
        <input id="schedule-hour" type="number" min={0} max={23} value={hour} onChange={(e) => update(numberInput(e), minute)} />
      </Field>
      <Field label={sec.machine.editor.minute} htmlFor="schedule-minute">
        <input id="schedule-minute" type="number" min={0} max={59} value={minute} onChange={(e) => update(hour, numberInput(e))} />
      </Field>
    </div>
  );
}

/** Checkboxes for the profiles; required ones stay on and cannot be cleared. */
export function ProfileFields({ profiles, onChange }: { profiles: readonly Profile[]; onChange: OnSettings }) {
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(profiles.map((p) => [p.name, p.enabled])));
  function toggle(name: string, value: boolean) {
    const next = { ...enabled, [name]: value };
    setEnabled(next);
    onChange({ profiles: profiles.map((profile) => ({ name: profile.name, enabled: profile.required ? profile.enabled : (next[profile.name] ?? profile.enabled) })) });
  }
  return (
    <div className="stack">
      {profiles.map((profile) => (
        <label className="check" key={profile.name}>
          <input type="checkbox" checked={enabled[profile.name] ?? profile.enabled} disabled={profile.required} onChange={(e) => toggle(profile.name, e.target.checked)} />
          <code>{profile.name}</code>
          {profile.required && <span className="muted small">{sec.machine.editor.required}</span>}
        </label>
      ))}
    </div>
  );
}

function NginxFields({ host, onChange }: { host: HostStatus; onChange: OnSettings }) {
  const [limits, setLimits] = useState<NginxLimit[]>(() => host.nginx.limits.map((limit) => ({ ...limit })));
  const l = sec.machine.editor.limit;
  function update(index: number, patch: Partial<NginxLimit>) {
    const next = limits.map((limit, i) => (i === index ? { ...limit, ...patch } : limit));
    setLimits(next);
    // Ranges and the rate format are checked by the preview; here only complete input is required.
    const complete = next.every((limit) => limit.rate.trim() !== "" && Number.isFinite(limit.burst) && Number.isFinite(limit.connections));
    onChange(complete ? { limits: next } : null);
  }
  return (
    <table className="t">
      <thead>
        <tr>
          <th>{l.category}</th>
          <th>{l.rate}</th>
          <th>{l.burst}</th>
          <th>{l.connections}</th>
        </tr>
      </thead>
      <tbody>
        {limits.map((limit, index) => (
          <tr key={limit.category}>
            <td>{secLabels.category[limit.category as Category] ?? limit.category}</td>
            <td>
              <input aria-label={`${limit.category} ${l.rate}`} value={limit.rate} placeholder="10r/s" onChange={(e) => update(index, { rate: e.target.value })} />
            </td>
            <td>
              <input type="number" aria-label={`${limit.category} ${l.burst}`} value={limit.burst} onChange={(e) => update(index, { burst: e.target.valueAsNumber })} />
            </td>
            <td>
              <input type="number" aria-label={`${limit.category} ${l.connections}`} value={limit.connections} onChange={(e) => update(index, { connections: e.target.valueAsNumber })} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Raw component values, folded for the cases where the words above are not enough. */
export function TechnicalDetails({ host }: { host: HostStatus }) {
  const t = sec.machine.tech;
  const show = (value: ReactNode) => value ?? sec.unknown;
  const code = (value: string | null | undefined) => <code>{value || sec.unknown}</code>;
  const bool = (value: boolean | null) => (value === null ? sec.unknown : value ? sec.yes : sec.no);
  const groups: { title: string; rows: [string, ReactNode][] }[] = [
    { title: t.groups.audit, rows: [[t.rulesLoaded, bool(host.audit.rulesLoaded)], [t.lost, number(host.audit.lost)], [t.backlog, number(host.audit.backlog)]] },
    {
      title: t.groups.aide,
      rows: [
        [t.lastRun, <Time key="r" at={host.aide.lastRunAt} />],
        [t.baseline, <Time key="b" at={host.aide.baselineCreatedAt} />],
        [t.report, show(host.aide.reportSummary)],
        [t.baselineDigest, code(host.aide.baselineDigest)],
        [t.targets, host.aide.targets ? t.targetCount(host.aide.targets.length) : sec.unknown],
      ],
    },
    { title: t.groups.nginx, rows: [[t.observeOnly, bool(host.nginx.dryRunOnly)], [t.approved, bool(host.nginx.r11Approved)]] },
    { title: t.groups.collector, rows: [[t.queue, number(host.collector.queued)], [t.dropped, number(host.collector.dropped)], [t.lastDelivery, <Time key="d" at={host.collector.lastDelivery} />]] },
    { title: t.groups.identity, rows: [[t.machineId, code(host.machineId)], [t.digest, code(host.effectiveDigest)]] },
  ];
  return (
    <Fold summary={sec.machine.technical}>
      <div className="grid g2 sec-tech">
        {groups.map((group) => (
          <section key={group.title}>
            <h3 className="sec-h3">{group.title}</h3>
            <dl className="sec-facts">
              {group.rows.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {group.title === t.groups.aide && host.aide.targets && host.aide.targets.length > 0 && (
              <Fold summary={t.targets}>
                <ul className="sec-sources">
                  {host.aide.targets.map((path) => (
                    <li key={path}>
                      <code>{path}</code>
                    </li>
                  ))}
                </ul>
              </Fold>
            )}
          </section>
        ))}
      </div>
    </Fold>
  );
}

/** Why the helper is not usable, as a read-only notice above the protections. */
export function ReadOnlyNotice({ host }: { host: HostStatus }) {
  if (host.available) return null;
  return <Banner tone="warn">{sec.machine.readOnlyHelper(helperReason(host.reason) || sec.machine.helperUnavailable)}</Banner>;
}

/** The host status of the local machine; the reads of the tab share it. */
export function useHost() {
  return useQuery(hostStatusQuery());
}
