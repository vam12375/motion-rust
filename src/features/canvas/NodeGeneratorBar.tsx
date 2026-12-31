import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../app/store";
import type { Asset } from "../../shared/bridge/assets";
import { batchApi } from "../../shared/bridge/batch";
import { gatewayApi } from "../../shared/bridge/gateway";
import type { ProviderInfo } from "../../shared/bridge/jobs";
import { ASPECT_RATIOS } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Select } from "../../shared/ui/Select";
import { ChevronDownIcon, SparklesIcon } from "../../shared/ui/icons";

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

const IMAGE_SIZES = [
  "1024x1024",
  "1280x720",
  "720x1280",
  "1024x1536",
  "1536x1024",
];

/**
 * 选中 imageGen / videoGen 节点时出现在画布底部的轻量生成器。
 * 图片节点直接调用真实生图模型并把结果回填到节点；文本节点调用 OpenAI / Anthropic 文本模型；
 * 视频节点创建 1 个生成任务进入队列。
 */
export function NodeGeneratorBar({
  projectId,
  node,
  providers,
  onPatchData,
  onAssetCreated,
  beforeCreate,
}: {
  projectId: string;
  node: { id: string; type: string; data: Record<string, unknown> } | null;
  providers: ProviderInfo[];
  onPatchData: (id: string, patch: Record<string, unknown>) => void;
  onAssetCreated?: (asset: Asset) => void;
  /** 提交任务前刷新画布持久化，确保回填目标节点已落库。 */
  beforeCreate?: () => Promise<void> | void;
}) {
  const setSection = useAppStore((state) => state.setSection);
  const kind = node?.type ?? "";
  const isImage = kind === "imageGen";
  const isVideo = kind === "videoGen";
  const isText = kind === "textGen";
  const visible = Boolean(node && (isImage || isVideo || isText));

  const [gatewayImageModel, setGatewayImageModel] = useState("");
  const [gatewayTextOpenai, setGatewayTextOpenai] = useState("");
  const [gatewayTextAnthropic, setGatewayTextAnthropic] = useState("");
  const [size, setSize] = useState("1024x1024");
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setCollapsed(false);
    setError(null);
    setNotice(null);
  }, [node?.id]);

  useEffect(() => {
    if (!visible || !(isImage || isText)) return;
    let disposed = false;
    gatewayApi
      .getConfig()
      .then((config) => {
        if (disposed) return;
        setGatewayImageModel(config.imageModel);
        setGatewayTextOpenai(config.textModelOpenai);
        setGatewayTextAnthropic(config.textModelAnthropic);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [visible, isImage, isText, projectId]);

  const modelEntries = useMemo(
    () =>
      providers.flatMap((provider) =>
        provider.models.map((model) => ({
          providerId: provider.id,
          providerName: provider.displayName,
          model,
        })),
      ),
    [providers],
  );

  if (!node || !visible) return null;

  const prompt = textOf(node.data.prompt);
  const durationSeconds = numberOf(node.data.durationSeconds, 5);
  const negativePrompt = textOf(node.data.negativePrompt);
  const aspectRatio = textOf(node.data.aspectRatio) || "16:9";

  const currentProviderId = textOf(node.data.providerId) || modelEntries[0]?.providerId || "";
  const currentModelId = textOf(node.data.model) || modelEntries[0]?.model.id || "";
  const currentEntry =
    modelEntries.find(
      (entry) =>
        entry.providerId === currentProviderId && entry.model.id === currentModelId,
    ) ?? modelEntries[0];
  const effectiveImageModel =
    textOf(node.data.model).trim() || gatewayImageModel.trim();
  const textProtocol = textOf(node.data.protocol) === "anthropic" ? "anthropic" : "openai";
  const effectiveTextModel =
    textOf(node.data.model).trim() ||
    (textProtocol === "anthropic" ? gatewayTextAnthropic : gatewayTextOpenai).trim();

  const generateImage = async () => {
    if (!prompt.trim()) {
      setError("请先填写生图提示词");
      return;
    }
    if (!effectiveImageModel) {
      setError("请先填写生图模型（可在「设置 → 模型连接」配置默认生图模型）");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const assets = await gatewayApi.generateImage(projectId, {
        prompt: prompt.trim(),
        model: effectiveImageModel,
        size,
        n: 1,
      });
      const asset = assets[0];
      if (!asset) {
        setNotice("生成完成，但服务商没有返回图片");
        return;
      }
      const existingHistory = Array.isArray(node.data.history)
        ? (node.data.history as unknown[])
        : [];
      onPatchData(node.id, {
        prompt: prompt.trim(),
        model: effectiveImageModel,
        assetId: asset.id,
        name: asset.name,
        history: [
          ...existingHistory,
          { assetId: asset.id, name: asset.name, createdAt: new Date().toISOString() },
        ].slice(-8),
      });
      onAssetCreated?.(asset);
      setNotice(`已生成图片「${asset.name}」并加入素材库`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const generateText = async () => {
    if (!prompt.trim()) {
      setError("请先填写提示词");
      return;
    }
    if (!effectiveTextModel) {
      setError(
        textProtocol === "anthropic"
          ? "请先填写 Anthropic 文本模型（可在「设置 → 模型连接」配置）"
          : "请先填写 OpenAI 文本模型（可在「设置 → 模型连接」配置）",
      );
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await gatewayApi.testText(
        textProtocol,
        effectiveTextModel,
        prompt.trim(),
      );
      const existingHistory = Array.isArray(node.data.history)
        ? (node.data.history as unknown[])
        : [];
      onPatchData(node.id, {
        prompt: prompt.trim(),
        protocol: textProtocol,
        model: effectiveTextModel,
        result: result.reply,
        latencyMs: result.latencyMs,
        history: [
          ...existingHistory,
          {
            prompt: prompt.trim(),
            result: result.reply,
            protocol: textProtocol,
            model: effectiveTextModel,
            createdAt: new Date().toISOString(),
          },
        ].slice(-8),
      });
      setNotice(`已生成文本（${result.model} · ${result.latencyMs}ms）`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitVideo = async () => {
    if (!prompt.trim()) {
      setError("请先填写提示词");
      return;
    }
    if (!currentEntry) {
      setError("尚未配置视频模型：请先在「设置 → 模型连接」填写 Tokon Base URL、API Key 与生视频模型");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await beforeCreate?.();
      const detail = await batchApi.create(projectId, {
        name: `画布生成 · ${prompt.trim().slice(0, 24)}`,
        providerId: currentEntry.providerId,
        model: currentEntry.model.id,
        promptLines: [
          {
            prompt: prompt.trim(),
            copies: 1,
            negativePrompt: negativePrompt.trim(),
            durationSeconds,
            canvasNodeId: node.id,
          },
        ],
        params: { durationSeconds, aspectRatio },
      });
      onPatchData(node.id, {
        providerId: currentEntry.providerId,
        model: currentEntry.model.id,
        durationSeconds,
        aspectRatio,
        negativePrompt,
      });
      setNotice(`已提交 1 个视频任务（批次「${detail.name}」），进入队列处理。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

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
          {isText ? effectiveTextModel || "未选择模型" : isImage ? effectiveImageModel || "未选择模型" : currentEntry?.providerName || "尚未配置视频模型"}
        </span>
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
              onPatchData(node.id, { protocol: next, model: "" })
            }
          />
          <input
            className="input h-8 min-w-0 flex-1 font-mono text-xs"
            value={
              textOf(node.data.model) ||
              (textProtocol === "anthropic" ? gatewayTextAnthropic : gatewayTextOpenai)
            }
            placeholder={
              textProtocol === "anthropic" ? "例如 claude-sonnet-4-5" : "例如 gpt-5.4-mini"
            }
            aria-label="文本模型"
            onChange={(event) => onPatchData(node.id, { model: event.target.value })}
          />
          <Button
            variant="primary"
            size="sm"
            className="ml-auto"
            onClick={() => void generateText()}
            disabled={busy}
          >
            {busy ? "生成中…" : "生成文本"}
          </Button>
        </div>
      ) : isImage ? (
        <div className="mt-2 flex items-center gap-2">
          <input
            className="input h-8 min-w-0 flex-1 font-mono text-xs"
            value={textOf(node.data.model) || gatewayImageModel}
            placeholder="生图模型，例如 gpt-image-2"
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
            onChange={setSize}
          />
          <Button
            variant="primary"
            size="sm"
            className="ml-auto"
            onClick={() => void generateImage()}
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
              value={
                currentEntry
                  ? `${currentEntry.providerId}::${currentEntry.model.id}`
                  : ""
              }
              placeholder="请先在设置中配置视频模型"
              aria-label="视频模型"
              options={modelEntries.map((entry) => ({
                value: `${entry.providerId}::${entry.model.id}`,
                label: entry.model.label,
                description: entry.model.id,
              }))}
              onChange={(next) => {
                const [providerId, model] = next.split("::");
                if (providerId && model) onPatchData(node.id, { providerId, model });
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
              onClick={() => void submitVideo()}
              disabled={busy || modelEntries.length === 0}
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
          {isImage || isText ? (
            <button
              type="button"
              className="ml-2 cursor-pointer underline underline-offset-2"
              onClick={() => setSection("settings")}
            >
              前往设置 →
            </button>
          ) : null}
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
