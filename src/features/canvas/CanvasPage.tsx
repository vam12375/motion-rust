import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type OnConnect,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useAppStore } from "../../app/store";
import { assetsApi, pickMediaFiles, type Asset } from "../../shared/bridge/assets";
import {
  canvasApi,
  onCanvasChanged,
  type CanvasGraph,
  type CanvasMeta,
  type CanvasSearchHit,
} from "../../shared/bridge/canvas";
import { jobsApi, type ProviderInfo } from "../../shared/bridge/jobs";
import { browserMockEnabled, listenFileDrop } from "../../shared/bridge/runtime";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import {
  CanvasIcon,
  LayersIcon,
  PlusIcon,
  TrashIcon,
  UploadIcon,
} from "../../shared/ui/icons";
import { CanvasInspector } from "./CanvasInspector";
import { CanvasSearch } from "./CanvasSearch";
import { KeyboardShortcutsDialog } from "./KeyboardShortcutsDialog";
import { NodeGeneratorBar } from "./NodeGeneratorBar";
import { LargeCanvas, LARGE_CANVAS_THRESHOLD } from "./LargeCanvas";
import {
  CanvasAssetsContext,
  NODE_KINDS,
  NODE_TEMPLATES,
  nodeKindOf,
  nodeTypes,
  type NodeKind,
} from "./nodeMeta";

type FlowNode = Node<Record<string, unknown>, string>;
interface Snapshot {
  nodes: FlowNode[];
  edges: Edge[];
}

function uid(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

function edgeFromGraph(edge: {
  id: string;
  source: string;
  sourceHandle?: string | null;
  target: string;
  targetHandle?: string | null;
  edgeType?: string;
}): Edge {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? undefined,
    targetHandle: edge.targetHandle ?? undefined,
    type: "default",
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    style: { stroke: "var(--color-line-strong)", strokeWidth: 1.6 },
    data: { edgeType: edge.edgeType ?? "reference" },
  };
}

function CanvasEditor({
  canvasId,
  onEnterLargeMode,
}: {
  canvasId: string;
  onEnterLargeMode: () => void;
}) {
  const project = useAppStore((state) => state.currentProject);
  const projectId = project?.id ?? "";
  const canvasScopeId = canvasId;

  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [quickMenu, setQuickMenu] = useState<{
    x: number;
    y: number;
    flow: { x: number; y: number };
  } | null>(null);
  const [nodeMenu, setNodeMenu] = useState<{
    nodeId: string;
    x: number;
    y: number;
  } | null>(null);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, setViewport, getViewport, fitView, setCenter } = useReactFlow();

  const nodesRef = useRef<FlowNode[]>([]);
  const edgesRef = useRef<Edge[]>([]);
  nodesRef.current = nodes;
  edgesRef.current = edges;

  const historyRef = useRef<{ past: Snapshot[]; future: Snapshot[] }>({
    past: [],
    future: [],
  });
  const clipboardRef = useRef<{ nodes: FlowNode[]; edges: Edge[] } | null>(
    null,
  );
  const saveTimerRef = useRef<number | null>(null);
  const moveTimerRef = useRef<number | null>(null);
  const skipViewportSaveRef = useRef(true);

  const takeSnapshot = useCallback((): Snapshot => {
    return {
      nodes: nodesRef.current.map((node) => ({
        ...node,
        selected: false,
        dragging: false,
        data: { ...node.data },
      })),
      edges: edgesRef.current.map((edge) => ({ ...edge, selected: false })),
    };
  }, []);

  const pushHistory = useCallback(() => {
    historyRef.current.past.push(takeSnapshot());
    if (historyRef.current.past.length > 100) {
      historyRef.current.past.shift();
    }
    historyRef.current.future = [];
  }, [takeSnapshot]);

  const restore = useCallback(
    (snapshot: Snapshot) => {
      const nextNodes = snapshot.nodes.map((node) => ({
        ...node,
        data: { ...node.data },
      }));
      const nextEdges = snapshot.edges.map((edge) => ({ ...edge }));
      nodesRef.current = nextNodes;
      edgesRef.current = nextEdges;
      setNodes(nextNodes);
      setEdges(nextEdges);
    },
    [setNodes, setEdges],
  );

  const persistNow = useCallback(async () => {
    if (!projectId) return;
    const currentNodes = nodesRef.current;
    const graph: CanvasGraph = {
      nodes: currentNodes.map((node) => {
        let position = node.position;
        if (node.parentId) {
          const parent = currentNodes.find((item) => item.id === node.parentId);
          if (parent) {
            position = {
              x: parent.position.x + node.position.x,
              y: parent.position.y + node.position.y,
            };
          }
        }
        return {
          id: node.id,
          type: nodeKindOf(node.data),
          position,
          width: node.width ?? null,
          height: node.height ?? null,
          data: node.data,
        };
      }),
      edges: edgesRef.current.map((edge) => ({
        id: edge.id,
        source: edge.source,
        sourceHandle: edge.sourceHandle ?? null,
        target: edge.target,
        targetHandle: edge.targetHandle ?? null,
        edgeType:
          typeof edge.data?.edgeType === "string"
            ? edge.data.edgeType
            : "reference",
      })),
      viewport: getViewport(),
    };
    try {
      await canvasApi.save(canvasScopeId, graph);
      setSaveState("saved");
      setSavedAt(
        new Date().toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      );
    } catch (err) {
      setSaveState("error");
      setLoadError(errorMessage(err));
    }
  }, [canvasScopeId, getViewport]);

  const markDirty = useCallback(() => {
    setSaveState("saving");
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void persistNow();
    }, 700);
  }, [persistNow]);

  // 载入画布、素材与模型服务商
  useEffect(() => {
    if (!projectId || !canvasScopeId) return;
    let cancelled = false;
    setReady(false);
    setLoadError(null);
    skipViewportSaveRef.current = true;

    Promise.all([
      canvasApi.load(canvasScopeId),
      assetsApi.list(projectId).catch(() => [] as Asset[]),
      jobsApi.providers().catch(() => [] as ProviderInfo[]),
    ])
      .then(([graph, assetList, providerList]) => {
        if (cancelled) return;
        const absoluteById = new Map(graph.nodes.map((node) => [node.id, node]));
        const loadedNodes: FlowNode[] = graph.nodes.map((node) => {
          const parentId =
            typeof node.data?.parentId === "string" ? node.data.parentId : undefined;
          const parent = parentId ? absoluteById.get(parentId) : undefined;
          const isContainer =
            node.type === "group" &&
            Boolean(node.data?.container) &&
            node.width != null &&
            node.height != null;
          return {
            id: node.id,
            type: node.type,
            position: parent
              ? {
                  x: node.position.x - parent.position.x,
                  y: node.position.y - parent.position.y,
                }
              : node.position,
            width: node.width ?? undefined,
            height: node.height ?? undefined,
            parentId: parent ? parentId : undefined,
            extent: parent ? ("parent" as const) : undefined,
            style: isContainer
              ? { width: node.width ?? 400, height: node.height ?? 260 }
              : undefined,
            data: { ...node.data, kind: node.type },
          };
        });
        const parentIds = new Set(
          loadedNodes
            .map((node) => node.parentId)
            .filter((id): id is string => Boolean(id)),
        );
        loadedNodes.sort(
          (a, b) => Number(parentIds.has(b.id)) - Number(parentIds.has(a.id)),
        );
        const loadedEdges = graph.edges.map(edgeFromGraph);
        nodesRef.current = loadedNodes;
        edgesRef.current = loadedEdges;
        historyRef.current = { past: [], future: [] };
        setNodes(loadedNodes);
        setEdges(loadedEdges);
        setAssets(assetList);
        setProviders(providerList);
        setReady(true);

        if (graph.viewport) {
          setViewport(graph.viewport);
        } else if (loadedNodes.length > 0) {
          window.setTimeout(() => {
            if (!cancelled) void fitView({ padding: 0.22, duration: 0 });
          }, 60);
        }
        window.setTimeout(() => {
          skipViewportSaveRef.current = false;
        }, 800);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(errorMessage(err));
        setReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, [canvasScopeId, setNodes, setEdges, setViewport, fitView]);

  // 离开页面时立即保存未落盘的修改
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void persistNow();
      }
      if (moveTimerRef.current) {
        window.clearTimeout(moveTimerRef.current);
        moveTimerRef.current = null;
      }
    };
  }, [persistNow]);

  const undo = useCallback(() => {
    const { past, future } = historyRef.current;
    if (past.length === 0) return;
    future.push(takeSnapshot());
    const snapshot = past.pop();
    if (snapshot) restore(snapshot);
    markDirty();
  }, [takeSnapshot, restore, markDirty]);

  const redo = useCallback(() => {
    const { past, future } = historyRef.current;
    if (future.length === 0) return;
    past.push(takeSnapshot());
    const snapshot = future.pop();
    if (snapshot) restore(snapshot);
    markDirty();
  }, [takeSnapshot, restore, markDirty]);

  const applyGraph = useCallback(
    (nextNodes: FlowNode[], nextEdges: Edge[]) => {
      nodesRef.current = nextNodes;
      edgesRef.current = nextEdges;
      setNodes(nextNodes);
      setEdges(nextEdges);
      markDirty();
    },
    [setNodes, setEdges, markDirty],
  );

  const addNode = useCallback(
    (kind: NodeKind, at?: { x: number; y: number }) => {
      pushHistory();
      const template = NODE_TEMPLATES[kind];
      let position = at ?? { x: 120, y: 120 };
      if (!at) {
        const wrapper = wrapperRef.current;
        if (wrapper) {
          const rect = wrapper.getBoundingClientRect();
          const center = screenToFlowPosition({
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          });
          position = {
            x: center.x - 110 + (Math.random() - 0.5) * 60,
            y: center.y - 40 + (Math.random() - 0.5) * 40,
          };
        }
      }
      const node: FlowNode = {
        id: uid("n"),
        type: kind,
        position,
        data: { kind, ...template.defaults },
        selected: true,
      };
      applyGraph(
        [...nodesRef.current.map((item) => ({ ...item, selected: false })), node],
        edgesRef.current.map((edge) => ({ ...edge, selected: false })),
      );
      setPaletteOpen(false);
      setQuickMenu(null);
      setNodeMenu(null);
    },
    [pushHistory, screenToFlowPosition, applyGraph],
  );

  const collectRemovedNodeIds = useCallback((seedIds: Set<string>) => {
    const removed = new Set(seedIds);
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of nodesRef.current) {
        if (node.parentId && removed.has(node.parentId) && !removed.has(node.id)) {
          removed.add(node.id);
          changed = true;
        }
      }
    }
    return removed;
  }, []);

  const deleteSelected = useCallback(() => {
    const selectedNodes = nodesRef.current.filter((node) => node.selected);
    const selectedEdges = edgesRef.current.filter((edge) => edge.selected);
    if (selectedNodes.length === 0 && selectedEdges.length === 0) return;
    pushHistory();
    const removedNodeIds = collectRemovedNodeIds(
      new Set(selectedNodes.map((node) => node.id)),
    );
    const removedEdgeIds = new Set(selectedEdges.map((edge) => edge.id));
    applyGraph(
      nodesRef.current.filter((node) => !removedNodeIds.has(node.id)),
      edgesRef.current.filter(
        (edge) =>
          !removedEdgeIds.has(edge.id) &&
          !removedNodeIds.has(edge.source) &&
          !removedNodeIds.has(edge.target),
      ),
    );
  }, [pushHistory, applyGraph, collectRemovedNodeIds]);

  const deleteNode = useCallback(
    (id: string) => {
      pushHistory();
      const removedIds = collectRemovedNodeIds(new Set([id]));
      applyGraph(
        nodesRef.current.filter((node) => !removedIds.has(node.id)),
        edgesRef.current.filter(
          (edge) => !removedIds.has(edge.source) && !removedIds.has(edge.target),
        ),
      );
    },
    [pushHistory, applyGraph, collectRemovedNodeIds],
  );

  const alignSelected = useCallback(
    (axis: "left" | "right" | "top" | "bottom" | "centerX" | "centerY") => {
      const selected = nodesRef.current.filter(
        (node) => node.selected && !node.parentId && !node.data.container,
      );
      if (selected.length < 2) return;
      pushHistory();
      const dimensions = (node: FlowNode) => ({
        width:
          typeof node.width === "number"
            ? node.width
            : (node.measured?.width ?? 220),
        height:
          typeof node.height === "number"
            ? node.height
            : (node.measured?.height ?? 90),
      });
      const minX = Math.min(...selected.map((node) => node.position.x));
      const maxRight = Math.max(
        ...selected.map((node) => node.position.x + dimensions(node).width),
      );
      const minY = Math.min(...selected.map((node) => node.position.y));
      const maxBottom = Math.max(
        ...selected.map((node) => node.position.y + dimensions(node).height),
      );
      const selectedIds = new Set(selected.map((node) => node.id));
      const next = nodesRef.current.map((node) => {
        if (!selectedIds.has(node.id)) return node;
        const { width, height } = dimensions(node);
        switch (axis) {
          case "left":
            return { ...node, position: { ...node.position, x: minX } };
          case "right":
            return { ...node, position: { ...node.position, x: maxRight - width } };
          case "top":
            return { ...node, position: { ...node.position, y: minY } };
          case "bottom":
            return { ...node, position: { ...node.position, y: maxBottom - height } };
          case "centerX":
            return {
              ...node,
              position: { ...node.position, x: (minX + maxRight) / 2 - width / 2 },
            };
          case "centerY":
            return {
              ...node,
              position: { ...node.position, y: (minY + maxBottom) / 2 - height / 2 },
            };
        }
      });
      applyGraph(next, edgesRef.current);
    },
    [pushHistory, applyGraph],
  );

  const groupSelected = useCallback(() => {
    const selected = nodesRef.current.filter(
      (node) => node.selected && !node.parentId && !node.data.container,
    );
    if (selected.length < 2) return;
    pushHistory();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of selected) {
      const width =
        typeof node.width === "number" ? node.width : (node.measured?.width ?? 220);
      const height =
        typeof node.height === "number" ? node.height : (node.measured?.height ?? 90);
      minX = Math.min(minX, node.position.x);
      minY = Math.min(minY, node.position.y);
      maxX = Math.max(maxX, node.position.x + width);
      maxY = Math.max(maxY, node.position.y + height);
    }
    const padding = 30;
    const header = 26;
    const groupX = minX - padding;
    const groupY = minY - padding - header;
    const groupWidth = maxX - minX + padding * 2;
    const groupHeight = maxY - minY + padding * 2 + header;
    const groupId = uid("group");
    const groupNode: FlowNode = {
      id: groupId,
      type: "group",
      position: { x: groupX, y: groupY },
      width: groupWidth,
      height: groupHeight,
      style: { width: groupWidth, height: groupHeight },
      selected: true,
      data: { kind: "group", label: "分组", container: true },
    };
    const selectedIds = new Set(selected.map((node) => node.id));
    const rest = nodesRef.current
      .filter((node) => !selectedIds.has(node.id))
      .map((node) => ({ ...node, selected: false }));
    const children: FlowNode[] = selected.map((node) => ({
      ...node,
      selected: false,
      parentId: groupId,
      extent: "parent" as const,
      position: {
        x: node.position.x - groupX,
        y: node.position.y - groupY,
      },
      data: { ...node.data, parentId: groupId },
    }));
    applyGraph(
      [...rest, groupNode, ...children],
      edgesRef.current.map((edge) => ({ ...edge, selected: false })),
    );
  }, [pushHistory, applyGraph]);

  const ungroupSelected = useCallback(() => {
    const group = nodesRef.current.find(
      (node) => node.selected && node.data.container,
    );
    if (!group) return;
    pushHistory();
    const groupPosition = group.position;
    const nextNodes: FlowNode[] = [];
    for (const node of nodesRef.current) {
      if (node.id === group.id) continue;
      if (node.parentId === group.id) {
        const nextData = { ...node.data };
        delete nextData.parentId;
        nextNodes.push({
          ...node,
          parentId: undefined,
          extent: undefined,
          selected: true,
          position: {
            x: groupPosition.x + node.position.x,
            y: groupPosition.y + node.position.y,
          },
          data: nextData,
        });
      } else {
        nextNodes.push(node);
      }
    }
    const nextEdges = edgesRef.current.filter(
      (edge) => edge.source !== group.id && edge.target !== group.id,
    );
    applyGraph(nextNodes, nextEdges);
  }, [pushHistory, applyGraph]);

  const layoutSelectedGrid = useCallback(() => {
    const selected = nodesRef.current.filter(
      (node) => node.selected && !node.parentId && !node.data.container,
    );
    if (selected.length < 2) return;
    pushHistory();
    const sorted = [...selected].sort(
      (a, b) => a.position.y - b.position.y || a.position.x - b.position.x,
    );
    const originX = Math.min(...selected.map((node) => node.position.x));
    const originY = Math.min(...selected.map((node) => node.position.y));
    const columns = Math.ceil(Math.sqrt(sorted.length));
    const colWidth = 220 + 60;
    const rowHeight = 120 + 50;
    const order = new Map(sorted.map((node, index) => [node.id, index]));
    const next = nodesRef.current.map((node) => {
      const index = order.get(node.id);
      if (index === undefined) return node;
      const col = index % columns;
      const row = Math.floor(index / columns);
      return {
        ...node,
        position: {
          x: originX + col * colWidth,
          y: originY + row * rowHeight,
        },
      };
    });
    applyGraph(next, edgesRef.current);
  }, [pushHistory, applyGraph]);

  const patchNodeData = useCallback(
    (id: string, patch: Record<string, unknown>) => {
      applyGraph(
        nodesRef.current.map((node) =>
          node.id === id
            ? { ...node, data: { ...node.data, ...patch } }
            : node,
        ),
        edgesRef.current,
      );
    },
    [applyGraph],
  );

  const copySelected = useCallback(() => {
    const selected = nodesRef.current.filter((node) => node.selected);
    if (selected.length === 0) return;
    const ids = new Set(selected.map((node) => node.id));
    clipboardRef.current = {
      nodes: selected.map((node) => ({
        ...node,
        selected: false,
        data: { ...node.data },
      })),
      edges: edgesRef.current
        .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
        .map((edge) => ({ ...edge })),
    };
  }, []);

  const pasteClipboard = useCallback(() => {
    const clip = clipboardRef.current;
    if (!clip || clip.nodes.length === 0) return;
    pushHistory();
    const idMap = new Map<string, string>();
    const newNodes: FlowNode[] = clip.nodes.map((node) => {
      const id = uid("n");
      idMap.set(node.id, id);
      return {
        ...node,
        id,
        position: { x: node.position.x + 48, y: node.position.y + 48 },
        selected: true,
        data: { ...node.data },
      };
    });
    const newEdges: Edge[] = clip.edges.map((edge) => ({
      ...edge,
      id: uid("e"),
      source: idMap.get(edge.source) ?? edge.source,
      target: idMap.get(edge.target) ?? edge.target,
      selected: false,
    }));
    applyGraph(
      [...nodesRef.current.map((node) => ({ ...node, selected: false })), ...newNodes],
      [...edgesRef.current, ...newEdges],
    );
    clipboardRef.current = {
      nodes: newNodes.map((node) => ({ ...node, selected: false })),
      edges: newEdges,
    };
  }, [pushHistory, applyGraph]);

  const assetsById = useMemo(
    () => new Map(assets.map((asset) => [asset.id, asset])),
    [assets],
  );

  const createNodesFromAssets = useCallback(
    (imported: Asset[], at: { x: number; y: number }) => {
      const created: FlowNode[] = [];
      let offset = 0;
      for (const asset of imported) {
        if (asset.kind !== "image" && asset.kind !== "video") continue;
        created.push({
          id: uid("n"),
          type: asset.kind,
          position: { x: at.x + offset * 260, y: at.y + offset * 24 },
          data: { kind: asset.kind, assetId: asset.id, name: asset.name },
          selected: created.length === 0,
        });
        offset += 1;
      }
      if (created.length === 0) return;
      pushHistory();
      applyGraph(
        [...nodesRef.current.map((item) => ({ ...item, selected: false })), ...created],
        edgesRef.current,
      );
    },
    [pushHistory, applyGraph],
  );

  const importAssetsAt = useCallback(
    async (paths: string[], at: { x: number; y: number }) => {
      if (!projectId || paths.length === 0) return;
      try {
        const imported = await assetsApi.import(projectId, paths);
        setAssets((previous) => [...imported, ...previous]);
        createNodesFromAssets(imported, at);
      } catch (err) {
        setLoadError(errorMessage(err));
      }
    },
    [projectId, createNodesFromAssets],
  );

  const uploadAssetsAt = useCallback(
    async (at: { x: number; y: number }) => {
      setQuickMenu(null);
      const paths = await pickMediaFiles();
      if (paths.length > 0) await importAssetsAt(paths, at);
    },
    [importAssetsAt],
  );

  const copyNodeToClipboard = useCallback((nodeId: string) => {
    const node = nodesRef.current.find((item) => item.id === nodeId);
    if (!node) return;
    clipboardRef.current = {
      nodes: [{ ...node, selected: false, data: { ...node.data } }],
      edges: [],
    };
    setNodeMenu(null);
  }, []);

  const duplicateNode = useCallback(
    (nodeId: string, keepEdges: boolean) => {
      const source = nodesRef.current.find((item) => item.id === nodeId);
      if (!source) return;
      pushHistory();
      const nextId = uid("n");
      const copy: FlowNode = {
        ...source,
        id: nextId,
        position: { x: source.position.x + 40, y: source.position.y + 40 },
        selected: true,
        data: { ...source.data },
      };
      const newEdges: Edge[] = [];
      if (keepEdges) {
        for (const edge of edgesRef.current) {
          if (edge.source === nodeId && edge.target === nodeId) {
            newEdges.push({ ...edge, id: uid("e"), source: nextId, target: nextId, selected: false });
          } else if (edge.target === nodeId) {
            newEdges.push({ ...edge, id: uid("e"), target: nextId, selected: false });
          } else if (edge.source === nodeId) {
            newEdges.push({ ...edge, id: uid("e"), source: nextId, selected: false });
          }
        }
      }
      applyGraph(
        [...nodesRef.current.map((item) => ({ ...item, selected: false })), copy],
        [
          ...edgesRef.current.map((edge) => ({ ...edge, selected: false })),
          ...newEdges,
        ],
      );
      setNodeMenu(null);
    },
    [pushHistory, applyGraph],
  );

  const openQuickMenuAt = useCallback(
    (clientX: number, clientY: number) => {
      const wrapper = wrapperRef.current;
      if (!wrapper) return;
      const rect = wrapper.getBoundingClientRect();
      const flow = screenToFlowPosition({ x: clientX, y: clientY });
      setQuickMenu({ x: clientX - rect.left, y: clientY - rect.top, flow });
      setNodeMenu(null);
      setPaletteOpen(false);
    },
    [screenToFlowPosition],
  );

  const isCanvasBlankTarget = useCallback((target: HTMLElement) => {
    if (
      target.closest(".react-flow__node") ||
      target.closest(".react-flow__panel") ||
      target.closest(".react-flow__controls") ||
      target.closest(".react-flow__minimap")
    ) {
      return false;
    }
    return Boolean(target.closest(".react-flow__pane"));
  }, []);

  const handleWrapperDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement;
      if (!isCanvasBlankTarget(target)) return;
      event.preventDefault();
      openQuickMenuAt(event.clientX, event.clientY);
    },
    [isCanvasBlankTarget, openQuickMenuAt],
  );

  const handleWrapperContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement;
      if (!isCanvasBlankTarget(target)) return;
      event.preventDefault();
      openQuickMenuAt(event.clientX, event.clientY);
    },
    [isCanvasBlankTarget, openQuickMenuAt],
  );

  const handleWrapperDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (event.dataTransfer?.types?.includes("Files")) {
      event.preventDefault();
    }
  }, []);

  const handleWrapperDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!browserMockEnabled()) return;
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      const flow = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      void importAssetsAt(
        files.map((file) => file.name),
        flow,
      );
    },
    [screenToFlowPosition, importAssetsAt],
  );

  // Tauri 模式下的系统文件拖入（浏览器模式由上面的 DOM drop 处理）
  useEffect(() => {
    if (!projectId || browserMockEnabled()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listenFileDrop((paths, clientX, clientY) => {
      const flow = screenToFlowPosition({ x: clientX, y: clientY });
      void importAssetsAt(paths, flow);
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
  }, [projectId, screenToFlowPosition, importAssetsAt]);

  const insertSample = useCallback(() => {
    pushHistory();
    const nodesToAdd: FlowNode[] = [
      {
        id: uid("n"),
        type: "text",
        position: { x: 60, y: 40 },
        data: {
          kind: "text",
          text: "夜晚霓虹街道，镜头缓慢推进，电影感光影",
        },
      },
      {
        id: uid("n"),
        type: "character",
        position: { x: 60, y: 240 },
        data: {
          kind: "character",
          name: "主角",
          description: "风衣、短发，神情平静",
        },
      },
      {
        id: uid("n"),
        type: "videoGen",
        position: { x: 380, y: 150 },
        data: {
          kind: "videoGen",
          prompt: "夜晚霓虹街道，镜头缓慢推进，电影感光影",
          negativePrompt: "模糊、畸变",
          providerId: "",
          model: "",
          durationSeconds: 5,
          aspectRatio: "16:9",
        },
      },
      {
        id: uid("n"),
        type: "shot",
        position: { x: 700, y: 150 },
        data: {
          kind: "shot",
          name: "镜头 1 · 开场",
          description: "远景推至中景",
          prompt: "夜晚霓虹街道，镜头缓慢推进",
        },
      },
    ];
    const [textNode, characterNode, genNode, shotNode] = nodesToAdd;
    const edgesToAdd: Edge[] = [
      edgeFromGraph({
        id: uid("e"),
        source: textNode.id,
        target: genNode.id,
        edgeType: "prompt",
      }),
      edgeFromGraph({
        id: uid("e"),
        source: characterNode.id,
        target: genNode.id,
        edgeType: "reference",
      }),
      edgeFromGraph({
        id: uid("e"),
        source: genNode.id,
        target: shotNode.id,
        edgeType: "result",
      }),
    ];
    applyGraph(
      [...nodesRef.current.map((node) => ({ ...node, selected: false })), ...nodesToAdd],
      [...edgesRef.current, ...edgesToAdd],
    );
    window.setTimeout(() => void fitView({ padding: 0.2, duration: 400 }), 80);
  }, [pushHistory, applyGraph, fitView]);

  const onConnect: OnConnect = useCallback(
    (connection: Connection) => {
      if (
        !connection.source ||
        !connection.target ||
        connection.source === connection.target
      ) {
        return;
      }
      pushHistory();
      const edge = addEdge(
        {
          ...connection,
          id: uid("e"),
          type: "default",
          markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
          style: { stroke: "var(--color-line-strong)", strokeWidth: 1.6 },
          data: { edgeType: "reference" },
        },
        edgesRef.current,
      );
      applyGraph(nodesRef.current, edge);
    },
    [pushHistory, applyGraph],
  );

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, viewport: Viewport) => {
      if (!projectId || !canvasScopeId || skipViewportSaveRef.current) return;
      if (moveTimerRef.current) window.clearTimeout(moveTimerRef.current);
      moveTimerRef.current = window.setTimeout(() => {
        moveTimerRef.current = null;
        void canvasApi.saveViewport(canvasScopeId, viewport).catch(() => {});
      }, 450);
    },
    [projectId],
  );

  // 键盘快捷键
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPaletteOpen(false);
        setQuickMenu(null);
        setNodeMenu(null);
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && key === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (mod && key === "g") {
        event.preventDefault();
        if (event.shiftKey) ungroupSelected();
        else groupSelected();
        return;
      }
      if (mod && key === "c") {
        copySelected();
        return;
      }
      if (mod && key === "v") {
        event.preventDefault();
        pasteClipboard();
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    undo,
    redo,
    copySelected,
    pasteClipboard,
    deleteSelected,
    groupSelected,
    ungroupSelected,
  ]);

  // 监听生成结果回填到画布节点
  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    onCanvasChanged((payload) => {
      if (disposed || payload.projectId !== projectId) return;
      const nextNodes = nodesRef.current.map((node) =>
        node.id === payload.nodeId
          ? {
              ...node,
              data: { ...node.data, assetId: payload.assetId, name: payload.name },
            }
          : node,
      );
      nodesRef.current = nextNodes;
      setNodes(nextNodes);
      assetsApi
        .list(projectId)
        .then((list) => {
          if (!disposed) setAssets(list);
        })
        .catch(() => {});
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
  }, [projectId, canvasScopeId, setNodes]);

  const locateSearchHit = useCallback(
    (hit: CanvasSearchHit) => {
      const nextNodes = nodesRef.current.map((node) => ({
        ...node,
        selected: node.id === hit.id,
      }));
      nodesRef.current = nextNodes;
      setNodes(nextNodes);
      void setCenter(hit.x + hit.width / 2, hit.y + hit.height / 2, {
        zoom: Math.max(1, Math.min(1.5, getViewport().zoom)),
        duration: 300,
      });
    },
    [setNodes, setCenter, getViewport],
  );

  const selectedNode = useMemo(
    () => nodes.find((node) => node.selected) ?? null,
    [nodes],
  );

  const selectionState = useMemo(() => {
    const selected = nodes.filter((node) => node.selected);
    const topLevel = selected.filter(
      (node) => !node.parentId && !node.data.container,
    );
    const group = selected.find((node) => node.data.container);
    return {
      canGroup: topLevel.length >= 2,
      canLayout: topLevel.length >= 2,
      groupId: group?.id ?? null,
    };
  }, [nodes]);

  const seedStress = useCallback(async () => {
    if (!projectId) return;
    try {
      setSaveState("saving");
      await canvasApi.stressSeed(canvasScopeId, 100_000);
      onEnterLargeMode();
    } catch (err) {
      setSaveState("error");
      setLoadError(errorMessage(err));
    }
  }, [canvasScopeId, onEnterLargeMode]);

  const saveLabel =
    saveState === "saving"
      ? "保存中…"
      : saveState === "error"
        ? "保存失败"
        : savedAt
          ? `已保存 ${savedAt}`
          : "自动保存";

  return (
    <CanvasAssetsContext.Provider value={assetsById}>
    <div
      ref={wrapperRef}
      className="relative flex h-full min-w-0 bg-base"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setPaletteOpen(false);
          setQuickMenu(null);
          setNodeMenu(null);
        }
      }}
      onDoubleClick={handleWrapperDoubleClick}
      onContextMenu={handleWrapperContextMenu}
      onDragOver={handleWrapperDragOver}
      onDrop={handleWrapperDrop}
    >
      <div className="relative min-w-0 flex-1">
        {loadError ? (
          <div className="pointer-events-none absolute left-1/2 top-4 z-20 -translate-x-1/2 rounded-full border border-danger/40 bg-raised px-4 py-1.5 text-xs text-danger shadow-lg">
            {loadError}
          </div>
        ) : null}

        <CanvasSearch
          projectId={canvasScopeId}
          onLocate={locateSearchHit}
          beforeSearch={persistNow}
          className="absolute right-4 top-16 z-30"
        />

        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeDragStart={() => pushHistory()}
          onNodeDragStop={() => markDirty()}
          onMoveEnd={handleMoveEnd}
          onPaneClick={() => {
            setQuickMenu(null);
            setNodeMenu(null);
            setPaletteOpen(false);
          }}
          onNodeContextMenu={(event, node) => {
            event.preventDefault();
            const rect = wrapperRef.current?.getBoundingClientRect();
            if (!rect) return;
            setNodeMenu({
              nodeId: node.id,
              x: event.clientX - rect.left,
              y: event.clientY - rect.top,
            });
            setQuickMenu(null);
            setPaletteOpen(false);
          }}
          deleteKeyCode={null}
          zoomOnDoubleClick={false}
          fitView={false}
          minZoom={0.15}
          maxZoom={2.5}
          proOptions={{ hideAttribution: true }}
          defaultEdgeOptions={{
            type: "default",
            markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
            style: { stroke: "var(--color-line-strong)", strokeWidth: 1.6 },
          }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={26}
            size={1.2}
            color="var(--flow-dot)"
          />
          <Controls position="bottom-left" showInteractive={false} />
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            nodeColor="var(--color-accent)"
            nodeStrokeWidth={0}
            maskColor="var(--flow-mask)"
            className="!bg-panel"
          />

          <Panel position="top-left" className="!m-4">
            <div className="relative flex items-center gap-1 rounded-xl border border-line bg-panel/95 p-1.5 shadow-[0_16px_40px_-24px_rgba(0,0,0,0.7)] backdrop-blur-md">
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
                onClick={() => setPaletteOpen((open) => !open)}
              >
                <PlusIcon className="h-3.5 w-3.5" />
                添加节点
              </Button>
              <span className="mx-1 h-4 w-px bg-line" />
              <Button variant="ghost" size="sm" onClick={undo} title="撤销 (⌘Z)">
                撤销
              </Button>
              <Button variant="ghost" size="sm" onClick={redo} title="重做 (⇧⌘Z)">
                重做
              </Button>
              <span className="mx-1 h-4 w-px bg-line" />
              <Button
                variant="ghost"
                size="sm"
                onClick={deleteSelected}
                title="删除选中 (Delete)"
                aria-label="删除选中"
              >
                <TrashIcon className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void fitView({ padding: 0.2, duration: 300 })}
                title="适应画布"
              >
                适应
              </Button>
              <span className="mx-1 h-4 w-px bg-line" />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void seedStress()}
                title="生成 10 万节点，切换大图模式验证性能"
              >
                压测
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShortcutsOpen(true)}
                title="快捷键与画布操作"
              >
                快捷键
              </Button>
              {selectionState.canGroup ? (
                <>
                  <span className="mx-1 h-4 w-px bg-line" />
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={groupSelected}
                    title="编组选中节点 (⌘/Ctrl+G)"
                  >
                    编组
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={layoutSelectedGrid}
                    title="网格排列选中节点"
                  >
                    网格
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => alignSelected("left")}
                    title="左对齐选中节点"
                  >
                    左齐
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => alignSelected("top")}
                    title="顶对齐选中节点"
                  >
                    顶齐
                  </Button>
                </>
              ) : null}
              {selectionState.groupId ? (
                <>
                  <span className="mx-1 h-4 w-px bg-line" />
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={ungroupSelected}
                    title="取消编组 (⇧⌘/Ctrl+G)"
                  >
                    取消编组
                  </Button>
                </>
              ) : null}

              {paletteOpen ? (
                <div className="absolute left-0 top-full z-30 mt-2 w-72 rounded-xl border border-line-strong bg-raised p-2 shadow-[var(--shadow-dialog)]">
                  <div className="eyebrow px-2 pb-1.5 pt-1">选择节点类型</div>
                  <div className="grid grid-cols-3 gap-1">
                    {NODE_KINDS.map((kind) => {
                      const template = NODE_TEMPLATES[kind];
                      const Icon = template.icon;
                      return (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => addNode(kind)}
                          className="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg px-2 py-2.5 text-xs text-fg-muted transition-colors hover:bg-elevated/60 hover:text-fg"
                        >
                          <Icon className="h-4 w-4 text-accent" />
                          {template.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel position="top-right" className="!m-4">
            <div className="flex items-center gap-2 rounded-full border border-line bg-panel/90 px-3 py-1.5 backdrop-blur-md">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  saveState === "error"
                    ? "bg-danger"
                    : saveState === "saving"
                      ? "pulse-soft bg-accent"
                      : "bg-success"
                }`}
                aria-hidden="true"
              />
              <span className="text-[11px] tracking-[0.02em] text-fg-subtle">
                {saveLabel}
              </span>
            </div>
          </Panel>
        </ReactFlow>

        {ready && nodes.length === 0 ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <div className="pointer-events-auto grid-paper flex w-[380px] flex-col items-center rounded-2xl border border-dashed border-line-strong bg-panel/90 px-8 py-9 text-center backdrop-blur-sm">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
                <CanvasIcon className="h-6 w-6" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-fg">空白画布</h2>
              <p className="mt-2 text-xs leading-relaxed text-fg-muted">
                添加节点开始组织创意、角色、场景与生成流程；连线表达参考关系。
              </p>
              <div className="mt-5 flex gap-2">
                <Button variant="primary" size="sm" onClick={() => setPaletteOpen(true)}>
                  <PlusIcon className="h-3.5 w-3.5" />
                  添加节点
                </Button>
                <Button variant="secondary" size="sm" onClick={insertSample}>
                  载入示例流程
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {!ready ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-base/60">
            <span className="text-xs text-fg-subtle">正在载入画布…</span>
          </div>
        ) : null}
      </div>

      <aside className="w-[288px] shrink-0 border-l border-line bg-panel/70">
        <CanvasInspector
          node={selectedNode}
          assets={assets}
          providers={providers}
          onPatch={patchNodeData}
          onDelete={deleteNode}
          onFocusHistory={pushHistory}
        />
      </aside>

      <KeyboardShortcutsDialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <NodeGeneratorBar
        projectId={projectId}
        node={
          selectedNode
            ? {
                id: selectedNode.id,
                type: nodeKindOf(selectedNode.data),
                data: selectedNode.data,
              }
            : null
        }
        providers={providers}
        onPatchData={patchNodeData}
        onAssetCreated={(asset) => setAssets((previous) => [asset, ...previous])}
        beforeCreate={persistNow}
      />

      {quickMenu ? (
        <div
          className="absolute z-50 w-64 rounded-xl border border-line-strong bg-raised p-2 shadow-[var(--shadow-dialog)]"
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
                  onClick={() => addNode(kind, quickMenu.flow)}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-elevated/60 hover:text-fg"
                >
                  <Icon className="h-4 w-4 shrink-0 text-accent" />
                  <span className="truncate">{template.label}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-1 space-y-1 border-t border-line pt-1">
            <button
              type="button"
              onClick={() => void uploadAssetsAt(quickMenu.flow)}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-elevated/60 hover:text-fg"
            >
              <UploadIcon className="h-4 w-4 shrink-0 text-accent" />
              上传图片 / 视频到此处
            </button>
            {clipboardRef.current && clipboardRef.current.nodes.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  pasteClipboard();
                  setQuickMenu(null);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-elevated/60 hover:text-fg"
              >
                粘贴节点
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {nodeMenu
        ? (() => {
            if (!nodesRef.current.some((item) => item.id === nodeMenu.nodeId)) return null;
            const itemClass =
              "flex w-full cursor-pointer items-center rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-elevated/60";
            return (
              <div
                className="absolute z-50 w-52 rounded-xl border border-line-strong bg-raised p-1.5 shadow-[var(--shadow-dialog)]"
                style={{ left: nodeMenu.x, top: nodeMenu.y }}
                onMouseDown={(event) => event.stopPropagation()}
                onContextMenu={(event) => event.preventDefault()}
              >
                <button
                  type="button"
                  className={`${itemClass} text-fg-muted hover:text-fg`}
                  onClick={() => copyNodeToClipboard(nodeMenu.nodeId)}
                >
                  复制（⌘C）
                </button>
                <button
                  type="button"
                  className={`${itemClass} text-fg-muted hover:text-fg`}
                  onClick={() => duplicateNode(nodeMenu.nodeId, false)}
                >
                  创建副本
                </button>
                <button
                  type="button"
                  className={`${itemClass} text-fg-muted hover:text-fg`}
                  onClick={() => duplicateNode(nodeMenu.nodeId, true)}
                >
                  创建副本（保留连线）
                </button>
                <div className="my-1 h-px bg-line" />
                <button
                  type="button"
                  className={`${itemClass} text-danger hover:bg-danger/10`}
                  onClick={() => {
                    deleteNode(nodeMenu.nodeId);
                    setNodeMenu(null);
                  }}
                >
                  删除节点
                </button>
              </div>
            );
          })()
        : null}
    </div>
    </CanvasAssetsContext.Provider>
  );
}

function CanvasModeSwitch({ canvasId }: { canvasId: string }) {
  const [mode, setMode] = useState<"loading" | "flow" | "large">("loading");
  const [meta, setMeta] = useState<CanvasMeta | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!canvasId) return;
    let cancelled = false;
    setMode("loading");
    canvasApi
      .meta(canvasId)
      .then((next) => {
        if (cancelled) return;
        if (next.nodeCount > LARGE_CANVAS_THRESHOLD) {
          setMeta(next);
          setMode("large");
        } else {
          setMode("flow");
        }
      })
      .catch(() => {
        if (!cancelled) setMode("flow");
      });
    return () => {
      cancelled = true;
    };
  }, [canvasId, reloadTick]);

  if (mode === "loading") {
    return (
      <div className="flex h-full items-center justify-center bg-base">
        <span className="text-xs text-fg-subtle">正在载入画布…</span>
      </div>
    );
  }
  if (mode === "large") {
    return (
      <LargeCanvas
        projectId={canvasId}
        initialMeta={
          meta ?? { nodeCount: 0, edgeCount: 0, viewport: null, bounds: null }
        }
      />
    );
  }
  return (
    <CanvasEditor
      canvasId={canvasId}
      onEnterLargeMode={() => setReloadTick((tick) => tick + 1)}
    />
  );
}

export function CanvasPage() {
  const canvasId = useAppStore((state) => state.canvasId);
  if (!canvasId) return null;
  return (
    <ReactFlowProvider>
      <CanvasModeSwitch canvasId={canvasId} />
    </ReactFlowProvider>
  );
}
