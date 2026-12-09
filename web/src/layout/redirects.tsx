import { Navigate, useLocation, useParams } from "react-router";

/**
 * Pages that moved when the navigation was regrouped, and where they went.
 * Each old address keeps working (bookmarks, links in notifications and
 * older documentation) and carries its query string and fragment along.
 */
export const movedPages: { path: string; to: (params: Readonly<Record<string, string | undefined>>) => string }[] = [
  { path: "policies", to: () => "/automation/policies" },
  { path: "policies/:name", to: (p) => `/automation/policies/${encodeURIComponent(p.name ?? "")}` },
  { path: "runs", to: () => "/automation/runs" },
  { path: "runs/:id", to: (p) => `/automation/runs/${encodeURIComponent(p.id ?? "")}` },
  { path: "timeline", to: () => "/history/timeline" },
  { path: "audit", to: () => "/history/audit" },
  { path: "alerts", to: () => "/history/alerts" },
];

/** Replaces the current address with the new place of a moved page. */
export function Moved({ to }: { to: (params: Readonly<Record<string, string | undefined>>) => string }) {
  const params = useParams();
  const { search, hash } = useLocation();
  return <Navigate replace to={{ pathname: to(params), search, hash }} />;
}
