import { create } from "zustand";
import { assetsApi, type Asset } from "../../shared/bridge/assets";
import { batchApi } from "../../shared/bridge/batch";
import { canvasApi, type GraphNode } from "../../shared/bridge/canvas";
import { gatewayApi } from "../../shared/bridge/gateway";
import { jobsApi, type Job } from "../../shared/bridge/jobs";
import { errorMessage } from "../../shared/format";
import { statusLabel } from "../../shared/ui/StatusBadge";
import { stepInput, type Plan, type Step } from "./executionPlan";
import { uid } from "./workflows";
import { numberOf, textOf } from "./nodeMeta";

export interface RunStep {
  id: string;
  state: "waiting" | "running" | "succeeded" | "failed" | "skipped";
  detail: string;
  model: string;
  provider: string;
  assetId?: string;
  jobId?: string;
}
interface Run {
  projectId: string;
  single: boolean;
  active: boolean;
  stopping: boolean;
  steps: RunStep[];
}

// 编排与画布视图分离，离开后异步任务仍在同一应用会话中依次执行。
export const useRuns = create<Record<string, Run | undefined>>(() => ({}));
function update(canvasId: string, change: Partial<Run>) {
  const run = useRuns.getState()[canvasId];
  if (run) useRuns.setState({ [canvasId]: { ...run, ...change } });
}
export function stopRun(canvasId: string) {
  update(canvasId, { stopping: true });
}
export function dismissRun(canvasId: string) {
  if (!useRuns.getState()[canvasId]?.active) useRuns.setState({ [canvasId]: undefined });
}

export type OutputListener = (id: string, fields: Record<string, unknown>, asset?: Asset) => void;
const editors = new Map<string, OutputListener>();
export function subscribeEditor(canvasId: string, listener: OutputListener) {
  editors.set(canvasId, listener);
  return () => { editors.delete(canvasId); };
}

async function write(canvasId: string, node: GraphNode, fields: Record<string, unknown>, asset?: Asset) {
  node.data = { ...node.data, ...fields };
  await canvasApi.writeOutput(canvasId, node.id, fields);
  editors.get(canvasId)?.(node.id, fields, asset);
}

function finished(job: Job) {
  return ["succeeded", "failed", "canceled", "unknown"].includes(job.status);
}

export async function checkJobs(projectId: string, plan: Plan) {
  const videos = new Set(plan.steps.filter((step) => step.capability === "video").map((step) => step.node.id));
  if (!videos.size) return;
  const jobs = await jobsApi.list(projectId);
  if (jobs.some((job) => job.canvasNodeId && videos.has(job.canvasNodeId) && job.status === "unknown")) {
    throw new Error("该节点有远端状态待确认的任务，请先在任务中心核对，以免重复计费");
  }
  if (jobs.some((job) => job.canvasNodeId && videos.has(job.canvasNodeId) && !finished(job))) {
    throw new Error("该视频节点有未完成的任务，请在任务中心检查进度");
  }
}

type Report = (change: Partial<RunStep>) => void;
async function generateVideo(projectId: string, step: Step, prompt: string, referenceAssetId: string | undefined, report: Report) {
  const { data, id } = step.node;
  const durationSeconds = numberOf(data.durationSeconds, 5);
  const batch = await batchApi.create(projectId, {
    name: "画布生成 · " + prompt.slice(0, 24), providerId: step.providerId, model: step.model,
    promptLines: [{ prompt, copies: 1, canvasNodeId: id, referenceAssetId,
      negativePrompt: textOf(data.negativePrompt).trim(), durationSeconds }],
    params: { durationSeconds, aspectRatio: textOf(data.aspectRatio) || "16:9" },
  });
  let job = batch.jobs[0];
  if (!job) throw new Error("视频任务未能入队");
  while (!finished(job)) {
    const percent = job.progress ? " " + Math.round(job.progress * 100) + "%" : "";
    report({ jobId: job.id, detail: "已提交 1 个视频任务 · " + statusLabel(job.status) + percent });
    await new Promise((resolve) => window.setTimeout(resolve, 900));
    job = (await jobsApi.detail(job.id)).job;
  }
  if (job.status !== "succeeded" || !job.outputAssetId) throw new Error(job.errorMessage || "视频任务" + statusLabel(job.status));
  const asset = (await assetsApi.list(projectId)).find((entry) => entry.id === job.outputAssetId);
  if (!asset) throw new Error("视频已完成，但素材不存在");
  return asset;
}

async function generateImage(projectId: string, step: Step, prompt: string, report: Report) {
  const requestId = uid("image");
  const unlisten = await gatewayApi.onImageProgress((event) => {
    if (event.requestId === requestId) report({ detail: event.message });
  });
  try {
    const images = await gatewayApi.generateImage(projectId, {
      prompt, model: step.model, size: textOf(step.node.data.size) || "1024x1024", n: 1,
    }, step.providerId, requestId);
    return images[0];
  } finally { unlisten(); }
}

async function executeStep(canvasId: string, projectId: string, step: Step, report: Report) {
  const { prompt, referenceAssetId } = stepInput(step);
  const { node, capability, providerId, model } = step;
  const history = Array.isArray(node.data.history) ? node.data.history : [];
  const metadata = { providerId, model, createdAt: new Date().toISOString() };
  if (capability === "openai" || capability === "anthropic") {
    const { reply, latencyMs } = await gatewayApi.testText(capability, model, prompt, providerId);
    if (!reply.trim()) throw new Error("上游没有返回文本");
    await write(canvasId, node, { result: reply, latencyMs, history: [...history, {
      ...metadata, prompt: textOf(node.data.prompt), result: reply, protocol: capability,
    }].slice(-8) });
    report({ detail: "已生成文本（" + model + " · " + latencyMs + "ms）" });
    return;
  }
  const asset = capability === "image"
    ? await generateImage(projectId, step, prompt, report)
    : await generateVideo(projectId, step, prompt, referenceAssetId, report);
  if (!asset) throw new Error("生成完成，但没有返回素材");
  const fields = { assetId: asset.id, name: asset.name };
  // 视频结果由队列写入，通知丢失或编辑器重挂载时也按素材 ID 去重。
  if (capability === "image") {
    await write(canvasId, node, { ...fields, history: [...history, { ...metadata, ...fields }].slice(-8) }, asset);
  } else {
    node.data = { ...node.data, ...fields };
    editors.get(canvasId)?.(node.id, fields, asset);
  }
  for (const output of step.outputs) await write(canvasId, output, fields, asset);
  report({ assetId: asset.id, detail: capability === "image" ? "已生成图片并加入素材库" : "已提交 1 个视频任务 · 已加入素材库" });
}

export async function startRun(canvasId: string, projectId: string, plan: Plan) {
  if (useRuns.getState()[canvasId]?.active) return;
  let steps: RunStep[] = plan.steps.map((step) => ({ id: step.node.id, state: "waiting", detail: "等待执行",
    model: step.model, provider: step.providerName }));
  useRuns.setState({ [canvasId]: { projectId, single: plan.single, active: true, stopping: false, steps } });
  const stopping = () => useRuns.getState()[canvasId]?.stopping;
  for (const [i, step] of plan.steps.entries()) {
    const report: Report = (change) => {
      steps = steps.map((entry, index) => index === i ? { ...entry, ...change } : entry);
      update(canvasId, { steps });
    };
    try {
      if (stopping()) break;
      if (!await canvasApi.hasNode(canvasId, step.node.id, step.node.type)) {
        throw new Error("运行目标已删除或更改，已停止后续调用");
      }
      if (step.baseUrl) {
        const { providers } = await gatewayApi.list();
        if (providers.find((p) => p.id === step.providerId)?.baseUrl !== step.baseUrl) {
          throw new Error("供应商地址已变更，请重新确认后运行");
        }
      }
      if (stopping()) break;
      report({ state: "running", detail: "生成中" });
      await executeStep(canvasId, projectId, step, report);
      report({ state: "succeeded" });
    } catch (err) {
      report({ state: "failed", detail: errorMessage(err) });
      break;
    }
  }
  steps = steps.map((step) => step.state === "waiting" ? { ...step, state: "skipped", detail: "已跳过" } : step);
  update(canvasId, { steps, active: false });
}
