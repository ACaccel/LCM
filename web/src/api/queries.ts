import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { client, fetchAll, unwrap } from "./client";
import type { ActionName, Health, ResourceTypeName, RunStatus } from "./types";

/**
 * Query keys. The event reducer (events.ts) patches caches by these keys, so
 * they are defined in one place and built only through these helpers.
 */
export const qk = {
  me: () => ["me"] as const,
  resourceTypes: () => ["resource-types"] as const,
  resources: (f: ResourceFilter = {}) => ["resources", f] as const,
  resourcesAll: () => ["resources"] as const,
  archives: (type?: ResourceTypeName) => ["resource-archives", type ?? ""] as const,
  archivesAll: () => ["resource-archives"] as const,
  /** Prefix of every query about one resource (its name, or `@<id>` for archives). */
  resourceAll: (ref: string) => ["resource", ref] as const,
  resource: (ref: string) => ["resource", ref, "detail"] as const,
  impact: (ref: string, action: string) => ["resource", ref, "impact", action] as const,
  resourceChecks: (ref: string) => ["resource", ref, "checks"] as const,
  resourceSeries: (ref: string, check: string, windowKey: string) => ["resource", ref, "series", check, windowKey] as const,
  resourceSummary: (ref: string, window: string) => ["resource", ref, "summary", window] as const,
  resourceDeployments: (ref: string) => ["resource", ref, "deployments"] as const,
  resourceBackups: (ref: string) => ["resource", ref, "backups"] as const,
  resourceVersions: (ref: string) => ["resource", ref, "versions"] as const,
  resourceVersion: (ref: string, v: number) => ["resource", ref, "version", v] as const,
  resourceYaml: (ref: string, version: number) => ["resource", ref, "yaml", version] as const,
  resourceHistory: (ref: string) => ["resource", ref, "history"] as const,
  resourceEvents: (ref: string) => ["resource", ref, "events"] as const,
  resourceOperations: (ref: string) => ["resource", ref, "operations"] as const,
  resourceOperation: (ref: string, id: string) => ["resource", ref, "operations", id] as const,
  resourceGrants: (ref: string) => ["resource", ref, "grants"] as const,
  resourceAgent: (ref: string) => ["resource", ref, "agent"] as const,
  resourceCapabilities: (ref: string) => ["resource", ref, "capabilities"] as const,
  resourceMaintenance: (ref: string) => ["resource", ref, "maintenance"] as const,
  timeline: (f: TimelineFilter = {}) => ["timeline", f.resource ?? "", f.kinds ?? [], f.from ?? "", f.to ?? ""] as const,
  timelineAll: () => ["timeline"] as const,
  overview: (since: string) => ["overview", since] as const,
  overviewAll: () => ["overview"] as const,
  // Under "overview", so every event that refreshes the overview refreshes it too.
  attention: () => ["overview", "attention"] as const,
  policies: () => ["policies"] as const,
  policiesFor: (resource: string) => ["policies", "resource", resource] as const,
  policy: (name: string) => ["policy", name] as const,
  policyVersions: (name: string) => ["policy", name, "versions"] as const,
  policyVersion: (name: string, v: number) => ["policy", name, "version", v] as const,
  nodeTypes: () => ["node-types"] as const,
  modules: () => ["modules"] as const,
  module: (name: string) => ["module", name] as const,
  moduleVersions: (name: string) => ["module", name, "versions"] as const,
  moduleVersion: (name: string, v: number) => ["module", name, "version", v] as const,
  policyState: (name: string) => ["policy", name, "state"] as const,
  templates: () => ["templates"] as const,
  runs: (f: RunFilter = {}) => ["runs", f.policy ?? "", f.status ?? []] as const,
  runsAll: () => ["runs"] as const,
  run: (id: string) => ["run", id] as const,
  alerts: (resource?: string) => ["alerts", resource ?? ""] as const,
  /** Under the alerts prefix, so alert events refresh it. */
  alertList: (f: AlertFilter) => ["alerts", "list", f.state ?? "firing", f.resource ?? ""] as const,
  audit: (f: AuditFilter) => ["audit", f.from ?? "", f.to ?? "", f.actor ?? "", f.action ?? "", f.target ?? "", f.actorKinds ?? [], f.excludeActions ?? [], f.limit ?? 0] as const,
  tokens: () => ["tokens"] as const,
  secrets: () => ["secrets"] as const,
  sessions: () => ["sessions"] as const,
  selfBackups: () => ["self-backups"] as const,
  locks: () => ["locks"] as const,
  connections: () => ["connections"] as const,
  hostComponents: () => ["host-components"] as const,
  action: (id: string) => ["action", id] as const,
};

export interface ResourceFilter {
  type?: ResourceTypeName;
  label?: string[];
  phase?: "managed" | "retired";
  health?: Health;
}

export interface TimelineFilter {
  resource?: string;
  kinds?: string[];
  /** RFC 3339 instants: entries at or after `from` and before `to`. */
  from?: string;
  to?: string;
}

export interface AlertFilter {
  state?: "firing" | "resolved" | "all";
  resource?: string;
}

export interface AuditFilter {
  /** RFC 3339 instants: entries at or after `from` and before `to`. */
  from?: string;
  to?: string;
  actor?: string;
  /** An action, or a dotted prefix such as `service`. */
  action?: string;
  /** Exactly this target, such as a resource name. */
  target?: string;
  /** Only actors of these kinds; a policy run acts as `system`. */
  actorKinds?: readonly ("user" | "ai" | "token" | "system")[];
  /** Actions to leave out, each matched exactly. */
  excludeActions?: readonly string[];
  /** The most entries one page holds; the server's default when unset. */
  limit?: number;
}

export interface RunFilter {
  policy?: string;
  status?: RunStatus[];
}

export const meQuery = () =>
  queryOptions({
    queryKey: qk.me(),
    queryFn: () => unwrap(client.GET("/auth/me")),
    retry: false,
    staleTime: 5 * 60_000,
  });


export const resourceTypesQuery = () =>
  queryOptions({
    queryKey: qk.resourceTypes(),
    queryFn: async () => (await unwrap(client.GET("/resource-types"))).items,
    staleTime: Infinity,
  });

export const resourcesQuery = (f: ResourceFilter = {}) =>
  queryOptions({
    queryKey: qk.resources(f),
    queryFn: () =>
      fetchAll((cursor) =>
        unwrap(
          client.GET("/resources", {
            params: { query: { limit: 500, cursor, type: f.type, label: f.label?.length ? f.label : undefined, phase: f.phase, health: f.health } },
          }),
        ),
      ),
  });

export const archivesQuery = (type?: ResourceTypeName) =>
  queryOptions({
    queryKey: qk.archives(type),
    queryFn: () => fetchAll((cursor) => unwrap(client.GET("/resource-archives", { params: { query: { limit: 500, cursor, type } } }))),
  });

export const resourceQuery = (ref: string) =>
  queryOptions({
    queryKey: qk.resource(ref),
    queryFn: () => unwrap(client.GET("/resources/{resource}", { params: { path: { resource: ref } } })),
  });

/** What acting on a resource reaches; with an action, whether that action needs acknowledgeImpact. */
export const impactQuery = (ref: string, action = "") =>
  queryOptions({
    queryKey: qk.impact(ref, action),
    queryFn: () => unwrap(client.GET("/resources/{resource}/impact", { params: { path: { resource: ref }, query: action ? { action } : {} } })),
  });

export const summaryQuery = (ref: string, window: "24h" | "7d" | "30d") =>
  queryOptions({
    queryKey: qk.resourceSummary(ref, window),
    queryFn: () => unwrap(client.GET("/resources/{resource}/summary", { params: { path: { resource: ref }, query: { window } } })),
    staleTime: 60_000,
  });

export const seriesQuery = (ref: string, check: string, windowMs: number, points: number) =>
  queryOptions({
    queryKey: qk.resourceSeries(ref, check, `${windowMs}:${points}`),
    queryFn: () => {
      const to = new Date();
      const from = new Date(to.getTime() - windowMs);
      return unwrap(
        client.GET("/resources/{resource}/checks/{check}/series", {
          params: { path: { resource: ref, check }, query: { from: from.toISOString(), to: to.toISOString(), points } },
        }),
      );
    },
    staleTime: 60_000,
  });

export const deploymentsQuery = (ref: string) =>
  queryOptions({
    queryKey: qk.resourceDeployments(ref),
    queryFn: () => unwrap(client.GET("/resources/{resource}/deployments", { params: { path: { resource: ref }, query: { limit: 100 } } })),
  });

export const backupsQuery = (ref: string) =>
  queryOptions({
    queryKey: qk.resourceBackups(ref),
    queryFn: () => unwrap(client.GET("/resources/{resource}/backups", { params: { path: { resource: ref }, query: { limit: 100 } } })),
  });

export const resourceVersionsQuery = (ref: string) =>
  queryOptions({
    queryKey: qk.resourceVersions(ref),
    queryFn: () => unwrap(client.GET("/resources/{resource}/versions", { params: { path: { resource: ref }, query: { limit: 100 } } })),
  });

export const resourceVersionQuery = (ref: string, v: number) =>
  queryOptions({
    queryKey: qk.resourceVersion(ref, v),
    queryFn: () => unwrap(client.GET("/resources/{resource}/versions/{v}", { params: { path: { resource: ref, v } } })),
    staleTime: Infinity,
  });

/** Canonical YAML of the stored document of an active resource; refetched whenever the version changes. */
export const resourceYamlQuery = (name: string, version: number) =>
  queryOptions({
    queryKey: qk.resourceYaml(name, version),
    queryFn: () => unwrap(client.GET("/export", { params: { query: { kind: "resource", name } }, parseAs: "text" })) as Promise<string>,
    staleTime: Infinity,
  });

export const TIMELINE_PAGE = 50;

/** Timeline of all resources, or of one when `resource` is set. Newest first. */
export const timelineQuery = (f: TimelineFilter = {}) =>
  infiniteQueryOptions({
    queryKey: qk.timeline(f),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const query = { limit: TIMELINE_PAGE, cursor: pageParam, kinds: f.kinds?.length ? f.kinds : undefined, from: f.from || undefined, to: f.to || undefined };
      return f.resource
        ? unwrap(client.GET("/resources/{resource}/timeline", { params: { path: { resource: f.resource }, query } }))
        : unwrap(client.GET("/timeline", { params: { query } }));
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

/**
 * Everything the overview page shows, in one request. `since` bounds the
 * deployment count (the start of the day for "deployed today"); the key
 * carries its day so a new day refetches.
 */
export const overviewQuery = (since: Date) =>
  queryOptions({
    queryKey: qk.overview(since.toISOString().slice(0, 10)),
    queryFn: () => unwrap(client.GET("/overview", { params: { query: { since: since.toISOString() } } })),
  });

/**
 * What needs an operator across components. Security incidents and config
 * sync results arrive without an event, so it also polls.
 */
export const attentionQuery = () =>
  queryOptions({
    queryKey: qk.attention(),
    queryFn: ({ signal }) => unwrap(client.GET("/attention", { signal })),
    refetchInterval: 30_000,
  });

/** The time zone of the browser; the server cuts the days of `recentRuns` in it. */
const localTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

export const policiesQuery = () =>
  queryOptions({
    queryKey: qk.policies(),
    queryFn: () => fetchAll((cursor) => unwrap(client.GET("/policies", { params: { query: { limit: 500, cursor, tz: localTimeZone() } } }))),
  });

/** Deployed policies that act on or listen to a resource, each with its `relation`. */
export const resourcePoliciesQuery = (resource: string) =>
  queryOptions({
    queryKey: qk.policiesFor(resource),
    queryFn: () =>
      fetchAll((cursor) => unwrap(client.GET("/policies", { params: { query: { limit: 500, cursor, resource } } }))),
  });

export const policyQuery = (name: string) =>
  queryOptions({
    queryKey: qk.policy(name),
    queryFn: () => unwrap(client.GET("/policies/{p}", { params: { path: { p: name } } })),
  });

export const policyVersionsQuery = (name: string) =>
  queryOptions({
    queryKey: qk.policyVersions(name),
    queryFn: () => unwrap(client.GET("/policies/{p}/versions", { params: { path: { p: name }, query: { limit: 100 } } })),
  });

export const policyVersionQuery = (name: string, v: number) =>
  queryOptions({
    queryKey: qk.policyVersion(name, v),
    queryFn: () => unwrap(client.GET("/policies/{p}/versions/{v}", { params: { path: { p: name, v } } })),
    staleTime: Infinity,
  });

export const nodeTypesQuery = () =>
  queryOptions({
    queryKey: qk.nodeTypes(),
    queryFn: async () => (await unwrap(client.GET("/node-types"))).items,
    staleTime: Infinity,
  });

export const templatesQuery = () =>
  queryOptions({
    queryKey: qk.templates(),
    queryFn: async () => (await unwrap(client.GET("/templates"))).items,
    staleTime: Infinity,
  });

export const modulesQuery = () =>
  queryOptions({
    queryKey: qk.modules(),
    queryFn: () => fetchAll((cursor) => unwrap(client.GET("/modules", { params: { query: { limit: 500, cursor } } }))),
  });

export const moduleQuery = (name: string) =>
  queryOptions({
    queryKey: qk.module(name),
    queryFn: () => unwrap(client.GET("/modules/{m}", { params: { path: { m: name } } })),
  });

export const moduleVersionsQuery = (name: string) =>
  queryOptions({
    queryKey: qk.moduleVersions(name),
    queryFn: () => unwrap(client.GET("/modules/{m}/versions", { params: { path: { m: name }, query: { limit: 100 } } })),
  });

export const moduleVersionQuery = (name: string, v: number) =>
  queryOptions({
    queryKey: qk.moduleVersion(name, v),
    queryFn: () => unwrap(client.GET("/modules/{m}/versions/{v}", { params: { path: { m: name, v } } })),
    staleTime: Infinity,
  });

/** The values a policy remembers between runs. */
export const policyStateQuery = (name: string) =>
  queryOptions({
    queryKey: qk.policyState(name),
    queryFn: () => fetchAll((cursor) => unwrap(client.GET("/policies/{p}/state", { params: { path: { p: name }, query: { limit: 500, cursor } } }))),
  });

export const RUN_PAGE = 50;

export const runsQuery = (f: RunFilter = {}) =>
  infiniteQueryOptions({
    queryKey: qk.runs(f),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/runs", {
          params: { query: { limit: RUN_PAGE, cursor: pageParam, policy: f.policy || undefined, status: f.status?.length ? f.status : undefined } },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export const runQuery = (id: string) =>
  queryOptions({
    queryKey: qk.run(id),
    queryFn: () => unwrap(client.GET("/runs/{id}", { params: { path: { id } } })),
  });

/** Alerts in a state, firing first; pages by cursor. */
export const alertListQuery = (f: AlertFilter = {}) =>
  infiniteQueryOptions({
    queryKey: qk.alertList(f),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      unwrap(client.GET("/alerts", { params: { query: { limit: 100, cursor: pageParam, state: f.state ?? "firing", resource: f.resource || undefined } } })),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export const AUDIT_PAGE = 100;

/** The audit log, newest first, filtered by the server; pages by the id of the last entry. */
export const auditQuery = (f: AuditFilter = {}) =>
  infiniteQueryOptions({
    queryKey: qk.audit(f),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/audit", {
          params: {
            query: {
              limit: f.limit ?? AUDIT_PAGE,
              before: pageParam,
              from: f.from || undefined,
              to: f.to || undefined,
              actor: f.actor || undefined,
              action: f.action || undefined,
              target: f.target || undefined,
              actorKind: f.actorKinds?.length ? [...f.actorKinds] : undefined,
              excludeAction: f.excludeActions?.length ? [...f.excludeActions] : undefined,
            },
          },
        }),
      ),
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });

export const tokensQuery = () =>
  queryOptions({ queryKey: qk.tokens(), queryFn: async () => (await unwrap(client.GET("/tokens"))).items });

/** Secrets by name; never a value. */
export const secretsQuery = () =>
  queryOptions({
    queryKey: qk.secrets(),
    queryFn: () => fetchAll((cursor) => unwrap(client.GET("/secrets", { params: { query: { limit: 500, cursor } } }))),
  });
export const sessionsQuery = () =>
  queryOptions({ queryKey: qk.sessions(), queryFn: async () => (await unwrap(client.GET("/auth/sessions"))).items });

export const selfBackupsQuery = () => queryOptions({ queryKey: qk.selfBackups(), queryFn: () => unwrap(client.GET("/self-backups")) });

export const locksQuery = () =>
  queryOptions({
    queryKey: qk.locks(),
    queryFn: () => fetchAll((cursor) => unwrap(client.GET("/locks", { params: { query: { limit: 500, cursor } } }))),
  });

export const connectionsQuery = () =>
  queryOptions({
    queryKey: qk.connections(),
    queryFn: () => fetchAll((cursor) => unwrap(client.GET("/connections", { params: { query: { limit: 500, cursor } } }))),
  });

/**
 * What the host grants a resource. Items the operator waits for are read
 * again every few seconds, so a root command run in a terminal shows up here
 * without a reload.
 */
export const resourceGrantsQuery = (ref: string) =>
  queryOptions({
    queryKey: qk.resourceGrants(ref),
    queryFn: () => unwrap(client.GET("/resources/{resource}/grants", { params: { path: { resource: ref } } })),
    refetchInterval: (query) => (query.state.data?.items.some((i) => i.state === "waiting") ? 5000 : false),
    retry: false,
  });

/**
 * One read of a service's own output. It is a function and never a query: the
 * text may hold secrets, so nothing is cached, refetched in the background or
 * read before the user asks.
 */
export const readServiceOutput = (ref: string, lines: number, instance?: string) =>
  unwrap(client.GET("/resources/{resource}/output", { params: { path: { resource: ref }, query: { lines, ...(instance ? { instance } : {}) } } }));

/**
 * The enrollment and connection state of a remote machine's agent. It is read
 * again every few seconds while the machine waits for its first report, so the
 * join command run on the machine shows up without a reload.
 */
export const agentQuery = (ref: string) =>
  queryOptions({
    queryKey: qk.resourceAgent(ref),
    queryFn: () => unwrap(client.GET("/resources/{resource}/agent", { params: { path: { resource: ref } } })),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && ((d.state === "pending" || d.state === "active") && !d.credential?.lastSeenAt) ? 3000 : 30_000;
    },
    retry: false,
  });

/** Host files against this build; changes only when an administrator runs host apply, so it is read rarely. */
export const hostComponentsQuery = () =>
  queryOptions({
    queryKey: qk.hostComponents(),
    queryFn: async () => (await unwrap(client.GET("/host/components"))).items,
    staleTime: 60_000,
    retry: false,
  });

export const actionQuery =(id: string) =>
  queryOptions({
    queryKey: qk.action(id),
    queryFn: () => unwrap(client.GET("/actions/{id}", { params: { path: { id } } })),
  });

export type { ActionName };
