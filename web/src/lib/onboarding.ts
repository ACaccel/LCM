import type { OnboardingDraft } from "../api/types";

export type Kind = OnboardingDraft["kind"];

/** The resource types the wizard offers first; each has its own choice of how to add it. */
export type AddType = "service" | "machine" | "router";

export const ADD_TYPES: readonly AddType[] = ["service", "machine", "router"];

/** The draft kinds of a type, in the order its choice lists them; the first is the default. */
export const TYPE_KINDS: Record<AddType, readonly Kind[]> = {
  service: ["managed", "existing", "external"],
  machine: ["machine"],
  router: ["router"],
};

export function typeOf(kind: Kind): AddType {
  return ADD_TYPES.find((t) => TYPE_KINDS[t].includes(kind)) ?? "service";
}

const OPTIONAL_ITEMS: Record<Kind, readonly string[]> = {
  managed: [],
  existing: [],
  external: [],
  machine: ["security", "power"],
  router: ["reboot"],
};

/**
 * The optional items of a form: what its review offers beyond what it always
 * needs. Another machine is only observed, so it has no power item.
 */
export function optionalItems(f: Pick<Form, "kind" | "remote">): readonly string[] {
  return f.kind === "machine" && f.remote ? ["security"] : OPTIONAL_ITEMS[f.kind];
}

/** Every field of the wizard as typed; lists are one entry per line and the port is text until the draft is built. */
export interface Form {
  kind: Kind;
  /** A machine that reports through its own agent instead of the one LCM runs on. */
  remote: boolean;
  name: string;
  repository: string;
  branch: string;
  build: string;
  artifact: string;
  delivery: "program" | "static";
  start: string;
  publishDir: string;
  runtime: string;
  port: string;
  backupPaths: string;
  publish: boolean;
  routePrefix: string;
  adapter: "systemd" | "docker";
  unit: string;
  scope: "system" | "user";
  container: string;
  checkUrl: string;
  checkAddress: string;
  units: string;
  journal: boolean;
  connection: string;
  address: string;
  items: string[];
}

export function emptyForm(kind: Kind): Form {
  return {
    kind,
    remote: false,
    name: "",
    repository: "",
    branch: "main",
    build: "",
    artifact: ".",
    delivery: "program",
    start: "",
    publishDir: "",
    runtime: "",
    port: "",
    backupPaths: "",
    publish: false,
    routePrefix: "/",
    adapter: "systemd",
    unit: "",
    scope: "system",
    container: "",
    checkUrl: "",
    checkAddress: "",
    units: "",
    journal: false,
    connection: "",
    address: "",
    items: [],
  };
}

/** The entries of a multi-line field, trimmed and without blanks. */
export function lines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

function present<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== undefined && !(Array.isArray(v) && v.length === 0))) as T;
}

/**
 * The request body for a form: only the fields of its kind, trimmed, with
 * empty ones left out so the server's defaults apply. A port that is not a
 * whole number is left out too; the server then reports what is missing.
 */
export function toDraft(f: Form): OnboardingDraft {
  const name = f.name.trim();
  const port = /^\d+$/.test(f.port.trim()) ? Number(f.port.trim()) : undefined;
  const route = f.publish ? f.routePrefix.trim() : "";
  const items = optionalItems(f).filter((i) => f.items.includes(i));
  switch (f.kind) {
    case "managed":
      return present({
        kind: f.kind,
        name,
        repository: f.repository.trim(),
        branch: f.branch.trim(),
        build: f.build.trim(),
        artifact: f.artifact.trim(),
        start: f.delivery === "program" ? f.start.trim() : "",
        publishDir: f.delivery === "static" ? f.publishDir.trim() : "",
        runtime: f.runtime.trim(),
        port,
        backupPaths: lines(f.backupPaths),
        routePrefix: route,
      }) as OnboardingDraft;
    case "existing":
      return present({
        kind: f.kind,
        name,
        adapter: f.adapter,
        unit: f.adapter === "systemd" ? f.unit.trim() : "",
        scope: f.adapter === "systemd" ? f.scope : "",
        container: f.adapter === "docker" ? f.container.trim() : "",
        port,
        checkUrl: f.checkUrl.trim(),
        routePrefix: route,
      }) as OnboardingDraft;
    case "external":
      return present({ kind: f.kind, name, checkUrl: f.checkUrl.trim(), checkAddress: f.checkAddress.trim() }) as OnboardingDraft;
    case "machine":
      return present({ kind: f.kind, name, remote: f.remote || undefined, units: lines(f.units), journal: f.journal || undefined, items }) as OnboardingDraft;
    case "router":
      return present({ kind: f.kind, name, connection: f.connection.trim(), address: f.address.trim(), items }) as OnboardingDraft;
  }
}

/** Whether the details are filled in enough to ask the server for a plan; the server judges the rest. */
export function canPlan(f: Form): boolean {
  if (f.name.trim() === "") return false;
  switch (f.kind) {
    case "managed":
      return f.repository.trim() !== "" && f.build.trim() !== "" && (f.delivery === "program" ? f.start.trim() : f.publishDir.trim()) !== "";
    case "existing":
      return (f.adapter === "systemd" ? f.unit.trim() : f.container.trim()) !== "";
    case "external":
      return f.checkUrl.trim() !== "" || f.checkAddress.trim() !== "";
    default:
      return true;
  }
}

/** The facts the review lists for a form; the page words each key. */
export type FactKey = "name" | "kind" | "source" | "build" | "run" | "port" | "check" | "route" | "backup" | "units" | "journal" | "connection" | "address";

export interface Fact {
  key: FactKey;
  value: string;
}

/** The typed fields a form's review summarizes, in reading order; fields left empty are left out. */
export function summaryFacts(f: Form, words: { kind: string; adapter: string; scope: string; delivery: string; journal: string }): Fact[] {
  const out: Fact[] = [{ key: "name", value: f.name.trim() }, { key: "kind", value: words.kind }];
  const add = (key: FactKey, value: string) => {
    if (value.trim() !== "") out.push({ key, value: value.trim() });
  };
  const route = f.publish ? f.routePrefix.trim() : "";
  switch (f.kind) {
    case "managed":
      add("source", f.branch.trim() ? `${f.repository.trim()} (${f.branch.trim()})` : f.repository);
      add("build", f.artifact.trim() && f.artifact.trim() !== "." ? `${f.build.trim()} → ${f.artifact.trim()}` : f.build);
      add("run", f.delivery === "program" ? f.start : `${words.delivery} ${f.publishDir.trim()}`);
      add("port", f.port);
      add("route", route);
      add("backup", lines(f.backupPaths).join(", "));
      break;
    case "existing":
      add("run", f.adapter === "systemd" ? `${words.adapter} ${f.unit.trim()} (${words.scope})` : `${words.adapter} ${f.container.trim()}`);
      add("port", f.port);
      add("check", f.checkUrl);
      add("route", route);
      break;
    case "external":
      add("check", f.checkUrl);
      add("address", f.checkAddress);
      break;
    case "machine":
      add("units", lines(f.units).join(", "));
      if (f.journal) add("journal", words.journal);
      break;
    case "router":
      add("connection", f.connection);
      add("address", f.address);
      break;
  }
  return out;
}
