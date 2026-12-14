import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { policiesQuery } from "../../api/queries";
import { Card } from "../../components/card";
import { s } from "../../strings";
import { CopyButton } from "./copy-button";

/** The API prefix of the console's own origin; a remote system may reach LCM under another host name. */
function apiBase(): string {
  return `${window.location.origin}/api/v1`;
}

interface Endpoint {
  key: string;
  name: ReactNode;
  url: string;
  /** What to point at it. */
  about: string;
  /** Which credential the call needs. */
  auth: string;
}

function EndpointRows({ title, rows }: { title: string; rows: readonly Endpoint[] }) {
  return (
    <tbody>
      <tr className="group">
        <td colSpan={3}>{title}</td>
      </tr>
      {rows.map((r) => (
        <tr key={r.key}>
          <td className="name">{r.name}</td>
          <td>
            <span className="set-url">
              <code>{r.url}</code>
              <CopyButton small text={r.url} />
            </span>
          </td>
          <td className="small">
            {r.about}
            <span className="set-note"> {r.auth}</span>
          </td>
        </tr>
      ))}
    </tbody>
  );
}

/**
 * The addresses outside systems call: alert receivers, heartbeats, the GitHub
 * push hook and the webhooks of deployed policies. They are built from this
 * console's own origin, which a remote system may not be able to reach under
 * the same name.
 */
export function EndpointsCard() {
  const policies = useQuery(policiesQuery());
  const base = apiBase();
  const e = s.settings.endpoints;
  const alerts: Endpoint[] = (["alertmanager", "uptime-kuma", "gatus", "generic"] as const).map((source) => ({
    key: source,
    name: e.alertSources[source],
    url: `${base}/hooks/alerts/${source}`,
    about: e.alertAbout[source],
    auth: e.tokenIngest,
  }));
  const webhooks: Endpoint[] = (policies.data ?? [])
    .filter((p) => p.deployed)
    .flatMap((p) =>
      p.triggers
        .filter((t) => t.type === "trigger.webhook" && typeof t.props["name"] === "string" && t.props["name"] !== "")
        .map((t) => ({
          key: `${p.name}/${t.id}`,
          name: p.name,
          url: `${base}/hooks/${encodeURIComponent(String(t.props["name"]))}`,
          about: e.webhookOf(p.name),
          auth: t.props["hmacSecret"] ? e.signed : e.tokenIngest,
        })),
    );
  return (
    <section id="inbound" className="set-anchor">
      <Card
        title={e.title}
        note={e.about(window.location.origin)}
        right={
          <Link className="btn small" to="/settings/api?create=ingest">
            {e.createToken}
          </Link>
        }
        flush
      >
        <p className="set-note set-pad">{e.ingestHint}</p>
        <table className="t set-endpoints" aria-label={e.title}>
          <thead>
            <tr>
              <th>{e.sender}</th>
              <th>{e.address}</th>
              <th>{e.use}</th>
            </tr>
          </thead>
          <EndpointRows title={e.groups.alerts} rows={alerts} />
          <EndpointRows
            title={e.groups.heartbeats}
            rows={[{ key: "heartbeat", name: e.heartbeat, url: `${base}/heartbeats/{resource}/{check}`, about: e.heartbeatAbout, auth: e.tokenIngest }]}
          />
          <EndpointRows title={e.groups.github} rows={[{ key: "github", name: "GitHub", url: `${base}/hooks/github`, about: e.githubAbout, auth: e.githubAuth }]} />
          <EndpointRows
            title={e.groups.webhooks}
            rows={
              webhooks.length > 0
                ? webhooks
                : [{ key: "webhook", name: e.webhook, url: `${base}/hooks/{name}`, about: policies.data ? e.webhookNone : e.webhookAbout, auth: e.tokenIngest }]
            }
          />
        </table>
      </Card>
    </section>
  );
}
