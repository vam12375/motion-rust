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
  CanvasSearchHit,
  CanvasViewport,
  CanvasViewportData,
  GraphEdge,
  GraphNode,
  NodePoint,
} from "../../shared/bridge/canvas";
import { jobsApi, type ProviderInfo } from "../../shared/bridge/jobs";
import { errorMessage } from "../../shared/format";
import { useAppStore } from "../../app/store";
import { Button } from "../../shared/ui/Button";
import { LayersIcon, PlusIcon } from "../../shared/ui/icons";
import { CanvasInspector } from "./CanvasInspector";
import { CanvasSearch } from "./CanvasSearch";
import { KeyboardShortcutsDialog } from "./KeyboardShortcutsDialog";
import { NodeGeneratorBar } from "./NodeGeneratorBar";
import {
  NODE_KINDS,
  NODE_TEMPLATES,
  nodeColorClass,
  type NodeKind,
} from "./nodeMeta";

const DEFAULT_NODE_WIDTH = 220;
const DEFAULT_NODE_HEIGHT = 90;
const MAX_VISIBLE_NODES = 600;
const MAX_VISIBLE_EDGES = 2000;
const MIN_ZOOM = 0.02;
const MAX_ZOOM = 3;

const KIND_LABELS: Record<string, string> = {
  text: "文本",
  image: "图片",
  video: "视频",
  character: "角色",
  scene: "场景",
  shot: "镜头",
  imageGen: "图片生成",
  videoGen: "视频生成",
  group: "分组",
};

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

function newLargeNodeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `n-${crypto.randomUUID()}`;
  }
  return `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 大图模式：只渲染视口内节点，视口查询由 Rust 侧 R-Tree / Mock 后端完成。
 * 用于 1,500+ 节点（目标 10 万级）下的平移、缩放、选择、拖动与属性编辑。
 */
export function LargeCanvas({
  projectId,
  initialMeta,
}: {
  projectId: string;
  initialMeta: CanvasMeta;
}) {
  const [meta, setMeta] = useState<CanvasMeta>(initialMeta);
  const [viewport, setViewport] = useState<CanvasViewport>(
    initialMeta.viewport ?? { x: 0, y: 0, zoom: 1 },
  );
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [visible, setVisible] = useState<CanvasViewportData | null>(null);
  const [overview, setOverview] = useState<NodePoint[]>([]);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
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
  const selectedNodeRef = useRef<GraphNode | null>(selectedNode);
  selectedNodeRef.current = selectedNode;
  const querySeq = useRef(0);
  const initializedRef = useRef(false);
  const skipViewportSaveRef = useRef(true);
  const saveViewportTimerRef = useRef<number | null>(null);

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
    if (size.width <= 0 || initializedRef.current) return;
    initializedRef.current = true;
    setViewport(
      initialMeta.viewport ?? fitBounds(initialMeta.bounds, size.width, size.height),
    );
    const timer = window.setTimeout(() => {
      skipViewportSaveRef.current = false;
    }, 400);
    return () => window.clearTimeout(timer);
  }, [size, initialMeta]);

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await canvasApi.overview(projectId, 1500));
    } catch {
      // 概览加载失败不影响主画布
    }
  }, [projectId]);

  useEffect(() => {
    void loadOverview();
    jobsApi
      .providers()
      .then(setProviders)
      .catch(() => {});
  }, [loadOverview]);

  // 视口查询（节流 60ms；过期响应丢弃）
  useEffect(() => {
    if (size.width <= 0 || size.height <= 0) return;
    const timer = window.setTimeout(async () => {
      const seq = ++querySeq.current;
      const v = viewport;
      try {
        const data = await canvasApi.viewport(projectId, {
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
  }, [projectId, viewport, size]);

  // 持久化视口
  useEffect(() => {
    if (skipViewportSaveRef.current) return;
    if (saveViewportTimerRef.current) window.clearTimeout(saveViewportTimerRef.current);
    saveViewportTimerRef.current = window.setTimeout(() => {
      saveViewportTimerRef.current = null;
      void canvasApi.saveViewport(projectId, viewport).catch(() => {});
    }, 400);
    return () => {
      if (saveViewportTimerRef.current) {
        window.clearTimeout(saveViewportTimerRef.current);
        saveViewportTimerRef.current = null;
      }
    };
  }, [projectId, viewport]);

  // 滚轮缩放（以光标为中心）
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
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
    window.setTimeout(() => void loadOverview(), 150);
  }, [loadOverview]);

  const applyLocalPatch = useCallback((patch: CanvasPatch) => {
    const upserts = patch.upsertNodes ?? [];
    const deleteIds = new Set(patch.deleteNodeIds ?? []);
    const deleteEdgeIds = new Set(patch.deleteEdgeIds ?? []);
    setVisible((current) => {
      if (!current) return current;
      let nodes = current.nodes.filter((node) => !deleteIds.has(node.id));
      let edges = current.edges.filter(
        (edge) =>
          !deleteIds.has(edge.source) &&
          !deleteIds.has(edge.target) &&
          !deleteEdgeIds.has(edge.id),
      );
      for (const node of upserts) {
        const exists = nodes.some((item) => item.id === node.id);
        nodes = exists
          ? nodes.map((item) => (item.id === node.id ? node : item))
          : [node, ...nodes];
      }
      for (const edge of patch.upsertEdges ?? []) {
        edges = edges.some((item) => item.id === edge.id)
          ? edges.map((item) => (item.id === edge.id ? edge : item))
          : [...edges, edge];
      }
      return { ...current, nodes, edges };
    });
    setSelectedNode((current) => {
      if (!current) return current;
      if (deleteIds.has(current.id)) return null;
      return upserts.find((node) => node.id === current.id) ?? current;
    });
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
    const entry = historyRef.current.past.pop();
    if (!entry) return;
    historyRef.current.future.push(entry);
    try {
      await canvasApi.applyPatch(projectId, entry.undo);
      applyLocalPatch(entry.undo);
      setMeta(await canvasApi.meta(projectId));
      scheduleOverviewRefresh();
    } catch (err) {
      setError(errorMessage(err));
    }
    setHistoryVersion((value) => value + 1);
  }, [projectId, applyLocalPatch, scheduleOverviewRefresh]);

  const redo = useCallback(async () => {
    const entry = historyRef.current.future.pop();
    if (!entry) return;
    historyRef.current.past.push(entry);
    try {
      await canvasApi.applyPatch(projectId, entry.redo);
      applyLocalPatch(entry.redo);
      setMeta(await canvasApi.meta(projectId));
      scheduleOverviewRefresh();
    } catch (err) {
      setError(errorMessage(err));
    }
    setHistoryVersion((value) => value + 1);
  }, [projectId, applyLocalPatch, scheduleOverviewRefresh]);

  // 背景平移 / 取消选择
  const handleBackgroundPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 && event.button !== 1) return;
      const target = event.target as HTMLElement;
      if (target.closest(".large-node") || target.closest(".large-ui")) return;
      setQuickMenu(null);
      setSelectedNode(null);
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
    [],
  );

  // 节点选择 / 拖动
  const handleNodePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, node: GraphNode) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      setQuickMenu(null);
      setSelectedNode(node);
      const startClient = { x: event.clientX, y: event.clientY };
      const startPosition = { x: node.position.x, y: node.position.y };
      const zoom = viewportRef.current.zoom;
      let finalPosition = startPosition;
      let moved = false;
      const onMove = (move: PointerEvent) => {
        const dx = (move.clientX - startClient.x) / zoom;
        const dy = (move.clientY - startClient.y) / zoom;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 2) return;
        moved = true;
        finalPosition = { x: startPosition.x + dx, y: startPosition.y + dy };
        setVisible((current) =>
          current
            ? {
                ...current,
                nodes: current.nodes.map((item) =>
                  item.id === node.id ? { ...item, position: finalPosition } : item,
                ),
              }
            : current,
        );
        setSelectedNode((current) =>
          current && current.id === node.id
            ? { ...current, position: finalPosition }
            : current,
        );
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        if (!moved) return;
        const movedNode: GraphNode = { ...node, position: finalPosition };
        pushHistory({ upsertNodes: [node] }, { upsertNodes: [movedNode] });
        setSelectedNode((current) =>
          current && current.id === node.id ? movedNode : current,
        );
        setMeta((prev) => ({ ...prev, bounds: null }));
        void canvasApi
          .applyPatch(projectId, { upsertNodes: [movedNode] })
          .then(() => {
            scheduleOverviewRefresh();
          })
          .catch((err) => setError(errorMessage(err)));
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [projectId, scheduleOverviewRefresh, pushHistory],
  );

  const patchSelectedNode = useCallback(
    (id: string, patch: Record<string, unknown>) => {
      const current = selectedNodeRef.current;
      if (!current || current.id !== id) return;
      const updated: GraphNode = { ...current, data: { ...current.data, ...patch } };
      pushHistory({ upsertNodes: [current] }, { upsertNodes: [updated] });
      setSelectedNode(updated);
      setVisible((state) =>
        state
          ? {
              ...state,
              nodes: state.nodes.map((item) => (item.id === id ? updated : item)),
            }
          : state,
      );
      void canvasApi
        .applyPatch(projectId, { upsertNodes: [updated] })
        .catch((err) => setError(errorMessage(err)));
    },
    [projectId, pushHistory],
  );

  const deleteNode = useCallback(
    async (id: string) => {
      try {
        const nodeToDelete =
          selectedNodeRef.current?.id === id
            ? selectedNodeRef.current
            : (visibleRef.current?.nodes.find((item) => item.id === id) ?? null);
        const connectedEdges =
          visibleRef.current?.edges.filter(
            (edge) => edge.source === id || edge.target === id,
          ) ?? [];
        await canvasApi.applyPatch(projectId, { deleteNodeIds: [id] });
        if (nodeToDelete) {
          pushHistory(
            { upsertNodes: [nodeToDelete], upsertEdges: connectedEdges },
            { deleteNodeIds: [id] },
          );
        }
        setVisible((current) =>
          current
            ? {
                ...current,
                nodes: current.nodes.filter((item) => item.id !== id),
                edges: current.edges.filter(
                  (edge) => edge.source !== id && edge.target !== id,
                ),
              }
            : current,
        );
        setSelectedNode((current) => (current?.id === id ? null : current));
        setMeta((prev) => ({ ...prev, nodeCount: Math.max(0, prev.nodeCount - 1) }));
        scheduleOverviewRefresh();
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [projectId, scheduleOverviewRefresh, pushHistory],
  );

  const addQuickNode = useCallback(
    async (kind: NodeKind, at: { x: number; y: number }) => {
      const template = NODE_TEMPLATES[kind];
      const node: GraphNode = {
        id: newLargeNodeId(),
        type: kind,
        position: at,
        width: null,
        height: null,
        data: { kind, ...template.defaults },
      };
      setQuickMenu(null);
      try {
        await canvasApi.applyPatch(projectId, { upsertNodes: [node] });
        pushHistory({ deleteNodeIds: [node.id] }, { upsertNodes: [node] });
        setVisible((current) =>
          current
            ? { ...current, nodes: [node, ...current.nodes] }
            : current,
        );
        setSelectedNode(node);
        setMeta((prev) => ({ ...prev, nodeCount: prev.nodeCount + 1 }));
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [projectId, pushHistory],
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
      setVisible((current) =>
        current
          ? {
              ...current,
              nodes: current.nodes.map((node) =>
                node.id === payload.nodeId
                  ? {
                      ...node,
                      data: { ...node.data, assetId: payload.assetId, name: payload.name },
                    }
                  : node,
              ),
            }
          : current,
      );
      setSelectedNode((current) =>
        current && current.id === payload.nodeId
          ? {
              ...current,
              data: { ...current.data, assetId: payload.assetId, name: payload.name },
            }
          : current,
      );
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
      if (event.key === "Escape") {
        setQuickMenu(null);
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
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
        const current = selectedNodeRef.current;
        if (current) {
          event.preventDefault();
          void deleteNode(current.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deleteNode, undo, redo]);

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
    context.fillStyle = "rgba(18, 18, 22, 0.86)";
    context.fillRect(0, 0, width, height);
    const mapping = minimapMapping(width, height);
    if (!mapping) return;
    context.fillStyle = "rgba(232, 180, 120, 0.55)";
    for (const point of overview) {
      context.fillRect(
        mapping.offsetX + point.x * mapping.scale,
        mapping.offsetY + point.y * mapping.scale,
        Math.max(1, point.width * mapping.scale),
        Math.max(1, point.height * mapping.scale),
      );
    }
    const v = viewport;
    context.strokeStyle = "#e8a33d";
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
    async (hit: CanvasSearchHit) => {
      const zoom = Math.max(1, Math.min(2, viewportRef.current.zoom));
      const centerX = hit.x + hit.width / 2;
      const centerY = hit.y + hit.height / 2;
      setViewport({
        zoom,
        x: size.width / 2 - centerX * zoom,
        y: size.height / 2 - centerY * zoom,
      });
      try {
        const data = await canvasApi.viewport(projectId, {
          minX: hit.x - 1,
          minY: hit.y - 1,
          maxX: hit.x + hit.width + 1,
          maxY: hit.y + hit.height + 1,
          maxNodes: 5,
          includeEdges: false,
        });
        const found = data.nodes.find((node) => node.id === hit.id);
        if (found) setSelectedNode(found);
      } catch {
        // 定位失败时至少保持视口居中
      }
    },
    [projectId, size.width, size.height],
  );

  const visibleNodes = visible?.nodes ?? [];
  const visibleEdges = visible?.edges ?? [];
  const simplified = viewport.zoom < 0.28;
  const nodeById = useMemo(() => {
    const map = new Map<string, GraphNode>();
    for (const node of visibleNodes) map.set(node.id, node);
    return map;
  }, [visibleNodes]);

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
    <div className="relative flex h-full min-w-0 bg-base">
      <div
        ref={containerRef}
        data-history-version={historyVersion}
        className={`relative min-w-0 flex-1 select-none overflow-hidden ${
          panning ? "cursor-grabbing" : "cursor-grab"
        }`}
        onPointerDown={handleBackgroundPointerDown}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
      >
        {error ? (
          <div className="pointer-events-none absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full border border-danger/40 bg-raised px-4 py-1.5 text-xs text-danger shadow-lg">
            {error}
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
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--color-line-strong)" />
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
                    stroke="var(--color-line-strong)"
                    strokeWidth={1.6}
                    markerEnd="url(#large-edge-arrow)"
                  />
                );
              })}
            </svg>
          ) : null}

          {visibleNodes.map((node) => {
            const selected = selectedNode?.id === node.id;
            const width = nodeWidth(node);
            const height = simplified ? 14 : null;
            if (simplified) {
              return (
                <div
                  key={node.id}
                  className={`large-node absolute cursor-pointer rounded-[2px] border ${
                    selected
                      ? "border-accent bg-accent/50"
                      : "border-line-strong/60 bg-elevated/60"
                  }`}
                  style={{
                    left: node.position.x,
                    top: node.position.y,
                    width,
                    height: height ?? 14,
                  }}
                  onPointerDown={(event) => handleNodePointerDown(event, node)}
                />
              );
            }
            return (
              <div
                key={node.id}
                className={`large-node absolute cursor-grab rounded-lg border bg-panel px-2.5 py-2 text-left shadow-[0_8px_24px_-18px_rgba(0,0,0,0.7)] ${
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
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] tracking-[0.08em] text-fg-subtle">
                    {KIND_LABELS[node.type] ?? node.type}
                  </span>
                  <span className="font-mono text-[10px] text-fg-subtle/80">
                    {node.id.slice(0, 6)}
                  </span>
                </div>
                <div className="mt-1 line-clamp-2 text-[11px] leading-snug text-fg-muted">
                  {nodeSummary(node)}
                </div>
              </div>
            );
          })}
        </div>

        {/* 左上角工具栏 */}
        <div className="large-ui absolute left-4 top-4 z-20 flex items-center gap-1 rounded-xl border border-line bg-panel/95 p-1.5 shadow-[0_16px_40px_-24px_rgba(0,0,0,0.7)] backdrop-blur-md">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => useAppStore.getState().setCanvasId(null)}
            title="返回画布库"
            aria-label="返回画布库"
          >
            <LayersIcon className="h-3.5 w-3.5" />
          </Button>
          <span className="mx-1 h-4 w-px bg-line" />
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              const element = containerRef.current;
              if (!element) return;
              const rect = element.getBoundingClientRect();
              openQuickMenuAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
            }}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            添加节点
          </Button>
          <span className="mx-1 h-4 w-px bg-line" />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void undo()}
            disabled={historyRef.current.past.length === 0}
            title="撤销 (⌘Z)"
          >
            撤销
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void redo()}
            disabled={historyRef.current.future.length === 0}
            title="重做 (⇧⌘Z)"
          >
            重做
          </Button>
          <span className="mx-1 h-4 w-px bg-line" />
          <Button variant="ghost" size="sm" onClick={fitAll} title="适应全部节点">
            适应全部
          </Button>
          <button
            type="button"
            className="cursor-pointer rounded-full px-2 py-1 font-mono text-xs text-fg-muted hover:bg-elevated/60 hover:text-fg"
            onClick={() =>
              setViewport((current) => {
                const zoom = Math.max(MIN_ZOOM, current.zoom / 1.35);
                const cx = size.width / 2;
                const cy = size.height / 2;
                const flowX = (cx - current.x) / current.zoom;
                const flowY = (cy - current.y) / current.zoom;
                return { zoom, x: cx - flowX * zoom, y: cy - flowY * zoom };
              })
            }
            aria-label="缩小画布"
          >
            −
          </button>
          <span className="num w-12 text-center font-mono text-[11px] text-fg-muted">
            {Math.round(viewport.zoom * 100)}%
          </span>
          <button
            type="button"
            className="cursor-pointer rounded-full px-2 py-1 font-mono text-xs text-fg-muted hover:bg-elevated/60 hover:text-fg"
            onClick={() =>
              setViewport((current) => {
                const zoom = Math.min(MAX_ZOOM, current.zoom * 1.35);
                const cx = size.width / 2;
                const cy = size.height / 2;
                const flowX = (cx - current.x) / current.zoom;
                const flowY = (cy - current.y) / current.zoom;
                return { zoom, x: cx - flowX * zoom, y: cy - flowY * zoom };
              })
            }
            aria-label="放大画布"
          >
            +
          </button>
          <span className="mx-1 h-4 w-px bg-line" />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShortcutsOpen(true)}
            title="快捷键与画布操作"
          >
            快捷键
          </Button>
        </div>

        {/* 右上角统计 */}
        <div className="large-ui num pointer-events-none absolute right-4 top-4 z-20 rounded-full border border-line bg-panel/90 px-3 py-1.5 text-[11px] text-fg-subtle backdrop-blur-md">
          <span className="text-fg-muted">{meta.nodeCount.toLocaleString()}</span> 节点 · 视口内{" "}
          <span className="text-fg-muted">
            {(visible?.inViewNodes ?? 0).toLocaleString()}
          </span>{" "}
          · 渲染 {visibleNodes.length}
          {visible?.truncated ? "（已截断，请放大查看）" : ""}
          {meta.edgeCount > 0 ? ` · ${meta.edgeCount.toLocaleString()} 连线` : ""}
        </div>

        <CanvasSearch
          projectId={projectId}
          onLocate={(hit) => void locateSearchHit(hit)}
          className="large-ui absolute right-4 top-16 z-30"
        />

        <NodeGeneratorBar
          projectId={projectId}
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

        <div className="large-ui pointer-events-none absolute bottom-4 left-4 z-20 rounded-lg border border-line bg-panel/85 px-3 py-1.5 text-[11px] text-fg-subtle backdrop-blur-md">
          大图模式 · 双击空白添加节点 · 拖动平移 · 滚轮缩放 · 视口查询由 Rust 空间索引提供
        </div>

        <canvas
          ref={minimapRef}
          width={180}
          height={120}
          onClick={handleMinimapClick}
          className="large-ui absolute bottom-4 right-4 z-20 cursor-pointer rounded-lg border border-line bg-panel/90 shadow-lg"
          aria-label="画布缩略图"
        />

        {loading ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-base/50">
            <span className="text-xs text-fg-subtle">正在载入画布…</span>
          </div>
        ) : null}

        <KeyboardShortcutsDialog
          open={shortcutsOpen}
          onClose={() => setShortcutsOpen(false)}
        />

        {quickMenu ? (
          <div
            className="large-ui absolute z-40 w-64 rounded-xl border border-line-strong bg-raised p-2 shadow-[var(--shadow-dialog)]"
            style={{ left: quickMenu.x, top: quickMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            <div className="eyebrow px-2 pb-1.5 pt-1">快速添加节点</div>
            <div className="grid max-h-[300px] grid-cols-2 gap-1 overflow-y-auto">
              {NODE_KINDS.map((kind) => {
                const template = NODE_TEMPLATES[kind];
                const Icon = template.icon;
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => void addQuickNode(kind, quickMenu.flow)}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-elevated/60 hover:text-fg"
                  >
                    <Icon className="h-4 w-4 shrink-0 text-accent" />
                    <span className="truncate">{template.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      <aside className="w-[288px] shrink-0 border-l border-line bg-panel/70">
        <CanvasInspector
          node={inspectorNode}
          assets={[]}
          providers={providers}
          onPatch={patchSelectedNode}
          onDelete={(id) => void deleteNode(id)}
          onFocusHistory={() => {}}
        />
      </aside>
    </div>
  );
}

export const LARGE_CANVAS_THRESHOLD = 1500;

