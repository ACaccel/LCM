import { useQuery } from "@tanstack/react-query";
import { Fragment, useCallback, useMemo } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { impactQuery, resourcesQuery } from "../../api/queries";
import type { Health, ImpactEntry, Relation, ResourceDetail } from "../../api/types";
import { Card } from "../../components/card";
import { ResourceGraph } from "../../components/resource-graph";
import { StatusBadge } from "../../components/status-badge";
import { ErrorBox } from "../../components/ui";
import { buildNeighbourhood } from "../../lib/topology";
import { s } from "../../strings";

/** Health as the dot class of a list row. */
export const HEALTH_DOT: Record<Health, string> = {
  healthy: "ok",
  degraded: "warn",
  down: "bad",
  unknown: "",
};

/** The order the declared relation types are listed in. */
const DECLARED_ORDER: readonly Relation["type"][] = ["dependsOn", "runsOn", "controlPath"];

const resourcePath = (name: string) => `/resources/${encodeURIComponent(name)}`;

/** The list graph view centred on a resource. */
export const fullGraphPath = (name: string) => `/resources?view=graph&focus=${encodeURIComponent(name)}`;

function Row({ lead, children }: { lead: ReactNode; children: ReactNode }) {
  return (
    <div className="rd-li">
      <span className="lead">{lead}</span>
      <div className="what">{children}</div>
    </div>
  );
}

function Names({ children }: { children: ReactNode[] }) {
  if (children.length === 0) return <span className="muted">{s.rd.relations.none}</span>;
  return (
    <>
      {children.map((c, i) => (
        <Fragment key={i}>
          {i > 0 && s.punct.list}
          {c}
        </Fragment>
      ))}
    </>
  );
}

/** A dependent in compact form; one that reaches this resource through another says through which. */
function entryLink(e: ImpactEntry, self: string): ReactNode {
  return (
    <span key={e.name}>
      <Link to={resourcePath(e.name)} title={`${s.relations.types[e.relation] ?? e.relation} ${s.relations.via} ${e.via}`}>
        {e.name}
      </Link>
      {e.via !== self && <span className="muted small"> {s.rd.relations.through(e.via)}</span>}
    </span>
  );
}

/**
 * What a resource relates to, in one card of its overview: the relations its
 * document declares, the managed resources that depend on it or reach others
 * through it, as the server computes them, a compact graph of that
 * neighbourhood and a link to the full graph. The relations themselves are
 * edited in the definition on the config tab.
 */
export function RelationsCard({ detail }: { detail: ResourceDetail }) {
  const managed = detail.phase !== "unmanaged";
  const resources = useQuery(resourcesQuery());
  const impact = useQuery({ ...impactQuery(detail.name), enabled: managed });
  const navigate = useNavigate();
  const open = useCallback((name: string) => void navigate(resourcePath(name)), [navigate]);
  const topology = useMemo(() => buildNeighbourhood(detail, impact.data, resources.data ?? []), [detail, impact.data, resources.data]);
  const health = new Map((resources.data ?? []).map((r) => [r.name, r.health]));
  const known = new Set((resources.data ?? []).map((r) => r.name));
  // The server says which targets do not exist; the list only adds the health dot.
  const unresolved = new Set(detail.unresolvedRelations);
  const declared = detail.document.spec.relations ?? [];
  const groups = DECLARED_ORDER.map((type) => ({ type, targets: declared.filter((r) => r.type === type).map((r) => r.target) })).filter((g) => g.targets.length > 0 || g.type === "dependsOn");
  const dependents = impact.data?.dependents ?? [];
  const control = impact.data?.controlDependents ?? [];

  const target = (name: string) => (
    <span key={name}>
      <span className={`rd-dot ${HEALTH_DOT[health.get(name) ?? "unknown"]}`} aria-hidden="true" />{" "}
      {known.has(name) ? <Link to={resourcePath(name)}>{name}</Link> : name}
      {unresolved.has(name) && (
        <>
          {" "}
          <StatusBadge state="warn" label={s.relations.unresolved} />
        </>
      )}
    </span>
  );

  return (
    <Card title={s.rd.relations.title} right={topology.edges.length > 0 ? <Link to={fullGraphPath(detail.name)}>{s.rd.relations.fullGraph}</Link> : undefined} flush>
      {groups.map((g) => (
        <Row key={g.type} lead={g.type === "dependsOn" ? s.rd.relations.dependsOn : (s.relations.types[g.type] ?? g.type)}>
          <Names>{g.targets.map(target)}</Names>
        </Row>
      ))}
      {managed && (
        <>
          <Row lead={s.rd.relations.dependents}>{impact.isPending ? <span className="muted">…</span> : <Names>{dependents.map((e) => entryLink(e, detail.name))}</Names>}</Row>
          <Row lead={s.relations.controlDependents}>{impact.isPending ? <span className="muted">…</span> : <Names>{control.map((e) => entryLink(e, detail.name))}</Names>}</Row>
        </>
      )}
      {(resources.error || impact.error) && (
        <div className="rd-li">
          <ErrorBox error={resources.error ?? impact.error} onRetry={() => void (resources.error ? resources.refetch() : impact.refetch())} />
        </div>
      )}
      {topology.edges.length > 0 && (
        <div className="rd-relgraph">
          <ResourceGraph topology={topology} focus={detail.name} onOpen={open} small />
        </div>
      )}
      {managed && (
        <p className="muted small rd-relnote">{s.relations.retiredNote}</p>
      )}
    </Card>
  );
}
