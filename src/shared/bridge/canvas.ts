import type { UnlistenFn } from "@tauri-apps/api/event";
import { invoke, listen } from "./runtime";

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface GraphNode {
  id: string;
  type: string;
  position: CanvasPoint;
  width?: number | null;
  height?: number | null;
  data: Record<string, unknown>;
}

export interface GraphEdge {
  id: string;
  source: string;
  sourceHandle?: string | null;
  target: string;
  targetHandle?: string | null;
  edgeType?: string;
}

export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasSummary {
  id: string;
  projectId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  nodeCount: number;
  edgeCount: number;
}

export interface CanvasGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  viewport?: CanvasViewport | null;
}

export interface CanvasRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CanvasMeta {
  nodeCount: number;
  edgeCount: number;
  viewport: CanvasViewport | null;
  bounds: CanvasRect | null;
}

export interface ViewportQuery {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  maxNodes?: number | null;
  includeEdges?: boolean | null;
  maxEdges?: number | null;
  includeOverview?: boolean | null;
  includeCounts?: boolean | null;
}

export interface NodePoint {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasViewportData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  totalNodes: number;
  totalEdges: number;
  inViewNodes: number;
  truncated: boolean;
  bounds: CanvasRect | null;
  overview: NodePoint[];
}

export interface CanvasSearchHit {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  summary: string;
}

export interface CanvasPatch {
  upsertNodes?: GraphNode[];
  deleteNodeIds?: string[];
  upsertEdges?: GraphEdge[];
  deleteEdgeIds?: string[];
}

export interface CanvasPatchResult {
  nodesUpserted: number;
  nodesDeleted: number;
  edgesUpserted: number;
  edgesDeleted: number;
}

export const canvasApi = {
  list: (projectId: string) =>
    invoke<CanvasSummary[]>("canvases_list", { projectId }),
  create: (projectId: string, name: string) =>
    invoke<CanvasSummary>("canvas_create", { projectId, name }),
  rename: (id: string, name: string) =>
    invoke<CanvasSummary>("canvas_rename", { id, name }),
  remove: (id: string) => invoke<void>("canvas_delete", { id }),
  load: (canvasId: string) => invoke<CanvasGraph>("canvas_load", { canvasId }),
  save: (canvasId: string, graph: CanvasGraph) =>
    invoke<void>("canvas_save", { canvasId, graph }),
  saveViewport: (canvasId: string, viewport: CanvasViewport) =>
    invoke<void>("canvas_save_viewport", { canvasId, viewport }),
  meta: (canvasId: string) => invoke<CanvasMeta>("canvas_meta", { canvasId }),
  viewport: (canvasId: string, query: ViewportQuery) =>
    invoke<CanvasViewportData>("canvas_viewport", { canvasId, query }),
  hasNode: (canvasId: string, nodeId: string, nodeType: string) =>
    invoke<boolean>("canvas_has_node", { canvasId, nodeId, nodeType }),
  workflowInputs: (canvasId: string, nodeIds: string[]) =>
    invoke<CanvasGraph>("canvas_workflow_inputs", { canvasId, nodeIds }),
  writeOutput: (canvasId: string, nodeId: string, output: Record<string, unknown>) =>
    invoke<void>("canvas_write_output", { canvasId, nodeId, output }),
  selectionEdges: (canvasId: string, nodeIds: string[], includeExternal: boolean) =>
    invoke<GraphEdge[]>("canvas_selection_edges", { canvasId, nodeIds, includeExternal }),
  overview: (canvasId: string, maxPoints?: number) =>
    invoke<NodePoint[]>("canvas_overview", { canvasId, maxPoints: maxPoints ?? null }),
  search: (canvasId: string, query: string, limit?: number) =>
    invoke<CanvasSearchHit[]>("canvas_search", { canvasId, query, limit: limit ?? null }),
  applyPatch: (canvasId: string, patch: CanvasPatch) =>
    invoke<CanvasPatchResult>("canvas_apply_patch", { canvasId, patch }),
  bulkInsert: (canvasId: string, graph: CanvasGraph) =>
    invoke<CanvasPatchResult>("canvas_bulk_insert", { canvasId, graph }),
  stressSeed: (canvasId: string, count: number) =>
    invoke<CanvasPatchResult>("canvas_stress_seed", { canvasId, count }),
};

export interface CanvasChangedPayload {
  projectId: string;
  nodeId: string;
  assetId: string;
  name: string;
}

/** 生成任务完成并把结果回填到画布节点时触发。 */
export function onCanvasChanged(
  handler: (payload: CanvasChangedPayload) => void,
): Promise<UnlistenFn> {
  return listen<CanvasChangedPayload>("canvas-changed", handler);
}
