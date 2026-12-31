import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../app/store";
import { batchApi } from "../../shared/bridge/batch";
import {
  gatewayApi,
  type GatewayDirectory,
  type GatewayModelOption,
  type GatewayPublicConfig,
  type GatewayTextResult,
  type ImageProgressEvent,
} from "../../shared/bridge/gateway";
import type { Asset } from "../../shared/bridge/assets";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Combobox } from "../../shared/ui/Combobox";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { Select } from "../../shared/ui/Select";
import { CheckIcon, RefreshIcon, InfoIcon } from "../../shared/ui/icons";

import { ProviderRouting } from "./ProviderRouting";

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
    <Field label={label} hint={options.length > 0 ? `${options.length} 个候选` : undefined}>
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
      className="mt-2 rounded-lg border border-danger/25 bg-danger/5 px-3 py-2 text-xs leading-5 wrap-anywhere text-danger"
    >
      {message}
    </div>
  );
}

function ProgressBar({ percent }: { percent: number | null }) {
  return (
    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-base" aria-hidden="true">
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

  const [directory, setDirectory] = useState<GatewayDirectory | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [config, setConfig] = useState<GatewayPublicConfig | null>(null);
  const [baseUrl, setBaseUrl] = useState("https://tokon.tech");
  const [apiKey, setApiKey] = useState("");
  const [textModelOpenai, setTextModelOpenai] = useState("");
  const [textModelAnthropic, setTextModelAnthropic] = useState("");
  const [imageApi, setImageApi] = useState<GatewayPublicConfig["imageApi"]>("async");
  const [imageModel, setImageModel] = useState("");
  const [videoModel, setVideoModel] = useState("");
  const [videoResolution, setVideoResolution] = useState("");
  const [videoApi, setVideoApi] = useState("auto");

  const [models, setModels] = useState<GatewayModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [feedbackAtModels, setFeedbackAtModels] = useState(false);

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
  const [videoBatch, setVideoBatch] = useState<{ id: string; name: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  const applyConfig = useCallback((next: GatewayPublicConfig) => {
    setConfig(next);
    setDisplayName(next.displayName);
    setDirectory((prev) => prev && ({ ...prev, providers: prev.providers.map((p) => p.id === next.id ? next : p) }));
    setBaseUrl(next.baseUrl);
    setTextModelOpenai(next.textModelOpenai);
    setTextModelAnthropic(next.textModelAnthropic);
    setImageModel(next.imageModel);
    setImageApi(next.imageApi);
    setVideoModel(next.videoModel);
    setVideoResolution(next.videoResolution);
    setVideoApi(next.videoApi || "auto");
  }, []);

  useEffect(() => {
    let disposed = false;
    gatewayApi
      .list()
      .then((next) => {
        if (disposed) return;
        setDirectory(next);
        applyConfig(next.providers[0]);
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
        if (!disposed && !event.requestId) setImageProgress(event);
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

  /** 保存配置；成功返回 null，失败返回错误消息（同时显示在配置区内）。 */
  const save = useCallback(
    async (forModels = false): Promise<string | null> => {
      setFeedbackAtModels(forModels);
      setNotice(null);
      setBusy("save");
      setError(null);
      try {
        const next = await gatewayApi.setConfig({
          id: config?.id, displayName,
          baseUrl,
          textModelOpenai,
          textModelAnthropic,
          imageModel, imageApi,
          videoModel,
          videoResolution,
          videoApi,
          apiKey: apiKey.trim() ? apiKey.trim() : null,
        });
        applyConfig(next);
        setApiKey("");
        setNotice("模型连接配置已保存");
        return null;
      } catch (err) {
        const message = errorMessage(err);
        setError(message);
        return message;
      } finally {
        setBusy(null);
      }
    },
    [
      config?.id, displayName,
      apiKey,
      applyConfig,
      baseUrl,
      imageModel, imageApi,
      textModelAnthropic,
      textModelOpenai,
      videoApi,
      videoModel,
      videoResolution,
    ],
  );

  const clearKey = async () => {
    setFeedbackAtModels(true);
    setNotice(null);
    setBusy("clear");
    setError(null);
    try {
      const next = await gatewayApi.setConfig({
        id: config?.id, displayName,
        baseUrl,
        textModelOpenai,
        textModelAnthropic,
        imageModel, imageApi,
        videoModel,
        videoResolution,
        videoApi,
        clearKey: true,
      });
      applyConfig(next);
      setApiKey("");
      setModels([]);
      setNotice("已从系统钥匙串移除 API Key");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const fetchModels = async () => {
    if ((await save(true)) !== null) return;
    setBusy("models");
    setNotice(null);
    setError(null);
    try {
      const list = await gatewayApi.fetchModels(config?.id);
      setModels(list);
      setNotice(`已从服务端获取 ${list.length} 个模型`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const testText = async (protocol: "openai" | "anthropic") => {
    const setProtocolError = protocol === "openai" ? setOpenaiError : setAnthropicError;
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
      const result = await gatewayApi.testText(protocol, model, textPrompt, config?.id);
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
      }, config?.id);
      setImageAssets(assets);
      setImageElapsedOnSuccessMs(Date.now() - startedAt);
      if (assets.length === 0) setImageError("服务端未返回图片，请查看任务状态。");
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
    setVideoBatch(null);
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
        providerId: config?.id,
        model: videoModel.trim(),
        promptLines: [{ prompt: videoPrompt.trim(), copies: 1 }],
        params: {
          durationSeconds: 5,
          aspectRatio: currentProject.aspectRatio,
        },
      });
      setVideoBatch({ id: detail.id, name: detail.name });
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

  const changed =
    Boolean(apiKey.trim()) ||
    (config &&
      (displayName !== config.displayName || baseUrl !== config.baseUrl ||
        textModelOpenai !== config.textModelOpenai ||
        textModelAnthropic !== config.textModelAnthropic ||
        imageModel !== config.imageModel || imageApi !== config.imageApi ||
        videoModel !== config.videoModel ||
        videoResolution !== config.videoResolution ||
        videoApi !== (config.videoApi || "auto")));
  const feedback = error ? (
    <span role="alert" className="text-danger wrap-anywhere">
      {error}
    </span>
  ) : notice ? (
    <span role="status" className="flex items-center gap-1.5 text-success">
      <CheckIcon className="size-3.5 shrink-0" />
      {notice}
    </span>
  ) : null;

  if (loading) {
    return (
      <div role="status" className="surface p-5 text-sm text-fg-muted">
        正在载入模型连接配置…
      </div>
    );
  }

  if (!directory || !config) return <InlineError message={error || "加载供应商失败"} />;

  return (
    <>
      <ProviderRouting directory={directory} selected={config} disabled={!!busy} changed={!!changed}
        onChange={(next, selected) => {
          setDirectory(next);
          if (selected.id === config.id) return;
          applyConfig(selected);
          setApiKey("");
          setModels([]);
          setError(null);
          setNotice(null);
          setOpenaiError(null);
          setAnthropicError(null);
          setImageError(null);
          setVideoError(null);
          setOpenaiResult(null);
          setAnthropicResult(null);
          setImageAssets([]);
          setVideoBatch(null);
        }} />
      <section className="surface">
        <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
          <h2 className="text-[15px] font-semibold">模型连接 · {config.displayName}</h2>
          <span
            className={`flex items-center gap-1.5 text-xs ${config?.hasKey ? "text-success" : "text-fg-subtle"}`}
          >
            <span className="size-1.5 rounded-full bg-current" />
            {config?.hasKey ? "API Key 已保存" : "尚未保存 API Key"}
          </span>
        </div>
        <fieldset
          disabled={busy === "save" || busy === "clear" || busy === "models"}
          onChange={() => {
            setNotice(null);
            setError(null);
          }}
          className="min-w-0 px-5 py-4"
        >
          <div className="grid grid-cols-[minmax(120px,1fr)_2fr_2fr] gap-4">
            <Field label="供应商名称">
              <input className="input" maxLength={60} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
            </Field>
            <Field
              label="Base URL"
              description="支持 OpenAI 和 Anthropic 兼容接口，自动处理末尾的 /v1。"
            >
              <input
                className="input font-mono text-xs"
                value={baseUrl}
                placeholder="https://tokon.tech"
                spellCheck={false}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  setModels([]);
                }}
              />
            </Field>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Field label="API Key" className="min-w-0 flex-1">
                  <input
                    type="password"
                    className="input font-mono text-xs"
                    value={apiKey}
                    autoComplete="off"
                    placeholder={
                      config?.hasKey
                        ? `已保存（${config.keyHint ?? "••••"}），留空保持不变`
                        : "sk-…"
                    }
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                </Field>
                {config?.hasKey && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="self-end mb-0.5 shrink-0 hover:text-danger"
                    onClick={() => setConfirmClear(true)}
                    disabled={busy !== null}
                  >
                    清除 Key
                  </Button>
                )}
              </div>
              <p className="field-hint mt-1.5">
                仅保存在系统钥匙串中，不会写入项目、数据库或日志。
              </p>
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-4">
            <h3 className="shrink-0 text-[13px] font-semibold">模型选择</h3>
            <div className="flex min-w-0 items-center gap-3 text-xs leading-5">
              {feedbackAtModels && feedback ? (
                feedback
              ) : (
                <span className="text-fg-subtle">只填需要的模型。获取列表时会保存配置。</span>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void fetchModels()}
                disabled={busy !== null}
              >
                <RefreshIcon className={busy === "models" ? "size-3.5 animate-spin" : "size-3.5"} />
                {busy === "models" ? "获取中…" : "从服务端获取模型列表"}
              </Button>
            </div>
          </div>
          <p className="mt-2 text-xs leading-5 text-fg-subtle">图片支持 OpenAI 兼容接口或异步任务，视频支持 Seedance 和 HappyWan。</p>
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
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
          <div className="mt-3 grid grid-cols-3 gap-4">
            <Field label="图片接口风格">
              <Select aria-label="图片接口风格" value={imageApi} options={[
                { value: "async", label: "异步图片任务", description: "/v1/images/generations/tasks" },
                { value: "openai", label: "OpenAI 兼容", description: "/v1/images/generations" },
              ]} onChange={(next) => setImageApi(next === "openai" ? "openai" : "async")} />
            </Field>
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
        </fieldset>
        <div className="flex items-center justify-between gap-4 rounded-b-xl border-t border-line bg-base/50 px-5 py-3">
          <div className="min-w-0 text-xs leading-5 wrap-anywhere">
            {!feedbackAtModels && feedback && (error || !changed) ? (
              feedback
            ) : changed ? (
              <span className="text-accent">有未保存的更改</span>
            ) : (
              <span className="text-fg-subtle">模型配置对本机所有项目生效。</span>
            )}
          </div>
          <Button variant="primary" onClick={() => void save()} disabled={busy !== null}>
            {busy === "save" ? "保存中…" : "保存配置"}
          </Button>
        </div>
      </section>

      <section className="surface px-5 py-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-[15px] font-semibold">调用测试</h2>
          <p className="flex items-center gap-1.5 text-xs text-fg-muted">
            <InfoIcon className="size-3.5" />
            测试「{config.displayName}」，会先保存配置，调用可能计费。
          </p>
        </div>
        <div className="mt-4 flex items-end gap-2">
          <Field label="文本测试提示词" className="min-w-0 flex-1">
            <input
              className="input"
              value={textPrompt}
              onChange={(event) => setTextPrompt(event.target.value)}
            />
          </Field>
          <Button
            onClick={() => void testText("openai")}
            disabled={busy !== null || !textModelOpenai.trim()}
          >
            {busy === "openai" ? "调用中…" : "测试 OpenAI 文本"}
          </Button>
          <Button
            onClick={() => void testText("anthropic")}
            disabled={busy !== null || !textModelAnthropic.trim()}
          >
            {busy === "anthropic" ? "调用中…" : "测试 Anthropic 文本"}
          </Button>
        </div>
        {openaiError && <InlineError message={openaiError} />}
        {anthropicError && <InlineError message={anthropicError} />}
        {(
          [
            ["OpenAI", openaiResult],
            ["Anthropic", anthropicResult],
          ] as const
        ).map(
          ([protocol, result]) =>
            result && (
              <div
                key={protocol}
                role="status"
                className="mt-3 rounded-lg bg-success/5 px-3 py-2.5 text-xs leading-5 wrap-anywhere text-fg-muted"
              >
                <div className="meta-text num text-success">
                  {protocol} · {result.model} · {result.latencyMs}ms
                </div>
                <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap">{result.reply}</p>
              </div>
            ),
        )}
        {!currentProject && (
          <p className="mt-4 rounded-lg bg-accent/[0.06] px-3 py-2 text-xs text-accent">
            请先打开项目，再测试图片和视频生成。结果会保存到该项目的素材库。
          </p>
        )}
        <div className="mt-4 grid grid-cols-2 gap-4 border-t border-line pt-4">
          <div className="min-w-0">
            <Field label="生图测试提示词">
              <input
                className="input"
                value={imagePrompt}
                onChange={(event) => setImagePrompt(event.target.value)}
              />
            </Field>
            <Button
              size="sm"
              className="mt-3"
              onClick={() => void generateImage()}
              disabled={
                busy !== null || !imageModel.trim() || !imagePrompt.trim() || !currentProject
              }
            >
              {busy === "image" ? imageStageLabel(imageProgress) : "测试生图（会计费）"}
            </Button>
            {busy === "image" ? (
              <div
                role="status"
                aria-live="polite"
                className="mt-2 rounded-lg border border-line bg-panel/60 px-3 py-2.5"
              >
                <div className="flex items-center gap-2 text-xs text-fg-muted">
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
                    任务 ID · {imageProgress.taskId}
                  </div>
                ) : null}
              </div>
            ) : null}
            {imageError && <InlineError message={imageError} />}
            {imageAssets.length > 0 && (
              <div role="status" className="mt-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-success">
                  <CheckIcon className="size-3.5" />
                  已生成 {imageAssets.length} 张图片并加入素材库
                  {imageElapsedOnSuccessMs != null && (
                    <span className="meta-text num text-fg-subtle">
                      用时 {formatElapsed(imageElapsedOnSuccessMs)}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {imageAssets.map((asset) => (
                    <div
                      key={asset.id}
                      className="w-32 overflow-hidden rounded-lg border border-line bg-panel"
                    >
                      <AssetThumbnail
                        asset={asset}
                        className="h-20 w-full bg-base align-middle text-xs text-fg-subtle"
                        fallback="图片"
                      />
                      <div
                        className="meta-text truncate px-1.5 py-1 text-fg-subtle"
                        title={asset.name}
                      >
                        {asset.name}
                      </div>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="cursor-pointer text-xs text-accent hover:underline"
                  onClick={() => setSection("assets")}
                >
                  查看素材库 →
                </button>
              </div>
            )}
          </div>
          <div className="min-w-0">
            <Field label="视频测试提示词">
              <input
                className="input"
                value={videoPrompt}
                onChange={(event) => setVideoPrompt(event.target.value)}
              />
            </Field>
            <Button
              size="sm"
              className="mt-3"
              onClick={() => void submitVideoTest()}
              disabled={
                busy !== null || !videoModel.trim() || !videoPrompt.trim() || !currentProject
              }
            >
              {busy === "video" ? "提交中…" : "提交测试视频任务（会计费）"}
            </Button>
            {videoError && <InlineError message={videoError} />}
            {videoBatch && (
              <div
                role="status"
                className="mt-3 rounded-lg bg-success/5 px-3 py-2.5 text-xs leading-5 text-fg-muted"
              >
                <p>已提交 1 个视频任务到批次「{videoBatch.name}」，完成后会自动下载。</p>
                <button
                  type="button"
                  className="mt-1 cursor-pointer text-accent hover:underline"
                  onClick={() => setSection("jobs", videoBatch.id)}
                >
                  查看任务进度 →
                </button>
              </div>
            )}
          </div>
        </div>
      </section>
      <Dialog
        open={confirmClear}
        title="清除 API Key"
        onClose={() => setConfirmClear(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmClear(false)}>
              取消
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmClear(false);
                void clearKey();
              }}
            >
              确认清除
            </Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-fg-muted">
          此操作会保存当前模型设置，并从本机钥匙串中移除 API
          Key。使用「{config.displayName}」的任务需重新配置密钥。
        </p>
      </Dialog>
    </>
  );
}
