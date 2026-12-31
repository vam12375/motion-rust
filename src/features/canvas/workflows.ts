import type { CanvasGraph, CanvasPoint, GraphNode } from "../../shared/bridge/canvas";
import { NODE_KINDS, NODE_TEMPLATES, type NodeKind } from "./nodeMeta";
import { bounds, nodeBox } from "./SnapGuides";

export interface Workflow {
  name: string;
  graph: CanvasGraph;
}

export function uid(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.() ??
    Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  return prefix + "-" + random;
}

/** 只复制可编辑字段，避免跨项目带入任务、历史记录和素材引用。 */
export function workflowSelection(graph: CanvasGraph, ids: Set<string>): CanvasGraph {
  const nodes = graph.nodes.filter((node) => ids.has(node.id)).map((node) => {
    const data = { ...NODE_TEMPLATES[node.type as NodeKind].defaults };
    const keys = [...Object.keys(data), "color", "container"];
    for (const key of keys) {
      if (key === "assetId" || key === "result" ||
          (key === "name" && (node.type === "image" || node.type === "video"))) continue;
      if (node.data[key] !== undefined) data[key] = node.data[key];
    }
    if (typeof node.data.parentId === "string" && ids.has(node.data.parentId)) data.parentId = node.data.parentId;
    return { ...node, data };
  });
  const edges = graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  return { nodes, edges };
}

/** 画布后端要求全局唯一的节点和连线 ID，包括在不同项目中重复使用同一模板时。 */
export function instantiateWorkflow(graph: CanvasGraph, origin: CanvasPoint = { x: 0, y: 0 }): CanvasGraph {
  const box = bounds(graph.nodes.map(nodeBox));
  const ids = new Map(graph.nodes.map((node) => [node.id, uid("n")]));
  const nodes = graph.nodes.map((node) => {
    const data = { ...node.data };
    if (typeof data.parentId === "string") data.parentId = ids.get(data.parentId);
    return {
      ...node, id: ids.get(node.id)!, data,
      position: { x: node.position.x - box.x + origin.x, y: node.position.y - box.y + origin.y },
    };
  });
  const edges = graph.edges.map((edge) => ({
    ...edge, id: uid("e"), source: ids.get(edge.source)!, target: ids.get(edge.target)!,
  }));
  return { nodes, edges };
}

const STORAGE_KEY = "motion-rust.workflows.v1";

function validNode(node: GraphNode) {
  return typeof node.id === "string" && NODE_KINDS.includes(node.type as NodeKind) &&
    Number.isFinite(node.position.x) && Number.isFinite(node.position.y) && node.data && typeof node.data === "object";
}

function validWorkflow({ name, graph }: Workflow) {
  if (typeof name !== "string" || !name.trim() || !graph.nodes.length || !graph.nodes.every(validNode)) return false;
  const ids = new Set(graph.nodes.map((node) => node.id));
  return ids.size === graph.nodes.length && graph.edges.every((e) => ids.has(e.source) && ids.has(e.target));
}

export function readWorkflows(): Workflow[] | null {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) && stored.every(validWorkflow) ? stored : null;
  } catch {
    return null;
  }
}

export function writeWorkflows(items: Workflow[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}
