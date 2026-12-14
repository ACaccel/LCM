import { Background, BaseEdge, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Edge, EdgeProps, Node, NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { memo, useMemo } from "react";
import { healthView } from "../lib/status";
import type { ObjectState } from "../lib/state";
import { edgeRoute, roundedPath } from "../lib/topology";
import type { RelationType, Topology } from "../lib/topology";
import { canvasAriaLabels } from "../lib/canvas-labels";
import { s } from "../strings";

interface ResourceNodeData extends Record<string, unknown> {
  name: string;
  typeLabel: string;
  tone: string;
  icon: string;
  healthLabel: string;
  missing: boolean;
  focus: boolean;
  onOpen: (name: string) => void;
}

type ResourceNode = Node<ResourceNodeData, "resource">;

const STATE_VIEW: Record<ObjectState, { tone: string; icon: string }> = {
  ok: { tone: "ok", icon: "✓" },
  warn: { tone: "warn", icon: "▲" },
  bad: { tone: "bad", icon: "✕" },
  info: { tone: "info", icon: "↻" },
  off: { tone: "neutral", icon: "?" },
};

/**
 * A resource as a button: keyboard users reach it with Tab and open it with
 * Enter. Health is written as text and an icon next to the coloured edge.
 */
const ResourceNodeView = memo(function ResourceNodeView({ data }: NodeProps<ResourceNode>) {
  const cls = `topo-node ${data.missing ? "neutral" : data.tone}${data.focus ? " focus" : ""}`;
  return (
    <div className={cls}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button type="button" className="topo-open nodrag" aria-label={data.missing ? `${data.name}${s.punct.comma}${s.topology.unresolved}` : [s.topology.open(data.name), data.typeLabel, data.healthLabel].join(s.punct.comma)} disabled={data.missing} onClick={() => data.onOpen(data.name)}>
        <span className="tn-name" title={data.name}>
          {data.name}
        </span>
        <span className="tn-meta">
          <span>{data.missing ? s.topology.unresolved : data.typeLabel}</span>
          {!data.missing && (
            <span>
              <span aria-hidden="true">{data.icon} </span>
              {data.healthLabel}
            </span>
          )}
        </span>
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});

/**
 * An edge that skips columns: it leaves the source, runs along the gutter
 * between two rows and enters the target, so it does not cross the nodes of
 * the columns in between.
 */
function RoutedEdge({ id, sourceX, sourceY, targetX, targetY, data, style, markerEnd }: EdgeProps<Edge<{ lane: number }>>) {
  const path = roundedPath(edgeRoute({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, data?.lane));
  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />;
}

const nodeTypes = { resource: ResourceNodeView };
const edgeTypes = { routed: RoutedEdge };

const EDGE_STYLE: Record<RelationType, { stroke: string; dash?: string }> = {
  dependsOn: { stroke: "var(--muted)" },
  runsOn: { stroke: "var(--muted)", dash: "2 4" },
  controlPath: { stroke: "var(--info)", dash: "7 4" },
};

/** Legend of the three relation types, matching the edge styles. */
export function TopologyLegend() {
  return (
    <div className="topo-legend" aria-label={s.topology.legend}>
      {(Object.keys(EDGE_STYLE) as RelationType[]).map((t) => (
        <span key={t}>
          <i className={`edge-key ${t}`} aria-hidden="true" />
          {s.relations.types[t] ?? t}
        </span>
      ))}
    </div>
  );
}

interface Props {
  topology: Topology;
  onOpen: (name: string) => void;
  /** The resource whose page this graph is on, outlined. */
  focus?: string;
  /** A compact canvas for a tab. */
  small?: boolean;
  /** Centre the view on the focused node instead of fitting the whole graph; the rest stays reachable by panning. */
  centreOnFocus?: boolean;
}

function Inner({ topology, onOpen, focus, small, centreOnFocus }: Props) {
  const centred = centreOnFocus && topology.nodes.some((n) => n.name === focus) ? focus : undefined;
  const nodes = useMemo<ResourceNode[]>(
    () =>
      topology.nodes.map((n) => {
        // The shared status rule when the node knows the resource's state, else its health alone.
        const view = n.status ? { ...STATE_VIEW[n.status.state], label: n.status.label ?? s.ui.status[n.status.state] } : healthView(n.health);
        return {
          id: n.name,
          type: "resource",
          position: { x: n.x, y: n.y },
          draggable: false,
          connectable: false,
          data: {
            name: n.name,
            typeLabel: n.type === "unknown" ? "" : (s.resourceType[n.type] ?? n.type),
            tone: view.tone,
            icon: view.icon,
            healthLabel: view.label,
            missing: n.missing,
            focus: n.name === focus,
            onOpen,
          },
        };
      }),
    [topology.nodes, focus, onOpen],
  );
  const edges = useMemo<Edge[]>(
    () =>
      topology.edges.map((e) => {
        const style = EDGE_STYLE[e.type];
        return {
          id: e.id,
          source: e.from,
          target: e.to,
          type: e.lane === undefined ? "smoothstep" : "routed",
          data: e.lane === undefined ? undefined : { lane: e.lane },
          ariaLabel: `${e.from} ${s.relations.types[e.type] ?? e.type} ${e.to}`,
          style: { stroke: style.stroke, strokeWidth: 1.6, strokeDasharray: style.dash },
          markerEnd: { type: MarkerType.ArrowClosed, color: style.stroke },
        };
      }),
    [topology.edges],
  );
  return (
    <div className={`graph-wrap topo-wrap${small ? " small" : ""}`}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        fitView
        fitViewOptions={{ padding: 0.15, minZoom: small ? 0.3 : 0.45, maxZoom: 1, ...(centred ? { nodes: [{ id: centred }] } : {}) }}
        minZoom={0.2}
        maxZoom={1.5}
        colorMode="dark"
        ariaLabelConfig={canvasAriaLabels}
        aria-label={s.topology.graph}
      >
        <Background gap={20} />
        {!small && <Controls showInteractive={false} />}
      </ReactFlow>
    </div>
  );
}

/**
 * Resources and the relations between them. Shared by the topology page and
 * the relations tab; layout comes from lib/topology.
 */
export function ResourceGraph(props: Props) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}
