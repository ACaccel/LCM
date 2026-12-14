import { Navigate, useLocation, useParams } from "react-router";

type Params = Readonly<Record<string, string | undefined>>;

/** Where an old address goes: a path, or a path with a query string that replaces the old one. */
type Target = string | { pathname: string; search: URLSearchParams };

interface Moved {
  path: string;
  to: (params: Params, search: URLSearchParams) => Target;
}

const enc = encodeURIComponent;

/** The resource tab names of earlier versions, and the tab that holds their content now. */
const RESOURCE_TABS: Record<string, "overview" | "records" | "config"> = {
  manage: "records",
  deployments: "records",
  backups: "records",
  maintenance: "records",
  operations: "records",
  delivery: "records",
  history: "records",
  timeline: "records",
  automation: "overview",
  policies: "overview",
  checks: "overview",
  monitoring: "overview",
  relations: "config",
};

/** The same address with one query parameter set; the rest of the query string stays. */
function withParam(search: URLSearchParams, name: string, value: string): URLSearchParams {
  const next = new URLSearchParams(search);
  next.set(name, value);
  return next;
}

/**
 * Addresses that moved when the console was reorganized, and where they
 * went. Each old address keeps working (bookmarks, links in notifications and
 * older documentation) and carries its query string and fragment along.
 */
export const movedPages: readonly Moved[] = [
  { path: "policies", to: () => "/automation/policies" },
  { path: "policies/:name", to: (p) => `/automation/policies/${enc(p.name ?? "")}` },
  { path: "runs", to: () => "/automation/runs" },
  { path: "runs/:id", to: (p, q) => ({ pathname: "/automation/runs", search: withParam(q, "run", p.id ?? "") }) },
  { path: "automation/runs/:id", to: (p, q) => ({ pathname: "/automation/runs", search: withParam(q, "run", p.id ?? "") }) },
  { path: "timeline", to: () => "/history/activity" },
  { path: "history/timeline", to: () => "/history/activity" },
  { path: "audit", to: () => "/history/audit" },
  { path: "alerts", to: (_p, q) => ({ pathname: "/history/activity", search: withParam(q, "kind", "alert") }) },
  { path: "history/alerts", to: (_p, q) => ({ pathname: "/history/activity", search: withParam(q, "kind", "alert") }) },
  { path: "topology", to: (_p, q) => ({ pathname: "/resources", search: withParam(q, "view", "graph") }) },
  { path: "security/overview", to: () => "/security/incidents" },
  { path: "security/host", to: () => "/security/hosts" },
  { path: "security/rules", to: () => "/security/hosts" },
  { path: "security/checks", to: () => "/security/hosts" },
  { path: "settings/ownership", to: () => "/settings" },
  { path: "settings/sources", to: () => "/settings" },
  { path: "settings/tokens", to: () => "/settings/api" },
  { path: "settings/host", to: () => "/settings/api" },
  { path: "security/notifications", to: () => "/settings/notifications" },
  { path: "settings/locks", to: () => "/automation/runs" },
  { path: "settings/connections", to: () => "/settings/api" },
  ...Object.entries(RESOURCE_TABS).map(([tab, to]) => ({ path: `resources/:name/${tab}`, to: (p: Params) => `/resources/${enc(p.name ?? "")}/${to}` })),
  { path: "resources/:name/events", to: (p, q) => ({ pathname: `/resources/${enc(p.name ?? "")}/records`, search: withParam(q, "kind", "observation") }) },
];

/** Replaces the current address with the new place of a moved page. */
export function Moved({ to }: { to: Moved["to"] }) {
  const params = useParams();
  const { search, hash } = useLocation();
  const target = to(params, new URLSearchParams(search));
  if (typeof target === "string") return <Navigate replace to={{ pathname: target, search, hash }} />;
  const query = target.search.toString();
  return <Navigate replace to={{ pathname: target.pathname, search: query ? `?${query}` : "", hash }} />;
}
