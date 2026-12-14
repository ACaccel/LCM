import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { client, unwrap, yamlBody } from "../api/client";
import { agentQuery, qk } from "../api/queries";
import { Dialog } from "../components/dialog";
import { useToast } from "../components/toast";
import { Banner } from "../components/banner";
import { Fold } from "../components/fold";
import { StateLine } from "../components/layout-blocks";
import { StatusBadge } from "../components/status-badge";
import type { StatusTone } from "../components/status-badge";
import { ErrorBox, Field, Spinner } from "../components/ui";
import { IssueList } from "../components/validation";
import { ADD_TYPES, canPlan, emptyForm, optionalItems, summaryFacts, toDraft, TYPE_KINDS, typeOf } from "../lib/onboarding";
import type { AddType, Form, Kind } from "../lib/onboarding";
import { s } from "../strings";
import { agentView, enrollMachine, JoinCommand } from "./resource/machine/agent";
import { GrantsView, itemName } from "./resource/grants";
import type { OnboardingPlan } from "../api/types";

type Step = "type" | "details" | "review" | "join";
const STEPS: readonly Step[] = ["type", "details", "review"];

type TextKey = {
  [K in keyof Form]: Form[K] extends string ? K : never;
}[keyof Form];

interface FieldText {
  label: string;
  hint?: string;
}

const FIELD = s.onboard.field as Record<string, FieldText>;

/** Columns a field takes of the form's twelve; on a phone every field takes the whole row. */
type Span = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 12;

/**
 * The wizard that adds a resource: the type, how to add it with its details,
 * then a review of the documents and of what the host must grant. Everything
 * shown in the review comes from the server's plan; creating the resource
 * never changes a host grant, so the review ends with the command root runs.
 * Another machine has one more step: the join command to run on it.
 */
export function AddResourceDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>("type");
  const [form, setForm] = useState<Form>(emptyForm("managed"));
  const [joining, setJoining] = useState<{ name: string; security: boolean } | null>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();

  const plan = useMutation({
    mutationFn: () => unwrap(client.POST("/onboarding/plan", { body: toDraft(form) })),
  });
  const create = useMutation({
    mutationFn: async () => {
      let created = form.name.trim();
      for (const doc of plan.data?.documents ?? []) {
        created = (await unwrap(client.POST("/resources", { body: doc.yaml as never, ...yamlBody }))).name;
      }
      return created;
    },
    onSuccess: (name) => {
      void qc.invalidateQueries({ queryKey: qk.resourcesAll() });
      toast.success(s.resources.created);
      if (form.kind === "machine" && form.remote) {
        setJoining({ name, security: form.items.includes("security") });
        setStep("join");
        return;
      }
      onClose();
      void navigate(`/resources/${encodeURIComponent(name)}`);
    },
  });

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const pickKind = (kind: Kind) => setForm((f) => ({ ...emptyForm(kind), name: f.name }));
  const pickType = (type: AddType) => {
    if (typeOf(form.kind) !== type) pickKind(TYPE_KINDS[type][0] ?? "managed");
  };
  const goReview = () => {
    create.reset();
    setStep("review");
    plan.mutate();
  };

  const valid = plan.data?.validation.valid ?? false;
  const steps = form.kind === "machine" && form.remote ? [...STEPS, "join" as const] : STEPS;
  const index = steps.indexOf(step);
  const joined = step === "join";
  const kindWords = {
    kind: form.kind === "machine" ? (form.remote ? s.onboard.kind.remoteMachine.title : s.onboard.kind.machine.title) : s.onboard.kind[form.kind].title,
    adapter: s.onboard.adapter[form.adapter],
    scope: s.onboard.scope[form.scope],
    delivery: s.onboard.delivery[form.delivery],
    journal: s.onboard.yes,
  };
  const open = (name: string) => {
    onClose();
    void navigate(`/resources/${encodeURIComponent(name)}/config`);
  };
  return (
    <Dialog
      title={s.onboard.title}
      wide
      onClose={onClose}
      dirty={!joined && (form.name !== "" || step !== "type")}
      pending={create.isPending}
      footer={
        <>
          {step !== "type" && !joined && (
            <button
              type="button"
              className="btn push-left"
              onClick={() => {
                plan.reset();
                setStep(steps[index - 1] ?? "type");
              }}
            >
              {s.common.back}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            {joined ? s.common.close : s.common.cancel}
          </button>
          {joining && joined && (
            <button type="button" className="btn primary" onClick={() => open(joining.name)}>
              {s.agent.join.open}
            </button>
          )}
          {step === "type" && (
            <button type="button" className="btn primary" onClick={() => setStep("details")}>
              {s.common.next}
            </button>
          )}
          {step === "details" && (
            <button type="button" className="btn primary" disabled={!canPlan(form)} onClick={goReview}>
              {s.common.next}
            </button>
          )}
          {step === "review" && (
            <button type="button" className="btn primary" disabled={!valid || create.isPending} onClick={() => create.mutate()}>
              {s.common.create}
            </button>
          )}
        </>
      }
    >
      <div className="add">
        <ol className="add-steps" aria-label={s.onboard.title}>
          {steps.map((st, i) => (
            <li key={st} aria-current={st === step ? "step" : undefined} className={i < index ? "done" : undefined}>
              {i < index && <span aria-hidden="true">✓ </span>}
              {i === 0 && i < index ? s.onboard.stepType(i + 1, s.onboard.steps[st], s.onboard.type[typeOf(form.kind)].title) : s.onboard.step(i + 1, s.onboard.steps[st])}
            </li>
          ))}
        </ol>
        {step === "type" && <TypeStep type={typeOf(form.kind)} onPick={pickType} />}
        {step === "details" && <DetailsStep form={form} set={set} onPickKind={pickKind} />}
        {step === "join" && joining && <JoinStep name={joining.name} security={joining.security} />}
        {step === "review" && (
          <div className="stack" aria-live="polite">
            {plan.isPending && <Spinner label={s.onboard.planning} />}
            <ErrorBox error={plan.error ?? create.error} />
            {plan.data && <Review plan={plan.data} facts={summaryFacts(form, kindWords)} />}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/**
 * What the new machine needs next: the command to run on it, then the first
 * report. The agent endpoint is read until the machine reports; closing the
 * dialog loses nothing, the machine page shows the same state.
 */
function JoinStep({ name, security }: { name: string; security: boolean }) {
  const qc = useQueryClient();
  const enroll = useMutation({
    mutationFn: () => enrollMachine(name, security),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.resourceAgent(name) }),
  });
  const { mutate } = enroll;
  // One code per visit: a second request would cancel the code just shown.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    mutate();
  }, [mutate]);
  const agent = useQuery({ ...agentQuery(name), enabled: enroll.isSuccess });
  const view = agent.data && agentView(agent.data);
  return (
    <div className="stack" aria-live="polite">
      {enroll.isPending && <Spinner label={s.agent.join.working} />}
      <ErrorBox error={enroll.error} onRetry={() => enroll.mutate()} />
      {enroll.data && <JoinCommand enrollment={enroll.data} />}
      {view && <StateLine tone={view.tone} value={view.label} help={view.reporting ? "" : view.help} />}
    </div>
  );
}

interface Option<T extends string> {
  value: T;
  title: string;
  about: string;
}

/** Radio cards side by side; a list with one option stays one card wide so it can grow without a redesign. */
function OptionList<T extends string>({ legend, name, options, value, onPick }: { legend: string; name: string; options: readonly Option<T>[]; value: T; onPick: (v: T) => void }) {
  return (
    <fieldset className="add-choices">
      <legend>{legend}</legend>
      <div className="add-choice-grid">
        {options.map((o) => (
          <label key={o.value} className={`add-choice${value === o.value ? " selected" : ""}`}>
            <input type="radio" name={name} checked={value === o.value} onChange={() => onPick(o.value)} data-autofocus={value === o.value || undefined} />
            <span>
              <b>{o.title}</b>
              <span className="meta block">{o.about}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The ways to add a machine: the one LCM runs on, or another Linux machine through an agent. */
const MACHINE_CHOICES: Option<"local" | "remote">[] = [
  { value: "local", ...s.onboard.kind.machine },
  { value: "remote", ...s.onboard.kind.remoteMachine },
];

function TypeStep({ type, onPick }: { type: AddType; onPick: (t: AddType) => void }) {
  return <OptionList legend={s.onboard.pickType} name="resource-type" options={ADD_TYPES.map((t) => ({ value: t, ...s.onboard.type[t] }))} value={type} onPick={onPick} />;
}

const GRANT_TONE: Record<string, StatusTone> = { granted: "ok", waiting: "warn", manual: "warn" };

/**
 * The review: what will be created, whether the server accepts it and what the
 * host must grant. Everything comes from the server's plan; creating the
 * resource never changes a grant, so the review ends with the command root runs.
 */
function Review({ plan, facts }: { plan: OnboardingPlan; facts: ReturnType<typeof summaryFacts> }) {
  return (
    <div className="add-review">
      <div className="add-col">
        <section className="add-sect">
          <h3>{s.onboard.summary}</h3>
          <dl className="add-facts">
            {facts.map((f) => (
              <div key={f.key}>
                <dt>{s.onboard.facts[f.key]}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="add-sect">
          <h3>{s.onboard.validation}</h3>
          {plan.validation.valid ? (
            <StatusBadge tone="ok" label={s.onboard.ready} />
          ) : (
            <Banner tone="bad">
              {s.onboard.problems}
              <IssueList issues={plan.validation.issues} />
            </Banner>
          )}
          {plan.validation.warnings.length > 0 && (
            <Banner tone="warn">
              {s.common.warnings}
              <IssueList issues={plan.validation.warnings} />
            </Banner>
          )}
        </section>
        <Fold summary={s.onboard.documents}>
          {plan.documents.map((d) => (
            <pre key={`${d.kind}/${d.name}`} className="block">
              {d.yaml}
            </pre>
          ))}
        </Fold>
      </div>
      <div className="add-col">
        <section className="add-sect">
          <h3>{s.onboard.hostGrants}</h3>
          <ul className="add-grants">
            {plan.items.map((i) => (
              <li key={i.key}>
                <span className="grow">{itemName(i.key)}</span>
                <StatusBadge tone={GRANT_TONE[i.state] ?? "off"} label={s.grants.state[i.state]} />
              </li>
            ))}
          </ul>
        </section>
        {/* Items are listed above; the view adds the root command and the connection help. */}
        <GrantsView grants={{ ...plan, items: [] }} />
        <p className="meta">{s.onboard.reviewHelp}</p>
      </div>
    </div>
  );
}

/** A titled group of fields on the twelve-column form grid. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="add-section">
      <h3>{title}</h3>
      <div className="add-grid">{children}</div>
    </section>
  );
}

function Cell({ span, children }: { span: Span; children: ReactNode }) {
  return <div className={`span-${span}`}>{children}</div>;
}

function DetailsStep({ form, set, onPickKind }: { form: Form; set: <K extends keyof Form>(key: K, value: Form[K]) => void; onPickKind: (k: Kind) => void }) {
  const type = typeOf(form.kind);
  const text = (key: TextKey, span: Span, opts: { placeholder?: string; autofocus?: boolean; inputMode?: "numeric" } = {}): ReactNode => {
    const f = FIELD[key];
    if (!f) return null;
    return (
      <Cell span={span}>
        <Field label={f.label} hint={f.hint} htmlFor={`add-${key}`}>
          <input
            id={`add-${key}`}
            value={form[key]}
            placeholder={opts.placeholder}
            inputMode={opts.inputMode}
            spellCheck={false}
            autoComplete="off"
            data-autofocus={opts.autofocus || undefined}
            onChange={(e) => set(key, e.target.value as never)}
          />
        </Field>
      </Cell>
    );
  };
  const area = (key: "backupPaths" | "units", span: Span, placeholder: string, rows: number): ReactNode => {
    const f = FIELD[key];
    if (!f) return null;
    return (
      <Cell span={span}>
        <Field label={f.label} hint={f.hint} htmlFor={`add-${key}`}>
          <textarea id={`add-${key}`} rows={rows} value={form[key]} placeholder={placeholder} spellCheck={false} onChange={(e) => set(key, e.target.value)} />
        </Field>
      </Cell>
    );
  };
  const choice = <K extends "delivery" | "adapter" | "scope">(key: K, span: Span, values: readonly Form[K][], words: Record<string, string>): ReactNode => {
    const f = FIELD[key];
    if (!f) return null;
    return (
      <Cell span={span}>
        <Field label={f.label} hint={f.hint} htmlFor={`add-${key}`}>
          <select id={`add-${key}`} value={form[key]} onChange={(e) => set(key, e.target.value as Form[K])}>
            {values.map((v) => (
              <option key={v} value={v}>
                {words[v]}
              </option>
            ))}
          </select>
        </Field>
      </Cell>
    );
  };
  const publishCheck = (
    <Cell span={5}>
      <label className="check">
        <input type="checkbox" checked={form.publish} onChange={(e) => set("publish", e.target.checked)} />
        {FIELD["publish"]?.label}
      </label>
      <span className="meta block">{FIELD["publish"]?.hint}</span>
    </Cell>
  );
  const publish = (
    <>
      {publishCheck}
      {form.publish && text("routePrefix", 4, { placeholder: "/app/" })}
    </>
  );
  const optional = optionalItems(form);

  const kinds: Option<Kind>[] = TYPE_KINDS[type].map((k) => ({ value: k, ...s.onboard.kind[k] }));
  return (
    <div className="stack">
      {form.kind !== "machine" && <OptionList legend={s.onboard.choose[type]} name="resource-kind" options={kinds} value={form.kind} onPick={onPickKind} />}
      {form.kind === "managed" && (
        <>
          <Section title={s.onboard.section.nameSource}>
            {text("name", 4, { autofocus: true })}
            {text("repository", 8, { placeholder: "https://git.example.com/team/app.git" })}
          </Section>
          <Section title={s.onboard.section.build}>{text("build", 12, { placeholder: "npm ci && npm run build" })}</Section>
          <Section title={s.onboard.section.run}>
            {choice("delivery", 4, ["program", "static"], s.onboard.delivery)}
            {form.delivery === "program" ? text("start", 5, { placeholder: "bin/server" }) : text("publishDir", 5, { placeholder: "dist" })}
            {text("port", 3, { inputMode: "numeric", placeholder: "8080" })}
          </Section>
          <Section title={s.onboard.section.publish}>
            {publishCheck}
            {area("backupPaths", 7, "uploads", 2)}
            {form.publish && text("routePrefix", 5, { placeholder: "/app/" })}
          </Section>
          <Fold summary={s.onboard.section.advanced}>
            <div className="add-grid add-adv">
              {text("branch", 3, { placeholder: "main" })}
              {text("artifact", 4, { placeholder: "." })}
              {text("runtime", 5)}
            </div>
          </Fold>
        </>
      )}
      {form.kind === "existing" && (
        <>
          <Section title={s.onboard.section.nameRun}>
            {text("name", 3, { autofocus: true })}
            {choice("adapter", 3, ["systemd", "docker"], s.onboard.adapter)}
            {form.adapter === "systemd" ? (
              <>
                {text("unit", 4, { placeholder: "app.service" })}
                {choice("scope", 2, ["system", "user"], s.onboard.scope)}
              </>
            ) : (
              text("container", 6)
            )}
          </Section>
          <Section title={s.onboard.section.checkPublish}>
            {text("port", 3, { inputMode: "numeric", placeholder: "8080" })}
            {text("checkUrl", 9, { placeholder: "http://127.0.0.1:8080/health" })}
            {publish}
          </Section>
        </>
      )}
      {form.kind === "external" && (
        <Section title={s.onboard.section.nameCheck}>
          {text("name", 3, { autofocus: true })}
          {text("checkUrl", 5, { placeholder: "https://example.com/health" })}
          {text("checkAddress", 4, { placeholder: "10.0.0.5:5432" })}
        </Section>
      )}
      {form.kind === "machine" && (
        <OptionList
          legend={s.onboard.choose.machine}
          name="machine-where"
          options={MACHINE_CHOICES}
          value={form.remote ? "remote" : "local"}
          onPick={(v) => {
            set("remote", v === "remote");
            set("items", []);
          }}
        />
      )}
      {form.kind === "machine" && (
        <Section title={s.onboard.section.nameObserve}>
          {text("name", 4, { autofocus: true })}
          {area("units", 8, "nginx.service", 3)}
          <Cell span={12}>
            <label className="check">
              <input type="checkbox" checked={form.journal} onChange={(e) => set("journal", e.target.checked)} />
              {FIELD["journal"]?.label}
            </label>
            <span className="meta block">{FIELD["journal"]?.hint}</span>
          </Cell>
        </Section>
      )}
      {form.kind === "router" && (
        <Section title={s.onboard.section.nameConnection}>
          {text("name", 4, { autofocus: true })}
          {text("connection", 4)}
          {text("address", 4, { placeholder: "192.168.31.1" })}
        </Section>
      )}
      {optional.length > 0 && (
        <section className="add-section">
          <h3>{s.onboard.section.items}</h3>
          <div className="add-choice-grid">
            {optional.map((key) => (
              <label key={key} className={`add-choice${form.items.includes(key) ? " selected" : ""}`}>
                <input type="checkbox" checked={form.items.includes(key)} onChange={(e) => set("items", e.target.checked ? [...form.items, key] : form.items.filter((i) => i !== key))} />
                <span>
                  <b>{itemName(key)}</b>
                  <span className="meta block">{s.grants.item[key as keyof typeof s.grants.item].help}</span>
                </span>
              </label>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
