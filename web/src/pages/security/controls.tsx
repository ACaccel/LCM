import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { hostStatusQuery } from "../../api/security";
import type { Category, HostAction, HostStatus, NginxLimit, Profile } from "../../api/security";
import { Disclosure } from "../../components/disclosure";
import { Async, Field } from "../../components/ui";
import { s, sec, secLabels } from "../../strings";
import { HostActions, Reason } from "./host-actions";
import type { BeginHostAction } from "./host-actions";
import { HostNotConfigured, UnknownReport, blockedReason, helperReason, number, showTime, showValue } from "./shared";

/** The host control tab: conclusions first, then the rules, scans and schedule the helper can change. */
export function SecurityHost() {
  const q = useQuery(hostStatusQuery());
  return <Async q={q}>{(host) => (host.configured ? <HostView host={host} /> : <HostNotConfigured />)}</Async>;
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

/** Whether the ingress only observes or also limits requests. */
export function nginxConclusion(host: HostStatus): Conclusion {
  const t = sec.ui.host;
  const mode = host.nginx.mode;
  if (!mode) return { dot: "idle", value: sec.unknown, help: t.notReported };
  if (host.nginx.dryRunOnly || mode === "dry-run") return { dot: "idle", value: t.nginxObserve, help: t.nginxObserveHelp };
  return { dot: "ok", value: t.nginxEnforce, help: t.nginxEnforceHelp };
}

function ConclusionCard({ label, about, conclusion }: { label: string; about: string; conclusion: Conclusion }) {
  return (
    <div className="conclusion">
      <span className="conclusion-label">{label}</span>
      <span className="meta">{about}</span>
      <b>
        <span className={`dot d-${conclusion.dot}`} aria-hidden="true" /> {conclusion.value}
      </b>
      {conclusion.help && <span className="meta">{conclusion.help}</span>}
    </div>
  );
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

/** One line for all collection sources; only the ones with a problem open up. */
function CollectionLine({ host }: { host: HostStatus }) {
  const t = sec.ui.host;
  const entries = Object.entries(host.collector.health);
  const problems = entries.filter(([, entry]) => isProblem(entry));
  const observed = host.collector.observedAt ? t.collected(showTime(host.collector.observedAt)) : "";
  if (entries.length === 0) {
    return (
      <p className="collection-line">
        <span className="dot d-idle" aria-hidden="true" /> {t.collectionNone}
      </p>
    );
  }
  const head =
    problems.length === 0 ? (
      <>
        <span className="ck" aria-hidden="true">
          ✓
        </span>
        <span className="grow">{t.collectionOk(entries.length)}</span>
      </>
    ) : (
      <>
        <span className="dot d-warn" aria-hidden="true" />
        <span className="grow">{t.collectionProblems(problems.length, entries.length)}</span>
      </>
    );
  if (problems.length === 0) {
    return (
      <p className="collection-line">
        {head}
        <span className="meta">{observed}</span>
      </p>
    );
  }
  return (
    <details className="collection-line">
      <summary>
        {head}
        <span className="meta">{observed}</span>
      </summary>
      <ul>
        {problems.map(([key]) => (
          <li key={key}>{describeHealth(key)}</li>
        ))}
      </ul>
      <p className="meta">{t.collectionHelp}</p>
    </details>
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
      <div className="conclusions">
        <ConclusionCard label={sec.audit} about={sec.ui.host.about.audit} conclusion={auditConclusion(host)} />
        <ConclusionCard label={sec.aide} about={sec.ui.host.about.aide} conclusion={aideConclusion(host)} />
        <ConclusionCard label={sec.nginx} about={sec.ui.host.about.nginx} conclusion={nginxConclusion(host)} />
      </div>
      {host.collector.deliveryError && <p className="banner error">{host.collector.deliveryError}</p>}
      <CollectionLine host={host} />
      <HostForms host={host} />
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

/** Each collection source in words with its state. */
function HealthTable({ value }: { value: HostStatus["collector"]["health"] }) {
  const entries = Object.entries(value);
  if (entries.length === 0) return <UnknownReport value={value} />;
  const t = sec.ui.host;
  return (
    <details>
      <summary>{sec.collectionHealth}</summary>
      <ul className="plain-list">
        {entries.map(([key, entry]) => (
          <li key={key}>
            <span className={`dot d-${isProblem(entry) ? "warn" : "ok"}`} aria-hidden="true" /> {describeHealth(key)}{" "}
            <span className="meta">
              ({isProblem(entry) ? t.healthState.problem : t.healthState.ok} · <code>{key}</code>)
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function HostTechnical({ host }: { host: HostStatus }) {
  const g = sec.ui.host.groups;
  return (
    <div className="stack">
      <h4>{g.audit}</h4>
      <dl className="kv">
        <dt>{sec.rulesLoaded}</dt>
        <dd>{showValue(host.audit.rulesLoaded)}</dd>
        <dt>{sec.lost}</dt>
        <dd>{number(host.audit.lost)}</dd>
        <dt>{sec.backlog}</dt>
        <dd>{number(host.audit.backlog)}</dd>
      </dl>
      <h4>{g.aide}</h4>
      <dl className="kv">
        <dt>{sec.lastRun}</dt>
        <dd>{showTime(host.aide.lastRunAt)}</dd>
        <dt>{sec.report}</dt>
        <dd>{host.aide.reportSummary || sec.unknown}</dd>
        <dt>{sec.baseline}</dt>
        <dd>{showTime(host.aide.baselineCreatedAt)}</dd>
        <dt>{sec.baselineDigest}</dt>
        <dd>
          <code>{host.aide.baselineDigest || sec.unknown}</code>
        </dd>
      </dl>
      <Targets value={host.aide.targets} />
      <h4>{g.nginx}</h4>
      <dl className="kv">
        <dt>{sec.ui.host.observeOnly}</dt>
        <dd>{showValue(host.nginx.dryRunOnly)}</dd>
        <dt>{sec.r11}</dt>
        <dd>{showValue(host.nginx.r11Approved)}</dd>
      </dl>
      <h4>{g.collector}</h4>
      <dl className="kv">
        <dt>{sec.queue}</dt>
        <dd>{number(host.collector.queued)}</dd>
        <dt>{sec.dropped}</dt>
        <dd>{number(host.collector.dropped)}</dd>
        <dt>{sec.lastDelivery}</dt>
        <dd>{showTime(host.collector.lastDelivery)}</dd>
      </dl>
      <HealthTable value={host.collector.health} />
      <h4>{g.identity}</h4>
      <dl className="kv">
        <dt>{sec.ui.machineId}</dt>
        <dd>
          <code>{host.machineId || sec.unknown}</code>
        </dd>
        <dt>{sec.digest}</dt>
        <dd>
          <code>{host.effectiveDigest || sec.unknown}</code>
        </dd>
      </dl>
    </div>
  );
}

/**
 * One setting as a summary line. Its form opens on the row's button; a row the
 * helper refuses says why instead, and a row without a form has no button.
 */
function SettingRow({
  title,
  summary,
  about,
  blocked = "",
  button = sec.ui.host.adjust,
  children,
}: {
  title: string;
  summary: string;
  about?: string;
  blocked?: string;
  button?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="setting-row">
      <div className="head">
        <span className="grow">
          <b>{title}</b> <span className="meta">{summary}</span>
          {about && <span className="meta block">{about}</span>}
          {blocked && <span className="meta block warn-text">{blocked}</span>}
        </span>
        {children && (
          <button type="button" className="btn small" aria-expanded={open} disabled={Boolean(blocked) && !open} onClick={() => setOpen(!open)}>
            {open ? sec.close : button}
          </button>
        )}
      </div>
      {open && children && <div className="body">{children}</div>}
    </li>
  );
}

const names = (list: readonly Profile[]) =>
  list
    .filter((p) => p.enabled)
    .map((p) => p.name)
    .join(s.punct.list) || s.common.none;
const hasOptional = (list: readonly Profile[]) => list.some((p) => !p.required);

function HostForms({ host }: { host: HostStatus }) {
  const [draft, setDraft] = useState(host);
  const changed = draft.effectiveDigest !== host.effectiveDigest;
  const t = sec.ui.host;
  const schedule = host.aide.schedule;
  // Without the helper the banner above already says why; rows only stay closed.
  const why = (action: HostAction) => (host.available ? blockedReason(host, action) : "");
  const off = (action: HostAction) => Boolean(blockedReason(host, action));
  const profileTypes = (["audit", "aide"] as const).filter((type) => hasOptional(host[type].profiles));
  return (
    <div className="stack">
      {changed && (
        <p className="banner warn">
          {sec.conflict}
          <button type="button" className="btn small" onClick={() => setDraft(host)}>
            {sec.refresh}
          </button>
        </p>
      )}
      <HostActions host={host}>
        {(begin, busy) => (
          <fieldset className="security-fields" disabled={busy || changed} key={draft.effectiveDigest}>
            <ul className="setting-list">
              <SettingRow
                title={t.rows.nginx}
                summary={t.rows.nginxSummary(host.nginx.limits.length, nginxConclusion(host).value)}
                blocked={why("nginx.configure")}
              >
                {!off("nginx.configure") && <NginxForm host={draft} begin={begin} />}
              </SettingRow>
              <SettingRow
                title={t.rows.profiles}
                summary={t.rows.profilesSummary(names(host.audit.profiles), names(host.aide.profiles))}
                about={profileTypes.length ? t.rows.about.profiles : t.rows.about.profilesFixed}
              >
                {profileTypes.length > 0 && (
                  <div className="profile-forms">
                    {profileTypes.map((type) => (
                      <ProfileForm key={type} host={draft} type={type} begin={begin} disabled={off(`${type}.profile`)} />
                    ))}
                  </div>
                )}
              </SettingRow>
              <SettingRow
                title={sec.schedule}
                summary={schedule ? t.rows.scheduleSummary(`${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`) : sec.unknown}
                blocked={why("aide.schedule")}
              >
                {!off("aide.schedule") && <ScheduleForm host={draft} begin={begin} />}
              </SettingRow>
              <SettingRow title={sec.scan} summary={t.rows.scanSummary(showTime(host.aide.lastRunAt))} blocked={why("aide.check")} button={t.run}>
                {!off("aide.check") && <SimpleAction action="aide.check" begin={begin} />}
              </SettingRow>
              <SettingRow
                title={sec.baselineRequest}
                summary={t.rows.baselineSummary}
                about={t.rows.about.baseline}
                blocked={why("baseline.request")}
                button={t.request}
              >
                {!off("baseline.request") && <SimpleAction action="baseline.request" begin={begin} />}
              </SettingRow>
            </ul>
          </fieldset>
        )}
      </HostActions>
    </div>
  );
}

/** The number a number input holds, or "" while it is empty. */
const numberInput = (e: { target: HTMLInputElement }): number | "" => (e.target.value === "" ? "" : e.target.valueAsNumber);

/** The reason every host change carries, next to the button that previews it. */
function Submit({ id, reason, onReason, label, ready }: { id: string; reason: string; onReason: (v: string) => void; label: string; ready: boolean }) {
  return (
    <div className="setting-submit">
      <Reason id={id} value={reason} onChange={onReason} />
      <button className="btn primary" disabled={!ready || !reason.trim()}>
        {label}
      </button>
    </div>
  );
}

export function ScheduleForm({ host, begin }: { host: HostStatus; begin: BeginHostAction }) {
  const [hour, setHour] = useState<number | "">(host.aide?.schedule?.hour ?? "");
  const [minute, setMinute] = useState<number | "">(host.aide?.schedule?.minute ?? "");
  const [reason, setReason] = useState("");
  return (
    <form
      className="setting-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (typeof hour === "number" && typeof minute === "number") begin("aide.schedule", { hour, minute }, reason);
      }}
    >
      <div className="setting-submit">
        <Field label={sec.hour} htmlFor="schedule-hour">
          <input id="schedule-hour" className="num-input" type="number" min={0} max={23} value={hour} onChange={(e) => setHour(numberInput(e))} />
        </Field>
        <Field label={sec.minute} htmlFor="schedule-minute">
          <input id="schedule-minute" className="num-input" type="number" min={0} max={59} value={minute} onChange={(e) => setMinute(numberInput(e))} />
        </Field>
      </div>
      <Submit
        id="schedule-reason"
        reason={reason}
        onReason={setReason}
        label={sec.scheduleAction}
        ready={Number.isFinite(hour) && Number.isFinite(minute)}
      />
    </form>
  );
}

export function ProfileForm({ host, type, begin, disabled = false }: { host: HostStatus; type: "audit" | "aide"; begin: BeginHostAction; disabled?: boolean }) {
  const profiles = type === "audit" ? host.audit?.profiles : host.aide?.profiles;
  const action: HostAction = `${type}.profile`;
  const [drafts, setDrafts] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const current = (profile: Profile) => (profile.required ? profile.enabled : (drafts[profile.name] ?? profile.enabled));
  function submit(e: FormEvent) {
    e.preventDefault();
    if (profiles?.length) begin(action, { profiles: profiles.map((profile) => ({ name: profile.name, enabled: current(profile) })) }, reason);
  }
  return (
    <form className="setting-form" onSubmit={submit}>
      <fieldset className="profile-choice" disabled={disabled}>
        <legend>{type === "audit" ? sec.auditProfiles : sec.aideProfiles}</legend>
        {profiles?.map((profile) => (
          <label className="check" key={profile.name}>
            <input
              type="checkbox"
              checked={current(profile)}
              disabled={profile.required}
              onChange={(e) => setDrafts({ ...drafts, [profile.name]: e.target.checked })}
            />
            <code>{profile.name}</code>
            {profile.required && <span className="meta">{sec.required}</span>}
          </label>
        ))}
      </fieldset>
      <Submit id={`${type}-profile-reason`} reason={reason} onReason={setReason} label={sec.preview} ready={!disabled} />
    </form>
  );
}

export function NginxForm({ host, begin }: { host: HostStatus; begin: BeginHostAction }) {
  const [limits, setLimits] = useState<NginxLimit[]>(() => host.nginx?.limits?.map((limit) => ({ ...limit })) ?? []);
  const [reason, setReason] = useState("");
  const l = sec.ui.host.limit;
  // Ranges and the rate format are checked by the preview; here only complete input is required.
  const complete =
    limits.length > 0 &&
    limits.every((limit) => limit.rate.trim() !== "" && Number.isFinite(limit.burst) && Number.isFinite(limit.connections));
  function update(index: number, patch: Partial<NginxLimit>) {
    setLimits((previous) => previous.map((limit, i) => (i === index ? { ...limit, ...patch } : limit)));
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (complete) begin("nginx.configure", { limits }, reason);
  }
  return (
    <form className="setting-form" onSubmit={submit}>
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
                <td>
                  <code>{secLabels.category[limit.category as Category] ?? limit.category}</code>
                </td>
                <td>
                  <input aria-label={`${limit.category} ${l.rate}`} value={limit.rate} placeholder="10r/s" onChange={(e) => update(index, { rate: e.target.value })} />
                </td>
                <td>
                  <input
                    type="number"
                    aria-label={`${limit.category} ${l.burst}`}
                    value={limit.burst}
                    onChange={(e) => update(index, { burst: e.target.valueAsNumber })}
                  />
                </td>
                <td>
                  <input
                    type="number"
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
      {!limits.length && <p className="meta">{sec.unknown}</p>}
      <Submit id="nginx-reason" reason={reason} onReason={setReason} label={sec.preview} ready={complete} />
    </form>
  );
}

function SimpleAction({ action, begin }: { action: "aide.check" | "baseline.request"; begin: BeginHostAction }) {
  const [reason, setReason] = useState("");
  return (
    <form
      className="setting-form"
      onSubmit={(e) => {
        e.preventDefault();
        begin(action, {}, reason);
      }}
    >
      <Submit id={`${action}-reason`} reason={reason} onReason={setReason} label={sec.preview} ready />
    </form>
  );
}
