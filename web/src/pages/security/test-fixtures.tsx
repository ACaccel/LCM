import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";
import type { HostStatus, Incident, IncidentGroup, SecuritySettings } from "../../api/security";
import type { SystemNotifications } from "../../api/system-notifications";

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function wrap(node: ReactNode, initial = "/security/incidents") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initial]}>{node}</MemoryRouter>
    </QueryClientProvider>
  );
}

export const incident: Incident = {
  seq: 1,
  id: "incident-1",
  machineId: "machine-1",
  service: "",
  source: "aide",
  fingerprint: "aide-change",
  state: "firing",
  severity: "warning",
  summary: "Integrity differs",
  openedAt: "2026-11-02T01:00:00Z",
  observedAt: "2026-11-02T01:01:00Z",
  updatedAt: "2026-11-02T01:01:00Z",
  occurrences: 2,
  revision: 2,
  delivery: "sent",
  lastError: "",
  handling: { version: 0, acknowledged: false, note: "", silenceUntil: null, updatedAt: null, updatedBy: "" },
  tier: "immediate",
  endedAt: null,
  title: { code: "security.aideChanged", params: {}, message: "File integrity changes detected (AIDE)" },
  detail: { code: "", params: {}, message: "" },
};

export const settings: SecuritySettings = {
  version: 3,
  notificationsEnabled: true,
  cooldownSeconds: 900,
  minimumSeverity: "info",
  preset: "important",
  graceSeconds: 900,
  rootEnabled: true,
  notificationConfigured: true,
  notificationChannels: ["konata"],
  maxSilenceSeconds: 86400,
};

export const systemNotifications: SystemNotifications = {
  version: 2,
  configured: true,
  channels: ["webhook"],
  kinds: [
    { kind: "run", enabled: true, lastSentAt: "2026-11-02T01:00:00Z" },
    { kind: "health", enabled: true, lastSentAt: null },
    { kind: "backup", enabled: false, lastSentAt: null },
    { kind: "deploy", enabled: true, lastSentAt: null },
  ],
  policyLastSentAt: null,
  pending: 0,
  expired: 0,
  dropped: 0,
  lastError: "",
  heartbeat: { configured: false, intervalSeconds: 300, lastSuccessAt: null, lastFailureAt: null, lastFailure: "" },
};

export const host: HostStatus = {
  configured: true,
  available: true,
  reason: "",
  machineId: "machine-1",
  effectiveDigest: "digest-1",
  capabilities: [
    { action: "aide.schedule", enabled: true, reason: "" },
    { action: "audit.profile", enabled: true, reason: "" },
    { action: "aide.check", enabled: true, reason: "" },
    { action: "baseline.request", enabled: false, reason: "No optional profiles have been approved by the local administrator." },
    { action: "nginx.configure", enabled: true, reason: "" },
  ],
  aide: { targets: null, result: "clean", lastRunAt: "2026-11-02T04:00:00Z", nextRunAt: null, baselineCreatedAt: "2026-11-01T04:00:00Z", baselineDigest: null, schedule: { hour: 4, minute: 20 }, profiles: [], reportSummary: null },
  audit: { enabled: 1, lost: 0, backlog: 0, rulesLoaded: true, profiles: [{ name: "core", enabled: true, required: true }, { name: "optional", enabled: true, required: false }] },
  nginx: { mode: "dry-run", dryRunOnly: true, r11Approved: false, limits: [{ category: "api", rate: "20r/s", burst: 40, connections: 20 }] },
  collector: { observedAt: new Date().toISOString(), lastDelivery: null, queued: 0, dropped: 0, deliveryError: null, health: {} },
};

export const group = (patch: Omit<Partial<IncidentGroup>, "latest"> & { latest?: Partial<Incident> }): IncidentGroup => {
  const { latest, ...rest } = patch;
  return { source: "aide", fingerprint: "aide-change", service: "", tier: "immediate", count: 1, recent: 1, firing: 1, title: incident.title, ...rest, latest: { ...incident, ...latest } };
};

export const attentionItem = {
  id: "security:incident-1",
  kind: "security",
  ref: "incident-1",
  subject: "",
  severity: "warning",
  title: incident.title,
  detail: { code: "", params: {}, message: "" },
  since: "2026-11-02T01:00:00Z",
  count: 2,
  machineId: "machine-1",
};

export const machine = (id: string, name: string, adapter = "local") => ({ id, name, type: "machine", adapter, phase: "managed", state: "online", health: "healthy", labels: {}, version: 1 });

export interface Seen {
  url: URL;
  method: string;
  body?: unknown;
  match: string | null;
}

type Handler = (request: Request, url: URL, body: unknown) => Response | Promise<Response>;

/** Serves the security reads with the fixtures above; `overrides` are keyed `"GET /path"` without the API prefix. */
export function stub(overrides: Record<string, Handler> = {}) {
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    const url = new URL(request.url);
    const body = request.method === "GET" ? undefined : await request.json();
    seen.push({ url, method: request.method, body, match: request.headers.get("If-Match") });
    const custom = overrides[`${request.method} ${url.pathname.replace("/api/v1", "")}`];
    if (custom) return custom(request, url, body);
    switch (url.pathname) {
      case "/api/v1/attention":
        return json({ generatedAt: "2026-11-05T00:00:00Z", items: [attentionItem], truncated: false });
      case "/api/v1/resources":
        return json({ items: [machine("machine-1", "workstation")], nextCursor: null });
      case "/api/v1/security/incident-groups":
        return json({ items: [group({})] });
      case "/api/v1/security/incidents/incident-1":
        return json({ incident, history: [] });
      case "/api/v1/security/incidents/incident-1/handling":
        return json({ ...incident.handling, version: 1, acknowledged: true });
      case "/api/v1/security/settings":
        return json(settings);
      case "/api/v1/system-notifications":
        return json(systemNotifications);
      case "/api/v1/security/host":
        return json(host);
      case "/api/v1/security/status":
        return json({ enabled: true, notificationsEnabled: true, machineId: "machine-1", pending: 0, failed: 0, overflow: 0, expired: 0, lastError: "", lastPollAt: new Date().toISOString() });
      default:
        return json({ items: [], nextCursor: null });
    }
  });
  return seen;
}
