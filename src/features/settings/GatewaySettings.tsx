import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../app/store";
import { batchApi } from "../../shared/bridge/batch";
import {
  gatewayApi,
  type GatewayModelOption,
  type GatewayPublicConfig,
  type GatewayTextResult,
  type ImageProgressEvent,
} from "../../shared/bridge/gateway";
import type { Asset } from "../../shared/bridge/assets";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Combobox } from "../../shared/ui/Combobox";
import { Field, FieldLabel } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import {
  CheckIcon,
  RefreshIcon,
  SparklesIcon,
} from "../../shared/ui/icons";

const KIND_LABELS: Record<string, string> = {
  "text-openai": "OpenAI 文本",
  "text-anthropic": "Anthropic 文本",
  image: "生图",
  video: "生视频",
};

const RESOLUTIONS = ["", "480p", "720p", "1080p"];

function ModelInput({
  label,
  value,
  onChange,
  options,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: GatewayModelOption[];
  placeholder: string;
}) {
  const comboboxOptions = useMemo(
    () =>
      options.map((option) => ({
        value: option.id,
        label: option.id,
        description: KIND_LABELS[option.kind] ?? option.kind,
      })),
    [options],
  );

  return (
    <Field label={label}>
      <Combobox
        aria-label={label}
        value={value}
        onChange={onChange}
        options={comboboxOptions}
        placeholder={placeholder}
        emptyText="暂无候选模型，请先点击「从服务端获取模型列表」"
      />
    </Field>
  );
}

function InlineError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="mt-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-[11px] leading-relaxed text-danger"
    >
      {message}
    </div>
  );
}

function ProgressBar({ percent }: { percent: number | null }) {
  return (
    <div
      className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-base"
      aria-hidden="true"
    >
      {percent != null ? (
        <span
          className="block h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
          style={{ width: `${Math.max(2, Math.min(100, percent))}%` }}
        />
      ) : (
        <span className="block h-full w-1/3 animate-pulse rounded-full bg-accent/60" />
      )}
    </div>
  );
}

function imageStageLabel(progress: ImageProgressEvent | null): string {
  switch (progress?.stage) {
    case "submitting":
      return "提交中…";
    case "downloading":
      return "下载结果…";
    case "saving":
      return "保存中…";
    default:
      return "生成中…";
  }
}

function imageProgressPercent(progress: ImageProgressEvent | null): number | null {
  if (!progress) return null;
  if (progress.stage === "polling" && typeof progress.progress === "number") {
    return Math.max(0, Math.min(1, progress.progress)) * 100;
  }
  if (progress.stage === "downloading") {
    if (typeof progress.percent === "number") return progress.percent;
    if (
      typeof progress.downloadedBytes === "number" &&
      typeof progress.totalBytes === "number" &&
      progress.totalBytes > 0
    ) {
      return (progress.downloadedBytes / progress.totalBytes) * 100;
    }
  }
  return null;
}

function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function GatewaySettings() {
  const currentProject = useAppStore((state) => state.currentProject);
  const setSection = useAppStore((state) => state.setSection);

  const [config, setConfig] = useState<GatewayPublicConfig | null>(null);
  const [baseUrl, setBaseUrl] = useState("https://tokon.tech");
  const [apiKey, setApiKey] = useState("");
  const [textModelOpenai, setTextModelOpenai] = useState("");
  const [textModelAnthropic, setTextModelAnthropic] = useState("");
  const [imageModel, setImageModel] = useState("");
  const [videoModel, setVideoModel] = useState("");
  const [videoResolution, setVideoResolution] = useState("");
  const [videoApi, setVideoApi] = useState("auto");

  const [models, setModels] = useState<GatewayModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [textPrompt, setTextPrompt] = useState("用一句话介绍你自己");
  const [openaiResult, setOpenaiResult] = useState<GatewayTextResult | null>(null);
  const [anthropicResult, setAnthropicResult] = useState<GatewayTextResult | null>(null);
  const [openaiError, setOpenaiError] = useState<string | null>(null);
  const [anthropicError, setAnthropicError] = useState<string | null>(null);
  const [imagePrompt, setImagePrompt] = useState("一张干净的科技产品海报，极简构图");
  const [imageAssets, setImageAssets] = useState<Asset[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageProgress, setImageProgress] = useState<ImageProgressEvent | null>(null);
  const [imageStartedAt, setImageStartedAt] = useState<number | null>(null);
  const [imageElapsedMs, setImageElapsedMs] = useState(0);
  const [imageElapsedOnSuccessMs, setImageElapsedOnSuccessMs] = useState<number | null>(null);
  const [videoPrompt, setVideoPrompt] = useState("夜晚霓虹街道，镜头缓慢推进，电影感光影");
  const [videoSubmitted, setVideoSubmitted] = useState<string | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);

  const applyConfig = useCallback((next: GatewayPublicConfig) => {
    setConfig(next);
    setBaseUrl(next.baseUrl);
    setTextModelOpenai(next.textModelOpenai);
    setTextModelAnthropic(next.textModelAnthropic);
    setImageModel(next.imageModel);
    setVideoModel(next.videoModel);
    setVideoResolution(next.videoResolution);
    setVideoApi(next.videoApi || "auto");
  }, []);

  useEffect(() => {
    let disposed = false;
    gatewayApi
      .getConfig()
      .then((next) => {
        if (!disposed) applyConfig(next);
      })
      .catch((err) => {
        if (!disposed) setError(errorMessage(err));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [applyConfig]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    gatewayApi
      .onImageProgress((event) => {
        if (!disposed) setImageProgress(event);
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
  }, []);

  useEffect(() => {
    if (imageStartedAt === null) return;
    setImageElapsedMs(0);
    const timer = window.setInterval(() => {
      setImageElapsedMs(Date.now() - imageStartedAt);
    }, 200);
    return () => window.clearInterval(timer);
  }, [imageStartedAt]);

  /** 保存配置；成功返回 null，失败返回错误消息（同时写入全局错误横幅）。 */
  const save = useCallback(async (): Promise<string | null> => {
    setBusy("save");
    setError(null);
    try {
      const next = await gatewayApi.setConfig({
        baseUrl,
        textModelOpenai,
        textModelAnthropic,
        imageModel,
        videoModel,
        videoResolution,
        videoApi,
        apiKey: apiKey.trim() ? apiKey.trim() : null,
      });
      applyConfig(next);
      setApiKey("");
      setNotice("模型连接配置已保存（API Key 已写入系统钥匙串）");
      return null;
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      return message;
    } finally {
      setBusy(null);
    }
  }, [
    apiKey,
    applyConfig,
    baseUrl,
    imageModel,
    textModelAnthropic,
    textModelOpenai,
    videoApi,
    videoModel,
    videoResolution,
  ]);

  const clearKey = async () => {
    setBusy("clear");
    setError(null);
    try {
      const next = await gatewayApi.setConfig({
        baseUrl,
        textModelOpenai,
        textModelAnthropic,
        imageModel,
        videoModel,
        videoResolution,
        videoApi,
        clearKey: true,
      });
      applyConfig(next);
      setNotice("已从系统钥匙串移除 API Key");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const fetchModels = async () => {
    if ((await save()) !== null) return;
    setBusy("models");
    setError(null);
    try {
      const list = await gatewayApi.fetchModels();
      setModels(list);
      setNotice(`已从服务端获取 ${list.length} 个模型`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const testText = async (protocol: "openai" | "anthropic") => {
    const setProtocolError =
      protocol === "openai" ? setOpenaiError : setAnthropicError;
    setProtocolError(null);
    if (protocol === "openai") setOpenaiResult(null);
    else setAnthropicResult(null);
    const saveError = await save();
    if (saveError) {
      setProtocolError(saveError);
      return;
    }
    setBusy(protocol);
    setError(null);
    try {
      const model = protocol === "openai" ? textModelOpenai : textModelAnthropic;
      const result = await gatewayApi.testText(protocol, model, textPrompt);
      if (protocol === "openai") setOpenaiResult(result);
      else setAnthropicResult(result);
    } catch (err) {
      setProtocolError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const generateImage = async () => {
    setImageError(null);
    setImageAssets([]);
    setImageElapsedOnSuccessMs(null);
    if (!currentProject) {
      setImageError("请先打开一个项目");
      return;
    }
    const saveError = await save();
    if (saveError) {
      setImageError(saveError);
      return;
    }
    setBusy("image");
    setError(null);
    setImageProgress({ stage: "submitting", message: "正在提交生图任务…" });
    const startedAt = Date.now();
    setImageStartedAt(startedAt);
    try {
      const assets = await gatewayApi.generateImage(currentProject.id, {
        prompt: imagePrompt,
        model: imageModel || null,
      });
      setImageAssets(assets);
      setImageElapsedOnSuccessMs(Date.now() - startedAt);
      setNotice(`生图成功，已生成 ${assets.length} 张图片并加入素材库`);
    } catch (err) {
      setImageError(errorMessage(err));
    } finally {
      setBusy(null);
      setImageStartedAt(null);
      setImageProgress(null);
    }
  };

  const submitVideoTest = async () => {
    setVideoError(null);
    setVideoSubmitted(null);
    if (!currentProject) {
      setVideoError("请先打开一个项目");
      return;
    }
    if (!videoModel.trim()) {
      setVideoError("请先填写生视频模型");
      return;
    }
    const saveError = await save();
    if (saveError) {
      setVideoError(saveError);
      return;
    }
    setBusy("video");
    setError(null);
    try {
      const detail = await batchApi.create(currentProject.id, {
        name: "连接测试 · 视频生成",
        providerId: "tokon",
        model: videoModel.trim(),
        promptLines: [{ prompt: videoPrompt.trim(), copies: 1 }],
        params: {
          durationSeconds: 5,
          aspectRatio: currentProject.aspectRatio,
        },
      });
      setVideoSubmitted(
        `已提交 1 个视频任务（批次「${detail.name}」），任务将进入队列并自动下载结果。`,
      );
    } catch (err) {
      setVideoError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const modelOptions = useMemo(() => {
    const forKind = (kind: string) => models.filter((model) => model.kind === kind);
    return {
      openai: forKind("text-openai"),
      anthropic: forKind("text-anthropic"),
      image: forKind("image"),
      video: forKind("video"),
    };
  }, [models]);

  return (
    <section data-reveal className="rounded-2xl border border-line bg-panel p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold tracking-tight text-fg">
            模型连接 · Tokon 中转站
          </h3>
          <p className="mt-1 text-xs text-fg-muted">
            填写 Base URL 与 API Key 后，可调用生图、生视频模型，以及 OpenAI / Anthropic 兼容的文本模型。
          </p>
        </div>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-raised text-accent">
          <SparklesIcon className="h-4 w-4" />
        </div>
      </div>

      {loading ? (
        <div className="mt-6 text-xs text-fg-subtle">正在载入模型连接配置…</div>
      ) : (
        <div className="mt-5 space-y-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field
                label="Base URL"
                description={
                  <>
                    OpenAI 兼容接口：<code className="font-mono">{"{Base URL}"}/v1</code>；Anthropic
                    兼容接口：<code className="font-mono">{"{Base URL}"}/v1/messages</code>
                    。填入带 <code className="font-mono">/v1</code> 的地址会自动规范化。
                  </>
                }
              >
                <input
                  className="input font-mono text-xs"
                  value={baseUrl}
                  placeholder="https://tokon.tech"
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
              </Field>
            </div>

            <div className="sm:col-span-2">
              <Field
                label="API Key"
                description="API Key 仅保存在操作系统钥匙串中，不会写入 SQLite、项目文件或日志。"
              >
                <div className="flex gap-2">
                  <input
                    type="password"
                    className="input flex-1 font-mono text-xs"
                    value={apiKey}
                    autoComplete="off"
                    placeholder={
                      config?.hasKey
                        ? `已保存（${config.keyHint ?? "••••"}），留空保持不变`
                        : "sk-…"
                    }
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                  {config?.hasKey ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-10 shrink-0"
                      onClick={() => void clearKey()}
                      disabled={busy !== null}
                    >
                      清除 Key
                    </Button>
                  ) : null}
                </div>
              </Field>
            </div>
          </div>

          <div className="rounded-xl border border-line bg-base/50 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="eyebrow">Models / 模型选择</div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void fetchModels()}
                disabled={busy !== null}
              >
                <RefreshIcon className="h-3.5 w-3.5" />
                {busy === "models" ? "获取中…" : "从服务端获取模型列表"}
              </Button>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <ModelInput
                label="文本模型（OpenAI 接口）"
                value={textModelOpenai}
                onChange={setTextModelOpenai}
                options={modelOptions.openai}
                placeholder="例如：gpt-5.4-mini"
              />
              <ModelInput
                label="文本模型（Anthropic 接口）"
                value={textModelAnthropic}
                onChange={setTextModelAnthropic}
                options={modelOptions.anthropic}
                placeholder="例如：claude-sonnet-4-5"
              />
              <ModelInput
                label="生图模型"
                value={imageModel}
                onChange={setImageModel}
                options={modelOptions.image}
                placeholder="例如：gpt-image-2"
              />
              <ModelInput
                label="生视频模型"
                value={videoModel}
                onChange={setVideoModel}
                options={modelOptions.video}
                placeholder="例如：doubao-seedance-2.0"
              />
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="视频分辨率" hint="可选">
                <Select
                  aria-label="视频分辨率"
                  value={videoResolution}
                  options={RESOLUTIONS.map((item) => ({
                    value: item,
                    label: item || "模型默认",
                  }))}
                  onChange={setVideoResolution}
                />
              </Field>
              <Field label="视频接口风格">
                <Select
                  aria-label="视频接口风格"
                  value={videoApi}
                  options={[
                    { value: "auto", label: "自动（按模型名判断）" },
                    {
                      value: "seedance",
                      label: "Seedance",
                      description: "/api/v3/contents/generations/tasks",
                    },
                    {
                      value: "happywan",
                      label: "HappyWan",
                      description: "百炼兼容接口",
                    },
                  ]}
                  onChange={setVideoApi}
                />
              </Field>
            </div>
            {models.length > 0 ? (
              <p className="meta-text num mt-3 text-fg-subtle">
                已获取 {models.length} 个模型：生视频 {modelOptions.video.length} · 生图{" "}
                {modelOptions.image.length} · OpenAI 文本 {modelOptions.openai.length} · Anthropic 文本{" "}
                {modelOptions.anthropic.length}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => void save()}
              disabled={busy !== null}
            >
              {busy === "save" ? "保存中…" : "保存配置"}
            </Button>
            <span className="meta-text text-fg-subtle">
              {config?.hasKey ? "钥匙串中已有 API Key" : "尚未保存 API Key"}
            </span>
          </div>

          <div className="rounded-xl border border-line bg-base/50 p-4">
            <div className="eyebrow">Connectivity tests / 调用测试</div>
            <Field label="文本测试提示词" className="mt-3">
              <input
                className="input"
                value={textPrompt}
                onChange={(event) => setTextPrompt(event.target.value)}
              />
            </Field>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void testText("openai")}
                disabled={busy !== null || !textModelOpenai.trim()}
              >
                {busy === "openai" ? "调用中…" : "测试 OpenAI 文本"}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void testText("anthropic")}
                disabled={busy !== null || !textModelAnthropic.trim()}
              >
                {busy === "anthropic" ? "调用中…" : "测试 Anthropic 文本"}
              </Button>
            </div>
            {openaiError ? <InlineError message={openaiError} /> : null}
            {anthropicError ? <InlineError message={anthropicError} /> : null}
            {openaiResult ? (
              <div className="mt-3 rounded-lg border border-success/30 bg-success/5 px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
                <div className="meta-text num text-success">
                  OpenAI · {openaiResult.model} · {openaiResult.latencyMs}ms
                </div>
                <p className="mt-1 whitespace-pre-wrap">{openaiResult.reply}</p>
              </div>
            ) : null}
            {anthropicResult ? (
              <div className="mt-3 rounded-lg border border-success/30 bg-success/5 px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
                <div className="meta-text num text-success">
                  Anthropic · {anthropicResult.model} · {anthropicResult.latencyMs}ms
                </div>
                <p className="mt-1 whitespace-pre-wrap">{anthropicResult.reply}</p>
              </div>
            ) : null}

            <div className="mt-4 grid grid-cols-1 gap-3 border-t border-line pt-4 sm:grid-cols-2">
              <div>
                <FieldLabel>生图测试提示词</FieldLabel>
                <input
                  className="input mt-2"
                  value={imagePrompt}
                  onChange={(event) => setImagePrompt(event.target.value)}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  onClick={() => void generateImage()}
                  disabled={busy !== null || !imageModel.trim() || !currentProject}
                >
                  {busy === "image"
                    ? imageStageLabel(imageProgress)
                    : "测试生图（会计费）"}
                </Button>
                {busy === "image" ? (
                  <div
                    role="status"
                    aria-live="polite"
                    className="mt-2 rounded-lg border border-line bg-panel/60 px-3 py-2.5"
                  >
                    <div className="flex items-center gap-2 text-[11px] text-fg-muted">
                      <span className="relative flex h-2 w-2 shrink-0">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent/60" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
                      </span>
                      <span className="min-w-0 flex-1 leading-relaxed">
                        {imageProgress?.message ?? "正在提交生图任务…"}
                      </span>
                      <span className="meta-text num shrink-0 text-fg-subtle">
                        {formatElapsed(imageElapsedMs)}
                      </span>
                    </div>
                    <ProgressBar percent={imageProgressPercent(imageProgress)} />
                    {imageProgress?.taskId ? (
                      <div className="meta-text mt-1.5 truncate text-fg-subtle">
                        task_id · {imageProgress.taskId}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {imageError ? <InlineError message={imageError} /> : null}
                {imageAssets.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-success">
                      <span className="inline-flex items-center gap-1">
                        <CheckIcon className="h-3.5 w-3.5" />
                        已保存到素材库 · {imageAssets.length} 张
                      </span>
                      {imageElapsedOnSuccessMs != null ? (
                        <span className="meta-text num text-fg-subtle">
                          用时 {formatElapsed(imageElapsedOnSuccessMs)}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {imageAssets.map((asset) => (
                        <div
                          key={asset.id}
                          className="w-32 overflow-hidden rounded-lg border border-line bg-panel"
                        >
                          {asset.thumbnailDataUrl ? (
                            <img
                              src={asset.thumbnailDataUrl}
                              alt={asset.name}
                              className="h-20 w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-20 items-center justify-center bg-base text-[11px] text-fg-subtle">
                              图片
                            </div>
                          )}
                          <div className="meta-text truncate px-1.5 py-1 text-fg-subtle">
                            {asset.name}
                          </div>
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="cursor-pointer text-[11px] text-accent underline underline-offset-2"
                      onClick={() => setSection("assets")}
                    >
                      查看素材库 →
                    </button>
                  </div>
                ) : null}
              </div>
              <div>
                <FieldLabel>视频测试提示词</FieldLabel>
                <input
                  className="input mt-2"
                  value={videoPrompt}
                  onChange={(event) => setVideoPrompt(event.target.value)}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  onClick={() => void submitVideoTest()}
                  disabled={busy !== null || !videoModel.trim() || !currentProject}
                >
                  {busy === "video" ? "提交中…" : "提交测试视频任务（会计费）"}
                </Button>
                {videoError ? <InlineError message={videoError} /> : null}
                {videoSubmitted ? (
                  <div className="mt-2 rounded-lg border border-success/30 bg-success/5 px-3 py-2 text-[11px] leading-relaxed text-fg-muted">
                    <div>{videoSubmitted}</div>
                    <button
                      type="button"
                      className="mt-1 cursor-pointer text-success underline underline-offset-2"
                      onClick={() => setSection("jobs")}
                    >
                      查看任务进度 →
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs leading-relaxed text-danger"
            >
              {error}
            </div>
          ) : null}
          {notice ? (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-success/40 bg-success/10 px-4 py-2.5 text-xs text-success"
            >
              <CheckIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{notice}</span>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
