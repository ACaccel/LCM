import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { hostStatusQuery } from "../../api/security";
import type { HostAction, HostStatus, NginxLimit, Profile } from "../../api/security";
import { Disclosure } from "../../components/disclosure";
import { Async, Field } from "../../components/ui";
import { s, sec } from "../../strings";
import { HostActions, Reason } from "./host-actions";
import type { BeginHostAction } from "./host-actions";
import { Capability, HostNotConfigured, UnknownReport, number, showTime, showValue } from "./shared";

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
      <span className="meta">
        <b>{label}</b>
        {s.punct.colon}
        {about}
      </span>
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
          {host.reason || sec.unavailable}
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

/** One setting as a summary line; its form opens on "Adjust" and keeps the reason, preview, confirm flow. */
function SettingRow({
  title,
  summary,
  about,
  button = sec.ui.host.adjust,
  children,
}: {
  title: string;
  summary: string;
  about: string;
  button?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="setting-row">
      <div className="head">
        <span className="grow">
          <b>{title}</b> <span className="meta">{summary}</span>
          <span className="meta block">{about}</span>
        </span>
        <button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? sec.close : button}
        </button>
      </div>
      {open && <div className="body">{children}</div>}
    </li>
  );
}

function enabledNames(...lists: (readonly Profile[])[]): string {
  const names = lists.flat().filter((p) => p.enabled).map((p) => p.name);
  return names.length ? names.join(s.punct.list) : s.common.none;
}

function HostForms({ host }: { host: HostStatus }) {
  const [draft, setDraft] = useState(host);
  const changed = draft.effectiveDigest !== host.effectiveDigest;
  const t = sec.ui.host;
  const schedule = host.aide.schedule;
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
          <div className="stack" key={draft.effectiveDigest}>
            <fieldset className="security-fields" disabled={busy || changed}>
              <ul className="setting-list">
                <SettingRow title={t.rows.nginx} summary={t.rows.nginxSummary(host.nginx.limits.length, nginxConclusion(host).value)} about={t.rows.about.nginx}>
                  <NginxForm host={draft} begin={begin} />
                </SettingRow>
                <SettingRow
                  title={t.rows.profiles}
                  summary={t.rows.profilesSummary(enabledNames(host.audit.profiles, host.aide.profiles))}
                  about={t.rows.about.profiles}
                >
                  <div className="stack">
                    <h4>{sec.auditProfiles}</h4>
                    <ProfileForm host={draft} type="audit" begin={begin} />
                    <h4>{sec.aideProfiles}</h4>
                    <ProfileForm host={draft} type="aide" begin={begin} />
                  </div>
                </SettingRow>
                <SettingRow
                  title={sec.schedule}
                  summary={schedule ? t.rows.scheduleSummary(`${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`) : sec.unknown}
                  about={t.rows.about.schedule}
                >
                  <ScheduleForm host={draft} begin={begin} />
                </SettingRow>
                <SettingRow title={sec.scan} summary={t.rows.scanSummary(showTime(host.aide.lastRunAt))} about={t.rows.about.scan} button={t.run}>
                  <SimpleAction host={draft} action="aide.check" begin={begin} />
                </SettingRow>
                <SettingRow title={sec.baselineRequest} summary={t.rows.baselineSummary} about={t.rows.about.baseline} button={t.request}>
                  <SimpleAction host={draft} action="baseline.request" help={sec.baselineHelp} begin={begin} />
                </SettingRow>
              </ul>
            </fieldset>
          </div>
        )}
      </HostActions>
    </div>
  );
}

/** The number a number input holds, or "" while it is empty. */
const numberInput = (e: { target: HTMLInputElement }): number | "" => (e.target.value === "" ? "" : e.target.valueAsNumber);

export function ScheduleForm({ host, begin }: { host: HostStatus; begin: BeginHostAction }) {
  const [hour, setHour] = useState<number | "">(host.aide?.schedule?.hour ?? "");
  const [minute, setMinute] = useState<number | "">(host.aide?.schedule?.minute ?? "");
  const [reason, setReason] = useState("");
  return (
    <div className="stack">
      <p className="meta">{sec.scheduleHelp}</p>
      <Capability host={host} action="aide.schedule">
        {(disabled) => (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (typeof hour === "number" && typeof minute === "number") begin("aide.schedule", { hour, minute }, reason);
            }}
          >
            <div className="filters">
              <Field label={sec.hour} htmlFor="schedule-hour">
                <input id="schedule-hour" type="number" value={hour} disabled={disabled} onChange={(e) => setHour(numberInput(e))} />
              </Field>
              <Field label={sec.minute} htmlFor="schedule-minute">
                <input id="schedule-minute" type="number" value={minute} disabled={disabled} onChange={(e) => setMinute(numberInput(e))} />
              </Field>
            </div>
            <Reason id="schedule-reason" value={reason} onChange={setReason} />
            <button className="btn" disabled={disabled || !Number.isFinite(hour) || !Number.isFinite(minute) || !reason.trim()}>
              {sec.scheduleAction}
            </button>
          </form>
        )}
      </Capability>
    </div>
  );
}

export function ProfileForm({ host, type, begin }: { host: HostStatus; type: "audit" | "aide"; begin: BeginHostAction }) {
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
    <Capability host={host} action={action}>
      {(disabled) => (
        <form className="stack" onSubmit={submit}>
          <p className="meta">{sec.profileHelp}</p>
          {profiles?.length ? (
            profiles.map((profile) => (
              <label className="check" key={profile.name}>
                <input
                  type="checkbox"
                  checked={current(profile)}
                  disabled={disabled || profile.required}
                  onChange={(e) => setDrafts({ ...drafts, [profile.name]: e.target.checked })}
                />
                <code>{profile.name}</code>
                {profile.required && <span className="meta">{sec.required}</span>}
              </label>
            ))
          ) : (
            <p className="meta">{sec.noProfiles}</p>
          )}
          <Reason id={`${type}-profile-reason`} value={reason} onChange={setReason} />
          <button className="btn" disabled={disabled || !profiles?.some((profile) => !profile.required) || !reason.trim()}>
            {sec.preview}
          </button>
        </form>
      )}
    </Capability>
  );
}

export function NginxForm({ host, begin }: { host: HostStatus; begin: BeginHostAction }) {
  const [limits, setLimits] = useState<NginxLimit[]>(() => host.nginx?.limits?.map((limit) => ({ ...limit })) ?? []);
  const [reason, setReason] = useState("");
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
    <div className="stack">
      <p className="meta">{sec.nginxHelp}</p>
      <Capability host={host} action="nginx.configure">
        {(disabled) => (
          <form className="stack" onSubmit={submit}>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{sec.category}</th>
                    <th>{sec.rate}</th>
                    <th>{sec.burst}</th>
                    <th>{sec.connections}</th>
                  </tr>
                </thead>
                <tbody>
                  {limits.map((limit, index) => (
                    <tr key={limit.category}>
                      <td>
                        <code>{limit.category}</code>
                      </td>
                      <td>
                        <input
                          aria-label={`${limit.category} ${sec.rate}`}
                          value={limit.rate}
                          disabled={disabled}
                          onChange={(e) => update(index, { rate: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          aria-label={`${limit.category} ${sec.burst}`}
                          value={limit.burst}
                          disabled={disabled}
                          onChange={(e) => update(index, { burst: e.target.valueAsNumber })}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          aria-label={`${limit.category} ${sec.connections}`}
                          value={limit.connections}
                          disabled={disabled}
                          onChange={(e) => update(index, { connections: e.target.valueAsNumber })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!limits.length && <p className="meta">{sec.unknown}</p>}
            <Reason id="nginx-reason" value={reason} onChange={setReason} />
            <button className="btn" disabled={disabled || !complete || !reason.trim()}>
              {sec.preview}
            </button>
          </form>
        )}
      </Capability>
    </div>
  );
}

function SimpleAction({
  host,
  action,
  help,
  begin,
}: {
  host: HostStatus;
  action: "aide.check" | "baseline.request";
  help?: string;
  begin: BeginHostAction;
}) {
  const [reason, setReason] = useState("");
  return (
    <div className="stack">
      {help && <p className="meta">{help}</p>}
      <Capability host={host} action={action}>
        {(disabled) => (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              begin(action, {}, reason);
            }}
          >
            <Reason id={`${action}-reason`} value={reason} onChange={setReason} />
            <button className="btn" disabled={disabled || !reason.trim()}>
              {sec.preview}
            </button>
          </form>
        )}
      </Capability>
    </div>
  );
}
