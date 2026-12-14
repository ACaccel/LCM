import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { Link, useNavigate } from "react-router";
import { impactQuery, resourcesQuery } from "../../api/queries";
import type { ImpactEntry, ResourceDetail, ResourceSummary } from "../../api/types";
import { TypeTag } from "../../components/badges";
import { Card, CardGrid } from "../../components/layout-blocks";
import { ResourceGraph, TopologyLegend } from "../../components/resource-graph";
import { Async, ErrorBox, Pill } from "../../components/ui";
import { buildNeighbourhood } from "../../lib/topology";
import { s } from "../../strings";

function ResourceLink({ name }: { name: string }) {
  return <Link to={`/resources/${encodeURIComponent(name)}`}>{name}</Link>;
}

function AffectedList({ entries, empty }: { entries: ImpactEntry[]; empty: string }) {
  if (!entries.length) return <p className="meta">{empty}</p>;
  return (
    <ul className="plain-list">
      {entries.map((e) => (
        <li key={e.name} className="list-item divided">
          <ResourceLink name={e.name} /> <span className="meta">{s.resourceType[e.type]}</span>
          <span className="meta block">
            {s.relations.types[e.relation] ?? e.relation} {s.relations.via} <ResourceLink name={e.via} />
            {e.depth > 1 ? ` · ${s.relations.depth} ${e.depth}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

function DeclaredList({ detail, byName }: { detail: ResourceDetail; byName: Map<string, ResourceSummary> }) {
  const relations = detail.document.spec.relations ?? [];
  // The server says which targets exist; the list only adds links and types.
  const unresolved = new Set(detail.unresolvedRelations);
  if (relations.length === 0) return <p className="meta">{s.relations.empty}</p>;
  return (
    <ul className="plain-list">
      {relations.map((r) => {
        const target = byName.get(r.target);
        return (
          <li key={`${r.type}/${r.target}`} className="list-item divided">
            <span className="meta">{s.relations.types[r.type] ?? r.type}</span> {target ? <ResourceLink name={r.target} /> : r.target}{" "}
            {unresolved.has(r.target) ? <Pill view={{ tone: "warn", icon: "▲", label: s.relations.unresolved }} /> : target && <TypeTag type={target.type} adapter={target.adapter} />}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Relations the document declares, and the managed resources that depend on
 * this one or are controlled through it, as the server computes them, side by
 * side as cards. A resource with neither gets one short line instead of three
 * empty cards.
 */
export function RelationsTab({ detail }: { detail: ResourceDetail }) {
  const declared = (detail.document.spec.relations ?? []).length > 0;
  const managed = detail.phase !== "unmanaged";
  const resources = useQuery(resourcesQuery());
  const impact = useQuery({ ...impactQuery(detail.name), enabled: managed });
  const byName = new Map((resources.data ?? []).map((r) => [r.name, r]));
  const navigate = useNavigate();
  const open = useCallback((name: string) => void navigate(`/resources/${encodeURIComponent(name)}`), [navigate]);
  const topology = useMemo(() => buildNeighbourhood(detail, impact.data, resources.data ?? []), [detail, impact.data, resources.data]);
  const declaredCard = (
    <Card title={s.relations.outgoing}>
      <DeclaredList detail={detail} byName={byName} />
      <ErrorBox error={resources.error} onRetry={() => void resources.refetch()} />
    </Card>
  );
  const nonePanel = <p className="meta">{managed ? s.relations.none : s.relations.empty}</p>;
  return (
    <div className="stack">
      {topology.edges.length > 0 && (
        <section className="panel stack">
          <h2>{s.relations.graph}</h2>
          <TopologyLegend />
          <ResourceGraph topology={topology} focus={detail.name} onOpen={open} small />
        </section>
      )}
      {!managed ? (
        declared ? (
          <CardGrid>{declaredCard}</CardGrid>
        ) : (
          nonePanel
        )
      ) : (
        <Async q={impact}>
          {(imp) =>
            !declared && imp.dependents.length === 0 && imp.controlDependents.length === 0 ? (
              nonePanel
            ) : (
              <>
                <CardGrid min={300}>
                  {declaredCard}
                  <Card title={s.relations.dependents}>
                    <AffectedList entries={imp.dependents} empty={s.relations.noDependents} />
                  </Card>
                  <Card title={s.relations.controlDependents}>
                    <AffectedList entries={imp.controlDependents} empty={s.relations.noControlDependents} />
                  </Card>
                </CardGrid>
                <p className="meta">{s.relations.retiredNote}</p>
              </>
            )
          }
        </Async>
      )}
    </div>
  );
}
