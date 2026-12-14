import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { client, unwrap } from "./client";
import type { components } from "./schema";

type S = components["schemas"];
export type SecurityStatus = S["SecurityStatus"];
export type Incident = S["SecurityIncident"];
export type IncidentDetail = S["SecurityIncidentDetail"];
export type Handling = S["SecurityHandling"];
export type HandlingHistoryEntry = S["SecurityHandlingHistory"];
export type HandlingInput = S["SecurityHandlingUpdate"];
export type SecuritySettings = S["SecuritySettings"];
export type SettingsHistoryEntry = S["SecuritySettingsHistory"];
export type TestReceipt = S["SecurityNotificationTest"];
export type TrafficPoint = S["SecuritySeriesPoint"];
export type TrafficSeries = S["SecuritySeries"];
export type HostStatus = S["SecurityHostStatus"];
export type Profile = S["SecurityHostProfile"];
export type NginxLimit = S["SecurityHostLimit"];
export type HostPreview = S["SecurityHostPreview"];
export type HostOperation = S["SecurityHostOperation"];
export type HostAction = HostPreview["action"];
export type Severity = Incident["severity"];
export type Source = Incident["source"];
export type DetectionState = Incident["state"];
export type Category = NginxLimit["category"];
export type Tier = S["SecurityTier"];
export type ServiceTraffic = S["SecurityServiceTraffic"]["items"][number];
export type Preset = S["SecurityPreset"];
export type SettingsUpdate = S["SecuritySettingsUpdate"];

/** One condition's incidents folded together. */
export type IncidentGroup = S["SecurityIncidentGroup"];

export interface IncidentFilter {
  machineId?: string;
  service?: string;
  source?: Source;
  severity?: Severity;
  state?: DetectionState;
  tier?: Tier;
  from?: string;
  to?: string;
}

export interface TrafficFilter {
  machineId?: string;
  service?: string;
  category?: Category;
  from?: string;
  to?: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type HostSettings =
  | Record<string, never>
  | { hour: number; minute: number }
  | { profiles: { name: string; enabled: boolean }[] }
  | { limits: NginxLimit[] };

export interface HostPreviewInput {
  requestId: string;
  action: HostAction;
  reason: string;
  expectedDigest: string;
  settings: HostSettings;
}

export interface HostApplyInput {
  requestId: string;
  previewHash: string;
  reason: string;
}

// The console shows a live monitor, so every read refreshes on its own.
const poll = { staleTime: 0, refetchInterval: 15_000 } as const;

export const sk = {
  all: ["security"] as const,
  detail: (id: string) => ["security", "incident", id] as const,
};

export const securityStatusQuery = () =>
  queryOptions({
    queryKey: [...sk.all, "status"],
    queryFn: ({ signal }) => unwrap(client.GET("/security/status", { signal })),
    ...poll,
  });

export const hostStatusQuery = () =>
  queryOptions({
    queryKey: [...sk.all, "host"],
    queryFn: ({ signal }) => unwrap(client.GET("/security/host", { signal })),
    ...poll,
    // An unconfigured host stays that way until LCM is reconfigured and restarted, so it is not polled.
    refetchInterval: (query) => (query.state.data?.configured === false ? false : poll.refetchInterval),
  });

export const securitySettingsQuery = () =>
  queryOptions({
    queryKey: [...sk.all, "settings"],
    queryFn: ({ signal }) => unwrap(client.GET("/security/settings", { signal })),
    ...poll,
  });

export const settingsHistoryQuery = () =>
  queryOptions({
    queryKey: [...sk.all, "settings-history"],
    queryFn: ({ signal }) => unwrap(client.GET("/security/settings/history", { signal })),
    ...poll,
  });

export const incidentsQuery = (filter: IncidentFilter) =>
  infiniteQueryOptions({
    queryKey: [...sk.all, "incidents", filter],
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page<Incident>) => last.nextCursor ?? undefined,
    queryFn: ({ pageParam, signal }) =>
      unwrap(client.GET("/security/incidents", { params: { query: { ...filter, cursor: pageParam, limit: 50 } }, signal })),
    ...poll,
  });

export const incidentGroupsQuery = (range: { from: string; to?: string; machineId?: string; service?: string }) =>
  queryOptions({
    queryKey: [...sk.all, "incident-groups", range],
    queryFn: async ({ signal }): Promise<IncidentGroup[]> => {
      const data = await unwrap(client.GET("/security/incident-groups", { params: { query: range }, signal }));
      return data.items;
    },
    ...poll,
  });

/** Traffic totals per service over the filter's range, busiest first. */
export const trafficServicesQuery = (filter: TrafficFilter) =>
  queryOptions({
    queryKey: [...sk.all, "traffic-services", filter],
    queryFn: async ({ signal }): Promise<ServiceTraffic[]> => {
      const { machineId, category, from, to } = filter;
      const data = await unwrap(client.GET("/security/traffic/services", { params: { query: { machineId, category, from, to } }, signal }));
      return data.items;
    },
    ...poll,
  });

export const incidentQuery = (id: string) =>
  queryOptions({
    queryKey: sk.detail(id),
    queryFn: ({ signal }) => unwrap(client.GET("/security/incidents/{id}", { params: { path: { id } }, signal })),
    ...poll,
  });

export const trafficSeriesQuery = (filter: TrafficFilter, bucketSeconds: 60 | 300 | 900 | 3600) =>
  queryOptions({
    queryKey: [...sk.all, "traffic", filter, bucketSeconds],
    queryFn: ({ signal }) =>
      unwrap(client.GET("/security/traffic/series", { params: { query: { ...filter, bucketSeconds } }, signal })),
    ...poll,
  });

export const hostOperationsQuery = () =>
  infiniteQueryOptions({
    queryKey: [...sk.all, "host-operations"],
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page<HostOperation>) => last.nextCursor ?? undefined,
    queryFn: ({ pageParam, signal }) =>
      unwrap(client.GET("/security/host/operations", { params: { query: { cursor: pageParam, limit: 30 } }, signal })),
    ...poll,
  });

export const hostOperationQuery = (id: string) =>
  queryOptions({
    queryKey: [...sk.all, "host-operation", id],
    queryFn: ({ signal }) => unwrap(client.GET("/security/host/operations/{id}", { params: { path: { id } }, signal })),
    ...poll,
  });

export const notificationTestQuery = (requestId: string) =>
  queryOptions({
    queryKey: [...sk.all, "notification-test", requestId],
    queryFn: ({ signal }) => unwrap(client.GET("/security/tests/{id}", { params: { path: { id: requestId } }, signal })),
    ...poll,
  });

/**
 * The latest test notification anyone sent, from the audit log. The receipt of a test can only be read by its
 * request id, which this browser keeps only for tests it sent itself; the audit entry has the id (its target)
 * and the time, so a test sent from another browser, a cleared one or the API still shows.
 */
export const lastTestQuery = () =>
  queryOptions({
    queryKey: [...sk.all, "last-test"],
    queryFn: async ({ signal }) => {
      const page = await unwrap(client.GET("/audit", { params: { query: { action: "security.notification.test", limit: 1 } }, signal }));
      return page.items[0] ?? null;
    },
    ...poll,
  });

const ifMatch = (version: number) => ({ "If-Match": `"${version}"` });

export const saveHandling = (id: string, version: number, body: HandlingInput) =>
  unwrap(client.PUT("/security/incidents/{id}/handling", { params: { path: { id }, header: ifMatch(version) }, body }));

export const saveSettings = (version: number, body: SettingsUpdate) => unwrap(client.PUT("/security/settings", { params: { header: ifMatch(version) }, body }));

export const sendTestNotification = (body: { requestId: string; reason: string }) =>
  unwrap(client.POST("/security/test-notification", { body }));

export const previewHostAction = (body: HostPreviewInput) => unwrap(client.POST("/security/host/preview", { body }));

export const applyHostAction = (body: HostApplyInput) => unwrap(client.POST("/security/host/apply", { body }));
