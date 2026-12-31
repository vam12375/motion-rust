import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../app/store";
import { batchApi, type BatchSummary, type BatchCreateInput } from "../../shared/bridge/batch";
import { jobsApi, onJobsChanged, type ProviderInfo } from "../../shared/bridge/jobs";
import { ASPECT_RATIOS } from "../../shared/bridge/types";
import { errorMessage, formatDateTime } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import {
  BatchIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  XIcon,
} from "../../shared/ui/icons";
import { StatusBadge } from "../../shared/ui/StatusBadge";

interface PromptLineDraft {
  id: string;
  prompt: string;
  copies: number;
}

function newLine(): PromptLineDraft {
  return {
    id: `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    prompt: "",
    copies: 1,
  };
}

function BatchCard({
  batch,
  onOpenJobs,
  onRetry,
  onCancel,
  onDelete,
}: {
  batch: BatchSummary;
  onOpenJobs: () => void;
  onRetry: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const counts = batch.counts;
  const total = Math.max(
    1,
    counts.queued + counts.active + counts.succeeded + counts.failed + counts.canceled,
  );
  const segments = [
    { key: "succeeded", value: counts.succeeded, color: "bg-success" },
    { key: "active", value: counts.active, color: "bg-accent" },
    { key: "failed", value: counts.failed, color: "bg-danger" },
    { key: "canceled", value: counts.canceled, color: "bg-fg-subtle/50" },
    { key: "queued", value: counts.queued, color: "bg-line-strong" },
  ];
  const status =
    counts.active > 0
      ? "running"
      : counts.queued > 0
        ? "queued"
        : counts.failed > 0 && counts.succeeded === 0 && counts.canceled === 0
          ? "failed"
          : "done";

  return (
    <article className="rounded-2xl border border-line bg-panel p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-fg">{batch.name}</h3>
          <p className="meta-text num mt-1 truncate text-fg-subtle">
            {batch.model} · {batch.totalJobs} 个任务 · {formatDateTime(batch.createdAt)}
          </p>
        </div>
        <StatusBadge status={status} />
      </div>

      <div className="mt-4 flex h-1.5 w-full overflow-hidden rounded-full bg-base">
        {segments.map((segment) => (
          <span
            key={segment.key}
            className={`${segment.color} h-full transition-[width] duration-500`}
            style={{ width: `${(segment.value / total) * 100}%` }}
          />
        ))}
      </div>

      <div className="meta-text num mt-3 flex flex-wrap gap-x-4 gap-y-1 text-fg-subtle">
        <span>成功 {counts.succeeded}</span>
        <span>进行中 {counts.active}</span>
        <span>排队 {counts.queued}</span>
        <span>失败 {counts.failed}</span>
        <span>取消 {counts.canceled}</span>
        {batch.estimatedCost > 0 ? <span>预计 ${batch.estimatedCost.toFixed(2)}</span> : null}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-line pt-3.5">
        <Button variant="secondary" size="sm" onClick={onOpenJobs}>
          <PlayIcon className="h-3 w-3" />
          查看任务
        </Button>
        {counts.failed > 0 ? (
          <Button variant="ghost" size="sm" onClick={onRetry}>
            <RefreshIcon className="h-3.5 w-3.5" />
            重试失败
          </Button>
        ) : null}
        {counts.queued + counts.active > 0 ? (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            <XIcon className="h-3.5 w-3.5" />
            取消批次
          </Button>
        ) : null}
        <button
          type="button"
          aria-label="删除批次"
          onClick={onDelete}
          className="ml-auto cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-danger"
        >
          <TrashIcon className="h-3.5 w-3.5" />
        </button>
      </div>
    </article>
  );
}

export function BatchPage() {
  const project = useAppStore((state) => state.currentProject);
  const setSection = useAppStore((state) => state.setSection);
  const projectId = project?.id ?? "";

  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState<BatchSummary | null>(null);

  // 表单状态
  const [name, setName] = useState("");
  const [providerId, setProviderId] = useState("");
  const [model, setModel] = useState("");
  const [durationSeconds, setDurationSeconds] = useState(5);
  const [aspectRatio, setAspectRatio] = useState(project?.aspectRatio ?? "16:9");
  const [lines, setLines] = useState<PromptLineDraft[]>([newLine()]);
  const [maxJobs, setMaxJobs] = useState("");
  const [costLimit, setCostLimit] = useState("");

  const reloadBatches = useCallback(async () => {
    if (!projectId) return;
    try {
      const list = await batchApi.list(projectId);
      setBatches(list);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let reloadTimer: number | null = null;
    setLoading(true);
    Promise.all([
      jobsApi.providers().catch(() => [] as ProviderInfo[]),
      batchApi.list(projectId).catch((err) => {
        setError(errorMessage(err));
        return [] as BatchSummary[];
      }),
    ]).then(([providerList, batchList]) => {
      if (disposed) return;
      setProviders(providerList);
      setBatches(batchList);
      setLoading(false);
    });
    onJobsChanged((payload) => {
      if (payload.projectId !== projectId) return;
      if (reloadTimer !== null) return;
      reloadTimer = window.setTimeout(() => {
        reloadTimer = null;
        if (!disposed) void reloadBatches();
      }, 250);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (reloadTimer !== null) window.clearTimeout(reloadTimer);
      if (unlisten) unlisten();
    };
  }, [projectId, reloadBatches]);

  const models = useMemo(
    () => providers.flatMap((provider) => provider.models.map((item) => ({ provider, model: item }))),
    [providers],
  );
  const selectedModelEntry =
    models.find((entry) => entry.provider.id === providerId && entry.model.id === model) ??
    models[0];

  useEffect(() => {
    if (models.length === 0) return;
    const exists = models.some(
      (entry) => entry.provider.id === providerId && entry.model.id === model,
    );
    if (!exists) {
      setProviderId(models[0].provider.id);
      setModel(models[0].model.id);
    }
  }, [models, providerId, model]);
  const durations = selectedModelEntry?.model.durations ?? [3, 5, 8, 10];
  const ratios = selectedModelEntry?.model.aspectRatios ?? [...ASPECT_RATIOS];

  const activeLines = lines.filter((line) => line.prompt.trim().length > 0);
  const expandedCount = activeLines.reduce(
    (sum, line) => sum + Math.max(1, Math.min(20, Math.floor(line.copies) || 1)),
    0,
  );
  const maxJobsNumber = Number.parseInt(maxJobs, 10);
  const hasMaxJobs = Number.isFinite(maxJobsNumber) && maxJobsNumber > 0;
  const plannedJobs = hasMaxJobs ? Math.min(expandedCount, maxJobsNumber) : expandedCount;
  const price = selectedModelEntry?.model.pricePerJob;
  const estimatedCost = price === null || price === undefined ? null : price * plannedJobs;
  const costLimitNumber = Number.parseFloat(costLimit);
  const costExceeded =
    estimatedCost !== null &&
    Number.isFinite(costLimitNumber) &&
    costLimitNumber >= 0 &&
    estimatedCost > costLimitNumber;

  const resetForm = () => {
    setName("");
    setLines([newLine()]);
    setMaxJobs("");
    setCostLimit("");
  };

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("请输入批次名称");
      return;
    }
    if (activeLines.length === 0) {
      setError("请至少填写一行提示词");
      return;
    }
    if (!selectedModelEntry || !providerId || !model) {
      setError("尚未配置模型服务商：请先在「设置 → 模型连接」填写 Base URL、API Key 与视频模型");
      return;
    }
    if (costExceeded) {
      setError("预计花费超过本批花费上限，请调整后重试");
      return;
    }
    const input: BatchCreateInput = {
      name: trimmed,
      providerId,
      model,
      promptLines: activeLines.map((line) => ({
        prompt: line.prompt.trim(),
        copies: Math.max(1, Math.min(20, Math.floor(line.copies) || 1)),
      })),
      params: { durationSeconds, aspectRatio },
      maxJobs: hasMaxJobs ? maxJobsNumber : null,
      costLimit: Number.isFinite(costLimitNumber) && costLimitNumber >= 0 ? costLimitNumber : null,
    };
    setSubmitting(true);
    setError(null);
    try {
      const detail = await batchApi.create(projectId, input);
      setNotice(`批次「${detail.name}」已创建，共 ${detail.totalJobs} 个任务，已进入队列。`);
      resetForm();
      await reloadBatches();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const retryBatch = async (batch: BatchSummary) => {
    try {
      await batchApi.retryFailed(batch.id);
      await reloadBatches();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const cancelBatch = async (batch: BatchSummary) => {
    try {
      await batchApi.cancel(batch.id);
      await reloadBatches();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await batchApi.remove(deleting.id);
      setDeleting(null);
      await reloadBatches();
    } catch (err) {
      setError(errorMessage(err));
      setDeleting(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1180px] px-8 py-8">
      <div className="flex items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <div className="eyebrow">Batch</div>
          <h2 className="mt-3 font-display text-5xl italic leading-none tracking-tight text-fg">
            Batch
          </h2>
          <p className="mt-3 max-w-xl text-sm text-fg-muted">
            组合多行提示词与生成份数，提交前预览展开数量与预计花费，再确认入队。
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setSection("storyboard")}>
          从分镜创建
        </Button>
      </div>

      {error ? (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs text-danger"
        >
          <span>{error}</span>
          <button
            type="button"
            aria-label="关闭错误提示"
            className="cursor-pointer rounded-full p-0.5 opacity-70 transition-opacity hover:opacity-100"
            onClick={() => setError(null)}
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-2.5 text-xs text-success"
        >
          <span>{notice}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="cursor-pointer underline underline-offset-2"
              onClick={() => setSection("jobs")}
            >
              查看任务
            </button>
            <button
              type="button"
              aria-label="关闭提示"
              className="cursor-pointer rounded-full p-0.5 opacity-70 transition-opacity hover:opacity-100"
              onClick={() => setNotice(null)}
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : null}

      <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[1.02fr_0.98fr]">
        {/* 新建批次 */}
        <section className="rounded-2xl border border-line bg-panel p-6">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-sm font-semibold tracking-tight text-fg">新建批次</h3>
            <span className="meta-text truncate text-fg-subtle">
              {selectedModelEntry
                ? `${selectedModelEntry.provider.displayName} · ${selectedModelEntry.provider.isMock ? "离线演示" : "真实调用"}`
                : "尚未配置服务商"}
            </span>
          </div>

          <div className="mt-6 space-y-5">
            <Field label="批次名称">
              <input
                className="input"
                value={name}
                placeholder="例如：第一幕 · 夜景镜头"
                onChange={(event) => setName(event.target.value)}
              />
            </Field>

            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
              <Field label="服务商 / 模型">
                <Select
                  aria-label="服务商 / 模型"
                  value={models.length === 0 ? "" : `${providerId}::${model}`}
                  placeholder="请先在「设置」配置模型服务商"
                  options={models.map((entry) => ({
                    value: `${entry.provider.id}::${entry.model.id}`,
                    label: entry.model.label,
                    description: entry.provider.displayName,
                  }))}
                  onChange={(next) => {
                    const [nextProvider, nextModel] = next.split("::");
                    if (!nextProvider || !nextModel) return;
                    setProviderId(nextProvider);
                    setModel(nextModel);
                  }}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="时长">
                  <Select
                    aria-label="时长"
                    value={String(durationSeconds)}
                    options={durations.map((value) => ({
                      value: String(value),
                      label: `${value}s`,
                    }))}
                    onChange={(next) => setDurationSeconds(Number(next))}
                  />
                </Field>
                <Field label="画幅">
                  <Select
                    aria-label="画幅"
                    value={aspectRatio}
                    options={ratios.map((ratio) => ({
                      value: ratio,
                      label: ratio,
                    }))}
                    onChange={setAspectRatio}
                  />
                </Field>
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="field-label">提示词行 × 生成份数</span>
                <span className="field-hint font-mono">
                  {activeLines.length} 行 · 展开 {expandedCount}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-[20px_minmax(0,1fr)_68px_28px] items-start gap-2">
                {lines.map((line, index) => (
                  <Fragment key={line.id}>
                    <span className="num mt-[13px] font-mono text-[11px] leading-none text-fg-subtle">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <textarea
                      className="textarea min-h-10"
                      rows={1}
                      value={line.prompt}
                      aria-label={`提示词 ${index + 1}`}
                      placeholder="输入提示词，例如：夜晚霓虹街道…"
                      onChange={(event) =>
                        setLines((current) =>
                          current.map((item) =>
                            item.id === line.id ? { ...item, prompt: event.target.value } : item,
                          ),
                        )
                      }
                    />
                    <input
                      type="number"
                      min={1}
                      max={20}
                      className="input text-center"
                      value={line.copies}
                      title="生成份数"
                      aria-label="生成份数"
                      onChange={(event) =>
                        setLines((current) =>
                          current.map((item) =>
                            item.id === line.id
                              ? { ...item, copies: Number(event.target.value) || 1 }
                              : item,
                          ),
                        )
                      }
                    />
                    <button
                      type="button"
                      aria-label="删除提示词行"
                      disabled={lines.length === 1}
                      onClick={() =>
                        setLines((current) => current.filter((item) => item.id !== line.id))
                      }
                      className="mt-[6px] flex h-7 w-7 cursor-pointer items-center justify-center justify-self-center rounded-full text-fg-subtle transition-colors hover:bg-elevated hover:text-danger disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <XIcon className="h-3.5 w-3.5" />
                    </button>
                  </Fragment>
                ))}
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="mt-2 -ml-3"
                onClick={() => setLines((current) => [...current, newLine()])}
              >
                <PlusIcon className="h-3.5 w-3.5" />
                添加提示词行
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Field label="每批最大任务数" hint="可选">
                <input
                  type="number"
                  min={1}
                  max={500}
                  className="input"
                  value={maxJobs}
                  placeholder="默认不超过 500"
                  onChange={(event) => setMaxJobs(event.target.value)}
                />
              </Field>
              <Field label="花费上限 USD" hint="可选">
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="input"
                  value={costLimit}
                  placeholder="例如 5.00"
                  onChange={(event) => setCostLimit(event.target.value)}
                />
              </Field>
            </div>

            <div className="rounded-xl border border-line bg-base/60 p-4">
              <div className="eyebrow">Expansion preview / 展开预览</div>
              <div className="mt-4 grid grid-cols-3 items-end gap-3">
                <div>
                  <div className="font-display text-4xl leading-none text-fg">
                    {String(plannedJobs).padStart(2, "0")}
                  </div>
                  <div className="meta-text mt-1.5 text-fg-subtle">
                    将创建任务
                    {hasMaxJobs && expandedCount > plannedJobs
                      ? `（已按上限截断，原 ${expandedCount}）`
                      : ""}
                  </div>
                </div>
                <div>
                  <div className="font-display text-4xl leading-none text-fg">
                    {estimatedCost === null ? "—" : `$${estimatedCost.toFixed(2)}`}
                  </div>
                  <div className="meta-text mt-1.5 text-fg-subtle">预计花费</div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-[11px] text-fg-muted">
                    {selectedModelEntry?.model.label ?? model}
                  </div>
                  <div className="meta-text num mt-1 text-fg-subtle">
                    {durationSeconds}s · {aspectRatio}
                  </div>
                </div>
              </div>
              {costExceeded ? (
                <p className="mt-3 text-[11px] text-danger">
                  预计花费超过花费上限 ${costLimitNumber.toFixed(2)}，请调整后提交。
                </p>
              ) : null}
            </div>

            <Button
              variant="primary"
              className="w-full"
              onClick={() => void submit()}
              disabled={submitting || plannedJobs === 0 || !selectedModelEntry}
            >
              <BatchIcon className="h-4 w-4" />
              {submitting
                ? "创建中…"
                : plannedJobs > 0
                  ? `创建批次并加入队列（${plannedJobs} 个任务）`
                  : "填写提示词后创建批次"}
            </Button>
          </div>
        </section>

        {/* 批次记录 */}
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-sm font-semibold tracking-tight text-fg">批次记录</h3>
            <button
              type="button"
              onClick={() => void reloadBatches()}
              className="flex cursor-pointer items-center gap-1.5 rounded-full px-2 py-1 text-[11px] text-fg-subtle transition-colors hover:bg-elevated hover:text-fg"
            >
              <RefreshIcon className="h-3 w-3" />
              刷新
            </button>
          </div>
          {loading ? (
            <div className="rounded-2xl border border-line bg-panel px-6 py-12 text-center text-xs text-fg-subtle">
              正在载入批次…
            </div>
          ) : batches.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-line-strong px-6 py-12 text-center">
              <BatchIcon className="mx-auto h-5 w-5 text-fg-subtle" />
              <p className="mt-3 text-xs text-fg-muted">
                还没有批次。在左侧组合提示词创建第一个批次，或到「分镜」勾选镜头提交。
              </p>
            </div>
          ) : (
            batches.map((batch) => (
              <BatchCard
                key={batch.id}
                batch={batch}
                onOpenJobs={() => setSection("jobs")}
                onRetry={() => void retryBatch(batch)}
                onCancel={() => void cancelBatch(batch)}
                onDelete={() => setDeleting(batch)}
              />
            ))
          )}
        </section>
      </div>

      <Dialog
        open={deleting !== null}
        title="删除批次"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>
              删除批次
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-fg-muted">
          将删除批次「{deleting?.name}」及其任务记录（已生成的素材会保留在素材库中）。
        </p>
      </Dialog>
    </div>
  );
}
