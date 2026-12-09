import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { Link, useNavigate } from "react-router";
import { impactQuery, resourcesQuery } from "../../api/queries";
import type { ImpactEntry, ResourceDetail, ResourceSummary } from "../../api/types";
import { TypeTag } from "../../components/badges";
import { ResourceGraph, TopologyLegend } from "../../components/resource-graph";
import { Async, Empty, ErrorBox, Pill } from "../../components/ui";
import { buildNeighbourhood } from "../../lib/topology";
import { s } from "../../strings";

function ResourceLink({ name }: { name: string }) {
  return <Link to={`/resources/${encodeURIComponent(name)}`}>{name}</Link>;
}

function AffectedTable({ entries, empty }: { entries: ImpactEntry[]; empty: string }) {
  if (!entries.length) return <Empty>{empty}</Empty>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{s.relations.target}</th>
            <th>{s.resources.columns.type}</th>
            <th>{s.relations.type}</th>
            <th>{s.relations.via}</th>
            <th>{s.relations.depth}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.name}>
              <td>
                <ResourceLink name={e.name} />
              </td>
              <td>{s.resourceType[e.type]}</td>
              <td>{s.relations.types[e.relation] ?? e.relation}</td>
              <td>
                <ResourceLink name={e.via} />
              </td>
              <td>{e.depth}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DeclaredTable({ detail, byName }: { detail: ResourceDetail; byName: Map<string, ResourceSummary> }) {
  const relations = detail.document.spec.relations ?? [];
  // The server says which targets exist; the list only adds links and types.
  const unresolved = new Set(detail.unresolvedRelations);
  if (relations.length === 0) return <Empty>{s.relations.empty}</Empty>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{s.relations.type}</th>
            <th>{s.relations.target}</th>
            <th>{s.resources.columns.type}</th>
          </tr>
        </thead>
        <tbody>
          {relations.map((r) => {
            const target = byName.get(r.target);
            return (
              <tr key={`${r.type}/${r.target}`}>
                <td>{s.relations.types[r.type] ?? r.type}</td>
                <td>{target ? <ResourceLink name={r.target} /> : r.target}</td>
                <td>
                  {unresolved.has(r.target) ? (
                    <Pill view={{ tone: "warn", icon: "▲", label: s.relations.unresolved }} />
                  ) : (
                    target && <TypeTag type={target.type} adapter={target.adapter} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Relations the document declares, and the managed resources that depend on
 * this one or are controlled through it, as the server computes them. A
 * resource with neither gets one short panel instead of three empty ones.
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
  const declaredPanel = (
    <section className="panel stack">
      <h2>{s.relations.outgoing}</h2>
      <p className="meta">{s.relations.help}</p>
      <DeclaredTable detail={detail} byName={byName} />
      <ErrorBox error={resources.error} onRetry={() => void resources.refetch()} />
    </section>
  );
  const nonePanel = (
    <section className="panel stack">
      <h2>{s.relations.title}</h2>
      <p>{managed ? s.relations.none : s.relations.empty}</p>
      <p className="meta">{s.relations.help}</p>
      <p className="meta">{s.relations.noneHelp}</p>
    </section>
  );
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
        declared ? declaredPanel : nonePanel
      ) : (
        <Async q={impact}>
          {(imp) =>
            !declared && imp.dependents.length === 0 && imp.controlDependents.length === 0 ? (
              nonePanel
            ) : (
              <>
                {declaredPanel}
                <section className="panel stack">
                  <h2>{s.relations.dependents}</h2>
                  <p className="meta">{s.relations.dependentsHelp}</p>
                  <AffectedTable entries={imp.dependents} empty={s.relations.noDependents} />
                </section>
                <section className="panel stack">
                  <h2>{s.relations.controlDependents}</h2>
                  <p className="meta">{s.relations.controlDependentsHelp}</p>
                  <AffectedTable entries={imp.controlDependents} empty={s.relations.noControlDependents} />
                </section>
                <p className="meta">{s.relations.retiredNote}</p>
              </>
            )
          }
        </Async>
      )}
    </div>
  );
}
