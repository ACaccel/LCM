import type { ResourceDetail, ServiceRoute } from "../../api/types";
import { Card, CardGrid, Facts } from "../../components/layout-blocks";
import { Pill } from "../../components/ui";
import { formatDateTime } from "../../lib/format";
import { routeStateView } from "../../lib/status";
import { s } from "../../strings";

/** An nginx size such as "3m" in words: nginx counts k and m in units of 1024. */
export function routeSize(v: string): string {
  const m = /^(\d+)([km]?)$/.exec(v);
  return m ? `${m[1]} ${s.route.units[m[2] ?? ""]}` : v;
}

/** A route timeout such as "75s" or "5m" in words; a bare number is seconds. */
export function routeDuration(v: string): string {
  const m = /^(\d+)([smh]?)$/.exec(v);
  if (!m) return v;
  const unit = m[2] === "m" ? "min" : m[2] === "h" ? "h" : "s";
  return `${m[1]} ${s.route.units[unit]}`;
}

/** One group of a route section: a heading, its lines and an optional full text kept closed. */
export interface RouteGroup {
  group: string;
  lines: string[];
  detail?: string;
}

/** The locations of a route section, as lines of text relative to the route's prefix. */
export function routeLines(route: ServiceRoute): RouteGroup[] {
  const out: RouteGroup[] = [];
  const proxy = (route.proxy ?? []).map((p) => {
    const parts = [s.route.location(p.path, p.upstream)];
    if (p.exact) parts.push(s.route.exact);
    if (p.bodyLimit) parts.push(s.route.bodyLimit(routeSize(p.bodyLimit)));
    if (p.cookiePath) parts.push(s.route.cookiePath);
    if (p.websocket) parts.push(s.route.websocket);
    if (p.timeout) parts.push(s.route.timeout(routeDuration(p.timeout)));
    if (p.category) parts.push(s.route.category(p.category));
    return parts.join(" · ");
  });
  if (proxy.length > 0) out.push({ group: s.route.proxy, lines: proxy });
  const st = route.static;
  if (st) {
    const lines: string[] = [];
    if (st.spa) lines.push(s.route.spa);
    if (st.notFound) lines.push(s.route.notFound(st.notFound));
    if (st.immutable && st.immutable.length > 0) lines.push(s.route.immutable(st.immutable.join(", ")));
    for (const d of st.downloads ?? []) lines.push(s.route.download(d.path, d.type));
    if (lines.length > 0) out.push({ group: s.route.static, lines });
  }
  const redirects = (route.redirects ?? []).map((r) => s.route.redirect(r.from, r.to, r.code ?? 301));
  if (redirects.length > 0) out.push({ group: s.route.redirects, lines: redirects });
  if (route.headers?.csp) {
    out.push({
      group: s.route.headers,
      lines: [s.route.csp(route.headers.cspReportOnly ?? false)],
      detail: route.headers.csp,
    });
  }
  return out;
}

/**
 * Read-only summary of a service's route section and the last result of
 * sending it to the host. Editing happens in the document; the host decides
 * whether the route is granted, so a refusal is shown here, not on save.
 */
export function RoutePanel({ detail }: { detail: ResourceDetail }) {
  const status = detail.service?.route;
  if (!status) return null;
  const route = detail.document.spec.config?.route;
  const groups = route ? routeLines(route) : [];
  const result = [
    {
      key: "result",
      label: s.route.result,
      value: (
        <>
          {status.state ? <Pill view={routeStateView(status.state)} title={status.message} /> : s.route.notSent}
          {status.at && <span className="meta"> · {formatDateTime(status.at)}</span>}
          {status.state && !status.current && <div className="meta">{s.route.stale}</div>}
          {status.message && !status.changes.includes(status.message) && <div className="meta">{status.message}</div>}
        </>
      ),
    },
    ...(status.changes.length > 0
      ? [
          {
            key: "changes",
            label: s.route.changes,
            value: (
              <ul className="plain-list">
                {status.changes.map((c) => (
                  <li key={c}>
                    <code>{c}</code>
                  </li>
                ))}
              </ul>
            ),
          },
        ]
      : []),
    ...(status.dropped.length > 0
      ? [
          {
            key: "dropped",
            label: s.route.dropped,
            value: (
              <ul className="plain-list">
                {status.dropped.map((d) => (
                  <li key={d} className="meta">
                    {d}
                  </li>
                ))}
              </ul>
            ),
          },
        ]
      : []),
  ];
  return (
    <section className="stack">
      <h2>{s.route.title}</h2>
      <div className="panel stack">
        <Facts items={result} />
        {status.state !== "applied" && status.state !== "" && <p className="meta">{s.route.retry}</p>}
      </div>
      {route &&
        (groups.length > 0 ? (
          <CardGrid min={320}>
            {groups.map((g) => (
              <Card key={g.group} title={g.group}>
                <ul className="plain-list">
                  {g.lines.map((l) => (
                    <li key={l} className="list-item">
                      {l}
                    </li>
                  ))}
                </ul>
                {g.detail && (
                  <details>
                    <summary className="meta">{s.route.cspText}</summary>
                    <code>{g.detail}</code>
                  </details>
                )}
              </Card>
            ))}
          </CardGrid>
        ) : (
          <p className="meta">{s.route.defaults}</p>
        ))}
    </section>
  );
}
