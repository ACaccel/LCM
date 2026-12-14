import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { hostStatusQuery } from "../../api/security";
import type { Category, HostAction, HostSettings, HostStatus, NginxLimit, Profile } from "../../api/security";
import { Dialog } from "../../components/dialog";
import { Disclosure } from "../../components/disclosure";
import { Card, CardGrid, Facts, Line, Lines, StateLine } from "../../components/layout-blocks";
import type { LineControl } from "../../components/layout-blocks";
import { Async, Field } from "../../components/ui";
import { s, sec, secLabels } from "../../strings";
import { HostActions, Reason } from "./host-actions";
import type { BeginHostAction } from "./host-actions";
import { HostNotConfigured, MutationError, UnknownReport, blockedReason, helperReason, number, showTime, showValue, useMachineNames } from "./shared";

/** The host control tab: conclusions first, then the rules, scans and schedule the helper can change. */
export function SecurityHost() {
  const q = useQuery(hostStatusQuery());
  const machines = useMachineNames();
  return (
    <Async q={q}>
      {(host) =>
        host.configured ? (
          <div className="stack">
            {machines.several && <p className="meta">{sec.ui.host.ofMachine(machines.name(host.machineId) ?? host.machineId)}</p>}
            <HostView host={host} />
          </div>
        ) : (
          <HostNotConfigured />
        )
      }
    </Async>
  );
}

type Dot = "ok" | "warn" | "bad" | "idle";

interface Conclusion {
  dot: Dot;
  value: string;
  help: string;
}

/** What auditd reports, as the answer to "is auditing working". */
export function auditConclusion(host: HostStatus): Conclusion {
  const t = sec.ui.host;
  const audit = host.audit;
  if (audit.enabled === null) return { dot: "idle", value: sec.unknown, help: t.notReported };
  if (audit.enabled === 0 || audit.rulesLoaded === false) return { dot: "bad", value: t.problem, help: t.auditDisabled };
  if (audit.lost) return { dot: "warn", value: t.auditLostValue, help: t.auditLost(audit.lost) };
  return { dot: "ok", value: t.ok, help: audit.enabled === 2 ? t.auditOkLocked : t.auditOk };
}

/** The last AIDE comparison and when the next one runs. */
export function aideConclusion(host: HostStatus): Conclusion {
  const t = sec.ui.host;
  const next = host.aide.nextRunAt ? t.nextCheck(showTime(host.aide.nextRunAt)) : "";
  switch (host.aide.result) {
    case "clean":
      return { dot: "ok", value: t.aideClean, help: next };
    case "changed":
      return { dot: "warn", value: t.aideChanged, help: next };
    case "error":
      return { dot: "bad", value: t.aideError, help: next };
    case "baseline-missing":
      return { dot: "warn", value: t.aideNoBaseline, help: next };
    default:
      return { dot: "idle", value: t.aideNever, help: next };
  }
}

export type LimitMode = "enforced" | "observing" | "unknown";

/** Whether the ingress limits requests or only observes them; unknown while the host does not say. */
export function limitMode(host: HostStatus | undefined): LimitMode {
  const mode = host?.configured ? host.nginx.mode : undefined;
  if (!host || !mode) return "unknown";
  return host.nginx.dryRunOnly || mode === "dry-run" ? "observing" : "enforced";
}

/** Whether the ingress only observes or also limits requests. */
export function nginxConclusion(host: HostStatus): Conclusion {
  const t = sec.ui.host;
  switch (limitMode(host)) {
    case "unknown":
      return { dot: "idle", value: sec.unknown, help: t.notReported };
    case "observing":
      return { dot: "idle", value: t.nginxObserve, help: t.nginxObserveHelp };
    default:
      return { dot: "ok", value: t.nginxEnforce, help: t.nginxEnforceHelp };
  }
}

const isProblem = (entry: unknown): boolean => typeof entry === "object" && entry !== null && (entry as { problem?: unknown }).problem === true;

/** A collector health key such as `backlog:audit`, in words. */
export function describeHealth(key: string): string {
  const t = sec.ui.host;
  const fixed = t.healthKeys[key];
  if (fixed) return fixed;
  const [kind = "", ...rest] = key.split(":");
  const describe = t.healthKinds[kind];
  return describe ? describe(rest.join(":")) : key;
}

type Advice = keyof typeof sec.ui.host.advice;

/** What to do about a collection problem: one-time gaps clear by themselves, the rest points at the collector service or auditd. */
export function healthAdvice(key: string): Advice {
  const kind = key.split(":")[0] ?? "";
  if (key.startsWith("audit:")) return "audit";
  if (["input", "read", "stale", "missing", "backlog"].includes(kind)) return "service";
  return "transient";
}

/**
 * The data collection, as a strip above the protections it feeds and not as a
 * fourth one: the collector reads the audit, AIDE and Nginx records and sends
 * them to LCM, so its problems mean data may be missing, not that a protection
 * failed. Every source with a problem is listed openly with what to do; the
 * sources themselves are one click away.
 */
function CollectionStrip({ host }: { host: HostStatus }) {
  const t = sec.ui.host;
  const entries = Object.entries(host.collector.health);
  const problems = entries.filter(([, entry]) => isProblem(entry));
  const state =
    entries.length === 0
      ? { dot: "idle" as const, value: t.collectionNone }
      : problems.length === 0
        ? { dot: "ok" as const, value: t.collectionOk(entries.length) }
        : { dot: "warn" as const, value: t.collectionProblems(problems.length, entries.length) };
  return (
    <section className="collect-strip" aria-label={t.collection}>
      <StateLine tone={state.dot} value={`${t.collection}${s.punct.colon}${state.value}`} help={host.collector.observedAt ? t.collected(showTime(host.collector.observedAt)) : undefined} />
      <p className="meta">{t.collectorAbout}</p>
      {problems.length > 0 && (
        <ul className="collector-problems">
          {problems.map(([key]) => (
            <li key={key}>
              <span>{describeHealth(key)}</span>
              <span className="meta block">{t.advice[healthAdvice(key)]}</span>
            </li>
          ))}
        </ul>
      )}
      <SourceList value={host.collector.health} />
    </section>
  );
}

function HostView({ host }: { host: HostStatus }) {
  return (
    <div className="stack">
      {!host.available && (
        <p className="banner warn">
          {sec.readOnly}
          {s.punct.colon}
          {helperReason(host.reason) || sec.unavailable}
        </p>
      )}
      {host.collector.deliveryError && <p className="banner error">{host.collector.deliveryError}</p>}
      <HostActions host={host}>{(begin, busy) => <HostPanels host={host} begin={begin} busy={busy} />}</HostActions>
      <Disclosure>
        <HostTechnical host={host} />
      </Disclosure>
    </div>
  );
}

/** The paths AIDE compares, closed behind their count. */
function Targets({ value }: { value: string[] | null }) {
  if (!value?.length) return <UnknownReport value={value} />;
  return (
    <details>
      <summary>
        {sec.targets} <span className="meta">{sec.ui.host.targetCount(value.length)}</span>
      </summary>
      <ul className="plain-list security-report">
        {value.map((path) => (
          <li key={path}>
            <code>{path}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Every collection source with its state, one click away. The problems are
 * already listed in words above; here each source is only its key and a word.
 */
function SourceList({ value }: { value: HostStatus["collector"]["health"] }) {
  const entries = Object.entries(value);
  if (entries.length === 0) return null;
  const t = sec.ui.host;
  return (
    <details>
      <summary>{sec.collectionHealth}</summary>
      <ul className="source-list">
        {entries.map(([key, entry]) => (
          <li key={key}>
            <span className={`dot ${isProblem(entry) ? "d-warn" : "d-ok"}`} aria-hidden="true" /> <code>{key}</code> <span className="meta">{isProblem(entry) ? t.problem : t.ok}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Raw values grouped per component, each group a card, so the details use the page's width. */
function HostTechnical({ host }: { host: HostStatus }) {
  const g = sec.ui.host.groups;
  const code = (value: string | null | undefined) => <code>{value || sec.unknown}</code>;
  return (
    <CardGrid min={320}>
      <Card title={g.audit}>
        <Facts
          items={[
            { label: sec.rulesLoaded, value: showValue(host.audit.rulesLoaded) },
            { label: sec.lost, value: number(host.audit.lost) },
            { label: sec.backlog, value: number(host.audit.backlog) },
          ]}
        />
      </Card>
      <Card title={g.aide}>
        <Facts
          items={[
            { label: sec.lastRun, value: showTime(host.aide.lastRunAt) },
            { label: sec.baseline, value: showTime(host.aide.baselineCreatedAt) },
            { label: sec.report, value: host.aide.reportSummary || sec.unknown },
            { label: sec.baselineDigest, value: code(host.aide.baselineDigest) },
          ]}
        />
        <Targets value={host.aide.targets} />
      </Card>
      <Card title={g.nginx}>
        <Facts
          items={[
            { label: sec.ui.host.observeOnly, value: showValue(host.nginx.dryRunOnly) },
            { label: sec.r11, value: showValue(host.nginx.r11Approved) },
          ]}
        />
      </Card>
      <Card title={g.collector}>
        <Facts
          items={[
            { label: sec.queue, value: number(host.collector.queued) },
            { label: sec.dropped, value: number(host.collector.dropped) },
            { label: sec.lastDelivery, value: showTime(host.collector.lastDelivery) },
          ]}
        />
      </Card>
      <Card title={g.identity}>
        <Facts
          items={[
            { label: sec.ui.machineId, value: code(host.machineId) },
            { label: sec.digest, value: code(host.effectiveDigest) },
          ]}
        />
      </Card>
    </CardGrid>
  );
}

/** A protection component: what it does, whether it works, and its settings. */
function Panel({ label, about, conclusion, children }: { label: string; about: string; conclusion: Conclusion; children: ReactNode }) {
  return (
    <Card title={label} about={about} state={<StateLine tone={conclusion.dot} value={conclusion.value} help={conclusion.help} />}>
      <Lines>{children}</Lines>
    </Card>
  );
}

const names = (list: readonly Profile[]) =>
  list
    .filter((p) => p.enabled)
    .map((p) => p.name)
    .join(s.punct.list) || s.common.none;
const hasOptional = (list: readonly Profile[]) => list.some((p) => !p.required);
const clock = (hour: number, minute: number) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

interface Editing {
  action: HostAction;
  snapshot: HostStatus;
}

function HostPanels({ host, begin, busy }: { host: HostStatus; begin: BeginHostAction; busy: boolean }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const t = sec.ui.host;
  // Without the helper the banner above already says why, so lines carry no buttons.
  const control = (action: HostAction, label: string): LineControl | undefined => {
    if (!host.available) return undefined;
    const refused = blockedReason(host, action);
    return refused ? { refused } : { label, disabled: busy, onClick: () => setEditing({ action, snapshot: host }) };
  };
  // Required profiles cannot change: a list without optional ones has nothing to offer or explain.
  const profiles = (type: "audit" | "aide"): LineControl | undefined =>
    hasOptional(host[type].profiles) ? control(`${type}.profile`, t.change) : undefined;
  const schedule = host.aide.schedule;
  return (
    <div className="stack">
      <CollectionStrip host={host} />
      <div className="host-cards">
        <CardGrid min={300}>
          <Panel label={sec.audit} about={t.about.audit} conclusion={auditConclusion(host)}>
            <Line label={t.lines.profiles} value={names(host.audit.profiles)} control={profiles("audit")} />
          </Panel>
          <Panel label={sec.aide} about={t.about.aide} conclusion={aideConclusion(host)}>
            <Line label={t.lines.schedule} value={schedule ? t.scheduleValue(clock(schedule.hour, schedule.minute)) : sec.unknown} control={control("aide.schedule", t.change)} />
            <Line label={t.lines.lastCheck} value={showTime(host.aide.lastRunAt)} control={control("aide.check", t.checkNow)} />
            <Line label={t.lines.profiles} value={names(host.aide.profiles)} control={profiles("aide")} />
            <Line label={t.lines.baseline} value={showTime(host.aide.baselineCreatedAt)} control={control("baseline.request", t.requestUpdate)} />
          </Panel>
          <Panel label={sec.nginx} about={t.about.nginx} conclusion={nginxConclusion(host)}>
            <Line label={t.lines.limits} value={t.limitsValue(host.nginx.limits.length)} control={control("nginx.configure", t.adjust)} />
          </Panel>
        </CardGrid>
      </div>
      {editing && <EditorDialog {...editing} host={host} begin={begin} onClose={() => setEditing(null)} />}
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
 * The editor of one host action in a dialog. It closes once the preview is
 * ready, which opens the review dialog; a failed preview stays here with the
 * input intact.
 */
function EditorDialog({ action, snapshot, host, begin, onClose }: Editing & { host: HostStatus; begin: BeginHostAction; onClose: () => void }) {
  const formId = useId();
  const [settings, setSettings] = useState<HostSettings | null>(() => initialSettings(action, snapshot));
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const conflict = host.effectiveDigest !== snapshot.effectiveDigest;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!settings || !reason.trim() || conflict) return;
    setPending(true);
    const failure = await begin(action, settings, reason);
    setPending(false);
    if (failure) setError(failure);
    else onClose();
  }
  return (
    <Dialog
      title={sec.ui.host.titles[action]}
      onClose={onClose}
      pending={pending}
      dirty={reason !== ""}
      footer={
        <>
          <button className="btn" type="button" disabled={pending} onClick={onClose}>
            {sec.cancel}
          </button>
          <button className="btn primary" type="submit" form={formId} disabled={pending || conflict || !settings || !reason.trim()}>
            {sec.preview}
          </button>
        </>
      }
    >
      <form id={formId} className="setting-form" onSubmit={(e) => void submit(e)}>
        {conflict && <p className="banner warn">{sec.conflict}</p>}
        {action === "aide.schedule" && <ScheduleFields host={snapshot} onChange={setSettings} />}
        {(action === "audit.profile" || action === "aide.profile") && (
          <ProfileFields profiles={action === "audit.profile" ? snapshot.audit.profiles : snapshot.aide.profiles} onChange={setSettings} />
        )}
        {action === "nginx.configure" && <NginxFields host={snapshot} onChange={setSettings} />}
        {action === "baseline.request" && <p>{sec.ui.host.baselineNote}</p>}
        <Reason id={`${formId}-reason`} value={reason} onChange={setReason} />
        <MutationError error={error} />
      </form>
    </Dialog>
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
    <div className="inline-fields">
      <Field label={sec.hour} htmlFor="schedule-hour">
        <input id="schedule-hour" className="num-input" type="number" min={0} max={23} value={hour} onChange={(e) => update(numberInput(e), minute)} />
      </Field>
      <Field label={sec.minute} htmlFor="schedule-minute">
        <input id="schedule-minute" className="num-input" type="number" min={0} max={59} value={minute} onChange={(e) => update(hour, numberInput(e))} />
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
    <div className="profile-choice">
      {profiles.map((profile) => (
        <label className="check" key={profile.name}>
          <input
            type="checkbox"
            checked={enabled[profile.name] ?? profile.enabled}
            disabled={profile.required}
            onChange={(e) => toggle(profile.name, e.target.checked)}
          />
          <code>{profile.name}</code>
          {profile.required && <span className="meta">{sec.required}</span>}
        </label>
      ))}
    </div>
  );
}

function NginxFields({ host, onChange }: { host: HostStatus; onChange: OnSettings }) {
  const [limits, setLimits] = useState<NginxLimit[]>(() => host.nginx.limits.map((limit) => ({ ...limit })));
  const l = sec.ui.host.limit;
  function update(index: number, patch: Partial<NginxLimit>) {
    const next = limits.map((limit, i) => (i === index ? { ...limit, ...patch } : limit));
    setLimits(next);
    // Ranges and the rate format are checked by the preview; here only complete input is required.
    const complete = next.every((limit) => limit.rate.trim() !== "" && Number.isFinite(limit.burst) && Number.isFinite(limit.connections));
    onChange(complete ? { limits: next } : null);
  }
  return (
    <div className="table-wrap">
      <table className="table compact">
        <thead>
          <tr>
            <th>{sec.category}</th>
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
                <input
                  type="number"
                  className="num-input"
                  aria-label={`${limit.category} ${l.burst}`}
                  value={limit.burst}
                  onChange={(e) => update(index, { burst: e.target.valueAsNumber })}
                />
              </td>
              <td>
                <input
                  type="number"
                  className="num-input"
                  aria-label={`${limit.category} ${l.connections}`}
                  value={limit.connections}
                  onChange={(e) => update(index, { connections: e.target.valueAsNumber })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
