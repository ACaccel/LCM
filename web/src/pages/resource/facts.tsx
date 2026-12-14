import type { ReactNode } from "react";
import type { ResourceDetail } from "../../api/types";
import { Card } from "../../components/card";
import { Fold } from "../../components/fold";
import { Tag } from "../../components/ui";
import { formatDateTime } from "../../lib/format";
import { dashboardUrl } from "../../lib/yamldoc";
import { s } from "../../strings";

/** Label and value pairs of a card body. */
export function FactList({ rows }: { rows: readonly { label: ReactNode; value: ReactNode }[] }) {
  return (
    <dl className="rd-facts">
      {rows.map((r, i) => (
        <div key={i}>
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The link to an external dashboard: it opens a new tab and shows only the host name, the full address is its tooltip. */
function DashboardLink({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={url}>
      {`${new URL(url).host} ↗`}
    </a>
  );
}

/**
 * The row that links to the external dashboard named by the resource's
 * annotation, for spreading into a card's rows: empty when the annotation is
 * absent or not a plain http(s) address.
 */
export function dashboardRows(detail: ResourceDetail): { label: ReactNode; value: ReactNode }[] {
  const url = dashboardUrl(detail.document);
  return url ? [{ label: s.resource.dashboard, value: <DashboardLink url={url} /> }] : [];
}

/** A side card of its own for the types whose overview has no runtime card; nothing without the annotation. */
export function DashboardCard({ detail }: { detail: ResourceDetail }) {
  const url = dashboardUrl(detail.document);
  if (!url) return null;
  return (
    <Card title={s.resource.dashboard}>
      <DashboardLink url={url} />
    </Card>
  );
}

/** Identity and bookkeeping of the resource: what an operator rarely needs and an engineer sometimes does. */
export function TechnicalDetails({ detail }: { detail: ResourceDetail }) {
  const labels = Object.entries(detail.labels);
  const rows: { label: ReactNode; value: ReactNode }[] = [
    { label: s.resource.id, value: <code>{detail.id}</code> },
    ...(detail.connection ? [{ label: s.resource.connection, value: <code>{detail.connection}</code> }] : []),
    ...(labels.length > 0
      ? [
          {
            label: s.resource.labels,
            value: (
              <div className="row tight">
                {labels.map(([k, v]) => (
                  <Tag key={k}>{`${k}=${v}`}</Tag>
                ))}
              </div>
            ),
          },
        ]
      : []),
    { label: s.resource.configVersion, value: `${s.config.version(detail.version)}${s.punct.list}${formatDateTime(detail.updatedAt)}${s.punct.list}${detail.updatedBy.name}` },
    { label: s.resource.created, value: formatDateTime(detail.createdAt) },
    ...(detail.service?.route?.siteSha256 ? [{ label: s.resource.siteSha256, value: <code>{detail.service.route.siteSha256}</code> }] : []),
  ];
  return (
    <section className="ui-card">
      <Fold summary={s.rd.technical(detail.type)}>
        <FactList rows={rows} />
      </Fold>
    </section>
  );
}

