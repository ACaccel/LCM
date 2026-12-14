import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { agentQuery } from "../../api/queries";
import type { ResourceDetail } from "../../api/types";
import { hostStatusQuery, trafficSeriesQuery } from "../../api/security";
import { Card } from "../../components/card";
import { Async } from "../../components/ui";
import { isRemote } from "../../lib/machine";
import { sec } from "../../strings";
import { RequestsChart } from "./traffic-charts";
import { limitMode } from "./host-state";
import { TrafficRange, TrafficStats, useTrafficWindow } from "./traffic";
import "../../styles/security.css";

interface Scope {
  title: string;
  note?: string;
  filter: { service?: string; machineId?: string };
  /** The traffic and limits tab with the same filter. */
  to: string;
  /** The traffic passes the Nginx of the local host, whose limit mode applies to it. */
  local: boolean;
}

/**
 * Requests, server error rate, response time and over-limit requests of one
 * service or one host, with the requests chart, for a range the reader picks.
 * The security component collects them from Nginx; the traffic and limits tab
 * of the security area compares services and tunes the limits.
 */
function TrafficCard({ title, note, filter, to, local }: Scope) {
  const window = useTrafficWindow();
  const host = useQuery({ ...hostStatusQuery(), enabled: local });
  const limits = local ? limitMode(host.data) : "unknown";
  const q = useQuery(trafficSeriesQuery({ ...filter, from: window.from, to: window.to }, window.bucket));
  return (
    <Card title={title} note={note} right={<TrafficRange value={window.key} onChange={window.pick} />}>
      <div className="stack">
        <Async q={q}>
          {(data) =>
            data.items.length === 0 ? (
              <p className="muted">{sec.traffic.none}</p>
            ) : (
              <>
                <TrafficStats data={data} limits={limits} />
                <RequestsChart data={data} bare />
              </>
            )
          }
        </Async>
        <div>
          <Link to={to}>{sec.traffic.openArea}</Link>
        </div>
      </div>
    </Card>
  );
}

/** The traffic through a service's route; nothing for a service without a route or on a host without the security component. */
export function ServiceTrafficCard({ detail }: { detail: ResourceDetail }) {
  const host = useQuery(hostStatusQuery());
  const hasRoute = Boolean(detail.service?.route?.configured);
  if (!hasRoute || !host.data?.configured) return null;
  return <TrafficCard title={sec.traffic.cardTitle} filter={{ service: detail.name }} to={`/security/traffic?service=${encodeURIComponent(detail.name)}`} local />;
}

/**
 * The traffic of all services behind a machine's Nginx. The local machine has
 * it when the security component is installed for it; a remote machine when
 * it joined with the security grant.
 */
export function MachineTrafficCard({ detail }: { detail: ResourceDetail }) {
  const remote = isRemote(detail);
  const host = useQuery({ ...hostStatusQuery(), enabled: !remote });
  const agent = useQuery({ ...agentQuery(detail.name), enabled: remote });
  const available = remote ? Boolean(agent.data?.credential?.agent.grants.includes("security")) : Boolean(host.data?.configured && host.data.machineId === detail.id);
  if (!available) return null;
  return <TrafficCard title={sec.traffic.hostTitle} note={sec.traffic.hostNote} filter={{ machineId: detail.id }} to={`/security/traffic?machineId=${encodeURIComponent(detail.id)}`} local={!remote} />;
}
