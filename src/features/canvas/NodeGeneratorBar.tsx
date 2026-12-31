import { useEffect, useState } from "react";
import { useAppStore } from "../../app/store";
import { modelFields } from "../../shared/bridge/gateway";
import type { ProviderInfo } from "../../shared/bridge/jobs";
import { ASPECT_RATIOS } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Select } from "../../shared/ui/Select";
import { ChevronDownIcon, SparklesIcon } from "../../shared/ui/icons";
import { VideoPresetButton } from "../batch/VideoPresetButton";
import type { useWorkflow } from "./WorkflowControls";
import { capabilityFor, resolveModel } from "./executionPlan";
import { numberOf, textOf } from "./nodeMeta";

const IMAGE_SIZES = ["1024x1024", "1280x720", "720x1280", "1024x1536", "1536x1024"];

export function NodeGeneratorBar({ node, providers, onPatchData, workflow, connections }: {
  node: { id: string; type: string; data: Record<string, unknown> } | null;
  providers: ProviderInfo[];
  onPatchData: (id: string, patch: Record<string, unknown>) => void;
  workflow: ReturnType<typeof useWorkflow>;
  connections: number;
}) {
  const setSection = useAppStore((state) => state.setSection);
  const [collapsed, setCollapsed] = useState(false);
  const [invalid, setInvalid] = useState("");
  useEffect(() => { setCollapsed(false); setInvalid(""); }, [node?.id]);
  if (!node || !node.type.endsWith("Gen")) return null;

  const { directory, run, busy } = workflow;
  const active = run?.single && run.steps[0].id === node.id ? run.steps[0] : null;
  const error = invalid || (active?.state === "failed" ? active.detail : "");
  const notice = !error && active?.detail;
  const generate = async () => {
    setInvalid("");
    try { await workflow.single(node.id); }
    catch (err) { setInvalid(errorMessage(err)); }
  };
  const isImage = node.type === "imageGen";
  const isVideo = node.type === "videoGen";
  const isText = node.type === "textGen";
  const prompt = textOf(node.data.prompt);
  const durationSeconds = numberOf(node.data.durationSeconds, 5);
  const negativePrompt = textOf(node.data.negativePrompt);
  const aspectRatio = textOf(node.data.aspectRatio) || "16:9";
  const textProtocol = node.data.protocol === "anthropic" ? "anthropic" : "openai";
  const size = textOf(node.data.size) || IMAGE_SIZES[0];
  const route = directory && resolveModel(node, directory, providers);
  const capability = capabilityFor(node);
  const pinned = textOf(node.data.providerId);
  const modelEntries = providers.flatMap((provider) => provider.models.map((model) => ({
    providerId: provider.id, providerName: provider.displayName, model,
  })));
  const currentEntry = modelEntries.find((entry) => entry.providerId === route?.providerId && entry.model.id === route.model);
  const selector = !isVideo && <Select size="sm" className="max-w-36" aria-label="节点供应商"
    value={pinned} placeholder="供应商已移除" options={[
      { value: "", label: "跟随默认", description: directory?.providers.find((item) => item.id === directory.routes[capability])?.displayName },
      ...(directory?.providers ?? []).map((provider) => ({ value: provider.id, label: provider.displayName,
        description: provider[modelFields[capability]] || "可手动输入模型" })),
    ]} onChange={(providerId) => onPatchData(node.id, { providerId, model: "" })} />;
  return (
    <div
      className="large-ui canvas-ui absolute bottom-[68px] left-1/2 z-20 max-h-[50%] w-[min(640px,calc(100%-32px))] -translate-x-1/2 cursor-default select-text overflow-y-auto overscroll-contain rounded-xl border border-line bg-panel p-3 shadow-[var(--shadow-float)]"
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <div className="flex items-center gap-2">
        <div className="flex shrink-0 items-center gap-2">
          <SparklesIcon className="h-3.5 w-3.5 text-accent" />
          <span className="text-xs font-semibold text-fg">
            {isImage
              ? "Image generator / 图片生成"
              : isText
                ? "Text generator / 文本生成"
                : "Video generator / 视频生成"}
          </span>
        </div>
        <span className="ml-auto truncate text-xs text-fg-subtle">
          {connections > 0 && <span className="mr-2 text-accent" title="单步生成使用现有上游输入，运行工作流可重新生成整条链路">{connections} 路输入</span>}
          {route?.providerName} · {route?.model || "未配置模型"}
        </span>
        {isVideo && (
          <VideoPresetButton
            disabled={busy}
            providers={providers}
            value={{
              providerId: currentEntry?.providerId ?? "",
              model: currentEntry?.model.id ?? "",
              durationSeconds, aspectRatio,
            }}
            onApply={(value) => onPatchData(node.id, { ...value })}
          />
        )}
        <button
          type="button"
          className="canvas-tool -my-1 size-6"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "展开生成器" : "收起生成器"}
          title={collapsed ? "展开生成器" : "收起生成器"}
          onClick={() => setCollapsed(!collapsed)}
        >
          <ChevronDownIcon className={collapsed ? "size-4 rotate-180" : "size-4"} />
        </button>
      </div>

      <div hidden={collapsed}>
      <textarea
        className="textarea mt-2 block max-h-36 min-h-12 w-full text-[13px]"
        aria-label="生成提示词"
        rows={2}
        value={prompt}
        placeholder={
          isText
            ? "输入要生成的内容，例如：写一段 15 秒短片的分镜脚本…"
            : isImage
              ? "描述你想生成的图片，例如：一张干净的科技产品海报…"
              : "描述镜头运动与画面，例如：夜晚霓虹街道，镜头缓慢推进…"
        }
        onChange={(event) => onPatchData(node.id, { prompt: event.target.value })}
      />

      {isText ? (
        <div className="mt-2 flex items-center gap-2">
          <Select
            size="sm"
            className="max-w-36 shrink-0"
            value={textProtocol}
            aria-label="文本接口"
            options={[
              { value: "openai", label: "OpenAI 兼容" },
              { value: "anthropic", label: "Anthropic 兼容" },
            ]}
            onChange={(next) =>
              onPatchData(node.id, { protocol: next, providerId: "", model: "" })
            }
          />
          {selector}
          <input
            className="input h-8 min-w-0 flex-1 font-mono text-xs"
            value={textOf(node.data.model)}
            placeholder={route?.model || "填写文本模型"}
            aria-label="文本模型"
            onChange={(event) => onPatchData(node.id, { model: event.target.value })}
          />
          <Button
            variant="primary"
            size="sm"
            className="ml-auto"
            onClick={() => void generate()}
            disabled={busy}
          >
            {busy ? "生成中…" : "生成文本"}
          </Button>
        </div>
      ) : isImage ? (
        <div className="mt-2 flex items-center gap-2">
          {selector}
          <input
            className="input h-8 min-w-0 flex-1 font-mono text-xs"
            value={textOf(node.data.model)}
            placeholder={route?.model || "填写生图模型"}
            aria-label="生图模型"
            onChange={(event) => onPatchData(node.id, { model: event.target.value })}
          />
          <Select
            size="sm"
            className="max-w-32 shrink-0"
            value={size}
            aria-label="图片尺寸"
            options={IMAGE_SIZES.map((item) => ({
              value: item,
              label: item.replace("x", "×"),
            }))}
            onChange={(size) => onPatchData(node.id, { size })}
          />
          <Button
            variant="primary"
            size="sm"
            className="ml-auto"
            onClick={() => void generate()}
            disabled={busy}
          >
            {busy ? "生成中…" : "生成图片"}
          </Button>
        </div>
      ) : (
        <>
          <div className="mt-2 grid grid-cols-[minmax(0,1fr)_5.25rem_5.25rem_minmax(0,1fr)] gap-2">
            <Select
              size="sm"
              value={pinned ? pinned + "::" + textOf(node.data.model) : ""}
              placeholder="原模型已不可用"
              aria-label="视频模型"
              options={[
                { value: "", label: "跟随默认", description: providers[0]?.displayName },
                ...modelEntries.map((entry) => ({
                  value: entry.providerId + "::" + entry.model.id,
                  label: entry.model.label, description: entry.providerName,
                })),
              ]}
              onChange={(next) => {
                const item = modelEntries.find((entry) => entry.providerId + "::" + entry.model.id === next);
                onPatchData(node.id, { providerId: item?.providerId ?? "", model: item?.model.id ?? "" });
              }}
            />
            <Select
              size="sm"
              value={String(durationSeconds)}
              aria-label="视频时长"
              options={(currentEntry?.model.durations ?? [3, 5, 8, 10]).map((value) => ({
                value: String(value),
                label: `${value} 秒`,
              }))}
              onChange={(next) =>
                onPatchData(node.id, { durationSeconds: Number(next) })
              }
            />
            <Select
              size="sm"
              value={aspectRatio}
              aria-label="视频画幅"
              options={(currentEntry?.model.aspectRatios ?? [...ASPECT_RATIOS]).map(
                (ratio) => ({ value: ratio, label: ratio }),
              )}
              onChange={(next) => onPatchData(node.id, { aspectRatio: next })}
            />
            <input
              className="input h-8 min-w-0 text-xs"
              value={negativePrompt}
              placeholder="负向提示词（可选）"
              aria-label="负向提示词"
              onChange={(event) =>
                onPatchData(node.id, { negativePrompt: event.target.value })
              }
            />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-[11px] leading-relaxed text-fg-subtle">
              提交后进入任务队列，完成后自动加入素材库。
            </span>
            <Button
              variant="primary"
              size="sm"
              className="ml-auto shrink-0"
              onClick={() => void generate()}
              disabled={busy}
            >
              {busy ? "提交中…" : "提交生成任务"}
            </Button>
          </div>
        </>
      )}

      </div>
      {error ? (
        <div
          role="alert"
          className="mt-2 rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-xs leading-relaxed text-danger [overflow-wrap:anywhere]"
        >
          {error}
          <button
              type="button"
              className="ml-2 cursor-pointer underline underline-offset-2"
              onClick={() => setSection("settings")}
            >
              前往设置 →
          </button>
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 px-2.5 py-1.5 text-xs leading-relaxed text-success [overflow-wrap:anywhere]"
        >
          <span>{notice}</span>
          {!isText ? (
            <button
              type="button"
              className="shrink-0 cursor-pointer underline underline-offset-2"
              onClick={() => setSection(isVideo ? "jobs" : "assets")}
            >
              {isVideo ? "查看任务 →" : "查看素材 →"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
