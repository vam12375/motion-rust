import type { CanvasGraph, GraphNode } from "../../shared/bridge/canvas";
import { modelFields, type Capability, type GatewayDirectory } from "../../shared/bridge/gateway";
import type { ProviderInfo } from "../../shared/bridge/jobs";
import { textOf, NODE_TEMPLATES, type NodeKind } from "./nodeMeta";

export interface Step {
  node: GraphNode;
  capability: Capability;
  providerId: string;
  providerName: string;
  baseUrl?: string;
  model: string;
  inputs: GraphNode[];
  supportsFrame: boolean;
  frameSource?: Step;
  outputs: GraphNode[];
}

export interface Plan { steps: Step[]; single: boolean }

type Generator = Pick<GraphNode, "type" | "data">;
export function capabilityFor(node: Generator): Capability {
  if (node.type === "imageGen") return "image";
  if (node.type === "videoGen") return "video";
  return node.data.protocol === "anthropic" ? "anthropic" : "openai";
}

function byPosition(a: GraphNode, b: GraphNode) {
  return a.position.y - b.position.y || a.position.x - b.position.x || a.id.localeCompare(b.id);
}

export function resolveModel(node: Generator, directory: GatewayDirectory, videos: ProviderInfo[]) {
  const capability = capabilityFor(node);
  const explicit = textOf(node.data.providerId);
  let providerId = explicit || directory.routes[capability];
  const provider = directory.providers.find((entry) => entry.id === providerId);
  const custom = textOf(node.data.model).trim();
  if (capability === "video") {
    // 仅离线浏览器演示有 mock，桌面端不得回落到另一条付费通道。
    if (!explicit && !provider?.videoModel && videos[0]?.id === "mock") providerId = "mock";
    const video = videos.find((entry) => entry.id === providerId);
    const selection = custom ? video?.models.find((model) => model.id === custom) : video?.models[0];
    return { capability, providerId, providerName: video?.displayName ?? provider?.displayName ?? "供应商已移除",
      model: selection?.id ?? "", baseUrl: providerId === "mock" ? undefined : provider?.baseUrl,
      ready: providerId === "mock" || !!provider?.hasKey, supportsFrame: !!selection?.supportsImageToVideo };
  }
  return { capability, providerId, providerName: provider?.displayName ?? "供应商已移除",
    model: custom || provider?.[modelFields[capability]] || "", baseUrl: provider?.baseUrl,
    ready: !!provider?.hasKey, supportsFrame: false };
}

function sourceText({ type, data }: GraphNode) {
  switch (type) {
    case "text": return textOf(data.text).trim();
    case "textGen": return textOf(data.result).trim();
    case "character": case "scene": case "shot":
      return [data.name, data.description, data.prompt].map((v) => textOf(v).trim()).filter(Boolean).join(" · ");
    default: return "";
  }
}

/** 预览时标出尚未产生的依赖。实际请求只读取本轮上游结果，不覆盖本地提示词。 */
export function stepInput(step: Step, pending = new Set<string>()): {
  prompt: string; frame?: GraphNode; referenceAssetId?: string;
} {
  const fragments: string[] = [];
  let frame: GraphNode | undefined;
  for (const item of step.inputs) {
    switch (item.type) {
      case "imageGen": case "image": {
        if (step.capability !== "video") throw new Error("图片输入仅可连接到支持首帧的视频生成节点");
        if (!step.supportsFrame) throw new Error(step.providerName + " 的当前视频接口不支持首帧");
        if (frame) throw new Error("一个视频节点只能接收一张首帧图片，请检查连线");
        if (!pending.has(item.id) && !item.data.assetId) throw new Error("上游缺少图片，请关联素材或运行工作流");
        frame = item;
        break;
      }
      case "videoGen": case "video": throw new Error("当前生成接口不支持视频作为输入，请移除这条连线");
      default: {
        const value = pending.has(item.id) ? "〔上游 AI 文本〕" : sourceText(item);
        if (value) fragments.push(value);
        else if (item.type === "textGen") throw new Error("上游尚未生成文本，请先运行工作流");
      }
    }
  }
  const local = textOf(step.node.data.prompt).trim();
  if (local) fragments.push(local);
  if (!fragments.length && frame?.type === "imageGen") {
    fragments.push(step.frameSource ? stepInput(step.frameSource, pending).prompt : textOf(frame.data.prompt).trim());
  }
  const prompt = [...new Set(fragments)].join("\n");
  if (!prompt) throw new Error(NODE_TEMPLATES[step.node.type as NodeKind].label + "缺少提示词，请填写或连接文本节点");
  return { prompt, frame, referenceAssetId: frame && textOf(frame.data.assetId) };
}

/** 选中终点时只收集其上游，独立分支和共享祖先都只执行一次。 */
export function buildPlan(graph: CanvasGraph, targets: string[], single: boolean, directory: GatewayDirectory, videos: ProviderInfo[]): Plan {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const parents = new Map<string, Set<GraphNode>>();
  for (const { source, target } of graph.edges) {
    const parent = nodes.get(source);
    if (!parent || !nodes.has(target)) throw new Error("存在失效连线，请重新连接后运行");
    const sources = parents.get(target) ?? new Set();
    sources.add(parent);
    parents.set(target, sources);
  }
  const selected = new Set(targets);
  const goals = graph.nodes.filter((node) => selected.size ? selected.has(node.id) || selected.has(textOf(node.data.parentId)) : node.type.endsWith("Gen"));
  const sorted: GraphNode[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const sourcesOf = (node: GraphNode) => [...(parents.get(node.id) ?? [])].sort(byPosition);
  function visit(node: GraphNode) {
    if (visited.has(node.id)) return;
    if (visiting.has(node.id)) throw new Error("检测到循环连线，请断开回路后再运行");
    visiting.add(node.id);
    for (const parent of sourcesOf(node)) visit(parent);
    visiting.delete(node.id);
    visited.add(node.id);
    sorted.push(node);
  }
  for (const goal of goals.sort(byPosition)) visit(goal);
  const steps: Step[] = [];
  const pending = new Set<string>();
  const bound = new Map<string, GraphNode>();
  const outgoing = new Map<string, GraphNode[]>();
  for (const node of graph.nodes) {
    if (node.type !== "image" && node.type !== "video") continue;
    const producers = sourcesOf(node).filter((source) => source.type === node.type + "Gen");
    if (producers.length > 1 && producers.some((p) => visited.has(p.id))) throw new Error("请为每个素材节点只连接一个生成来源");
    const producer = producers[0];
    if (producer) {
      bound.set(node.id, producer);
      outgoing.set(producer.id, [...(outgoing.get(producer.id) ?? []), node]);
    }
  }
  for (const node of sorted) {
    if (!node.type.endsWith("Gen") || (single && !selected.has(node.id))) continue;
    const route = resolveModel(node, directory, videos);
    if (!route.model) throw new Error(route.providerName + " 未配置匹配的" + NODE_TEMPLATES[node.type as NodeKind].label + "模型，请检查节点或供应商设置");
    if (!route.ready) throw new Error(route.providerName + " 缺少 API Key，请检查供应商设置");
    const inputs = new Set<GraphNode>();
    const seen = new Set<string>();
    function collect(parent: GraphNode) {
      if (seen.has(parent.id)) return;
      seen.add(parent.id);
      if (parent.type === "group") return;
      if (!parent.type.endsWith("Gen") && !["image", "video"].includes(parent.type)) {
        for (const ancestor of sourcesOf(parent)) collect(ancestor);
      }
      const producer = bound.get(parent.id);
      inputs.add(producer && pending.has(producer.id) ? producer : parent);
    }
    sourcesOf(node).forEach(collect);
    const frameSource = steps.find((s) => s.capability === "image" && inputs.has(s.node));
    const step = { ...route, node, frameSource, inputs: [...inputs], outputs: outgoing.get(node.id) ?? [] };
    stepInput(step, pending);
    steps.push(step);
    pending.add(node.id);
  }
  if (!steps.length) throw new Error("没有可运行的生成节点，请添加 AI 文本、图片生成或视频生成节点");
  return { steps, single };
}
