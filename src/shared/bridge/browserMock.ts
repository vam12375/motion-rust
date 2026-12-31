/**
 * 浏览器 Mock 后端。
 *
 * 在 Vite 开发服务器（或 VITE_BROWSER_MOCK=1 构建）中模拟全部 Tauri 命令，
 * 让 UI 与 e2e 测试可以在普通浏览器中完整跑通
 * 项目 → 画布 → 分镜 → 批次 → 队列 → 素材 → 时间线 → 导出 的闭环。
 * 仅用于开发/测试，桌面运行时会走真实 Tauri IPC。
 */

import type { Project } from "./types";
import type { Asset, MediaInfo } from "./assets";
import { previewPath, readBrowserMedia, releasePreview } from "./browserMedia";
import type {
  BatchCounts,
  BatchCreateInput,
  BatchDetail,
  BatchSummary,
  PromptLine,
  ShotsBatchInput,
} from "./batch";
import type {
  Job,
  JobAttempt,
  JobDetail,
  ProviderInfo,
  QueueStatus,
} from "./jobs";
import type { Scene, SceneInput, Shot, ShotInput, Storyboard } from "./storyboard";
import { TRANSITIONS, VIDEO_LAYERS, VIDEO_TRANSITIONS } from "./timeline";
import type {
  ExportOptions,
  ExportRecord,
  TimelineClip,
  TimelineLoad,
  TimelineSettings,
} from "./timeline";
import type {
  GatewayConfigInput,
  GatewayRoutes,
  GatewayModelOption,
  GatewayPublicConfig,
  GatewayTextResult,
} from "./gateway";
import type {
  CanvasGraph,
  CanvasMeta,
  CanvasPatch,
  CanvasPatchResult,
  CanvasRect,
  CanvasSearchHit,
  CanvasViewport,
  CanvasViewportData,
  GraphEdge,
  GraphNode,
  NodePoint,
  ViewportQuery,
} from "./canvas";

/* ------------------------------ 事件总线 ------------------------------ */

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

export function listen<T>(event: string, handler: (payload: T) => void): () => void {
  let set = listeners.get(event);
  if (!set) {
    set = new Set();
    listeners.set(event, set);
  }
  const wrapped = handler as Listener;
  set.add(wrapped);
  return () => {
    set?.delete(wrapped);
  };
}

function emit(event: string, payload: unknown): void {
  const set = listeners.get(event);
  if (!set) return;
  // 回调可能取消或重新订阅。本次派发只通知开始时的监听器。
  const snapshot = [...set];
  for (const handler of snapshot) {
    try {
      handler(payload);
    } catch (err) {
      console.error("[browserMock] listener error", err);
    }
  }
}

/* ------------------------------ 状态模型 ------------------------------ */

interface CanvasRecord {
  id: string;
  projectId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  viewport: CanvasViewport | null;
}

interface StoryboardRecord {
  scenes: Scene[];
  shots: Shot[];
}

interface BatchRecord {
  id: string;
  projectId: string;
  name: string;
  providerId: string;
  model: string;
  params: Record<string, unknown>;
  totalJobs: number;
  maxJobs: number | null;
  costLimit: number | null;
  estimatedCost: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

interface JobRecord extends Job {
  _attempts: JobAttempt[];
  _startedAt?: number;
  _duration?: number;
  _phaseAt?: number;
}

interface GatewayStored {
  id: string;
  displayName: string;
  baseUrl: string;
  textModelOpenai: string;
  textModelAnthropic: string;
  imageModel: string;
  imageApi: "async" | "openai";
  videoModel: string;
  videoResolution: string;
  videoApi: string;
}

interface MockState {
  gateway: GatewayStored;
  gateways: GatewayStored[];
  routes: GatewayRoutes;
  projects: Project[];
  settings: Record<string, string>;
  canvas: Record<string, CanvasRecord>;
  canvases: Record<string, string[]>;
  storyboards: Record<string, StoryboardRecord>;
  batches: Record<string, BatchRecord[]>;
  jobs: Record<string, JobRecord[]>;
  assets: Record<string, Asset[]>;
  timelines: Record<string, TimelineLoad>;
  exports: Record<string, ExportRecord[]>;
  queuePaused: boolean;
}

const STORAGE_KEY = "motion-rust.browser-mock.v1";
const ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:3", "21:9"];
const NODE_TYPES = [
  "text",
  "image",
  "video",
  "character",
  "scene",
  "shot",
  "imageGen",
  "videoGen",
  "textGen",
  "group",
];
// 压测样本固定使用 9 种类型（保持节点索引与既有测试/文档一致）。
const STRESS_KINDS = [
  "text",
  "image",
  "video",
  "character",
  "scene",
  "shot",
  "imageGen",
  "videoGen",
  "group",
];
const DEFAULT_NODE_WIDTH = 220;
const DEFAULT_NODE_HEIGHT = 90;

const MOCK_PROVIDER: ProviderInfo = {
  id: "mock",
  displayName: "本地演示 (Mock)",
  description: "离线演示服务商：在浏览器中模拟异步生成流程，不访问网络。",
  models: [
    {
      id: "mock-video-v1",
      label: "Mock Video v1（演示）",
      durations: [3, 5, 8, 10],
      aspectRatios: [...ASPECT_RATIOS],
      supportsImageToVideo: true,
      supportsReferences: true,
      pricePerJob: 0,
    },
  ],
  concurrency: 2,
  isMock: true,
};

function defaultGateway(): GatewayStored {
  return {
    id: "tokon", displayName: "Tokon 中转站",
    baseUrl: "https://tokon.tech",
    textModelOpenai: "",
    textModelAnthropic: "",
    imageModel: "",
    imageApi: "async",
    videoModel: "",
    videoResolution: "",
    videoApi: "auto",
  };
}

function emptyState(): MockState {
  return {
    gateway: defaultGateway(),
    gateways: [],
    routes: { openai: "tokon", anthropic: "tokon", image: "tokon", video: "tokon" },
    projects: [],
    settings: {},
    canvas: {},
    canvases: {},
    storyboards: {},
    batches: {},
    jobs: {},
    assets: {},
    timelines: {},
    exports: {},
    queuePaused: false,
  };
}

function loadState(): MockState {
  if (typeof localStorage === "undefined") return emptyState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as Partial<MockState>;
    const state: MockState = { ...emptyState(), ...parsed };
    state.gateway = { ...defaultGateway(), ...state.gateway };
    state.canvases ??= {};
    state.projects ??= [];
    state.settings ??= {};
    state.canvas ??= {};
    state.storyboards ??= {};
    state.batches ??= {};
    state.jobs ??= {};
    state.assets ??= {};
    state.timelines ??= {};
    state.exports ??= {};
    // 重新加载时把中断的导出标记为失败。
    for (const list of Object.values(state.exports)) {
      for (const record of list) {
        if (record.status === "running") {
          record.status = "failed";
          record.errorMessage = "应用在导出过程中重新加载，导出已中断";
          record.finishedAt = nowIso();
        }
      }
    }
    for (const list of Object.values(state.jobs)) {
      for (const job of list) {
        recoverJob(job);
      }
      for (const job of list) {
        if (job.status === "unknown") refreshShotAfterStop(state, job);
      }
    }
    return state;
  } catch {
    return emptyState();
  }
}

let state: MockState = loadState();
let persistTimer: number | null = null;

function persist(): void {
  if (typeof window === "undefined" || persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    try {
      const canvas: Record<string, CanvasRecord> = {};
      for (const [projectId, record] of Object.entries(state.canvas)) {
        if (record.nodes.length <= 2000) canvas[projectId] = record;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, canvas }));
    } catch {
      // 配额不足时忽略：Mock 数据仍保存在内存中。
    }
  }, 150);
}

/* ------------------------------ 工具函数 ------------------------------ */

function nowIso(): string {
  return new Date().toISOString();
}

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function fail(message: string): never {
  throw new Error(message);
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function stripInternal<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!key.startsWith("_")) out[key] = item;
  }
  return out as T;
}

function randomHash(): string {
  return (newId() + newId()).replace(/-/g, "").slice(0, 64);
}

function hashHue(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function svgThumbnail(label: string, hue: number, kindLabel: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 50% 30%)"/><stop offset="1" stop-color="hsl(${(hue + 70) % 360} 45% 14%)"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><circle cx="270" cy="44" r="44" fill="rgba(255,255,255,0.08)"/><text x="14" y="34" fill="rgba(255,255,255,0.65)" font-family="monospace" font-size="11" letter-spacing="1">${escapeXml(kindLabel)}</text><text x="14" y="162" fill="rgba(255,255,255,0.9)" font-family="sans-serif" font-size="14">${escapeXml(label)}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function dimsForRatio(ratio: string): { width: number; height: number } {
  switch (ratio) {
    case "9:16":
      return { width: 360, height: 640 };
    case "1:1":
      return { width: 480, height: 480 };
    case "4:3":
      return { width: 640, height: 480 };
    case "21:9":
      return { width: 840, height: 360 };
    default:
      return { width: 640, height: 360 };
  }
}

function kindFromName(name: string): string {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (["mp4", "mov", "webm", "mkv", "avi", "m4v"].includes(ext)) return "video";
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"].includes(ext)) return "image";
  if (["mp3", "wav", "aac", "m4a", "flac", "ogg"].includes(ext)) return "audio";
  return "other";
}

function displayNameFromPath(path: string): string {
  const base = path.split("/").pop() ?? path;
  const stem = base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base;
  return stem.trim() || "素材";
}

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[\p{Cc}/\\:*?"<>|]/gu, "_").trim().replace(/^\.+|\.+$/g, "");
  return cleaned.slice(0, 80) || "未命名";
}

function requireProject(id: string): Project {
  const project = state.projects.find((item) => item.id === id);
  if (!project) fail(`项目不存在：${id}`);
  return project;
}

function validateProjectName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) fail("项目名称不能为空");
  if ([...trimmed].length > 120) fail("项目名称过长");
  return trimmed;
}

function validateAspectRatio(ratio: string): void {
  if (!ASPECT_RATIOS.includes(ratio)) fail(`不支持的画幅：${ratio}`);
}

/* ------------------------------ 画布 ------------------------------ */

function canvasesOf(projectId: string): CanvasRecord[] {
  requireProject(projectId);
  state.canvases[projectId] ??= [];
  return state.canvases[projectId]
    .map((id) => state.canvas[id])
    .filter((record): record is CanvasRecord => Boolean(record));
}

function canvasOf(canvasId: string): CanvasRecord {
  const record = state.canvas[canvasId];
  if (!record) fail(`画布不存在：${canvasId}`);
  return record;
}

function canvasSummary(record: CanvasRecord) {
  return {
    id: record.id,
    projectId: record.projectId,
    name: record.name,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    nodeCount: record.nodes.length,
    edgeCount: record.edges.length,
  };
}

function nodeDims(node: GraphNode): { width: number; height: number } {
  const width = typeof node.width === "number" && node.width > 0 ? node.width : DEFAULT_NODE_WIDTH;
  const height = typeof node.height === "number" && node.height > 0 ? node.height : DEFAULT_NODE_HEIGHT;
  return { width, height };
}

function validateCanvasNode(node: GraphNode): void {
  if (!node.id || !node.id.trim()) fail("节点 id 不能为空");
  if (!NODE_TYPES.includes(node.type)) fail(`不支持的节点类型：${node.type}`);
  if (!Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) {
    fail("节点坐标无效");
  }
  if (node.width != null && (!Number.isFinite(node.width) || node.width < 0)) {
    fail("节点宽度无效");
  }
  if (node.height != null && (!Number.isFinite(node.height) || node.height < 0)) {
    fail("节点高度无效");
  }
}

function validateCanvasEdge(edge: GraphEdge): void {
  if (!edge.id || !edge.id.trim()) fail("连线 id 不能为空");
  if (!edge.source || !edge.target) fail("连线端点不能为空");
}

function nodeIntersects(
  node: GraphNode,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  const { width, height } = nodeDims(node);
  return (
    node.position.x + width >= rect.minX &&
    node.position.x <= rect.maxX &&
    node.position.y + height >= rect.minY &&
    node.position.y <= rect.maxY
  );
}

function boundsOfNodes(nodes: GraphNode[]): CanvasRect | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const { width, height } = nodeDims(node);
    minX = Math.min(minX, node.position.x);
    minY = Math.min(minY, node.position.y);
    maxX = Math.max(maxX, node.position.x + width);
    maxY = Math.max(maxY, node.position.y + height);
  }
  return { minX, minY, maxX, maxY };
}

function canvasMeta(projectId: string): CanvasMeta {
  const record = canvasOf(projectId);
  return {
    nodeCount: record.nodes.length,
    edgeCount: record.edges.length,
    viewport: record.viewport,
    bounds: boundsOfNodes(record.nodes),
  };
}

function viewportOverview(record: CanvasRecord, maxPoints: number): NodePoint[] {
  const total = record.nodes.length;
  if (total === 0 || maxPoints <= 0) return [];
  const stride = Math.max(1, Math.floor(total / maxPoints));
  const points: NodePoint[] = [];
  for (let index = 0; index < total && points.length < maxPoints; index += stride) {
    const node = record.nodes[index];
    const { width, height } = nodeDims(node);
    points.push({
      id: node.id,
      type: node.type,
      x: node.position.x,
      y: node.position.y,
      width,
      height,
    });
  }
  return points;
}

function canvasViewport(projectId: string, query: ViewportQuery): CanvasViewportData {
  const record = canvasOf(projectId);
  if (
    !Number.isFinite(query.minX) ||
    !Number.isFinite(query.minY) ||
    !Number.isFinite(query.maxX) ||
    !Number.isFinite(query.maxY)
  ) {
    fail("视口坐标无效");
  }
  if (query.maxX < query.minX || query.maxY < query.minY) fail("视口范围无效");

  const maxNodes = Math.max(1, Math.min(10_000, query.maxNodes ?? 2000));
  const maxEdges = Math.max(1, Math.min(50_000, query.maxEdges ?? 4000));
  const includeEdges = query.includeEdges ?? true;
  const includeCounts = query.includeCounts ?? false;
  const includeOverview = query.includeOverview ?? false;

  const inView = record.nodes.filter((node) => nodeIntersects(node, query));
  const nodes = inView.slice(0, maxNodes);
  const truncated = inView.length > nodes.length;

  let edges: GraphEdge[] = [];
  if (includeEdges && record.edges.length > 0 && inView.length > 0) {
    const inViewIds = new Set(inView.map((node) => node.id));
    edges = record.edges
      .filter((edge) => inViewIds.has(edge.source) && inViewIds.has(edge.target))
      .slice(0, maxEdges);
  }

  return {
    nodes,
    edges,
    totalNodes: includeCounts ? record.nodes.length : 0,
    totalEdges: includeCounts ? record.edges.length : 0,
    inViewNodes: inView.length,
    truncated,
    bounds: null,
    overview: includeOverview ? viewportOverview(record, 1500) : [],
  };
}

function canvasSearch(
  projectId: string,
  query: string,
  limit?: number | null,
): CanvasSearchHit[] {
  const record = canvasOf(projectId);
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const max = Math.max(1, Math.min(100, limit ?? 30));
  const hits: CanvasSearchHit[] = [];
  for (const node of record.nodes) {
    if (hits.length >= max) break;
    const summary = nodeSummaryForSearch(node);
    if (
      node.id.toLowerCase().includes(needle) ||
      summary.toLowerCase().includes(needle)
    ) {
      const { width, height } = nodeDims(node);
      hits.push({
        id: node.id,
        type: node.type,
        x: node.position.x,
        y: node.position.y,
        width,
        height,
        summary,
      });
    }
  }
  hits.sort((a, b) => a.id.localeCompare(b.id));
  return hits;
}

function nodeSummaryForSearch(node: GraphNode): string {
  const data = node.data ?? {};
  for (const key of ["text", "prompt", "name", "label", "title", "description"]) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 80);
  }
  return `${node.type} · ${node.id}`;
}

function canvasOverview(projectId: string, maxPoints?: number | null): NodePoint[] {
  const record = canvasOf(projectId);
  const limit = Math.max(1, Math.min(5000, maxPoints ?? 1500));
  return viewportOverview(record, limit);
}

function applyCanvasPatch(projectId: string, patch: CanvasPatch): CanvasPatchResult {
  const record = canvasOf(projectId);
  const upsertNodes = patch.upsertNodes ?? [];
  const deleteNodeIds = patch.deleteNodeIds ?? [];
  const upsertEdges = patch.upsertEdges ?? [];
  const deleteEdgeIds = patch.deleteEdgeIds ?? [];

  if (upsertNodes.length > 5000) fail("单次最多更新 5000 个节点");
  if (upsertEdges.length > 10_000) fail("单次最多更新 10000 条连线");
  if (deleteNodeIds.length + deleteEdgeIds.length > 20_000) fail("单次删除数量过多");

  const seenNodeIds = new Set<string>();
  for (const node of upsertNodes) {
    validateCanvasNode(node);
    if (seenNodeIds.has(node.id)) fail(`节点 id 重复：${node.id}`);
    seenNodeIds.add(node.id);
  }
  const seenEdgeIds = new Set<string>();
  for (const edge of upsertEdges) {
    validateCanvasEdge(edge);
    if (seenEdgeIds.has(edge.id)) fail(`连线 id 重复：${edge.id}`);
    seenEdgeIds.add(edge.id);
  }

  const nodeMap = new Map(record.nodes.map((node) => [node.id, node]));
  let nodesDeleted = 0;
  for (const id of deleteNodeIds) {
    if (nodeMap.delete(id)) nodesDeleted += 1;
  }
  for (const node of upsertNodes) nodeMap.set(node.id, node);

  for (const edge of upsertEdges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) {
      fail(`连线 ${edge.id} 引用了不存在的节点`);
    }
  }

  const deletedNodeSet = new Set(deleteNodeIds);
  const edgeMap = new Map<string, GraphEdge>();
  let edgesDeleted = 0;
  for (const edge of record.edges) {
    if (deleteEdgeIds.includes(edge.id)) {
      edgesDeleted += 1;
      continue;
    }
    if (deletedNodeSet.has(edge.source) || deletedNodeSet.has(edge.target)) {
      // 节点删除级联清理连线。
      continue;
    }
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) continue;
    edgeMap.set(edge.id, edge);
  }
  for (const edge of upsertEdges) edgeMap.set(edge.id, edge);

  record.nodes = [...nodeMap.values()];
  record.edges = [...edgeMap.values()];
  record.updatedAt = nowIso();
  persist();
  return {
    nodesUpserted: upsertNodes.length,
    nodesDeleted,
    edgesUpserted: upsertEdges.length,
    edgesDeleted,
  };
}

function canvasBulkInsert(projectId: string, graph: CanvasGraph): CanvasPatchResult {
  const record = canvasOf(projectId);
  if (graph.nodes.length > 200_000) fail("画布节点数量不能超过 200000 个");
  if (graph.edges.length > 400_000) fail("画布连线数量不能超过 400000 条");
  const seenNodeIds = new Set<string>();
  for (const node of graph.nodes) {
    validateCanvasNode(node);
    if (seenNodeIds.has(node.id)) fail(`节点 id 重复：${node.id}`);
    seenNodeIds.add(node.id);
  }
  const nodeMap = new Map(record.nodes.map((node) => [node.id, node]));
  for (const node of graph.nodes) nodeMap.set(node.id, node);
  const seenEdgeIds = new Set<string>();
  for (const edge of graph.edges) {
    validateCanvasEdge(edge);
    if (seenEdgeIds.has(edge.id)) fail(`连线 id 重复：${edge.id}`);
    seenEdgeIds.add(edge.id);
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) {
      fail(`连线 ${edge.id} 引用了不存在的节点`);
    }
  }
  const edgeMap = new Map(record.edges.map((edge) => [edge.id, edge]));
  for (const edge of graph.edges) edgeMap.set(edge.id, edge);
  record.nodes = [...nodeMap.values()];
  record.edges = [...edgeMap.values()];
  if (graph.viewport) record.viewport = graph.viewport;
  record.updatedAt = nowIso();
  persist();
  return {
    nodesUpserted: graph.nodes.length,
    nodesDeleted: 0,
    edgesUpserted: graph.edges.length,
    edgesDeleted: 0,
  };
}

function canvasStressSeed(projectId: string, count: number): CanvasPatchResult {
  const record = canvasOf(projectId);
  const total = Math.max(1, Math.min(200_000, Math.floor(count)));
  const cols = Math.max(1, Math.ceil(Math.sqrt(total)));
  const spacingX = 280;
  const spacingY = 160;
  const existing = new Map(record.nodes.map((node) => [node.id, node]));
  for (let index = 0; index < total; index++) {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const kind = STRESS_KINDS[index % STRESS_KINDS.length];
    existing.set(`stress-${index}`, {
      id: `stress-${index}`,
      type: kind,
      position: { x: col * spacingX, y: row * spacingY },
      width: null,
      height: null,
      data: { text: `节点 ${index}`, kind },
    });
  }
  record.nodes = [...existing.values()];
  record.updatedAt = nowIso();
  persist();
  return { nodesUpserted: total, nodesDeleted: 0, edgesUpserted: 0, edgesDeleted: 0 };
}

/* ------------------------------ 分镜 ------------------------------ */

function storyboardOf(projectId: string): StoryboardRecord {
  requireProject(projectId);
  state.storyboards[projectId] ??= { scenes: [], shots: [] };
  return state.storyboards[projectId];
}

function storyboardLoad(projectId: string): Storyboard {
  const board = storyboardOf(projectId);
  return plain({
    scenes: [...board.scenes].sort((a, b) => a.orderIndex - b.orderIndex),
    shots: [...board.shots].sort(
      (a, b) => a.orderIndex - b.orderIndex || a.createdAt.localeCompare(b.createdAt),
    ),
  });
}

function findScene(sceneId: string): { projectId: string; scene: Scene } {
  for (const [projectId, board] of Object.entries(state.storyboards)) {
    const scene = board.scenes.find((item) => item.id === sceneId);
    if (scene) return { projectId, scene };
  }
  fail(`记录不存在：场景 ${sceneId}`);
}

function findShot(projectId: string, shotId: string): Shot | undefined {
  return state.storyboards[projectId]?.shots.find((item) => item.id === shotId);
}

function findShotAnywhere(shotId: string): { projectId: string; shot: Shot } {
  for (const [projectId, board] of Object.entries(state.storyboards)) {
    const shot = board.shots.find((item) => item.id === shotId);
    if (shot) return { projectId, shot };
  }
  fail(`记录不存在：镜头 ${shotId}`);
}

function validateSceneInput(input: SceneInput): { title: string; summary: string } {
  const title = (input.title ?? "").trim();
  if (!title) fail("场景标题不能为空");
  if ([...title].length > 120) fail("场景标题过长");
  const summary = (input.summary ?? "").trim();
  if ([...summary].length > 4000) fail("场景描述过长");
  return { title, summary };
}

function validateShotInput(input: ShotInput): void {
  if ([...(input.title ?? "")].length > 120) fail("镜头标题过长");
  if ([...(input.prompt ?? "")].length > 4000) fail("提示词不能超过 4000 个字符");
  if ([...(input.negativePrompt ?? "")].length > 4000) fail("负向提示词不能超过 4000 个字符");
  if (!Number.isFinite(input.durationSeconds) || input.durationSeconds < 1 || input.durationSeconds > 60) {
    fail("镜头时长需在 1–60 秒之间");
  }
  validateAspectRatio(input.aspectRatio);
  if (!(input.model ?? "").trim()) fail("模型不能为空");
}

function createSceneInternal(projectId: string, input: SceneInput): Scene {
  const board = storyboardOf(projectId);
  const { title, summary } = validateSceneInput(input);
  const now = nowIso();
  const orderIndex = board.scenes.reduce((max, scene) => Math.max(max, scene.orderIndex), -1) + 1;
  const scene: Scene = {
    id: newId(),
    projectId,
    title,
    summary,
    orderIndex,
    createdAt: now,
    updatedAt: now,
  };
  board.scenes.push(scene);
  return scene;
}

function createShotInternal(projectId: string, input: ShotInput): Shot {
  const board = storyboardOf(projectId);
  validateShotInput(input);
  if (input.sceneId) {
    const { scene } = findScene(input.sceneId);
    if (scene.projectId !== projectId) fail("场景不属于当前项目");
  }
  const now = nowIso();
  const orderIndex =
    input.orderIndex ?? board.shots.reduce((max, shot) => Math.max(max, shot.orderIndex), -1) + 1;
  const shot: Shot = {
    id: newId(),
    projectId,
    sceneId: input.sceneId || null,
    title: (input.title ?? "").trim(),
    prompt: (input.prompt ?? "").trim(),
    negativePrompt: (input.negativePrompt ?? "").trim(),
    durationSeconds: input.durationSeconds,
    aspectRatio: input.aspectRatio,
    model: input.model.trim(),
    status: input.status ?? "draft",
    outputAssetId: null,
    orderIndex,
    createdAt: now,
    updatedAt: now,
  };
  board.shots.push(shot);
  return shot;
}

function parseCsvRows(content: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const text = content.replace(/^﻿/, "");
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  }
  if (rows.length === 0) return [];
  const headers = rows[0].map((header) => header.trim());
  return rows.slice(1).map((cells) => {
    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      record[header] = (cells[index] ?? "").trim();
    });
    return record;
  });
}

function shotTransferRow(raw: Record<string, unknown>): {
  title: string;
  prompt: string;
  negativePrompt: string;
  durationSeconds: number;
  aspectRatio: string;
  model: string;
  scene: string;
  status: string;
} {
  const durationRaw = raw.durationSeconds ?? raw.duration_seconds ?? 5;
  const durationSeconds =
    durationRaw === "" || durationRaw == null ? 5 : Number(durationRaw);
  return {
    title: String(raw.title ?? ""),
    prompt: String(raw.prompt ?? ""),
    negativePrompt: String(raw.negativePrompt ?? raw.negative_prompt ?? ""),
    durationSeconds,
    aspectRatio: String(raw.aspectRatio ?? raw.aspect_ratio ?? "16:9") || "16:9",
    model: String(raw.model ?? "").trim() || "mock-video-v1",
    scene: String(raw.scene ?? ""),
    status: String(raw.status ?? ""),
  };
}

function importShots(projectId: string, format: string, content: string): Shot[] {
  const board = storyboardOf(projectId);
  let rows: ReturnType<typeof shotTransferRow>[] = [];
  if (format === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (err) {
      fail(`JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { shots?: unknown[] }).shots)
        ? (parsed as { shots: unknown[] }).shots
        : fail("JSON 解析失败：需要镜头数组或 { shots: [...] }");
    rows = list.map((item) => shotTransferRow(item as Record<string, unknown>));
  } else if (format === "csv") {
    rows = parseCsvRows(content).map(shotTransferRow);
  } else {
    fail(`不支持的导入格式：${format}`);
  }
  if (rows.length === 0) fail("没有可导入的镜头");

  const created: Shot[] = [];
  rows.forEach((row, index) => {
    try {
      const sceneTitle = row.scene.trim();
      let sceneId: string | null = null;
      if (sceneTitle) {
        const existing = board.scenes.find((scene) => scene.title === sceneTitle);
        sceneId = existing ? existing.id : createSceneInternal(projectId, { title: sceneTitle, summary: "" }).id;
      }
      const input: ShotInput = {
        sceneId,
        title: row.title,
        prompt: row.prompt,
        negativePrompt: row.negativePrompt,
        durationSeconds: row.durationSeconds,
        aspectRatio: row.aspectRatio,
        model: row.model,
        status: "draft",
      };
      validateShotInput(input);
      created.push(createShotInternal(projectId, input));
    } catch (err) {
      fail(`第 ${index + 1} 条记录无效：${err instanceof Error ? err.message : String(err)}`);
    }
  });
  persist();
  return plain(created);
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function exportShots(projectId: string, format: string): string {
  const board = storyboardOf(projectId);
  const sceneTitles = new Map(board.scenes.map((scene) => [scene.id, scene.title]));
  const shots = [...board.shots].sort(
    (a, b) => a.orderIndex - b.orderIndex || a.createdAt.localeCompare(b.createdAt),
  );
  const rows = shots.map((shot) => ({
    title: shot.title,
    prompt: shot.prompt,
    negativePrompt: shot.negativePrompt,
    durationSeconds: shot.durationSeconds,
    aspectRatio: shot.aspectRatio,
    model: shot.model,
    scene: shot.sceneId ? (sceneTitles.get(shot.sceneId) ?? "") : "",
    status: shot.status,
  }));
  if (format === "json") return JSON.stringify(rows, null, 2);
  if (format === "csv") {
    const headers = [
      "title",
      "prompt",
      "negativePrompt",
      "durationSeconds",
      "aspectRatio",
      "model",
      "scene",
      "status",
    ];
    const lines = [headers.join(",")];
    for (const row of rows) {
      lines.push(
        headers
          .map((header) => csvEscape(String(row[header as keyof typeof row] ?? "")))
          .join(","),
      );
    }
    return `${lines.join("\n")}\n`;
  }
  fail(`不支持的导出格式：${format}`);
}

/* ------------------------------ 批次与队列 ------------------------------ */

function recoverJob(job: JobRecord): void {
  job._attempts ??= [];
  job.sourceJobId ??= null;
  // 旧版重新排队时会清空远端 ID。没有明确拒绝记录时保留为待确认，不能随重启再次派发。
  const legacy = job.canRetry == null && job.attemptCount > 0 &&
    ["queued", "failed", "canceled"].includes(job.status);
  const rejected = job.attemptCount === 1 && job.status === "failed" &&
    ["input", "auth"].includes(job.errorType ?? "") && !/^HTTP (5|409)/i.test(job.errorMessage ?? "");
  const interrupted = ["submitting", "running", "downloading", "cancel_requested"].includes(job.status);
  if (job.remoteTaskId && ["submitting", "queued", "unknown"].includes(job.status)) {
    job.status = "running";
  }
  if (job.remoteTaskId && job.status === "running") {
    job._startedAt ??= Date.now();
  } else if (!job.remoteTaskId && (interrupted || (legacy && !rejected))) {
    job.status = "unknown";
    job.errorType = "provider_unknown";
    job.errorMessage = "任务中断，服务商可能已受理，请先核对结果。" + (job.errorMessage ?? "");
    job.updatedAt = nowIso();
    const attempt = job._attempts[job._attempts.length - 1];
    if (attempt?.status === "running") {
      attempt.status = "unknown";
      attempt.errorType = job.errorType;
      attempt.errorMessage = job.errorMessage;
      attempt.finishedAt = job.updatedAt;
    }
  }
  job.canRetry = ["failed", "canceled"].includes(job.status);
}

function jobsOf(projectId: string): JobRecord[] {
  requireProject(projectId);
  state.jobs[projectId] ??= [];
  return state.jobs[projectId];
}

function publicJob(job: JobRecord): Job {
  return plain(stripInternal(job));
}

function countsForBatch(batchId: string): BatchCounts {
  const counts: BatchCounts = { queued: 0, active: 0, succeeded: 0, failed: 0, canceled: 0, unknown: 0, retryable: 0 };
  for (const list of Object.values(state.jobs)) {
    for (const job of list) {
      if (job.batchId !== batchId) continue;
      if (job.canRetry) counts.retryable += 1;
      if (job.status === "queued") counts.queued += 1;
      else if (["submitting", "running", "downloading", "cancel_requested"].includes(job.status)) {
        counts.active += 1;
      } else if (job.status === "succeeded") counts.succeeded += 1;
      else if (job.status === "failed") counts.failed += 1;
      else if (job.status === "unknown") counts.unknown += 1;
      else if (job.status === "canceled") counts.canceled += 1;
    }
  }
  return counts;
}

function derivedBatchStatus(counts: BatchCounts): string {
  const total = counts.queued + counts.active + counts.succeeded + counts.failed + counts.canceled + counts.unknown;
  if (counts.active > 0) return "running";
  if (counts.queued > 0) return "queued";
  if (counts.unknown > 0) return "unknown";
  if (total === 0) return "empty";
  return "done";
}

function findBatch(id: string): { projectId: string; batch: BatchRecord } {
  for (const [projectId, list] of Object.entries(state.batches)) {
    const batch = list.find((item) => item.id === id);
    if (batch) return { projectId, batch };
  }
  fail(`记录不存在：批次 ${id}`);
}

function batchSummary(batch: BatchRecord): BatchSummary {
  const counts = countsForBatch(batch.id);
  return plain({ ...batch, status: derivedBatchStatus(counts), counts });
}

function batchDetail(batch: BatchRecord): BatchDetail {
  const counts = countsForBatch(batch.id);
  const jobs = (state.jobs[batch.projectId] ?? [])
    .filter((job) => job.batchId === batch.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return plain({
    ...batch,
    status: derivedBatchStatus(counts),
    counts,
    jobs: jobs.map((job) => stripInternal(job)),
  });
}

function resolveProviderAndModel(providerIdRaw?: string | null, modelRaw?: string | null): {
  providerId: string;
  model: string;
} {
  const providerId = providerIdRaw?.trim() || (findGateway(state.routes.video).videoModel ? state.routes.video : "mock");
  if (providerId !== "mock") {
    const provider = findGateway(providerId);
    if (!mockKeys.has(providerId)) fail("请先在设置中填写 API Key");
    const model = modelRaw?.trim() || provider.videoModel;
    if (!model || model !== provider.videoModel) fail("请先为该供应商配置视频模型");
    return { providerId, model };
  }
  const model = (modelRaw ?? "").trim() || "mock-video-v1";
  if (model !== "mock-video-v1") fail(`服务商 ${providerId} 不支持模型 ${model}`);
  return { providerId, model };
}

function checkMaxJobs(maxJobs: number | null | undefined): number | null {
  if (maxJobs == null) return null;
  if (!Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 500) {
    fail("每批最大任务数需在 1–500 之间");
  }
  return maxJobs;
}

function newJobRecord(projectId: string, fields: Pick<Job,
  "batchId" | "shotId" | "canvasNodeId" | "providerId" | "model" | "prompt" | "negativePrompt" | "params"
> & { sourceJobId?: string }): JobRecord {
  const now = nowIso();
  return {
    id: newId(),
    projectId,
    sourceJobId: fields.sourceJobId ?? null,
    canRetry: false,
    batchId: fields.batchId,
    shotId: fields.shotId,
    canvasNodeId: fields.canvasNodeId,
    providerId: fields.providerId,
    model: fields.model,
    prompt: fields.prompt,
    negativePrompt: fields.negativePrompt,
    params: plain(fields.params),
    status: "queued",
    progress: 0,
    remoteTaskId: null,
    outputPath: null,
    outputAssetId: null,
    errorType: null,
    errorMessage: null,
    attemptCount: 0,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    _attempts: [],
  };
}

function submitBatch(projectId: string, input: BatchCreateInput): BatchDetail {
  const name = (input.name ?? "").trim();
  if (!name) fail("批次名称不能为空");
  if ([...name].length > 120) fail("批次名称不能超过 120 个字符");
  const lines = input.promptLines ?? [];
  if (lines.length === 0) fail("请至少填写一行提示词");
  if (lines.length > 200) fail("提示词行数不能超过 200 行");

  const durationSeconds = input.params?.durationSeconds ?? 5;
  const aspectRatio = input.params?.aspectRatio ?? "16:9";
  if (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 60) {
    fail("时长需在 1–60 秒之间");
  }
  validateAspectRatio(aspectRatio);
  const maxJobs = checkMaxJobs(input.maxJobs);
  const { providerId, model } = resolveProviderAndModel(input.providerId, input.model);
  const costLimit = input.costLimit ?? null;
  if (costLimit != null && (!Number.isFinite(costLimit) || costLimit < 0)) {
    fail("花费上限无效");
  }

  const expanded: Array<{
    prompt: string;
    negativePrompt: string;
    shotId: string | null;
    canvasNodeId: string | null;
    referenceAssetId?: string | null;
    durationSeconds: number;
  }> = [];
  for (const line of lines as PromptLine[]) {
    const prompt = (line.prompt ?? "").trim();
    if (!prompt) fail("提示词不能为空行");
    const copies = Math.floor(line.copies ?? 1);
    if (!Number.isFinite(copies) || copies < 1 || copies > 20) {
      fail("每行生成份数需在 1–20 之间");
    }
    const lineDuration =
      typeof line.durationSeconds === "number" && Number.isFinite(line.durationSeconds) && line.durationSeconds > 0
        ? line.durationSeconds
        : durationSeconds;
    if (lineDuration < 1 || lineDuration > 60) fail("时长需在 1–60 秒之间");
    for (let copy = 0; copy < copies; copy++) {
      expanded.push({
        prompt,
        negativePrompt: (line.negativePrompt ?? "").trim(),
        shotId: line.shotId || null,
        canvasNodeId: line.canvasNodeId || null,
        referenceAssetId: line.referenceAssetId,
        durationSeconds: lineDuration,
      });
    }
  }
  if (maxJobs != null) {
    expanded.splice(maxJobs);
  } else if (expanded.length > 500) {
    fail(
      `本批将展开为 ${expanded.length} 个任务，超过单批上限 500，请减少行数或设置每批最大任务数`,
    );
  }

  const now = nowIso();
  const batchId = newId();
  const batch: BatchRecord = {
    id: batchId,
    projectId,
    name,
    providerId,
    model,
    params: { durationSeconds, aspectRatio },
    totalJobs: expanded.length,
    maxJobs,
    costLimit,
    estimatedCost: 0,
    status: "queued",
    createdAt: now,
    updatedAt: now,
  };
  (state.batches[projectId] ??= []).unshift(batch);
  const jobs = jobsOf(projectId);
  for (const item of expanded) {
    jobs.push(
      newJobRecord(projectId, {
        batchId,
        shotId: item.shotId,
        canvasNodeId: item.canvasNodeId,
        providerId,
        model,
        prompt: item.prompt,
        negativePrompt: item.negativePrompt,
        params: { durationSeconds: item.durationSeconds, aspectRatio,
          ...(item.referenceAssetId && { referenceAssetId: item.referenceAssetId }) },
      }),
    );
  }
  const board = storyboardOf(projectId);
  for (const line of lines) {
    if (line.shotId) {
      const shot = board.shots.find((item) => item.id === line.shotId);
      if (shot) {
        shot.status = "queued";
        shot.updatedAt = now;
      }
    }
  }
  emit("jobs-changed", { projectId });
  emitQueueStatus();
  ensureTicker();
  persist();
  return batchDetail(batch);
}

function submitBatchFromShots(projectId: string, input: ShotsBatchInput): BatchDetail {
  const name = (input.name ?? "").trim();
  if (!name) fail("批次名称不能为空");
  if (!input.shotIds || input.shotIds.length === 0) fail("请选择至少一个镜头");
  const maxJobs = checkMaxJobs(input.maxJobs);
  const costLimit = input.costLimit ?? null;
  if (costLimit != null && (!Number.isFinite(costLimit) || costLimit < 0)) {
    fail("花费上限无效");
  }
  const { providerId, model: fallbackModel } = resolveProviderAndModel(
    input.providerId,
    input.model,
  );
  const board = storyboardOf(projectId);
  const shots: Shot[] = [];
  for (const shotId of input.shotIds) {
    const shot = board.shots.find((item) => item.id === shotId);
    if (!shot) fail(`记录不存在：镜头 ${shotId}`);
    shots.push(shot);
  }
  if (maxJobs != null) shots.splice(maxJobs);

  const chosenModel = fallbackModel;
  const prepared: Array<{ shot: Shot; prompt: string }> = [];
  for (const shot of shots) {
    const prompt = shot.prompt.trim() || shot.title.trim();
    if (!prompt) fail(`镜头「${shot.title}」没有提示词`);
    if (!Number.isFinite(shot.durationSeconds) || shot.durationSeconds < 1 || shot.durationSeconds > 60) {
      fail(`镜头「${shot.title}」时长无效`);
    }
    validateAspectRatio(shot.aspectRatio);
    if (!input.model && shot.model.trim() && shot.model !== chosenModel) fail("镜头的模型与默认视频供应商不匹配，请重新选择");
    prepared.push({ shot, prompt });
  }

  const now = nowIso();
  const batchId = newId();
  const batch: BatchRecord = {
    id: batchId,
    projectId,
    name,
    providerId,
    model: chosenModel,
    params: { source: "storyboard" },
    totalJobs: prepared.length,
    maxJobs,
    costLimit,
    estimatedCost: 0,
    status: "queued",
    createdAt: now,
    updatedAt: now,
  };
  (state.batches[projectId] ??= []).unshift(batch);
  const jobs = jobsOf(projectId);
  for (const { shot, prompt } of prepared) {
    jobs.push(
      newJobRecord(projectId, {
        batchId,
        shotId: shot.id,
        canvasNodeId: null,
        providerId,
        model: chosenModel,
        prompt,
        negativePrompt: shot.negativePrompt,
        params: { durationSeconds: shot.durationSeconds, aspectRatio: shot.aspectRatio },
      }),
    );
    shot.status = "queued";
    shot.updatedAt = now;
  }
  emit("jobs-changed", { projectId });
  emitQueueStatus();
  ensureTicker();
  persist();
  return batchDetail(batch);
}

function beginAttempt(job: JobRecord): void {
  const startedAt = nowIso();
  job.attemptCount += 1;
  job._attempts.push({
    id: newId(),
    jobId: job.id,
    attemptNo: job.attemptCount,
    startedAt,
    finishedAt: null,
    status: "running",
    providerJobId: job.remoteTaskId,
    errorType: null,
    errorMessage: null,
    responseSummary: job.remoteTaskId ? "恢复原任务，未重新提交" : null,
    outputPath: null,
  });
  job.updatedAt = startedAt;
}

function resumeJob(job: JobRecord): void {
  job.canRetry = false;
  job.errorType = null;
  job.errorMessage = null;
  job.finishedAt = null;
  job.updatedAt = nowIso();
  if (job.remoteTaskId) {
    job.status = job.outputPath ? "downloading" : "running";
    job.startedAt ??= job.updatedAt;
    job._startedAt ??= Date.now();
    beginAttempt(job);
  } else {
    job.status = "queued";
    job.progress = 0;
    job.startedAt = null;
  }
  if (job.shotId) {
    const shot = findShot(job.projectId, job.shotId);
    if (shot) {
      shot.status = "queued";
      shot.updatedAt = job.updatedAt;
    }
  }
}

function cancelJobInternal(job: JobRecord): void {
  if (job.status === "queued") {
    markJobCanceled(job);
  } else if (["submitting", "running", "downloading"].includes(job.status)) {
    job.status = "cancel_requested";
    job.updatedAt = nowIso();
  }
}

function refreshShotAfterStop(data: MockState, job: JobRecord): void {
  if (!job.shotId) return;
  const shot = data.storyboards[job.projectId]?.shots.find((item) => item.id === job.shotId);
  if (!shot) return;
  const related = data.jobs[job.projectId].filter((item) => item.shotId === shot.id);
  if (related.some((item) => ["queued", "submitting", "running", "downloading", "cancel_requested"].includes(item.status))) {
    shot.status = "queued";
  } else if (shot.outputAssetId) {
    shot.status = "done";
  } else {
    shot.status = related.some((item) => item.status === "unknown") ? "unknown" : "draft";
  }
  shot.updatedAt = nowIso();
}

function markJobCanceled(job: JobRecord): void {
  const now = nowIso();
  job.status = "canceled";
  job.canRetry = true;
  job.finishedAt = now;
  job.updatedAt = now;
  const attempt = job._attempts[job._attempts.length - 1];
  if (attempt && attempt.status === "running") {
    attempt.status = "canceled";
    attempt.finishedAt = now;
  }
  refreshShotAfterStop(state, job);
}

function jobDurationMs(): number {
  const configured = (globalThis as { __MOTION_MOCK_JOB_MS__?: number }).__MOTION_MOCK_JOB_MS__;
  return typeof configured === "number" && configured >= 0 ? configured : 900;
}

function pushAsset(projectId: string, asset: Asset): void {
  (state.assets[projectId] ??= []).unshift(asset);
}

function createGeneratedAsset(projectId: string, job: JobRecord): Asset {
  const ratio = typeof job.params.aspectRatio === "string" ? job.params.aspectRatio : "16:9";
  const { width, height } = dimsForRatio(ratio);
  const duration =
    typeof job.params.durationSeconds === "number" ? job.params.durationSeconds : 5;
  const now = nowIso();
  const id = newId();
  const name = `生成片段 ${job.id.slice(0, 6)}`;
  const asset: Asset = {
    id,
    projectId,
    name,
    kind: "video",
    relativePath: `assets/generated/${job.id}.mp4`,
    contentHash: randomHash(),
    thumbnailPath: null,
    mediaInfo: { duration, width, height, fps: 24, codec: "h264", hasAudio: true },
    tags: [],
    source: "generated",
    jobId: job.id,
    createdAt: now,
    updatedAt: now,
    absolutePath: `mock://assets/generated/${job.id}.mp4`,
    thumbnailDataUrl: svgThumbnail(name, hashHue(job.id), "GENERATED"),
  };
  pushAsset(projectId, asset);
  return asset;
}

function completeJob(projectId: string, job: JobRecord): void {
  const now = nowIso();
  job.status = "succeeded";
  job.progress = 1;
  job.outputPath = `assets/generated/${job.id}.mp4`;
  const asset = state.assets[projectId]?.find((entry) => entry.jobId === job.id) ??
    createGeneratedAsset(projectId, job);
  job.outputAssetId = asset.id;
  job.finishedAt = now;
  job.updatedAt = now;
  const attempt = job._attempts[job._attempts.length - 1];
  if (attempt) {
    attempt.status = "succeeded";
    attempt.finishedAt = now;
    attempt.outputPath = job.outputPath;
  }
  if (job.shotId) {
    const shot = findShot(projectId, job.shotId);
    if (shot) {
      shot.status = "done";
      shot.outputAssetId = asset.id;
      shot.updatedAt = now;
    }
  }
  if (job.canvasNodeId) {
    const records = (state.canvases[projectId] ?? [])
      .map((id) => state.canvas[id])
      .filter((record): record is CanvasRecord => Boolean(record));
    const record = records.find((item) =>
      item.nodes.some((candidate) => candidate.id === job.canvasNodeId),
    );
    const node = record?.nodes.find((item) => item.id === job.canvasNodeId);
    if (node) {
      const existingHistory = Array.isArray(node.data.history)
        ? (node.data.history as unknown[])
        : [];
      node.data = {
        ...node.data,
        assetId: asset.id,
        name: asset.name,
        history: [
          ...existingHistory,
          { assetId: asset.id, name: asset.name, createdAt: now },
        ].slice(-8),
      };
      emit("canvas-changed", {
        projectId,
        nodeId: node.id,
        assetId: asset.id,
        name: asset.name,
      });
    }
  }
}

let ticker: number | null = null;

function ensureTicker(): void {
  if (ticker !== null || typeof window === "undefined") return;
  ticker = window.setInterval(tick, 100);
}

function queueStatus(): QueueStatus {
  let active = 0;
  let queued = 0;
  for (const list of Object.values(state.jobs)) {
    for (const job of list) {
      if (["submitting", "running", "downloading", "cancel_requested"].includes(job.status)) {
        active += 1;
      } else if (job.status === "queued") {
        queued += 1;
      }
    }
  }
  return { paused: state.queuePaused, active, queued };
}

function emitQueueStatus(): void {
  emit("queue-changed", queueStatus());
}

function emitAssetsChanged(projectId: string): void {
  emit("assets-changed", { projectId });
}

function tick(): void {
  const changed = new Set<string>();
  const now = Date.now();

  if (!state.queuePaused) {
    for (const [projectId, list] of Object.entries(state.jobs)) {
      let active = list.filter((job) =>
        ["submitting", "running", "downloading", "cancel_requested"].includes(job.status),
      ).length;
      for (const job of list) {
        if (active >= MOCK_PROVIDER.concurrency) break;
        if (job.status !== "queued" || job.remoteTaskId) continue;
        job.status = "submitting";
        beginAttempt(job);
        job._phaseAt = now + 40;
        active += 1;
        changed.add(projectId);
      }
    }
  }

  for (const [projectId, list] of Object.entries(state.jobs)) {
    for (const job of list) {
      if (job.status === "submitting" || (job.status === "cancel_requested" && !job.remoteTaskId)) {
        if ((job._phaseAt ?? 0) > now) continue;
        if (job.status === "submitting") job.status = "running";
        job.remoteTaskId = `mock:${Date.now()}:${job.id.slice(0, 8)}`;
        job.startedAt = nowIso();
        job.updatedAt = job.startedAt;
        job._startedAt = Date.now();
        job._duration = jobDurationMs();
        const attempt = job._attempts[job._attempts.length - 1];
        if (attempt) attempt.providerJobId = job.remoteTaskId;
        changed.add(projectId);
      } else if (job.status === "running") {
        const elapsed = Date.now() - (job._startedAt ?? Date.now());
        const duration = Math.max(1, job._duration ?? jobDurationMs());
        const ratio = elapsed / duration;
        if (ratio >= 1) {
          job.status = "downloading";
          job.progress = 0.98;
          job._phaseAt = Date.now() + 80;
          job.updatedAt = nowIso();
          changed.add(projectId);
        } else {
          const next = Math.max(0.02, Math.min(0.95, ratio * 0.95));
          if (Math.abs(next - job.progress) >= 0.02) {
            job.progress = next;
            job.updatedAt = nowIso();
            changed.add(projectId);
          }
        }
      } else if (job.status === "downloading" && (job._phaseAt ?? 0) <= now) {
        completeJob(projectId, job);
        emitAssetsChanged(projectId);
        changed.add(projectId);
      } else if (job.status === "cancel_requested") {
        markJobCanceled(job);
        changed.add(projectId);
      }
    }
  }

  if (changed.size > 0) {
    for (const projectId of changed) emit("jobs-changed", { projectId });
    emitQueueStatus();
    persist();
  }
}

function findJob(id: string): { projectId: string; job: JobRecord } {
  for (const [projectId, list] of Object.entries(state.jobs)) {
    const job = list.find((item) => item.id === id);
    if (job) return { projectId, job };
  }
  fail(`记录不存在：任务 ${id}`);
}

/* ------------------------------ 素材 ------------------------------ */

function findAsset(id: string): { projectId: string; asset: Asset; list: Asset[] } {
  for (const [projectId, list] of Object.entries(state.assets)) {
    const asset = list.find((item) => item.id === id);
    if (asset) return { projectId, asset, list };
  }
  fail(`记录不存在：素材 ${id}`);
}

async function importAssets(projectId: string, sourcePaths: (string | File)[]): Promise<Asset[]> {
  requireProject(projectId);
  if (!sourcePaths || sourcePaths.length === 0) fail("请选择至少一个素材文件");
  const now = nowIso();
  const created: Asset[] = [];
  for (const source of sourcePaths) {
    const sourcePath = typeof source === "string" ? source : source.name;
    const fileName = sourcePath.split("/").pop() ?? sourcePath;
    const kind = kindFromName(fileName);
    const name = displayNameFromPath(sourcePath);
    const id = newId();
    const mediaInfo: MediaInfo =
      kind === "video"
        ? { duration: 5, width: 1280, height: 720, fps: 24, codec: "h264", hasAudio: true }
        : kind === "audio"
          ? { duration: 12, width: 0, height: 0, fps: 0, codec: "aac", hasAudio: true }
          : kind === "image"
            ? { duration: 0, width: 1024, height: 1024, fps: 0, codec: "png", hasAudio: false }
            : { duration: 0, width: 0, height: 0, fps: 0, codec: "", hasAudio: false };
    const asset: Asset = {
      id,
      projectId,
      name,
      kind,
      relativePath: `assets/imported/${id.slice(0, 8)}_${fileName}`,
      contentHash: randomHash(),
      thumbnailPath: null,
      mediaInfo,
      tags: [],
      source: "import",
      jobId: null,
      createdAt: now,
      updatedAt: now,
      absolutePath: `mock://assets/imported/${encodeURIComponent(fileName)}`,
      thumbnailDataUrl:
        kind === "video" || kind === "image"
          ? svgThumbnail(name, hashHue(id), kind.toUpperCase())
          : null,
    };
    created.push(asset);
  }
  try {
    for (let start = 0; start < created.length; start += 6) {
      await Promise.all(created.slice(start, start + 6).map((asset, i) => {
        const source = sourcePaths[start + i];
        if (typeof source !== "string") return readBrowserMedia(asset, source);
      }));
    }
    requireProject(projectId);
  } catch (error) {
    created.forEach(releasePreview);
    throw error;
  }
  for (const asset of created) pushAsset(projectId, asset);
  emitAssetsChanged(projectId);
  emit("jobs-changed", { projectId });
  persist();
  return plain(created.map((asset) => ({ ...asset, absolutePath: previewPath(asset) })));
}

/* ------------------------------ 时间线 ------------------------------ */

function timelineOf(projectId: string): TimelineLoad {
  requireProject(projectId);
  state.timelines[projectId] ??= {
    settings: { width: 1280, height: 720, fps: 24 },
    clips: [],
  };
  return state.timelines[projectId];
}

function enrichTimeline(projectId: string): TimelineLoad {
  const timeline = timelineOf(projectId);
  const assets = state.assets[projectId] ?? [];
  const clips = [...timeline.clips]
    .sort(
      (a, b) =>
        a.track.localeCompare(b.track) ||
        a.startTime - b.startTime ||
        a.orderIndex - b.orderIndex,
    )
    .map((clip) => {
      const asset = clip.assetId ? assets.find((item) => item.id === clip.assetId) : undefined;
      return {
        ...clip,
        assetName: asset?.name ?? null,
        assetKind: asset?.kind ?? null,
        assetRelativePath: asset?.relativePath ?? null,
        assetAbsolutePath: asset ? previewPath(asset) : null,
        assetDuration: asset?.mediaInfo.duration ?? null,
      };
    });
  return plain({ settings: timeline.settings, clips });
}

function validateTimelineSettings(settings: TimelineSettings): void {
  if (
    !Number.isFinite(settings.width) ||
    !Number.isFinite(settings.height) ||
    settings.width < 160 ||
    settings.width > 3840 ||
    settings.height < 160 ||
    settings.height > 2160
  ) {
    fail("导出分辨率超出支持范围");
  }
  if (!Number.isFinite(settings.fps) || settings.fps < 1 || settings.fps > 60) {
    fail("帧率需在 1–60 之间");
  }
}

function saveTimeline(projectId: string, input: TimelineLoad): TimelineLoad {
  requireProject(projectId);
  validateTimelineSettings(input.settings);
  if (input.clips.length > 500) fail("时间线片段不能超过 500 个");
  const seen = new Set<string>();
  const assets = state.assets[projectId] ?? [];
  const stored: TimelineClip[] = [];
  for (const clip of input.clips) {
    if (!clip.id || !clip.id.trim()) fail("片段 id 不能为空");
    if (seen.has(clip.id)) fail(`片段 id 重复：${clip.id}`);
    seen.add(clip.id);
    if (!["video", "audio", "text"].includes(clip.track)) fail(`不支持的轨道：${clip.track}`);
    if (!Number.isFinite(clip.startTime) || clip.startTime < 0) fail("片段起始时间无效");
    if (!Number.isFinite(clip.duration) || clip.duration < 0.1 || clip.duration > 3600) {
      fail("片段时长需在 0.1–3600 秒之间");
    }
    if (!Number.isFinite(clip.trimStart) || clip.trimStart < 0) fail("片段裁切起点无效");
    const transitions = clip.track === "video" ? VIDEO_TRANSITIONS : TRANSITIONS;
    if (!transitions.some(({ value }) => value === clip.transition)) fail(`不支持的转场：${clip.transition}`);
    if (
      !Number.isFinite(clip.transitionDuration) ||
      clip.transitionDuration < 0 ||
      clip.transitionDuration > clip.duration
    ) {
      fail("转场时长无效");
    }
    const volume = clip.volumeKeyframes ?? [];
    const opacity = clip.opacityKeyframes ?? [];
    const videoLayer = clip.videoLayer ?? 0;
    if (!Number.isInteger(videoLayer) || videoLayer < 0 || videoLayer >= VIDEO_LAYERS) fail("视频轨道编号无效");
    const xKeyframes = clip.xKeyframes ?? [];
    const yKeyframes = clip.yKeyframes ?? [];
    const scaleKeyframes = clip.scaleKeyframes ?? [];
    if ((clip.track === "text" && volume.length) || (clip.track !== "video" &&
        (videoLayer || opacity.length || xKeyframes.length || yKeyframes.length || scaleKeyframes.length))) {
      fail("该轨道不支持此关键帧属性");
    }
    for (const [frames, min, max] of [
      [volume, 0, 1], [opacity, 0, 1], [xKeyframes, -1, 1], [yKeyframes, -1, 1], [scaleKeyframes, 0.1, 2],
    ] as const) {
      if (frames.length > 64) fail("每个属性最多支持 64 个关键帧");
      let previous = -1;
      for (const { time, value } of frames) {
        if (!Number.isFinite(time) || time <= previous || time < 0 || time > clip.duration ||
            !Number.isFinite(value) || value < min || value > max) fail("关键帧时间或数值无效");
        previous = time;
      }
    }
    if (clip.track === "text") {
      if (!clip.textContent || !clip.textContent.trim()) fail("文字片段内容不能为空");
    } else {
      if (!clip.assetId) fail("音视频片段必须关联素材");
      if (!assets.some((asset) => asset.id === clip.assetId)) fail("素材不属于当前项目");
    }
    stored.push({
      id: clip.id,
      projectId,
      assetId: clip.assetId ?? null,
      track: clip.track,
      videoLayer,
      xKeyframes: plain(xKeyframes),
      yKeyframes: plain(yKeyframes),
      scaleKeyframes: plain(scaleKeyframes),
      startTime: clip.startTime,
      duration: clip.duration,
      trimStart: clip.trimStart,
      transition: clip.transition,
      transitionDuration: clip.transitionDuration,
      volumeKeyframes: volume.map(({ time, value }) => ({ time, value })),
      opacityKeyframes: opacity.map(({ time, value }) => ({ time, value })),
      textContent: clip.textContent ?? null,
      label: clip.label ?? "",
      orderIndex: clip.orderIndex ?? 0,
    });
  }
  state.timelines[projectId] = { settings: input.settings, clips: stored };
  persist();
  return enrichTimeline(projectId);
}

function registerExportAsset(projectId: string, record: ExportRecord): void {
  const now = nowIso();
  const id = newId();
  const asset: Asset = {
    id,
    projectId,
    name: record.name,
    kind: "video",
    relativePath: record.relativePath,
    contentHash: randomHash(),
    thumbnailPath: null,
    mediaInfo: {
      duration: Math.max(
        1,
        state.timelines[projectId]?.clips.reduce(
          (max, clip) => Math.max(max, clip.startTime + clip.duration),
          0,
        ) ?? 1,
      ),
      width: state.timelines[projectId]?.settings.width ?? 1280,
      height: state.timelines[projectId]?.settings.height ?? 720,
      fps: state.timelines[projectId]?.settings.fps ?? 24,
      codec: "h264",
      hasAudio: true,
    },
    tags: [],
    source: "export",
    jobId: null,
    createdAt: now,
    updatedAt: now,
    absolutePath: `mock://${record.relativePath}`,
    thumbnailDataUrl: svgThumbnail(record.name, hashHue(record.id), "EXPORT"),
  };
  pushAsset(projectId, asset);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function exportTimeline(projectId: string, options: ExportOptions): Promise<ExportRecord> {
  requireProject(projectId);
  const settings = timelineOf(projectId).settings;
  const width = options.width ?? settings.width;
  const height = options.height ?? settings.height;
  const fps = options.fps ?? settings.fps;
  validateTimelineSettings({ width, height, fps });

  const clips = enrichTimeline(projectId).clips;
  const videoClips = clips.filter((clip) => clip.track === "video");
  if (videoClips.length === 0) {
    fail("时间线还没有视频片段，请先从素材库添加视频到视频轨");
  }
  for (const clip of clips) {
    if ((clip.track === "video" || clip.track === "audio") && !clip.assetId) {
      fail("素材文件不存在");
    }
  }

  const rawName = (options.name ?? "").trim();
  const name = [...(rawName || "未命名导出")].slice(0, 80).join("");
  const id = newId();
  const relativePath = `exports/${sanitizeFilename(name)}-${id.slice(0, 8)}.mp4`;
  const record: ExportRecord = {
    id,
    projectId,
    name,
    relativePath,
    status: "running",
    errorMessage: null,
    createdAt: nowIso(),
    finishedAt: null,
    absolutePath: `mock://${relativePath}`,
  };
  (state.exports[projectId] ??= []).unshift(record);

  const totalMs = (globalThis as { __MOTION_MOCK_EXPORT_MS__?: number }).__MOTION_MOCK_EXPORT_MS__ ?? 450;
  const steps: Array<{ progress: number; stage: string }> = [
    { progress: 0.05, stage: "准备素材" },
    ...videoClips.map((_, index) => ({
      progress: 0.1 + 0.65 * ((index + 1) / videoClips.length),
      stage: `渲染视频片段 ${index + 1}/${videoClips.length}`,
    })),
    { progress: 0.82, stage: "拼接视频片段" },
    { progress: 1, stage: "导出完成" },
  ];
  for (const step of steps) {
    await delay(Math.max(10, totalMs / steps.length));
    emit("export-progress", { exportId: id, progress: step.progress, stage: step.stage });
  }
  record.status = "succeeded";
  record.finishedAt = nowIso();
  registerExportAsset(projectId, record);
  emitAssetsChanged(projectId);
  emit("jobs-changed", { projectId });
  persist();
  return plain(record);
}

/* ------------------------------ Tokon 网关（浏览器 Mock） ------------------------------ */

const mockKeys = new Map<string, string>();

function maskGatewayKey(key: string): string {
  if (key.length <= 8) return "••••";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function hasActiveJobs(id: string) {
  return Object.values(state.jobs).some((jobs) => jobs.some((job) => job.providerId === id &&
    !["succeeded", "failed", "canceled"].includes(job.status)));
}

function gateways() {
  return [state.gateway, ...state.gateways];
}

function findGateway(id: string): GatewayStored {
  return gateways().find((entry) => entry.id === id) ?? fail("未找到供应商，请重新选择");
}

function gatewayPublic(provider = state.gateway): GatewayPublicConfig {
  const mockGatewayKey = mockKeys.get(provider.id) ?? "";
  return {
    ...provider,
    hasKey: mockGatewayKey.trim().length > 0,
    keyHint: mockGatewayKey.trim() ? maskGatewayKey(mockGatewayKey) : null,
  };
}

function normalizeMockBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(trimmed)) fail("Base URL 需以 http:// 或 https:// 开头");
  return trimmed.replace(/\/v1$/i, "").replace(/\/+$/, "");
}

/* ------------------------------ 命令分发 ------------------------------ */

function command(cmd: string, args: Record<string, unknown>): unknown {
  switch (cmd) {
    /* ---- app / projects / settings ---- */
    case "app_info":
      return {
        version: "0.1.0-browser-mock",
        dataDir: "/browser-mock/data",
        projectsDir: "/browser-mock/projects",
      };
    case "app_diagnostics":
      return {
        ffmpegAvailable: true,
        ffprobeAvailable: true,
        ffmpegVersion: "ffmpeg version (browser mock)",
      };
    case "projects_list":
      return plain(
        [...state.projects]
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name))
          .map((project) => ({
            ...project,
            coverAssetId: state.assets[project.id]?.find(
              (asset) => asset.kind !== "audio" && asset.thumbnailDataUrl,
            )?.id,
          })),
      );
    case "project_get": {
      return plain(requireProject(String(args.id)));
    }
    case "project_pick_location":
      return "/browser-mock/Movies";
    case "project_create": {
      const input = args.input as { name: string; aspectRatio: string };
      const name = validateProjectName(input.name ?? "");
      validateAspectRatio(input.aspectRatio);
      const id = newId();
      const rootDir = args.parentDir ? `${args.parentDir}/${name}` : `/browser-mock/projects/${id}`;
      if (state.projects.some((project) => project.rootDir === rootDir)) {
        fail("该位置已存在同名文件或文件夹，请更改项目名称或选择其他位置");
      }
      const now = nowIso();
      const project: Project = {
        id,
        name,
        aspectRatio: input.aspectRatio,
        rootDir,
        createdAt: now,
        updatedAt: now,
      };
      state.projects.unshift(project);
      const canvasId = newId();
      state.canvas[canvasId] = {
        id: canvasId,
        projectId: id,
        name: "画布 1",
        createdAt: now,
        updatedAt: now,
        nodes: [],
        edges: [],
        viewport: null,
      };
      state.canvases[id] = [canvasId];
      state.storyboards[id] = { scenes: [], shots: [] };
      state.batches[id] = [];
      state.jobs[id] = [];
      state.assets[id] = [];
      state.timelines[id] = {
        settings: { width: 1280, height: 720, fps: 24 },
        clips: [],
      };
      state.exports[id] = [];
      persist();
      return plain(project);
    }
    case "project_update": {
      const project = requireProject(String(args.id));
      const input = args.input as { name: string; aspectRatio: string };
      project.name = validateProjectName(input.name ?? "");
      validateAspectRatio(input.aspectRatio);
      project.aspectRatio = input.aspectRatio;
      project.updatedAt = nowIso();
      persist();
      return plain(project);
    }
    case "project_delete": {
      const id = String(args.id);
      requireProject(id);
      const active = (state.jobs[id] ?? []).filter((job) =>
        ["queued", "submitting", "running", "downloading", "cancel_requested", "unknown"].includes(
          job.status,
        ),
      ).length;
      if (active > 0) {
        fail(
          `该项目仍有 ${active} 个进行中或待确认的生成任务，请先处理后再删除`,
        );
      }
      state.projects = state.projects.filter((item) => item.id !== id);
      for (const canvasId of state.canvases[id] ?? []) delete state.canvas[canvasId];
      delete state.canvases[id];
      delete state.storyboards[id];
      delete state.batches[id];
      delete state.jobs[id];
      state.assets[id]?.forEach(releasePreview);
      delete state.assets[id];
      delete state.timelines[id];
      delete state.exports[id];
      persist();
      return null;
    }
    case "settings_get":
      return { ...state.settings };
    case "setting_set": {
      const key = String(args.key ?? "");
      const value = String(args.value ?? "");
      if (!key.trim() || [...key].length > 64) fail("设置项名称无效");
      if ([...value].length > 1024) fail("设置值过长");
      state.settings[key] = value;
      persist();
      return null;
    }

    /* ---- gateway ---- */
    case "gateway_get_config":
      return gatewayPublic();
    case "gateway_list":
      return plain({ providers: gateways().map(gatewayPublic), routes: state.routes });
    case "gateway_set_routes": {
      const { openai, anthropic, image, video } = args.routes as GatewayRoutes;
      for (const id of [openai, anthropic, image, video]) findGateway(id);
      state.routes = { openai, anthropic, image, video };
      persist();
      return;
    }
    case "gateway_delete": {
      const id = String(args.id);
      if (id === "tokon" || Object.values(state.routes).includes(id)) fail("请先更换默认供应商");
      if (hasActiveJobs(id)) fail("该供应商还有未完成的任务");
      state.gateways = state.gateways.filter((provider) => provider.id !== id);
      mockKeys.delete(id);
      persist();
      return;
    }
    case "gateway_set_config": {
      const input = args.input as GatewayConfigInput;
      const id = input.id ?? "tokon";
      const current = id ? findGateway(id) : defaultGateway();
      const next: GatewayStored = {
        id: id || newId(),
        displayName: (input.displayName ?? current.displayName).trim(),
        baseUrl: normalizeMockBaseUrl(input.baseUrl ?? current.baseUrl),
        textModelOpenai: (input.textModelOpenai ?? current.textModelOpenai).trim(),
        textModelAnthropic: (input.textModelAnthropic ?? current.textModelAnthropic).trim(),
        imageApi: input.imageApi ?? current.imageApi,
        imageModel: (input.imageModel ?? current.imageModel).trim(),
        videoModel: (input.videoModel ?? current.videoModel).trim(),
        videoResolution: (input.videoResolution ?? current.videoResolution).trim().toLowerCase(),
        videoApi: (input.videoApi ?? current.videoApi).trim().toLowerCase() || "auto",
      };
      if (!next.displayName) fail("请填写供应商名称");
      if (gateways().some((entry) => entry.id !== id && entry.displayName.toLowerCase() === next.displayName.toLowerCase())) fail("供应商名称已存在");
      if (!["auto", "seedance", "happywan"].includes(next.videoApi)) fail("视频接口无效");
      const newKey = input.apiKey?.trim();
      if (mockKeys.has(id) && current.baseUrl !== next.baseUrl && !newKey && !input.clearKey) {
        fail("更改 Base URL 时请重新填写或清除 API Key");
      }
      if (id && hasActiveJobs(id) && (current.baseUrl !== next.baseUrl || newKey || input.clearKey)) {
        fail("该供应商还有未完成的任务");
      }
      if (input.clearKey) mockKeys.delete(id);
      else if (newKey) mockKeys.set(next.id, newKey);
      if (id) Object.assign(current, next);
      else state.gateways.push(next);
      persist();
      return gatewayPublic(next);
    }
    case "gateway_fetch_models": {
      if (!mockKeys.has(String(args.providerId ?? "tokon"))) fail("请先在设置中填写 API Key");
      const list: GatewayModelOption[] = [
        { id: "gpt-5.4-mini", kind: "text-openai" },
        { id: "claude-sonnet-4-5", kind: "text-anthropic" },
        { id: "gpt-image-2", kind: "image" },
        { id: "doubao-seedance-2.0", kind: "video" },
      ];
      return list;
    }
    case "gateway_test_text": {
      const protocol = args.protocol === "anthropic" ? "anthropic" : "openai";
      const provider = findGateway(String(args.providerId ?? state.routes[protocol]));
      if (!mockKeys.has(provider.id)) fail("请先在设置中填写 API Key");
      const prompt = String(args.prompt ?? "用一句话介绍你自己");
      const model =
        String(args.model ?? "").trim() ||
        (protocol === "anthropic" ? provider.textModelAnthropic : provider.textModelOpenai);
      if (!model) fail(protocol === "anthropic" ? "请先填写 Anthropic 文本模型" : "请先填写 OpenAI 文本模型");
      const result: GatewayTextResult = {
        protocol,
        model,
        reply: `（浏览器 Mock）${protocol === "anthropic" ? "Anthropic" : "OpenAI"} 已收到：${prompt}`,
        latencyMs: 12,
      };
      return result;
    }
    case "gateway_generate_image": {
      const provider = findGateway(String(args.providerId ?? state.routes.image));
      if (!mockKeys.has(provider.id)) fail("请先在设置中填写 API Key");
      const projectId = String(args.projectId);
      requireProject(projectId);
      const input = args.input as { model?: string | null; prompt: string };
      const model = (input.model ?? "").trim() || provider.imageModel;
      if (!model) fail("请先填写生图模型");
      const prompt = (input.prompt ?? "").trim();
      if (!prompt) fail("生图提示词不能为空");
      const now = nowIso();
      const id = newId();
      const name = `生成图片-${id.slice(0, 6)}`;
      const asset: Asset = {
        id,
        projectId,
        name,
        kind: "image",
        relativePath: `assets/generated/image-${id}.png`,
        contentHash: randomHash(),
        thumbnailPath: null,
        mediaInfo: { duration: 0, width: 1024, height: 1024, fps: 0, codec: "png", hasAudio: false },
        tags: [],
        source: "generated",
        jobId: null,
        createdAt: now,
        updatedAt: now,
        absolutePath: `mock://assets/generated/image-${id}.png`,
        thumbnailDataUrl: svgThumbnail(prompt.slice(0, 24), hashHue(id), "IMAGE"),
      };
      pushAsset(projectId, asset);
      emitAssetsChanged(projectId);
      emit("jobs-changed", { projectId });
      persist();
      return plain([asset]);
    }

    /* ---- canvas ---- */
    case "canvases_list": {
      return plain(canvasesOf(String(args.projectId)).map(canvasSummary));
    }
    case "canvas_create": {
      const projectId = String(args.projectId);
      requireProject(projectId);
      const name = String(args.name ?? "").trim();
      if (!name) fail("画布名称不能为空");
      if ([...name].length > 60) fail("画布名称不能超过 60 个字符");
      const id = newId();
      const now = nowIso();
      const record: CanvasRecord = {
        id,
        projectId,
        name,
        createdAt: now,
        updatedAt: now,
        nodes: [],
        edges: [],
        viewport: null,
      };
      state.canvas[id] = record;
      state.canvases[projectId] ??= [];
      state.canvases[projectId].push(id);
      persist();
      return plain(canvasSummary(record));
    }
    case "canvas_rename": {
      const record = canvasOf(String(args.id));
      const name = String(args.name ?? "").trim();
      if (!name) fail("画布名称不能为空");
      if ([...name].length > 60) fail("画布名称不能超过 60 个字符");
      record.name = name;
      record.updatedAt = nowIso();
      persist();
      return plain(canvasSummary(record));
    }
    case "canvas_delete": {
      const record = canvasOf(String(args.id));
      const list = state.canvases[record.projectId] ?? [];
      if (list.length <= 1) fail("至少保留一个画布");
      state.canvases[record.projectId] = list.filter((id) => id !== record.id);
      delete state.canvas[record.id];
      persist();
      return null;
    }
    case "canvas_load": {
      const record = canvasOf(String(args.canvasId));
      return plain({ nodes: record.nodes, edges: record.edges, viewport: record.viewport });
    }
    case "canvas_save": {
      const record = canvasOf(String(args.canvasId));
      const graph = args.graph as CanvasGraph;
      if (graph.nodes.length > 2000) fail("画布节点数量不能超过 2000 个");
      if (graph.edges.length > 5000) fail("画布连线数量不能超过 5000 条");
      const nodeIds = new Set<string>();
      for (const node of graph.nodes) {
        validateCanvasNode(node);
        if (nodeIds.has(node.id)) fail(`节点 id 重复：${node.id}`);
        nodeIds.add(node.id);
      }
      const edgeIds = new Set<string>();
      for (const edge of graph.edges) {
        validateCanvasEdge(edge);
        if (edgeIds.has(edge.id)) fail(`连线 id 重复：${edge.id}`);
        edgeIds.add(edge.id);
        if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
          fail("连线引用了不存在的节点");
        }
      }
      record.nodes = graph.nodes;
      record.edges = graph.edges;
      if (graph.viewport) {
        if (!Number.isFinite(graph.viewport.zoom) || graph.viewport.zoom <= 0) {
          fail("画布缩放比例无效");
        }
        record.viewport = graph.viewport;
      }
      record.updatedAt = nowIso();
      persist();
      return null;
    }
    case "canvas_save_viewport": {
      const record = canvasOf(String(args.canvasId));
      const viewport = args.viewport as CanvasViewport;
      if (!Number.isFinite(viewport.zoom) || viewport.zoom <= 0) fail("画布缩放比例无效");
      record.viewport = { x: viewport.x, y: viewport.y, zoom: viewport.zoom };
      record.updatedAt = nowIso();
      persist();
      return null;
    }
    case "canvas_meta":
      return canvasMeta(String(args.canvasId));
    case "canvas_viewport":
      return canvasViewport(String(args.canvasId), args.query as ViewportQuery);
    case "canvas_has_node":
      return canvasOf(String(args.canvasId)).nodes.some((entry) => entry.id === args.nodeId && entry.type === args.nodeType);
    case "canvas_workflow_inputs": {
      const graph = canvasOf(String(args.canvasId));
      const ids = new Set(args.nodeIds as string[]);
      for (const item of graph.nodes) {
        if (typeof item.data.parentId === "string" && ids.has(item.data.parentId)) ids.add(item.id);
      }
      const incoming = new Map<string, string[]>();
      for (const edge of graph.edges) {
        const parents = incoming.get(edge.target) ?? [];
        parents.push(edge.source);
        incoming.set(edge.target, parents);
      }
      for (const target of ids) {
        if (ids.size > 2000) fail("上游超过 2000 个节点，请缩小运行范围");
        for (const source of incoming.get(target) ?? []) ids.add(source);
      }
      const outputs = new Set(graph.edges.filter((edge) => ids.has(edge.source)).map((edge) => edge.target));
      for (const node of graph.nodes) {
        if ((node.type === "image" || node.type === "video") && outputs.has(node.id)) ids.add(node.id);
      }
      if (ids.size > 2000) fail("上游超过 2000 个节点，请缩小运行范围");
      return plain({ nodes: graph.nodes.filter((node) => ids.has(node.id)),
        edges: graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) });
    }
    case "canvas_write_output": {
      const graph = canvasOf(String(args.canvasId));
      const node = graph.nodes.find((entry) => entry.id === args.nodeId);
      if (!node) fail("回填目标已删除");
      node.data = { ...node.data, ...plain(args.output as Record<string, unknown>) };
      persist();
      return;
    }
    case "canvas_selection_edges": {
      const record = canvasOf(String(args.canvasId));
      const ids = new Set(args.nodeIds as string[]);
      const edges = record.edges.filter(({ source, target }) => args.includeExternal
        ? ids.has(source) || ids.has(target)
        : ids.has(source) && ids.has(target));
      if (edges.length > (args.includeExternal ? 10000 : 5000)) fail("所选节点关联的连线过多，请缩小选区");
      return plain(edges);
    }
    case "canvas_search":
      return canvasSearch(
        String(args.canvasId),
        String(args.query ?? ""),
        (args.limit as number | null | undefined) ?? null,
      );
    case "canvas_overview":
      return canvasOverview(
        String(args.canvasId),
        (args.maxPoints as number | null | undefined) ?? null,
      );
    case "canvas_apply_patch":
      return applyCanvasPatch(String(args.canvasId), args.patch as CanvasPatch);
    case "canvas_bulk_insert":
      return canvasBulkInsert(String(args.canvasId), args.graph as CanvasGraph);
    case "canvas_stress_seed":
      return canvasStressSeed(String(args.canvasId), Number(args.count ?? 0));

    /* ---- storyboard ---- */
    case "storyboard_load":
      return storyboardLoad(String(args.projectId));
    case "scene_create": {
      const projectId = String(args.projectId);
      const scene = createSceneInternal(projectId, args.input as SceneInput);
      persist();
      return plain(scene);
    }
    case "scene_update": {
      const { projectId, scene } = findScene(String(args.id));
      const { title, summary } = validateSceneInput(args.input as SceneInput);
      scene.title = title;
      scene.summary = summary;
      scene.updatedAt = nowIso();
      persist();
      void projectId;
      return plain(scene);
    }
    case "scene_delete": {
      const { projectId, scene } = findScene(String(args.id));
      const board = storyboardOf(projectId);
      board.scenes = board.scenes.filter((item) => item.id !== scene.id);
      for (const shot of board.shots) {
        if (shot.sceneId === scene.id) {
          shot.sceneId = null;
          shot.updatedAt = nowIso();
        }
      }
      persist();
      return null;
    }
    case "shot_create": {
      const shot = createShotInternal(String(args.projectId), args.input as ShotInput);
      persist();
      return plain(shot);
    }
    case "shot_update": {
      const { projectId, shot } = findShotAnywhere(String(args.id));
      const input = args.input as ShotInput;
      validateShotInput(input);
      const sceneId = input.sceneId || null;
      if (sceneId) {
        const { scene } = findScene(sceneId);
        if (scene.projectId !== projectId) fail("场景不属于当前项目");
      }
      shot.sceneId = sceneId;
      shot.title = (input.title ?? "").trim();
      shot.prompt = (input.prompt ?? "").trim();
      shot.negativePrompt = (input.negativePrompt ?? "").trim();
      shot.durationSeconds = input.durationSeconds;
      shot.aspectRatio = input.aspectRatio;
      shot.model = input.model.trim();
      if (input.status) shot.status = input.status;
      shot.updatedAt = nowIso();
      persist();
      return plain(shot);
    }
    case "shot_delete": {
      const { projectId, shot } = findShotAnywhere(String(args.id));
      const board = storyboardOf(projectId);
      board.shots = board.shots.filter((item) => item.id !== shot.id);
      persist();
      return null;
    }
    case "shots_import":
      return importShots(
        String(args.projectId),
        String(args.format),
        String(args.content ?? ""),
      );
    case "shots_export":
      return exportShots(String(args.projectId), String(args.format));

    /* ---- batch / jobs ---- */
    case "providers_list": {
      const configured = gateways().filter((entry) => entry.videoModel).map((entry) => ({
        ...MOCK_PROVIDER, id: entry.id, displayName: entry.displayName,
        models: [{ ...MOCK_PROVIDER.models[0], label: entry.videoModel, id: entry.videoModel,
          supportsImageToVideo: entry.videoApi !== "happywan" && !(entry.videoApi === "auto" && entry.videoModel.toLowerCase().startsWith("happywan")) }],
      }));
      const providers = [MOCK_PROVIDER, ...configured];
      return plain(providers.sort((a, b) => Number(b.id === state.routes.video) - Number(a.id === state.routes.video)));
    }
    case "batches_list": {
      const projectId = String(args.projectId);
      requireProject(projectId);
      return (state.batches[projectId] ?? [])
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .map(batchSummary);
    }
    case "batch_detail": {
      const { batch } = findBatch(String(args.id));
      return batchDetail(batch);
    }
    case "batch_create":
      return submitBatch(String(args.projectId), args.input as BatchCreateInput);
    case "batch_create_from_shots":
      return submitBatchFromShots(String(args.projectId), args.input as ShotsBatchInput);
    case "batch_cancel": {
      const { projectId, batch } = findBatch(String(args.id));
      for (const job of state.jobs[projectId] ?? []) {
        if (job.batchId === batch.id) cancelJobInternal(job);
      }
      batch.updatedAt = nowIso();
      emit("jobs-changed", { projectId });
      emitQueueStatus();
      ensureTicker();
      persist();
      return batchDetail(batch);
    }
    case "batch_retry_failed": {
      const { projectId, batch } = findBatch(String(args.id));
      const now = nowIso();
      for (const job of state.jobs[projectId] ?? []) {
        if (job.batchId === batch.id && job.canRetry) resumeJob(job);
      }
      batch.updatedAt = now;
      emit("jobs-changed", { projectId });
      emitQueueStatus();
      ensureTicker();
      persist();
      return batchDetail(batch);
    }
    case "batch_delete": {
      const { projectId, batch } = findBatch(String(args.id));
      const counts = countsForBatch(batch.id);
      if (counts.queued || counts.active || counts.unknown) fail("请先处理进行中和待确认的任务");
      state.batches[projectId] = (state.batches[projectId] ?? []).filter(
        (item) => item.id !== batch.id,
      );
      const list = jobsOf(projectId);
      const sources = new Set(list.map((job) => job.sourceJobId));
      state.jobs[projectId] = list.filter((job) => {
        if (job.batchId !== batch.id) return true;
        if (!sources.has(job.id)) return false;
        job.batchId = null;
        return true;
      });
      emit("jobs-changed", { projectId });
      persist();
      return null;
    }
    case "jobs_list": {
      const projectId = String(args.projectId);
      requireProject(projectId);
      return (state.jobs[projectId] ?? [])
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .map(publicJob);
    }
    case "job_detail": {
      const { job } = findJob(String(args.id));
      const detail: JobDetail = {
        job: publicJob(job),
        attempts: plain(job._attempts),
      };
      return detail;
    }
    case "job_cancel": {
      const { projectId, job } = findJob(String(args.id));
      cancelJobInternal(job);
      emit("jobs-changed", { projectId });
      emitQueueStatus();
      ensureTicker();
      persist();
      return publicJob(job);
    }
    case "job_retry":
    case "job_regenerate":
    case "job_reconcile": {
      const { projectId, job } = findJob(String(args.id));
      let result = job;
      if (cmd === "job_retry") {
        if (!job.canRetry) fail("当前任务无法恢复");
        resumeJob(job);
      } else if (cmd === "job_regenerate") {
        if (!["succeeded", "failed", "canceled", "unknown"].includes(job.status)) {
          fail("当前任务无法重新生成");
        }
        result = newJobRecord(projectId, { ...job, batchId: null, sourceJobId: job.id });
        jobsOf(projectId).push(result);
        resumeJob(result);
      } else {
        if (job.status !== "unknown" || job.remoteTaskId) fail("仅待确认任务可核对结果");
        const remoteId = String(args.remoteTaskId ?? "").trim();
        if (args.confirmedNotAccepted === true && !remoteId) {
          job.errorType = null;
          job.errorMessage = null;
          const attempt = job._attempts[job._attempts.length - 1];
          if (attempt) attempt.responseSummary = "用户已向服务商确认未受理";
          markJobCanceled(job);
        } else {
          if (args.confirmedNotAccepted || !/^[A-Za-z0-9._:~-]{1,512}$/.test(remoteId) || [".", ".."].includes(remoteId)) {
            fail("请填写有效的远端任务 ID，或确认服务商未受理");
          }
          if (Object.values(state.jobs).some((list) => list.some((item) =>
            item.providerId === job.providerId && item.remoteTaskId === remoteId))) {
            fail("该远端任务 ID 已关联其他任务");
          }
          job.remoteTaskId = remoteId;
          resumeJob(job);
        }
      }
      emit("jobs-changed", { projectId });
      emitQueueStatus();
      ensureTicker();
      persist();
      return publicJob(result);
    }
    case "queue_pause": {
      state.queuePaused = Boolean(args.paused);
      const status = queueStatus();
      emit("queue-changed", status);
      persist();
      return status;
    }
    case "queue_status":
      return queueStatus();

    /* ---- assets ---- */
    case "assets_list": {
      const projectId = String(args.projectId);
      requireProject(projectId);
      return plain(
        (state.assets[projectId] ?? [])
          .slice()
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((asset) => ({ ...asset, absolutePath: previewPath(asset), thumbnailDataUrl: null })),
      );
    }
    case "asset_thumbnail": {
      const { asset } = findAsset(String(args.id));
      return asset.thumbnailDataUrl ?? null;
    }
    case "assets_import":
      return importAssets(String(args.projectId), (args.sourcePaths as (string | File)[]) ?? []);
    case "assets_organize": {
      const projectId = String(args.projectId);
      const groupName = typeof args.groupName === "string" ? args.groupName.trim() : undefined;
      const favorite = typeof args.favorite === "boolean" ? args.favorite : undefined;
      if (groupName && ([...groupName].length > 40 || /\p{Cc}/u.test(groupName))) {
        fail("分组名最多 40 个字符，不能包含控制字符");
      }
      const rows = (args.ids as string[]).map((id) => findAsset(id).asset);
      if (!rows.length || rows.some((row) => row.projectId !== projectId)) fail("请选择当前项目的素材");
      for (const row of rows) {
        if (groupName !== undefined) row.groupName = groupName;
        if (favorite !== undefined) row.favorite = favorite;
        row.updatedAt = nowIso();
      }
      emitAssetsChanged(projectId);
      persist();
      return null;
    }
    case "asset_update": {
      const { asset } = findAsset(String(args.id));
      const input = args.input as { name: string; tags: string[] };
      const name = (input.name ?? "").trim();
      if (!name) fail("素材名称不能为空");
      if ([...name].length > 120) fail("素材名称不能超过 120 个字符");
      asset.name = name;
      asset.tags = (input.tags ?? [])
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0)
        .slice(0, 20);
      asset.updatedAt = nowIso();
      emitAssetsChanged(asset.projectId);
      persist();
      return plain({ ...asset, absolutePath: previewPath(asset) });
    }
    case "asset_delete": {
      const { projectId, asset, list } = findAsset(String(args.id));
      const timeline = state.timelines[projectId];
      const timelineRefs = (timeline?.clips ?? []).filter(
        (clip) => clip.assetId === asset.id,
      ).length;
      if (timelineRefs > 0) {
        fail(`该素材正在时间线中被 ${timelineRefs} 个片段使用，请先从时间线移除后再删除`);
      }
      if (jobsOf(projectId).some((job) => job.params.referenceAssetId === asset.id &&
        ["queued", "submitting", "running", "downloading", "cancel_requested", "unknown"].includes(job.status))) {
        fail("该图片正作为视频任务的首帧，请先处理进行中和待确认的任务");
      }
      const nodeRefs = (state.canvases[projectId] ?? [])
        .map((id) => state.canvas[id])
        .filter((record): record is CanvasRecord => Boolean(record))
        .reduce(
          (total, record) =>
            total + record.nodes.filter((node) => node.data.assetId === asset.id ||
              (Array.isArray(node.data.history) && node.data.history.some((entry) => entry?.assetId === asset.id))).length,
          0,
        );
      if (nodeRefs > 0) {
        fail("该素材正被画布节点引用，请先在画布中解除引用后再删除");
      }
      const index = list.findIndex((item) => item.id === asset.id);
      releasePreview(asset);
      if (index >= 0) list.splice(index, 1);
      if (timeline) {
        for (const clip of timeline.clips) {
          if (clip.assetId === asset.id) clip.assetId = null;
        }
      }
      emitAssetsChanged(projectId);
      emit("jobs-changed", { projectId });
      persist();
      return null;
    }

    /* ---- timeline ---- */
    case "timeline_load":
      return enrichTimeline(String(args.projectId));
    case "timeline_save":
      return saveTimeline(String(args.projectId), args.input as TimelineLoad);
    case "timeline_export":
      return exportTimeline(String(args.projectId), args.options as ExportOptions);
    case "exports_list": {
      const projectId = String(args.projectId);
      requireProject(projectId);
      return plain(
        (state.exports[projectId] ?? [])
          .slice()
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      );
    }
  }
  fail(`未知命令：${cmd}`);
}

export async function handleCommand<T = unknown>(
  cmd: string,
  args: Record<string, unknown>,
): Promise<T> {
  return (await command(cmd, args)) as T;
}

if (typeof window !== "undefined") {
  ensureTicker();
}

// 重置接口仅用于 e2e 测试。
export function resetBrowserMock(): void {
  for (const list of Object.values(state.assets)) list.forEach(releasePreview);
  state = emptyState();
  mockKeys.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
