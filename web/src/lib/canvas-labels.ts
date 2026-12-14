import type { AriaLabelConfig } from "@xyflow/react";
import { s } from "../strings";

/** The graph canvas's built-in accessibility text and control titles, in the console language. */
export const canvasAriaLabels: Partial<AriaLabelConfig> = {
  "controls.ariaLabel": s.common.canvas.controls,
  "controls.zoomIn.ariaLabel": s.common.canvas.zoomIn,
  "controls.zoomOut.ariaLabel": s.common.canvas.zoomOut,
  "controls.fitView.ariaLabel": s.common.canvas.fitView,
  "minimap.ariaLabel": s.common.minimap,
  "node.a11yDescription.default": s.common.canvas.node,
  "node.a11yDescription.keyboardDisabled": s.common.canvas.nodeMovable,
  "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) => s.common.canvas.nodeMoved(direction, x, y),
  "edge.a11yDescription.default": s.common.canvas.edge,
  "handle.ariaLabel": s.common.canvas.handle,
};
