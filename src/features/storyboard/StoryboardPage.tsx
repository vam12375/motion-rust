import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../app/store";
import { batchApi } from "../../shared/bridge/batch";
import { jobsApi, type ProviderInfo } from "../../shared/bridge/jobs";
import {
  storyboardApi,
  type Scene,
  type Shot,
  type ShotInput,
  type Storyboard,
} from "../../shared/bridge/storyboard";
import { ASPECT_RATIOS } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import {
  ClapperIcon,
  CopyIcon,
  DownloadIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
  UploadIcon,
} from "../../shared/ui/icons";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { StatusBadge } from "../../shared/ui/StatusBadge";

function allModels(providers: ProviderInfo[]) {
  return providers.flatMap((provider) =>
    provider.models.map((model) => ({
      providerId: provider.id,
      model,
    })),
  );
}

/* ------------------------------ 场景对话框 ------------------------------ */

function SceneDialog({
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
    const ok = await onSubmit({ title: title.trim(), summary: summary.trim() });
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={state !== null}
      title={state?.mode === "edit" ? "编辑场景" : "新建场景"}
      onClose={onClose}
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
            value={title}
            placeholder="例如：第一幕 · 雨夜开场"
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="场景概述">
          <textarea
            className="textarea"
            rows={3}
            value={summary}
            placeholder="时间、地点、情绪基调…"
            onChange={(event) => setSummary(event.target.value)}
          />
        </Field>
        {localError ? <p className="text-xs text-danger">{localError}</p> : null}
      </form>
    </Dialog>
  );
}

/* ------------------------------ 镜头对话框 ------------------------------ */

interface ShotDialogState {
  mode: "create" | "edit";
  sceneId?: string | null;
  shot?: Shot;
}

function ShotDialog({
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
  const models = allModels(providers);
  const defaultModel = models[0]?.model.id ?? "";
  const [sceneId, setSceneId] = useState("");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [duration, setDuration] = useState(5);
  const [aspectRatio, setAspectRatio] = useState(defaultAspectRatio);
  const [model, setModel] = useState(defaultModel);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!state) return;
    const shot = state.shot;
    setSceneId(shot?.sceneId ?? state.sceneId ?? "");
    setTitle(shot?.title ?? "");
    setPrompt(shot?.prompt ?? "");
    setNegativePrompt(shot?.negativePrompt ?? "");
    setDuration(shot?.durationSeconds ?? 5);
    setAspectRatio(shot?.aspectRatio ?? defaultAspectRatio);
    setModel(shot?.model || defaultModel);
    setSubmitting(false);
    setLocalError(null);
  }, [state, defaultAspectRatio, defaultModel]);

  const currentModel = models.find((entry) => entry.model.id === model);
  const ratios = currentModel?.model.aspectRatios ?? [...ASPECT_RATIOS];

  const submit = async () => {
    if (!prompt.trim() && !title.trim()) {
      setLocalError("请至少填写标题或提示词");
      return;
    }
    if (!(duration >= 1 && duration <= 60)) {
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
      durationSeconds: duration,
      aspectRatio,
      model,
    });
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={state !== null}
      title={state?.mode === "edit" ? "编辑镜头" : "新建镜头"}
      onClose={onClose}
      widthClass="max-w-xl"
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
          <Field label="镜头标题">
            <input
              autoFocus
              className="input"
              value={title}
              placeholder="例如：镜头 1 · 开场"
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
        </div>

        <Field label="提示词">
          <textarea
            className="textarea"
            rows={4}
            value={prompt}
            placeholder="例如：夜晚霓虹街道，镜头缓慢推进，电影感光影…"
            onChange={(event) => setPrompt(event.target.value)}
          />
        </Field>

        <Field label="负向提示词">
          <input
            className="input"
            value={negativePrompt}
            placeholder="可选：模糊、畸变、水印…"
            onChange={(event) => setNegativePrompt(event.target.value)}
          />
        </Field>

        <div className="grid grid-cols-4 gap-3">
          <Field label="时长（秒）">
            <input
              className="input"
              type="number"
              min={1}
              max={60}
              step={1}
              value={duration}
              onChange={(event) => setDuration(Number(event.target.value) || 5)}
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
                placeholder={defaultModel || "请先在「设置」配置视频模型"}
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

        {localError ? <p className="text-xs text-danger">{localError}</p> : null}
      </form>
    </Dialog>
  );
}

/* ------------------------------ 导入 / 导出 ------------------------------ */

const IMPORT_PLACEHOLDERS: Record<"csv" | "json", string> = {
  csv: "title,prompt,negativePrompt,durationSeconds,aspectRatio,model,scene\n镜头 1,夜晚霓虹街道，镜头缓慢推进,,5,16:9,doubao-seedance-2.0,第一幕",
  json: '[{"title":"镜头 1","prompt":"夜晚霓虹街道，镜头缓慢推进","durationSeconds":5,"aspectRatio":"16:9","model":"doubao-seedance-2.0","scene":"第一幕"}]',
};

function ImportDialog({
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
    const ok = await onImport(format, content);
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={open}
      title="导入镜头表"
      description="支持粘贴 CSV 或 JSON；scene 列会按标题自动匹配或创建场景。"
      onClose={onClose}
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
        <div className="flex gap-2">
          {(["csv", "json"] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setFormat(item)}
              aria-pressed={format === item}
              className={`cursor-pointer rounded-lg border px-3 py-1.5 font-mono text-[11px] tracking-[0.04em] uppercase transition-colors ${
                format === item
                  ? "border-accent/70 bg-accent/10 text-accent"
                  : "border-line bg-base/60 text-fg-muted hover:text-fg"
              }`}
            >
              {item}
            </button>
          ))}
        </div>
        <textarea
          className="textarea font-mono text-xs"
          rows={10}
          value={content}
          placeholder={IMPORT_PLACEHOLDERS[format]}
          onChange={(event) => setContent(event.target.value)}
        />
        {localError ? <p className="text-xs text-danger">{localError}</p> : null}
      </div>
    </Dialog>
  );
}

function ExportDialog({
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
    if (!open) return;
    let cancelled = false;
    setFormat("csv");
    setContent("");
    setCopied(false);
    setLocalError(null);
    setLoading(true);
    onExport("csv").then((result) => {
      if (cancelled) return;
      if (result === null) setLocalError("导出失败");
      else setContent(result);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, onExport]);

  const switchFormat = async (next: "csv" | "json") => {
    setFormat(next);
    setCopied(false);
    setLoading(true);
    const result = await onExport(next);
    setLoading(false);
    if (result === null) setLocalError("导出失败");
    else {
      setContent(result);
      setLocalError(null);
    }
  };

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
      description="复制内容后可保存为 CSV / JSON 文件，或粘贴到表格工具中。"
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
        <div className="flex gap-2">
          {(["csv", "json"] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => void switchFormat(item)}
              aria-pressed={format === item}
              className={`cursor-pointer rounded-lg border px-3 py-1.5 font-mono text-[11px] tracking-[0.04em] uppercase transition-colors ${
                format === item
                  ? "border-accent/70 bg-accent/10 text-accent"
                  : "border-line bg-base/60 text-fg-muted hover:text-fg"
              }`}
            >
              {item}
            </button>
          ))}
        </div>
        <textarea
          className="textarea font-mono text-xs"
          rows={10}
          readOnly
          value={loading ? "生成中…" : content}
        />
        {localError ? <p className="text-xs text-danger">{localError}</p> : null}
      </div>
    </Dialog>
  );
}

/* ------------------------------ 页面 ------------------------------ */

export function StoryboardPage() {
  const project = useAppStore((state) => state.currentProject);
  const setSection = useAppStore((state) => state.setSection);
  const projectId = project?.id ?? "";
  const defaultAspectRatio = project?.aspectRatio ?? "16:9";

  const [board, setBoard] = useState<Storyboard>({ scenes: [], shots: [] });
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sceneDialog, setSceneDialog] = useState<{ mode: "create" | "edit"; scene?: Scene } | null>(null);
  const [shotDialog, setShotDialog] = useState<ShotDialogState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: "scene" | "shot"; id: string; label: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [batchName, setBatchName] = useState("");
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchResult, setBatchResult] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      const [nextBoard, providerList] = await Promise.all([
        storyboardApi.load(projectId),
        jobsApi.providers().catch(() => [] as ProviderInfo[]),
      ]);
      setBoard(nextBoard);
      setProviders(providerList);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    setSelected(new Set());
    setBatchResult(null);
    void reload();
  }, [reload]);

  const createScene = async (input: { title: string; summary: string }) => {
    try {
      await storyboardApi.createScene(projectId, input);
      await reload();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  };
  const updateScene = async (id: string, input: { title: string; summary: string }) => {
    try {
      await storyboardApi.updateScene(id, input);
      await reload();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  };
  const createShot = async (input: ShotInput) => {
    try {
      await storyboardApi.createShot(projectId, input);
      await reload();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  };
  const updateShot = async (id: string, input: ShotInput) => {
    try {
      await storyboardApi.updateShot(id, input);
      await reload();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.kind === "scene") {
        await storyboardApi.deleteScene(deleteTarget.id);
      } else {
        await storyboardApi.deleteShot(deleteTarget.id);
        setSelected((current) => {
          const next = new Set(current);
          next.delete(deleteTarget.id);
          return next;
        });
      }
      setDeleteTarget(null);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
      setDeleteTarget(null);
    }
  };

  const importShots = async (format: "csv" | "json", content: string) => {
    try {
      await storyboardApi.importShots(projectId, format, content);
      await reload();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  };

  const exportShots = useCallback(
    async (format: "csv" | "json") => {
      try {
        return await storyboardApi.exportShots(projectId, format);
      } catch (err) {
        setError(errorMessage(err));
        return null;
      }
    },
    [projectId],
  );

  const submitBatch = async () => {
    const name = batchName.trim();
    if (!name) {
      setError("请输入批次名称");
      return;
    }
    setBatchSubmitting(true);
    try {
      const detail = await batchApi.createFromShots(projectId, {
        name,
        shotIds: Array.from(selected),
      });
      setBatchOpen(false);
      setSelected(new Set());
      setBatchResult(`已创建批次「${detail.name}」，共 ${detail.totalJobs} 个任务，已进入队列。`);
      await reload();
      setSection("jobs");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBatchSubmitting(false);
    }
  };

  const toggleSelected = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const grouped = useMemo(() => {
    const sceneIds = new Set(board.scenes.map((scene) => scene.id));
    const groups = board.scenes.map((scene) => ({
      scene,
      shots: board.shots.filter((shot) => shot.sceneId === scene.id),
    }));
    const ungrouped = board.shots.filter(
      (shot) => !shot.sceneId || !sceneIds.has(shot.sceneId),
    );
    return { groups, ungrouped };
  }, [board]);

  const renderShotTable = (shots: Shot[]) => (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-line text-[11px] tracking-[0.02em] text-fg-subtle">
            <th className="w-9 px-4 py-2.5">
              <span className="sr-only">选择</span>
            </th>
            <th className="px-2 py-2.5 font-medium">镜头 / 提示词</th>
            <th className="w-14 px-2 py-2.5 font-medium">时长</th>
            <th className="w-16 px-2 py-2.5 font-medium">画幅</th>
            <th className="w-24 px-2 py-2.5 font-medium">模型</th>
            <th className="w-24 px-2 py-2.5 font-medium">状态</th>
            <th className="w-20 px-4 py-2.5 text-right font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          {shots.map((shot) => {
            const checked = selected.has(shot.id);
            return (
              <tr
                key={shot.id}
                className={`border-b border-line/70 transition-colors last:border-b-0 ${
                  checked ? "bg-accent/[0.05]" : "hover:bg-base/40"
                }`}
              >
                <td className="px-4 py-3 align-top">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSelected(shot.id)}
                    className="mt-0.5 h-4 w-4 cursor-pointer accent-[var(--color-accent)]"
                    aria-label={`选择镜头 ${shot.title || shot.id.slice(0, 6)}`}
                  />
                </td>
                <td className="max-w-0 px-2 py-3 align-top">
                  <div className="truncate font-medium text-fg">
                    {shot.title || "未命名镜头"}
                  </div>
                  <div className="mt-1 line-clamp-2 text-fg-muted">
                    {shot.prompt || "（无提示词）"}
                  </div>
                </td>
                <td className="px-2 py-3 align-top font-mono text-fg-muted">
                  {shot.durationSeconds}s
                </td>
                <td className="px-2 py-3 align-top">
                  <span className="chip text-fg-muted">{shot.aspectRatio}</span>
                </td>
                <td className="meta-text max-w-0 truncate px-2 py-3 align-top text-fg-subtle">
                  {shot.model}
                </td>
                <td className="px-2 py-3 align-top">
                  <StatusBadge status={shot.status} />
                </td>
                <td className="px-4 py-3 align-top">
                  <div className="flex justify-end gap-0.5">
                    <button
                      type="button"
                      aria-label="编辑镜头"
                      onClick={() => setShotDialog({ mode: "edit", shot })}
                      className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-fg"
                    >
                      <PencilIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="删除镜头"
                      onClick={() =>
                        setDeleteTarget({
                          kind: "shot",
                          id: shot.id,
                          label: shot.title || "未命名镜头",
                        })
                      }
                      className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-danger"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="mx-auto max-w-[1180px] px-8 py-8">
      <div className="flex items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <div className="eyebrow">Storyboard</div>
          <h2 className="mt-3 font-display text-5xl italic leading-none tracking-tight text-fg">
            Shots
          </h2>
          <p className="mt-3 max-w-xl text-sm text-fg-muted">
            把剧本拆成场景与镜头，统一填写提示词、时长、画幅与模型，勾选后一键提交为生成批次。
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={() => setSceneDialog({ mode: "create" })}>
            <PlusIcon className="h-3.5 w-3.5" />
            新建场景
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setShotDialog({ mode: "create", sceneId: null })}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            新建镜头
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setImportOpen(true)}>
            <UploadIcon className="h-3.5 w-3.5" />
            导入
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setExportOpen(true)}>
            <DownloadIcon className="h-3.5 w-3.5" />
            导出
          </Button>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs leading-relaxed text-danger"
        >
          {error}
        </div>
      ) : null}

      {batchResult ? (
        <div
          role="status"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-2.5 text-xs text-success"
        >
          <span>{batchResult}</span>
          <button
            type="button"
            className="cursor-pointer underline underline-offset-2"
            onClick={() => setSection("jobs")}
          >
            前往任务中心
          </button>
        </div>
      ) : null}

      {selected.size > 0 ? (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-accent/40 bg-accent/10 px-4 py-2.5 text-xs text-fg">
          <span>
            已选择 <span className="font-semibold text-accent">{selected.size}</span> 个镜头
          </span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              取消选择
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setBatchName(`${project?.name ?? "项目"} · 分镜批次`);
                setBatchOpen(true);
              }}
            >
              创建生成批次
            </Button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className="flex justify-center py-24 text-xs text-fg-subtle">
          正在载入分镜…
        </div>
      ) : board.scenes.length === 0 && board.shots.length === 0 ? (
        <div className="grid-paper mt-8 flex flex-col items-center rounded-2xl border border-dashed border-line-strong px-8 py-16 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
            <ClapperIcon className="h-6 w-6" />
          </div>
          <h3 className="mt-4 text-base font-semibold text-fg">还没有分镜</h3>
          <p className="mt-2 max-w-sm text-xs leading-relaxed text-fg-muted">
            新建场景与镜头，或从 CSV / JSON 导入镜头表开始。
          </p>
          <div className="mt-5 flex gap-2">
            <Button variant="primary" size="sm" onClick={() => setSceneDialog({ mode: "create" })}>
              <PlusIcon className="h-3.5 w-3.5" />
              新建场景
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setShotDialog({ mode: "create", sceneId: null })}>
              <PlusIcon className="h-3.5 w-3.5" />
              新建镜头
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setImportOpen(true)}>
              <UploadIcon className="h-3.5 w-3.5" />
              导入镜头表
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          {grouped.groups.map(({ scene, shots }) => (
            <section
              key={scene.id}
              className="overflow-hidden rounded-2xl border border-line bg-panel"
            >
              <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <ClapperIcon className="h-4 w-4 shrink-0 text-accent" />
                    <h3 className="truncate text-sm font-semibold text-fg">{scene.title}</h3>
                    <span className="meta-text num shrink-0 text-fg-subtle">
                      {shots.length} 个镜头
                    </span>
                  </div>
                  {scene.summary ? (
                    <p className="mt-1 truncate text-xs text-fg-muted">{scene.summary}</p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShotDialog({ mode: "create", sceneId: scene.id })}
                  >
                    <PlusIcon className="h-3.5 w-3.5" />
                    添加镜头
                  </Button>
                  <button
                    type="button"
                    aria-label="编辑场景"
                    onClick={() => setSceneDialog({ mode: "edit", scene })}
                    className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-fg"
                  >
                    <PencilIcon className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="删除场景"
                    onClick={() =>
                      setDeleteTarget({ kind: "scene", id: scene.id, label: scene.title })
                    }
                    className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-danger"
                  >
                    <TrashIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              </header>
              {shots.length === 0 ? (
                <div className="px-5 py-6 text-center text-xs text-fg-subtle">
                  这个场景还没有镜头
                </div>
              ) : (
                renderShotTable(shots)
              )}
            </section>
          ))}

          {grouped.ungrouped.length > 0 ? (
            <section className="overflow-hidden rounded-2xl border border-line bg-panel">
              <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-3.5">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-fg">未分组镜头</h3>
                  <span className="meta-text num text-fg-subtle">
                    {grouped.ungrouped.length} 个镜头
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShotDialog({ mode: "create", sceneId: null })}
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  添加镜头
                </Button>
              </header>
              {renderShotTable(grouped.ungrouped)}
            </section>
          ) : null}

          {board.scenes.length > 0 && board.shots.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center text-xs text-fg-subtle">
              场景已就绪，点击场景右上角的「添加镜头」或在上方「新建镜头」开始填写分镜。
            </div>
          ) : null}
        </div>
      )}

      <SceneDialog
        state={sceneDialog}
        onClose={() => setSceneDialog(null)}
        onSubmit={async (input) => {
          if (!sceneDialog) return false;
          return sceneDialog.mode === "edit" && sceneDialog.scene
            ? updateScene(sceneDialog.scene.id, input)
            : createScene(input);
        }}
      />

      <ShotDialog
        state={shotDialog}
        scenes={board.scenes}
        providers={providers}
        defaultAspectRatio={defaultAspectRatio}
        onClose={() => setShotDialog(null)}
        onSubmit={async (input) => {
          if (!shotDialog) return false;
          return shotDialog.mode === "edit" && shotDialog.shot
            ? updateShot(shotDialog.shot.id, input)
            : createShot(input);
        }}
      />

      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} onImport={importShots} />
      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} onExport={exportShots} />

      <Dialog
        open={deleteTarget !== null}
        title={deleteTarget?.kind === "scene" ? "删除场景" : "删除镜头"}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>
              确认删除
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-fg-muted">
          {deleteTarget?.kind === "scene"
            ? `将删除场景「${deleteTarget?.label}」，其中的镜头会保留并变为未分组。`
            : `将删除镜头「${deleteTarget?.label}」，此操作无法撤销。`}
        </p>
      </Dialog>

      <Dialog
        open={batchOpen}
        title="创建生成批次"
        description={`将把选中的 ${selected.size} 个镜头提交到任务队列，使用各镜头配置的模型与时长。`}
        onClose={() => setBatchOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setBatchOpen(false)} disabled={batchSubmitting}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => void submitBatch()}
              disabled={batchSubmitting || selected.size === 0}
            >
              {batchSubmitting ? "创建中…" : "创建并加入队列"}
            </Button>
          </>
        }
      >
        <Field label="批次名称">
          <input
            autoFocus
            className="input"
            value={batchName}
            onChange={(event) => setBatchName(event.target.value)}
            placeholder="例如：第一幕生成批次"
          />
        </Field>
        <p className="mt-3 text-xs leading-relaxed text-fg-subtle">
          将使用各镜头配置的视频模型，通过「设置 → 模型连接」中的真实服务商调用（可能产生费用）；任务完成后的视频会自动进入素材库。
        </p>
      </Dialog>
    </div>
  );
}
