import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { resourcesQuery } from "../api/queries";
import { Card } from "../components/card";
import { EmptyState } from "../components/empty-state";
import { ResourceGraph, TopologyLegend } from "../components/resource-graph";
import { ErrorBox, Spinner } from "../components/ui";
import { buildTopology, withStatus } from "../lib/topology";
import type { Topology } from "../lib/topology";
import { s } from "../strings";

/** The edges of a topology as text, for readers who do not use the canvas. */
function edgeList(topology: Topology) {
  return {
    summary: `${s.topology.edgeList}${s.punct.colon}${s.topology.edgeCount(topology.edges.length)}`,
    content: (
      <ul className="topo-edges">
        {topology.edges.map((e) => (
          <li key={e.id}>
            {e.from} {s.relations.types[e.type] ?? e.type} {e.to}
          </li>
        ))}
      </ul>
    ),
  };
}

/** Every resource with the relations its document declares, drawn as a graph; click one to open it. */
export function TopologyView() {
  const navigate = useNavigate();
  // The list summaries carry the relations, so the whole view is one request.
  const list = useQuery(resourcesQuery());
  // `focus` names the resource the view is centred on and outlines; a resource without relations needs the full view to be seen at all.
  const [params] = useSearchParams();
  const focus = params.get("focus") ?? undefined;
  const [onlyLinked, setOnlyLinked] = useState(true);
  const open = useCallback((name: string) => void navigate(`/resources/${encodeURIComponent(name)}`), [navigate]);
  const topology = useMemo(() => {
    const resources = list.data ?? [];
    const relations = new Map(resources.map((r) => [r.name, r.relations]));
    const linked = withStatus(buildTopology(resources, relations, { onlyLinked }), resources);
    if (!focus || !onlyLinked || linked.nodes.some((n) => n.name === focus)) return linked;
    return withStatus(buildTopology(resources, relations), resources);
  }, [list.data, onlyLinked, focus]);
  return (
    <div className="stack">
      <ErrorBox error={list.error} onRetry={() => void list.refetch()} />
      {list.isPending ? (
        <Spinner label={s.topology.loading} />
      ) : list.data?.length === 0 ? (
        <EmptyState title={s.topology.noResources} />
      ) : (
        <>
          <div className="topo-bar">
            <label className="check">
              <input type="checkbox" checked={onlyLinked} onChange={(e) => setOnlyLinked(e.target.checked)} />
              {s.topology.onlyLinked}
            </label>
            <TopologyLegend />
          </div>
          {topology.nodes.length === 0 ? (
            <EmptyState title={s.topology.empty} hint={s.topology.help} />
          ) : (
            <Card flush fold={topology.edges.length > 0 ? edgeList(topology) : undefined}>
              <ResourceGraph topology={topology} onOpen={open} focus={focus} centreOnFocus={focus !== undefined} />
              <p className="meta topo-help">{s.topology.help}</p>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
