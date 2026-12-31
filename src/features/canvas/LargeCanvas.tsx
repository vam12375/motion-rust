import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { canvasApi, onCanvasChanged } from "../../shared/bridge/canvas";
import type {
  CanvasMeta,
  CanvasPatch,
  CanvasRect,
  CanvasViewport,
  CanvasViewportData,
  GraphEdge,
  GraphNode,
  NodePoint,
} from "../../shared/bridge/canvas";
import { jobsApi, type ProviderInfo } from "../../shared/bridge/jobs";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { useAppStore } from "../../app/store";
import { assetsApi, type Asset } from "../../shared/bridge/assets";
import { bounds, nodeBox, snapBounds, SnapGuides, useCanvasInteraction } from "./SnapGuides";
import { WorkflowLibrary, saveAsWorkflow } from "./WorkflowLibrary";
import { instantiateWorkflow, uid, workflowSelection, type Workflow } from "./workflows";
import { RunBadge, useWorkflow } from "./WorkflowControls";
import { withGenerationResult } from "./generationResult";
import { CanvasInspector } from "./CanvasInspector";
import { CanvasMenu, CanvasTools, CanvasViewTools, NodePicker } from "./CanvasTools";
import { KeyboardShortcutsDialog } from "./KeyboardShortcutsDialog";
import { NodeGeneratorBar } from "./NodeGeneratorBar";
import { useViewportSave } from "./useViewportSave";
import {
  CanvasAssetsContext,
  nodeKindOf,
  nodeIconClass,
  NODE_TEMPLATES,
  nodeColorClass,
  type NodeKind,
} from "./nodeMeta";

const DEFAULT_NODE_WIDTH = 220;
const DEFAULT_NODE_HEIGHT = 90;
const MAX_VISIBLE_NODES = 600;
const MAX_VISIBLE_EDGES = 2000;
const MIN_ZOOM = 0.003;
const MAX_ZOOM = 3;

function nodeWidth(node: GraphNode): number {
  return typeof node.width === "number" && node.width > 0 ? node.width : DEFAULT_NODE_WIDTH;
}

function nodeHeight(node: GraphNode): number {
  return typeof node.height === "number" && node.height > 0 ? node.height : DEFAULT_NODE_HEIGHT;
}

function nodeSummary(node: GraphNode): string {
  const data = node.data ?? {};
  if (typeof data.text === "string" && data.text.trim()) return data.text.trim();
  if (typeof data.prompt === "string" && data.prompt.trim()) return data.prompt.trim();
  if (typeof data.name === "string" && data.name.trim()) return data.name.trim();
  if (typeof data.label === "string" && data.label.trim()) return data.label.trim();
  return node.id;
}

function fitBounds(
  bounds: CanvasRect | null,
  width: number,
  height: number,
): CanvasViewport {
  if (!bounds || width <= 0 || height <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const padding = 60;
  const zoom = Math.min(
    2,
    Math.max(MIN_ZOOM, Math.min((width - padding * 2) / bw, (height - padding * 2) / bh)),
  );
  return {
    zoom,
    x: (width - bw * zoom) / 2 - bounds.minX * zoom,
    y: (height - bh * zoom) / 2 - bounds.minY * zoom,
  };
}

/**
 * 大图模式：只渲染视口内节点，视口查询由 Rust 侧 R-Tree / Mock 后端完成。
 * 用于 1,500+ 节点（目标 10 万级）下的平移、缩放、选择、拖动与属性编辑。
 */
export function LargeCanvas({
  canvasId,
  initialMeta,
}: {
  canvasId: string;
  initialMeta: CanvasMeta;
}) {
  const projectId = useAppStore((state) => state.currentProject?.id ?? "");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [assets, setAssets] = useState<Asset[]>([]);
  const assetsById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const [meta, setMeta] = useState<CanvasMeta>(initialMeta);
  const [viewport, setViewport] = useState<CanvasViewport>(
    initialMeta.viewport ?? { x: 0, y: 0, zoom: 1 },
  );
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [visible, setVisible] = useState<CanvasViewportData | null>(null);
  const [overview, setOverview] = useState<NodePoint[]>([]);
  const [selection, setSelection] = useState<GraphNode[]>([]);
  const selectedNode = selection.length === 1 ? selection[0] : null;
  const selectedIds = useMemo(() => new Set(selection.map((node) => node.id)), [selection]);
  const { tools, guides, bypass, setGuides } = useCanvasInteraction();
  const [rect, setRect] = useState<CanvasRect | null>(null);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [panning, setPanning] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [quickMenu, setQuickMenu] = useState<{
    x: number;
    y: number;
    flow: { x: number; y: number };
  } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef<CanvasViewportData | null>(null);
  visibleRef.current = visible;
  const historyRef = useRef<{
    past: Array<{ undo: CanvasPatch; redo: CanvasPatch }>;
    future: Array<{ undo: CanvasPatch; redo: CanvasPatch }>;
  }>({ past: [], future: [] });
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectionPending = useRef(false);
  const querySeq = useRef(0);
  const initialViewportRef = useRef<CanvasViewport | null>(null);
  const scheduleViewportSave = useViewportSave(canvasId);

  const isCurrentSelection = useCallback(() => {
    const app = useAppStore.getState();
    return containerRef.current?.isConnected && app.section === "canvas" && app.canvasId === canvasId &&
      app.currentProject?.id === projectId && selectionRef.current.length === selection.length &&
      selection.every((node, index) => selectionRef.current[index] === node);
  }, [canvasId, projectId, selection]);

  // 容器尺寸
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      setSize({ width: rect.width, height: rect.height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 首次进入时恢复或适配视口
  useEffect(() => {
    if (size.width <= 0 || size.height <= 0 || initialViewportRef.current) return;
    initialViewportRef.current = initialMeta.viewport ?? fitBounds(initialMeta.bounds, size.width, size.height);
    setViewport(initialViewportRef.current);
  }, [size, initialMeta]);

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await canvasApi.overview(canvasId, 1500));
    } catch {
      // 概览加载失败不影响主画布
    }
  }, [canvasId]);

  useEffect(() => {
    void loadOverview();
    void assetsApi.list(projectId).then(setAssets).catch(() => {});
    jobsApi
      .providers()
      .then(setProviders)
      .catch(() => {});
  }, [loadOverview, projectId]);

  // 视口查询（节流 60ms；过期响应丢弃）
  useEffect(() => {
    if (size.width <= 0 || size.height <= 0) return;
    const timer = window.setTimeout(async () => {
      const seq = ++querySeq.current;
      const v = viewport;
      try {
        const data = await canvasApi.viewport(canvasId, {
          minX: -v.x / v.zoom,
          minY: -v.y / v.zoom,
          maxX: (size.width - v.x) / v.zoom,
          maxY: (size.height - v.y) / v.zoom,
          maxNodes: MAX_VISIBLE_NODES,
          includeEdges: v.zoom >= 0.28,
          maxEdges: MAX_VISIBLE_EDGES,
          includeCounts: true,
        });
        if (seq !== querySeq.current) return;
        setVisible(data);
        // 缩放到抽样层时不允许继续操作已经不可见的多选节点。
        const ids = new Set(data.nodes.map((node) => node.id));
        setSelection((items) => items.length < 2 ? items : data.truncated ? [] : items.filter((node) => ids.has(node.id)));
        setMeta((prev) => ({
          ...prev,
          nodeCount: data.totalNodes,
          edgeCount: data.totalEdges,
        }));
        setLoading(false);
      } catch (err) {
        if (seq === querySeq.current) {
          setError(errorMessage(err));
          setLoading(false);
        }
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [canvasId, viewport, size]);

  // 仅跳过初次恢复或适配，后续用户操作不依赖 ResizeObserver 的触发时机。
  useEffect(() => {
    if (!initialViewportRef.current || viewport === initialViewportRef.current) return;
    scheduleViewportSave(viewport);
  }, [viewport, scheduleViewportSave]);

  // 滚轮缩放（以光标为中心）
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if ((event.target as Element).closest(".large-ui")) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const current = viewportRef.current;
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * 0.0012);
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.zoom * factor));
      const flowX = (pointerX - current.x) / current.zoom;
      const flowY = (pointerY - current.y) / current.zoom;
      setViewport({
        zoom,
        x: pointerX - flowX * zoom,
        y: pointerY - flowY * zoom,
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const fitAll = useCallback(() => {
    setViewport(fitBounds(meta.bounds, size.width, size.height));
  }, [meta.bounds, size]);

  const scheduleOverviewRefresh = useCallback(() => {
    window.setTimeout(() => {
      void loadOverview();
      void canvasApi.meta(canvasId).then(setMeta).catch(() => {});
    }, 150);
  }, [loadOverview, canvasId]);

  const applyLocalPatch = useCallback((patch: CanvasPatch) => {
    const upserts = patch.upsertNodes ?? [];
    const updates = new Map(upserts.map((node) => [node.id, node]));
    const deleteIds = new Set(patch.deleteNodeIds ?? []);
    const deleteEdgeIds = new Set(patch.deleteEdgeIds ?? []);
    setVisible((current) => {
      if (!current) return current;
      const rest = current.nodes.filter((node) => !deleteIds.has(node.id) && !updates.has(node.id));
      const nodes = [...upserts, ...rest].slice(0, MAX_VISIBLE_NODES);
      const visibleIds = new Set(nodes.map((node) => node.id));
      // 撤销时向存储恢复完整连线，渲染仍只使用视口内的节点和连线。
      const byId = new Map(current.edges.map((edge) => [edge.id, edge]));
      for (const edge of patch.upsertEdges ?? []) byId.set(edge.id, edge);
      const edges = [...byId.values()].filter((edge) =>
        visibleIds.has(edge.source) && visibleIds.has(edge.target) && !deleteEdgeIds.has(edge.id),
      ).slice(0, MAX_VISIBLE_EDGES);
      return { ...current, nodes, edges };
    });
    setSelection((current) => current.filter((node) => !deleteIds.has(node.id)).map((node) => updates.get(node.id) ?? node));
  }, []);

  const pushHistory = useCallback(
    (undoPatch: CanvasPatch, redoPatch: CanvasPatch) => {
      const history = historyRef.current;
      history.past.push({ undo: undoPatch, redo: redoPatch });
      if (history.past.length > 50) history.past.shift();
      history.future = [];
      setHistoryVersion((value) => value + 1);
    },
    [],
  );

  const undo = useCallback(async () => {
    if (selectionPending.current) return;
    const entry = historyRef.current.past.pop();
    if (!entry) return;
    selectionPending.current = true;
    try {
      await canvasApi.applyPatch(canvasId, entry.undo);
      historyRef.current.future.push(entry);
      applyLocalPatch(entry.undo);
      scheduleOverviewRefresh();
    } catch (err) {
      historyRef.current.past.push(entry);
      setError(errorMessage(err));
    } finally {
      selectionPending.current = false;
    }
    setHistoryVersion((value) => value + 1);
  }, [canvasId, applyLocalPatch, scheduleOverviewRefresh]);

  const redo = useCallback(async () => {
    if (selectionPending.current) return;
    const entry = historyRef.current.future.pop();
    if (!entry) return;
    selectionPending.current = true;
    try {
      await canvasApi.applyPatch(canvasId, entry.redo);
      historyRef.current.past.push(entry);
      applyLocalPatch(entry.redo);
      scheduleOverviewRefresh();
    } catch (err) {
      historyRef.current.future.push(entry);
      setError(errorMessage(err));
    } finally {
      selectionPending.current = false;
    }
    setHistoryVersion((value) => value + 1);
  }, [canvasId, applyLocalPatch, scheduleOverviewRefresh]);

  async function insertWorkflow({ graph }: Workflow) {
    const { bounds: current } = await canvasApi.meta(canvasId);
    const target = current ? { x: current.minX, y: current.maxY + 96 } : undefined;
    const { nodes, edges } = instantiateWorkflow(graph, target);
    const patch = { upsertNodes: nodes, upsertEdges: edges };
    await canvasApi.applyPatch(canvasId, patch);
    pushHistory({ deleteNodeIds: nodes.map((node) => node.id) }, patch);
    applyLocalPatch(patch);
    setSelection(nodes.length <= MAX_VISIBLE_NODES ? nodes : []);
    const box = bounds(nodes.map(nodeBox));
    const area = { minX: box.x, minY: box.y, maxX: box.x + box.width, maxY: box.y + box.height };
    setViewport(fitBounds(area, size.width, size.height));
    scheduleOverviewRefresh();
  }

  async function saveSelection() {
    if (!selection.length || selectionPending.current || !isCurrentSelection()) return;
    selectionPending.current = true;
    try {
      // 视口可能只渲染了部分连线，工作流需要选中节点之间的全部连线。
      const edges = await canvasApi.selectionEdges(canvasId, [...selectedIds], false);
      if (!isCurrentSelection()) return;
      if (edges.length > 5000) throw new Error("工作流最多包含 5000 条连线，请缩小选区后再保存。");
      saveAsWorkflow(workflowSelection({ nodes: selection, edges }, selectedIds));
    } catch (err) {
      if (isCurrentSelection()) setError(errorMessage(err));
    } finally {
      selectionPending.current = false;
    }
  }

  // 背景平移 / 取消选择
  const handleBackgroundPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 && event.button !== 1) return;
      const target = event.target as HTMLElement;
      if (target.closest(".large-node") || target.closest(".large-ui")) return;
      setQuickMenu(null);
      setSelection([]);
      if (event.button === 0 && (tools.marquee || event.shiftKey)) {
        const current = visibleRef.current;
        const container = containerRef.current;
        if (!current || !container) return;
        if (current.truncated) {
          setError("当前视图仅显示部分节点，请放大画布后再框选。");
          return;
        }
        setError(null);
        const screen = container.getBoundingClientRect();
        const view = viewportRef.current;
        const x = (event.clientX - screen.left - view.x) / view.zoom;
        const y = (event.clientY - screen.top - view.y) / view.zoom;
        const onMove = (move: PointerEvent) => {
          const endX = (move.clientX - screen.left - view.x) / view.zoom;
          const endY = (move.clientY - screen.top - view.y) / view.zoom;
          const area = { minX: Math.min(x, endX), minY: Math.min(y, endY), maxX: Math.max(x, endX), maxY: Math.max(y, endY) };
          setRect(area);
          setSelection(current.nodes.filter((node) =>
            node.position.x + nodeWidth(node) >= area.minX && node.position.x <= area.maxX &&
            node.position.y + nodeHeight(node) >= area.minY && node.position.y <= area.maxY));
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          setRect(null);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
        return;
      }
      const start = {
        clientX: event.clientX,
        clientY: event.clientY,
        viewport: viewportRef.current,
      };
      setPanning(true);
      const onMove = (move: PointerEvent) => {
        setViewport({
          ...start.viewport,
          x: start.viewport.x + (move.clientX - start.clientX),
          y: start.viewport.y + (move.clientY - start.clientY),
        });
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setPanning(false);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [tools.marquee],
  );

  // 节点选择 / 拖动
  const handleNodePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, node: GraphNode) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      setQuickMenu(null);
      if (event.metaKey || event.ctrlKey) {
        setSelection(selectedIds.has(node.id) ? selection.filter((item) => item.id !== node.id) : [...selection, node]);
        return;
      }
      const group = selectedIds.has(node.id) ? selection : [node];
      const ids = new Set(group.map((item) => item.id));
      setSelection(group);
      const box = bounds(group.map(nodeBox));
      const targets = (visibleRef.current?.nodes ?? []).filter((item) => !ids.has(item.id)).map(nodeBox);
      const zoom = viewportRef.current.zoom;
      let finalNodes: GraphNode[] = [];
      const onMove = (move: PointerEvent) => {
        const dx = (move.clientX - event.clientX) / zoom;
        const dy = (move.clientY - event.clientY) / zoom;
        if (!finalNodes.length && (Math.abs(dx) + Math.abs(dy)) * zoom < 2) return;
        const snap = snapBounds({ ...box, x: box.x + dx, y: box.y + dy },
          tools.magnet && !bypass.current && !move.altKey ? targets : [], zoom);
        setGuides(snap.guides);
        finalNodes = group.map((item) => ({ ...item, position: {
          x: item.position.x + dx + snap.dx, y: item.position.y + dy + snap.dy,
        } }));
        const changed = new Map(finalNodes.map((item) => [item.id, item]));
        setVisible((current) => current && { ...current, nodes: current.nodes.map((item) => changed.get(item.id) ?? item) });
        setSelection(finalNodes);
      };
      const onUp = (up: PointerEvent) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        setGuides([]);
        if (!finalNodes.length) return;
        const original = { upsertNodes: group };
        const patch = { upsertNodes: finalNodes };
        if (up.type === "pointercancel") {
          applyLocalPatch(original);
          return;
        }
        void canvasApi.applyPatch(canvasId, patch).then(() => {
          pushHistory(original, patch);
          scheduleOverviewRefresh();
        }).catch((err) => {
          applyLocalPatch(original);
          setError(errorMessage(err));
        });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [canvasId, scheduleOverviewRefresh, pushHistory, tools.magnet, bypass, setGuides, selectedIds, selection, applyLocalPatch],
  );

  const patchSelectedNode = useCallback(
    (id: string, patch: Record<string, unknown>) => {
      const [current] = selectionRef.current;
      if (selectionRef.current.length !== 1 || current.id !== id) return;
      const updated: GraphNode = { ...current, data: { ...current.data, ...patch } };
      pushHistory({ upsertNodes: [current] }, { upsertNodes: [updated] });
      setSelection([updated]);
      setVisible((state) =>
        state
          ? {
              ...state,
              nodes: state.nodes.map((item) => (item.id === id ? updated : item)),
            }
          : state,
      );
      void canvasApi
        .applyPatch(canvasId, { upsertNodes: [updated] })
        .catch((err) => setError(errorMessage(err)));
    },
    [canvasId, pushHistory],
  );

  const deleteSelection = useCallback(async () => {
    if (!selection.length || selectionPending.current || !isCurrentSelection()) return;
    selectionPending.current = true;
    const patch = { deleteNodeIds: [...selectedIds] };
    try {
      // 先为撤销取齐所有关联连线（包括屏幕外的另一端）。查询失败或选区变动时不提交删除。
      const connected = await canvasApi.selectionEdges(canvasId, patch.deleteNodeIds, true);
      if (!isCurrentSelection()) return;
      if (connected.length > 10_000) throw new Error("关联连线超过撤销上限，请分批删除节点。");
      await canvasApi.applyPatch(canvasId, patch);
      pushHistory({ upsertNodes: selection, upsertEdges: connected }, patch);
      applyLocalPatch(patch);
      scheduleOverviewRefresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      selectionPending.current = false;
    }
  }, [selection, selectedIds, isCurrentSelection, canvasId, pushHistory, applyLocalPatch, scheduleOverviewRefresh]);

  const addQuickNode = useCallback(
    async (kind: NodeKind, at: { x: number; y: number }) => {
      const template = NODE_TEMPLATES[kind];
      const node: GraphNode = {
        id: uid("n"),
        type: kind,
        position: at,
        width: null,
        height: null,
        data: { kind, ...template.defaults },
      };
      setQuickMenu(null);
      try {
        await canvasApi.applyPatch(canvasId, { upsertNodes: [node] });
        pushHistory({ deleteNodeIds: [node.id] }, { upsertNodes: [node] });
        setVisible((current) =>
          current
            ? { ...current, nodes: [node, ...current.nodes].slice(0, MAX_VISIBLE_NODES) }
            : current,
        );
        setSelection([node]);
        setMeta((prev) => ({ ...prev, nodeCount: prev.nodeCount + 1 }));
        scheduleOverviewRefresh();
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [canvasId, pushHistory, scheduleOverviewRefresh],
  );

  const openQuickMenuAt = useCallback(
    (clientX: number, clientY: number) => {
      const element = containerRef.current;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      const current = viewportRef.current;
      setQuickMenu({
        x: clientX - rect.left,
        y: clientY - rect.top,
        flow: {
          x: (clientX - rect.left - current.x) / current.zoom,
          y: (clientY - rect.top - current.y) / current.zoom,
        },
      });
    },
    [],
  );

  const handleDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement;
      if (target.closest(".large-node") || target.closest(".large-ui")) return;
      event.preventDefault();
      openQuickMenuAt(event.clientX, event.clientY);
    },
    [openQuickMenuAt],
  );

  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement;
      if (target.closest(".large-node") || target.closest(".large-ui")) return;
      event.preventDefault();
      openQuickMenuAt(event.clientX, event.clientY);
    },
    [openQuickMenuAt],
  );

  // 监听生成结果回填到当前视口中的节点
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    onCanvasChanged((payload) => {
      if (disposed || payload.projectId !== projectId) return;
      void assetsApi.list(projectId).then(setAssets).catch(() => {});
      setVisible((current) =>
        current
          ? {
              ...current,
              nodes: current.nodes.map((node) =>
                node.id === payload.nodeId
                  ? {
                      ...node,
                      data: withGenerationResult(node.data, payload),
                    }
                  : node,
              ),
            }
          : current,
      );
      setSelection((current) => current.map((node) => node.id === payload.nodeId ? {
        ...node, data: withGenerationResult(node.data, payload),
      } : node));
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [projectId]);

  // 快捷键：Esc 关闭菜单，Delete 删除选中
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shortcutsOpen || event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]')) return;
      if (event.key === "Escape") {
        setQuickMenu(null);
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) void redo();
        else void undo();
        return;
      }
      if (mod && key === "y") {
        event.preventDefault();
        void redo();
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        if (!event.repeat) void deleteSelection();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deleteSelection, undo, redo, shortcutsOpen]);

  // 迷你地图
  const minimapMapping = useCallback(
    (canvasWidth: number, canvasHeight: number) => {
      const bounds = meta.bounds;
      if (!bounds) return null;
      const bw = Math.max(1, bounds.maxX - bounds.minX);
      const bh = Math.max(1, bounds.maxY - bounds.minY);
      const pad = 6;
      const scale = Math.min(
        (canvasWidth - pad * 2) / bw,
        (canvasHeight - pad * 2) / bh,
      );
      const offsetX =
        pad + ((canvasWidth - pad * 2) - bw * scale) / 2 - bounds.minX * scale;
      const offsetY =
        pad + ((canvasHeight - pad * 2) - bh * scale) / 2 - bounds.minY * scale;
      return { scale, offsetX, offsetY };
    },
    [meta.bounds],
  );

  useEffect(() => {
    const canvas = minimapRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const width = canvas.width;
    const height = canvas.height;
    context.clearRect(0, 0, width, height);
    const palette = getComputedStyle(canvas);
    context.fillStyle = palette.getPropertyValue("--color-panel").trim();
    context.fillRect(0, 0, width, height);
    const mapping = minimapMapping(width, height);
    if (!mapping) return;
    context.fillStyle = palette.getPropertyValue("--color-accent").trim();
    context.globalAlpha = 0.55;
    for (const point of overview) {
      context.fillRect(
        mapping.offsetX + point.x * mapping.scale,
        mapping.offsetY + point.y * mapping.scale,
        Math.max(1, point.width * mapping.scale),
        Math.max(1, point.height * mapping.scale),
      );
    }
    const v = viewport;
    context.globalAlpha = 1;
    context.strokeStyle = context.fillStyle;
    context.lineWidth = 1.5;
    context.strokeRect(
      mapping.offsetX + (-v.x / v.zoom) * mapping.scale,
      mapping.offsetY + (-v.y / v.zoom) * mapping.scale,
      (size.width / v.zoom) * mapping.scale,
      (size.height / v.zoom) * mapping.scale,
    );
  }, [overview, viewport, size, minimapMapping]);

  const handleMinimapClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    const canvas = minimapRef.current;
    if (!canvas) return;
    const mapping = minimapMapping(canvas.width, canvas.height);
    if (!mapping) return;
    const rect = canvas.getBoundingClientRect();
    const canvasX = ((event.clientX - rect.left) / rect.width) * canvas.width;
    const canvasY = ((event.clientY - rect.top) / rect.height) * canvas.height;
    const flowX = (canvasX - mapping.offsetX) / mapping.scale;
    const flowY = (canvasY - mapping.offsetY) / mapping.scale;
    setViewport((current) => ({
      ...current,
      x: size.width / 2 - flowX * current.zoom,
      y: size.height / 2 - flowY * current.zoom,
    }));
  };

  const locateSearchHit = useCallback(
    async (hit: NodePoint) => {
      const zoom = Math.max(1, Math.min(2, viewportRef.current.zoom));
      const centerX = hit.x + hit.width / 2;
      const centerY = hit.y + hit.height / 2 + (hit.type.endsWith("Gen") ? 108 / zoom : 0);
      setViewport({
        zoom,
        x: size.width / 2 - centerX * zoom,
        y: size.height / 2 - centerY * zoom,
      });
      try {
        const data = await canvasApi.viewport(canvasId, {
          minX: hit.x - 1,
          minY: hit.y - 1,
          maxX: hit.x + hit.width + 1,
          maxY: hit.y + hit.height + 1,
          maxNodes: 5,
          includeEdges: false,
        });
        const found = data.nodes.find((node) => node.id === hit.id);
        if (found) setSelection([found]);
      } catch {
        // 定位失败时至少保持视口居中
      }
    },
    [canvasId, size.width, size.height],
  );

  const visibleNodes = visible?.nodes ?? [];
  const visibleEdges = visible?.edges ?? [];
  const simplified = viewport.zoom < 0.28;
  // 极远视角仅取查询前 600 项会只剩一角。按视口过滤概览点，保持全局分布与渲染上限。
  const sample = useMemo(() => {
    if (!simplified || !visible?.truncated || !overview.length) return null;
    const inView = overview.filter((point) => {
      const x = point.x * viewport.zoom + viewport.x;
      const y = point.y * viewport.zoom + viewport.y;
      return x + point.width * viewport.zoom >= 0 && x <= size.width &&
        y + point.height * viewport.zoom >= 0 && y <= size.height;
    });
    if (inView.length < 40) return null;
    if (inView.length <= MAX_VISIBLE_NODES) return inView;
    const stride = inView.length / MAX_VISIBLE_NODES;
    return Array.from({ length: MAX_VISIBLE_NODES }, (_, i) => inView[Math.floor(i * stride)]);
  }, [overview, size, viewport, simplified, visible?.truncated]);
  const nodeById = useMemo(() => {
    const map = new Map<string, GraphNode>();
    for (const node of visibleNodes) map.set(node.id, node);
    return map;
  }, [visibleNodes]);

  const workflow = useWorkflow({
    projectId, canvasId, selection: [...selectedIds],
    onOutput: (id, fields, asset) => {
      if (asset) setAssets((items) => [asset, ...items.filter((item) => item.id !== asset.id)]);
      const merge = (node: GraphNode) => node.id !== id ? node : { ...node,
        data: asset && node.type === "videoGen" ? withGenerationResult(node.data, { assetId: asset.id, name: asset.name }) : { ...node.data, ...fields } };
      setVisible((view) => view && ({ ...view, nodes: view.nodes.map(merge) }));
      setSelection((items) => items.map(merge));
    },
  });

  const inspectorNode = selectedNode
    ? {
        id: selectedNode.id,
        type: selectedNode.type,
        position: selectedNode.position,
        width: selectedNode.width ?? undefined,
        height: selectedNode.height ?? undefined,
        data: { ...selectedNode.data, kind: selectedNode.type },
      }
    : null;

  return (
    <CanvasAssetsContext.Provider value={assetsById}>
    <div className="flex h-full min-w-0 bg-base">
      <div
        ref={containerRef}
        data-history-version={historyVersion}
        className={`canvas-stage select-none ${
          panning ? "cursor-grabbing" : tools.marquee ? "cursor-crosshair" : "cursor-grab"
        }`}
        onPointerDown={handleBackgroundPointerDown}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
      >
        {error ? (
          <div role="alert" className="large-ui absolute inset-x-4 top-16 z-40 flex items-center justify-between gap-2 rounded-lg border border-danger/40 bg-raised px-4 py-2 text-xs text-danger shadow-lg">
            <span>{error}</span>
            <button type="button" className="shrink-0 cursor-pointer underline" onClick={() => setError(null)}>知道了</button>
          </div>
        ) : null}

        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{
            transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
            willChange: "transform",
          }}
        >
          {!simplified ? (
            <svg
              className="pointer-events-none absolute left-0 top-0"
              style={{ overflow: "visible", width: 1, height: 1 }}
            >
              <defs>
                <marker
                  id="large-edge-arrow"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--canvas-edge)" />
                </marker>
              </defs>
              {visibleEdges.map((edge: GraphEdge) => {
                const source = nodeById.get(edge.source);
                const target = nodeById.get(edge.target);
                if (!source || !target) return null;
                const sx = source.position.x + nodeWidth(source);
                const sy = source.position.y + nodeHeight(source) / 2;
                const tx = target.position.x;
                const ty = target.position.y + nodeHeight(target) / 2;
                const mid = Math.max(40, Math.abs(tx - sx) / 2);
                return (
                  <path
                    key={edge.id}
                    d={`M ${sx} ${sy} C ${sx + mid} ${sy}, ${tx - mid} ${ty}, ${tx} ${ty}`}
                    fill="none"
                    stroke="var(--canvas-edge)"
                    strokeWidth={1.6}
                    markerEnd="url(#large-edge-arrow)"
                  />
                );
              })}
            </svg>
          ) : null}

          {sample ? sample.map((point) => (
            <div
              key={point.id}
              className="large-node absolute cursor-zoom-in rounded-lg bg-accent/55 hover:bg-accent"
              onClick={() => void locateSearchHit(point)}
              style={{
                left: point.x,
                top: point.y,
                width: Math.max(point.width, 4 / viewport.zoom),
                height: Math.max(point.height, 2 / viewport.zoom),
              }}
            />
          )) : visibleNodes.map((node) => {
            const selected = selectedIds.has(node.id);
            const width = nodeWidth(node);
            if (simplified) {
              return (
                <div
                  key={node.id}
                  className={`large-node absolute cursor-pointer rounded-[2px] border ${
                    selected
                      ? "border-accent bg-accent/50"
                      : "border-accent/30 bg-accent/15"
                  }`}
                  style={{
                    left: node.position.x,
                    top: node.position.y,
                    width,
                    height: nodeHeight(node),
                  }}
                  onPointerDown={(event) => handleNodePointerDown(event, node)}
                />
              );
            }
            const kind = nodeKindOf({ kind: node.type });
            const { icon: Icon, label } = NODE_TEMPLATES[kind];
            return (
              <div
                key={node.id}
                className={`large-node absolute cursor-grab rounded-xl border bg-panel p-3 text-left shadow-[var(--canvas-shadow)] ${
                  selected
                    ? "border-accent ring-2 ring-accent/20"
                    : nodeColorClass(
                        typeof node.data.color === "string" ? node.data.color : "",
                      )
                }`}
                style={{
                  left: node.position.x,
                  top: node.position.y,
                  width,
                  minHeight: 56,
                }}
                onPointerDown={(event) => handleNodePointerDown(event, node)}
              >
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <span className={nodeIconClass(kind)}><Icon className="size-3.5" /></span>
                  {label}
                  <RunBadge step={workflow.run?.steps.find((step) => step.id === node.id)} />
                </div>
                <div className="mt-2 line-clamp-2 text-xs leading-snug text-fg-muted [overflow-wrap:anywhere]">
                  {nodeSummary(node)}
                </div>
              </div>
            );
          })}
          <SnapGuides guides={guides} />
          {rect && <div className="pointer-events-none absolute z-30 bg-accent/10 outline outline-accent" style={{
            left: rect.minX, top: rect.minY, width: rect.maxX - rect.minX, height: rect.maxY - rect.minY,
            outlineWidth: 1 / viewport.zoom,
          }} />}
        </div>

        <CanvasTools
          workflow={workflow.controls}
          tools={tools}
          onSaveWorkflow={selection.length ? saveSelection : undefined}
          canvasId={canvasId}
          onLocate={(hit) => void locateSearchHit(hit)}
          onAdd={() => {
            if (quickMenu) {
              setQuickMenu(null);
              return;
            }
            setQuickMenu({ x: 16, y: 64, flow: {
              x: (size.width / 2 - viewport.x) / viewport.zoom - DEFAULT_NODE_WIDTH / 2,
              y: (size.height / 2 - viewport.y) / viewport.zoom - DEFAULT_NODE_HEIGHT / 2,
            } });
          }}
          adding={Boolean(quickMenu)}
          onUndo={() => void undo()}
          onRedo={() => void redo()}
          canUndo={historyRef.current.past.length > 0}
          canRedo={historyRef.current.future.length > 0}
          onDelete={selection.length ? deleteSelection : undefined}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen(!inspectorOpen)}
        >
          {selection.length > 1 && <div className="canvas-dock absolute left-0 top-full mt-2">
            <span className="px-2 text-xs text-fg-muted">已选 {selection.length} 个节点</span>
            <span className="canvas-divider" />
            <Button variant="ghost" size="sm" onClick={saveSelection}>保存为工作流</Button>
          </div>}
        </CanvasTools>
        <CanvasViewTools
          zoom={viewport.zoom}
          onZoom={(value) => setViewport((current) => {
            const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
            const cx = size.width / 2;
            const cy = size.height / 2;
            return {
              zoom,
              x: cx - ((cx - current.x) / current.zoom) * zoom,
              y: cy - ((cy - current.y) / current.zoom) * zoom,
            };
          })}
          fit={fitAll}
          onShortcuts={() => setShortcutsOpen(true)}
        >
          <div className="num flex flex-col items-end rounded-lg bg-panel/95 px-2 py-1 text-[11px] text-fg-subtle">
            <span className="font-medium text-fg">大图模式 · {meta.nodeCount.toLocaleString()} 节点</span>
            <span>视口内 {(visible?.inViewNodes ?? 0).toLocaleString()} · {sample ? "抽样" : "渲染"} {sample?.length ?? visibleNodes.length}{visible?.truncated ? " · 放大查看更多" : ""}</span>
          </div>
        </CanvasViewTools>

        <NodeGeneratorBar
          workflow={workflow}
          connections={visibleEdges.filter((edge) => edge.target === selectedNode?.id).length}
          node={
            selectedNode
              ? {
                  id: selectedNode.id,
                  type: selectedNode.type,
                  data: selectedNode.data,
                }
              : null
          }
          providers={providers}
          onPatchData={patchSelectedNode}
        />

        <canvas
          ref={minimapRef}
          width={144}
          height={92}
          hidden={selectedNode?.type.endsWith("Gen")}
          onClick={handleMinimapClick}
          className="large-ui absolute bottom-[68px] right-4 z-20 cursor-pointer rounded-lg border border-line bg-panel shadow-[var(--canvas-shadow)]"
          aria-label="画布缩略图"
        />

        {loading ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-base/50">
            <span className="text-xs text-fg-subtle">正在载入画布…</span>
          </div>
        ) : null}

        {quickMenu ? (
          <CanvasMenu x={quickMenu.x} y={quickMenu.y} onDismiss={() => setQuickMenu(null)}>
            <NodePicker quick onSelect={(kind) => void addQuickNode(kind, quickMenu.flow)} />
          </CanvasMenu>
        ) : null}
      </div>
      <WorkflowLibrary disabled={loading} onUse={insertWorkflow} />
      <KeyboardShortcutsDialog large open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      {inspectorOpen ? (
      <aside className="w-[clamp(254px,23vw,304px)] shrink-0 border-l border-line bg-panel" aria-label="节点属性">
        <CanvasInspector
          nodeCount={meta.nodeCount}
          selectionCount={selection.length}
          edgeCount={meta.edgeCount}
          node={inspectorNode}
          assets={assets}
          providers={providers}
          onPatch={patchSelectedNode}
          onDelete={deleteSelection}
          onFocusHistory={() => {}}
        />
      </aside>
      ) : null}
    </div>
    </CanvasAssetsContext.Provider>
  );
}

export const LARGE_CANVAS_THRESHOLD = 1500;

