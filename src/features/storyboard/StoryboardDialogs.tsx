import { useEffect, useState } from "react";
import type { ProviderInfo } from "../../shared/bridge/jobs";
import type { Scene, Shot, ShotInput } from "../../shared/bridge/storyboard";
import { ASPECT_RATIOS } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { CopyIcon } from "../../shared/ui/icons";
import { Feedback } from "../jobs/ProductionUI";

function allModels(providers: ProviderInfo[]) {
  return providers.flatMap((provider) =>
    provider.models.map((model) => ({
      providerId: provider.id,
      model,
    })),
  );
}

/* ------------------------------ 场景对话框 ------------------------------ */

export function SceneDialog({
  state,
  onClose,
  onSubmit,
}: {
  state: { mode: "create" | "edit"; scene?: Scene } | null;
  onClose: () => void;
  onSubmit: (input: { title: string; summary: string }) => Promise<boolean>;
}) {
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!state) return;
    setTitle(state.scene?.title ?? "");
    setSummary(state.scene?.summary ?? "");
    setLocalError(null);
    setSubmitting(false);
  }, [state]);

  const submit = async () => {
    if (!title.trim()) {
      setLocalError("请输入场景标题");
      return;
    }
    setSubmitting(true);
    setLocalError(null);
    const ok = await onSubmit({ title: title.trim(), summary: summary.trim() }).catch((err) => {
      setLocalError(errorMessage(err));
      return false;
    });
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={state !== null}
      title={state?.mode === "edit" ? "编辑场景" : "新建场景"}
      onClose={() => {
        if (!submitting) onClose();
      }}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={submitting}>
            {submitting ? "保存中…" : state?.mode === "edit" ? "保存" : "创建场景"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="场景标题">
          <input
            autoFocus
            className="input"
            maxLength={120}
            value={title}
            placeholder="例如：第一幕 · 雨夜开场"
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="场景概述">
          <textarea
            className="textarea"
            rows={3}
            maxLength={4000}
            value={summary}
            placeholder="时间、地点、情绪基调…"
            onChange={(event) => setSummary(event.target.value)}
          />
        </Field>
        {localError ? <Feedback message={localError} /> : null}
      </form>
    </Dialog>
  );
}

/* ------------------------------ 镜头对话框 ------------------------------ */

export interface ShotDialogState {
  mode: "create" | "edit";
  sceneId?: string | null;
  shot?: Shot;
}

export function ShotDialog({
  state,
  scenes,
  providers,
  defaultAspectRatio,
  onClose,
  onSubmit,
}: {
  state: ShotDialogState | null;
  scenes: Scene[];
  providers: ProviderInfo[];
  defaultAspectRatio: string;
  onClose: () => void;
  onSubmit: (input: ShotInput) => Promise<boolean>;
}) {
  const models = allModels(providers).filter((item, index, list) => list.findIndex((entry) => entry.model.id === item.model.id) === index);
  const defaultModel = models[0]?.model.id ?? "";
  const [sceneId, setSceneId] = useState("");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [duration, setDuration] = useState("5");
  const [aspectRatio, setAspectRatio] = useState(defaultAspectRatio);
  const [pickedModel, setModel] = useState("");
  const model = pickedModel || defaultModel;
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!state) return;
    const shot = state.shot;
    setSceneId(shot?.sceneId ?? state.sceneId ?? "");
    setTitle(shot?.title ?? "");
    setPrompt(shot?.prompt ?? "");
    setNegativePrompt(shot?.negativePrompt ?? "");
    setDuration(String(shot?.durationSeconds ?? 5));
    setAspectRatio(shot?.aspectRatio ?? defaultAspectRatio);
    setModel(shot?.model ?? "");
    setSubmitting(false);
    setLocalError(null);
  }, [state, defaultAspectRatio]);

  const currentModel = models.find((entry) => entry.model.id === model);
  const ratios = currentModel?.model.aspectRatios ?? [...ASPECT_RATIOS];

  const submit = async () => {
    if (!prompt.trim() && !title.trim()) {
      setLocalError("请至少填写标题或提示词");
      return;
    }
    if (!(Number(duration) >= 1 && Number(duration) <= 60)) {
      setLocalError("时长需在 1–60 秒之间");
      return;
    }
    if (!model.trim()) {
      setLocalError("请先在「设置」配置视频模型");
      return;
    }
    setSubmitting(true);
    setLocalError(null);
    const ok = await onSubmit({
      sceneId: sceneId || null,
      title: title.trim(),
      prompt: prompt.trim(),
      negativePrompt: negativePrompt.trim(),
      durationSeconds: Number(duration),
      aspectRatio,
      model,
    }).catch((err) => {
      setLocalError(errorMessage(err));
      return false;
    });
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={state !== null}
      title={state?.mode === "edit" ? "编辑镜头" : "新建镜头"}
      onClose={() => {
        if (!submitting) onClose();
      }}
      widthClass="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={submitting}>
            {submitting ? "保存中…" : state?.mode === "edit" ? "保存" : "创建镜头"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="所属场景">
            <Select
              aria-label="所属场景"
              value={sceneId}
              options={[
                { value: "", label: "未分组" },
                ...scenes.map((scene) => ({ value: scene.id, label: scene.title })),
              ]}
              onChange={setSceneId}
            />
          </Field>
          <Field label="镜头标题" hint="可选">
            <input
              autoFocus
              className="input"
              maxLength={120}
              value={title}
              placeholder="例如：镜头 1 · 开场"
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
        </div>

        <Field label="提示词" hint={`${prompt.length} / 4000`}>
          <textarea
            className="textarea"
            rows={4}
            maxLength={4000}
            value={prompt}
            placeholder="例如：夜晚霓虹街道，镜头缓慢推进，电影感光影…"
            onChange={(event) => setPrompt(event.target.value)}
          />
        </Field>

        <Field label="负向提示词">
          <input
            className="input"
            maxLength={4000}
            value={negativePrompt}
            placeholder="可选：模糊、畸变、水印…"
            onChange={(event) => setNegativePrompt(event.target.value)}
          />
        </Field>

        <div className="grid grid-cols-4 gap-3 rounded-xl border border-line bg-base/60 p-3.5">
          <Field label="时长（秒）">
            <input
              className="input"
              type="number"
              min={1}
              max={60}
              step={1}
              value={duration}
              onChange={(event) => setDuration(event.target.value)}
            />
          </Field>
          <Field label="画幅">
            <Select
              aria-label="画幅"
              value={aspectRatio}
              options={ratios.map((ratio) => ({ value: ratio, label: ratio }))}
              onChange={setAspectRatio}
            />
          </Field>
          <div className="col-span-2">
            <Field label="模型">
              <Select
                aria-label="模型"
                value={model}
                placeholder={model || "请先在「设置」配置视频模型"}
                options={
                  models.length === 0
                    ? defaultModel
                      ? [{ value: defaultModel, label: defaultModel }]
                      : []
                    : models.map((entry) => ({
                        value: entry.model.id,
                        label: entry.model.label,
                        description: entry.model.id,
                      }))
                }
                onChange={setModel}
              />
            </Field>
          </div>
        </div>

        {localError ? <Feedback message={localError} /> : null}
      </form>
    </Dialog>
  );
}

/* ------------------------------ 导入 / 导出 ------------------------------ */

const IMPORT_PLACEHOLDERS: Record<"csv" | "json", string> = {
  csv: "title,prompt,negativePrompt,durationSeconds,aspectRatio,model,scene\n镜头 1,夜晚霓虹街道，镜头缓慢推进,,5,16:9,doubao-seedance-2.0,第一幕",
  json: '[{"title":"镜头 1","prompt":"夜晚霓虹街道，镜头缓慢推进","durationSeconds":5,"aspectRatio":"16:9","model":"doubao-seedance-2.0","scene":"第一幕"}]',
};

function FormatSwitch({
  value,
  onChange,
}: {
  value: "csv" | "json";
  onChange: (value: "csv" | "json") => void;
}) {
  return (
    <div role="group" aria-label="镜头表格式" className="inline-flex gap-1 rounded-lg bg-elevated p-1">
      {(["csv", "json"] as const).map((item) => (
        <button
          key={item}
          type="button"
          onClick={() => onChange(item)}
          aria-pressed={value === item}
          className={
            "cursor-pointer rounded-md px-4 py-1 text-xs font-medium transition-colors " +
            (value === item ? "bg-panel text-fg shadow-xs" : "text-fg-muted hover:text-fg")
          }
        >
          {item.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

export function ImportDialog({
  open,
  onClose,
  onImport,
}: {
  open: boolean;
  onClose: () => void;
  onImport: (format: "csv" | "json", content: string) => Promise<boolean>;
}) {
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [content, setContent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormat("csv");
    setContent("");
    setSubmitting(false);
    setLocalError(null);
  }, [open]);

  const submit = async () => {
    if (!content.trim()) {
      setLocalError("请粘贴要导入的 CSV 或 JSON 内容");
      return;
    }
    setSubmitting(true);
    setLocalError(null);
    const ok = await onImport(format, content).catch((err) => {
      setLocalError(errorMessage(err));
      return false;
    });
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={open}
      title="导入镜头表"
      description="粘贴 CSV 或 JSON 内容。系统会按 scene 列的标题匹配或新建场景。"
      onClose={() => {
        if (!submitting) onClose();
      }}
      widthClass="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={submitting}>
            {submitting ? "导入中…" : "导入镜头"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormatSwitch value={format} onChange={setFormat} />
        <textarea
          aria-label="导入内容"
          autoFocus
          className="textarea font-mono text-xs"
          rows={10}
          value={content}
          placeholder={IMPORT_PLACEHOLDERS[format]}
          onChange={(event) => setContent(event.target.value)}
        />
        {localError ? <Feedback message={localError} /> : null}
      </div>
    </Dialog>
  );
}

export function ExportDialog({
  open,
  onClose,
  onExport,
}: {
  open: boolean;
  onClose: () => void;
  onExport: (format: "csv" | "json") => Promise<string | null>;
}) {
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setFormat("csv");
      return;
    }
    let cancelled = false;
    setContent("");
    setCopied(false);
    setLocalError(null);
    setLoading(true);
    onExport(format).then((result) => {
      if (cancelled) return;
      if (result === null) setLocalError("导出失败");
      else setContent(result);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, format, onExport]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setLocalError("无法访问剪贴板，请手动全选复制");
    }
  };

  return (
    <Dialog
      open={open}
      title="导出镜头表"
      description="复制后可粘贴到表格工具，或另存为 CSV 或 JSON 文件。"
      onClose={onClose}
      widthClass="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
          <Button variant="primary" onClick={() => void copy()} disabled={loading || !content}>
            <CopyIcon className="h-3.5 w-3.5" />
            {copied ? "已复制" : "复制内容"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormatSwitch value={format} onChange={setFormat} />
        <textarea
          aria-label="导出内容"
          className="textarea font-mono text-xs"
          rows={10}
          readOnly
          value={loading ? "生成中…" : content}
        />
        {localError ? <Feedback message={localError} /> : null}
      </div>
    </Dialog>
  );
}
