import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../app/store";
import { batchApi, type BatchSummary, type BatchCreateInput } from "../../shared/bridge/batch";
import { jobsApi, type ProviderInfo } from "../../shared/bridge/jobs";
import { ASPECT_RATIOS } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { BatchIcon, StoryboardIcon, PlusIcon, RefreshIcon, XIcon } from "../../shared/ui/icons";
import { useJobUpdates } from "../jobs/useJobUpdates";
import { Feedback, ListPlaceholder } from "../jobs/ProductionUI";
import { BatchCard } from "./BatchCard";
import { VideoPresetButton } from "./VideoPresetButton";

interface PromptLineDraft {
  id: string;
  prompt: string;
  copies: string;
}

function newLine(): PromptLineDraft {
  return {
    id: `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    prompt: "",
    copies: "1",
  };
}

export function BatchPage() {
  const project = useAppStore((state) => state.currentProject);
  const setSection = useAppStore((state) => state.setSection);
  const projectId = project?.id ?? "";

  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Pick<BatchSummary, "id" | "name" | "totalJobs"> | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [action, setAction] = useState<{
    kind: "delete" | "retry" | "cancel";
    batch: BatchSummary;
  } | null>(null);
  const [changingBatch, setChangingBatch] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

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
    return () => {
      disposed = true;
    };
  }, [projectId]);

  useJobUpdates(projectId, reloadBatches);

  const models = useMemo(
    () => providers.flatMap((provider) => provider.models.map((item) => ({ provider, model: item }))),
    [providers],
  );
  const selectedModelEntry =
    models.find((entry) => entry.provider.id === providerId && entry.model.id === model);

  useEffect(() => {
    if (models.length === 0) return;
    const exists = models.some((entry) => entry.provider.id === providerId && entry.model.id === model);
    const preferred = providers[0];
    if (!exists && preferred?.models.length && !providerId) {
      setProviderId(preferred.id);
      setModel(preferred.models[0].id);
    }
  }, [models, providers, providerId, model]);
  const durations = selectedModelEntry?.model.durations ?? [3, 5, 8, 10];
  const ratios = selectedModelEntry?.model.aspectRatios ?? [...ASPECT_RATIOS];

  useEffect(() => {
    if (!selectedModelEntry) return;
    const { durations, aspectRatios } = selectedModelEntry.model;
    if (durations.length && !durations.includes(durationSeconds)) setDurationSeconds(durations[0]);
    if (aspectRatios.length && !aspectRatios.includes(aspectRatio)) setAspectRatio(aspectRatios[0]);
  }, [selectedModelEntry, durationSeconds, aspectRatio]);

  const activeLines = lines.filter((line) => line.prompt.trim().length > 0);
  const invalidCopies = activeLines.some(
    ({ copies }) => !Number.isInteger(Number(copies)) || Number(copies) < 1 || Number(copies) > 20,
  );
  const expandedCount = invalidCopies
    ? 0
    : activeLines.reduce((sum, line) => sum + Number(line.copies), 0);
  const maxJobsNumber = Number(maxJobs);
  const hasMaxJobs = Number.isInteger(maxJobsNumber) && maxJobsNumber > 0 && maxJobsNumber <= 500;
  const plannedJobs = hasMaxJobs ? Math.min(expandedCount, maxJobsNumber) : expandedCount;
  const price = selectedModelEntry?.model.pricePerJob;
  const estimatedCost = price === null || price === undefined ? null : price * plannedJobs;
  const costLimitNumber = Number.parseFloat(costLimit);
  const costExceeded =
    estimatedCost !== null &&
    Number.isFinite(costLimitNumber) &&
    costLimitNumber >= 0 &&
    estimatedCost > costLimitNumber + 1e-9;

  const validation = invalidCopies
    ? "每行生成份数需为 1 到 20 之间的整数。"
    : maxJobs !== "" && !hasMaxJobs
      ? "每批最大任务数需为 1 到 500 之间的整数。"
      : plannedJobs > 500
        ? "单批最多 500 个任务，请减少份数或设置任务数上限。"
        : costLimit !== "" && (!Number.isFinite(costLimitNumber) || costLimitNumber < 0)
          ? "花费上限不能小于 0。"
          : costExceeded
            ? "预计花费超过上限，请调整后再提交。"
            : null;

  // 预览提醒会改变可滚动区域的高度，保持当前编辑的输入框可见。
  const truncated = hasMaxJobs && expandedCount > plannedJobs;
  const unknownPrice = costLimit !== "" && estimatedCost === null;
  useLayoutEffect(() => {
    const field = document.activeElement;
    if (field && formRef.current?.contains(field)) field.scrollIntoView({ block: "nearest" });
  }, [validation, truncated, unknownPrice]);

  const resetForm = () => {
    setName("");
    setLines([newLine()]);
    setMaxJobs("");
    setCostLimit("");
  };

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      nameRef.current?.focus();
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
    if (validation) return;
    const input: BatchCreateInput = {
      name: trimmed,
      providerId,
      model,
      promptLines: activeLines.map((line) => ({
        prompt: line.prompt.trim(),
        copies: Number(line.copies),
      })),
      params: { durationSeconds, aspectRatio },
      maxJobs: hasMaxJobs ? maxJobsNumber : null,
      costLimit: Number.isFinite(costLimitNumber) && costLimitNumber >= 0 ? costLimitNumber : null,
    };
    setSubmitting(true);
    setNotice(null);
    setError(null);
    try {
      const detail = await batchApi.create(projectId, input);
      setNotice({ id: detail.id, name: detail.name, totalJobs: detail.totalJobs });
      resetForm();
      await reloadBatches();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      formRef.current?.scrollTo({ top: 0 });
      setSubmitting(false);
    }
  };

  const closeAction = () => {
    setActionError(null);
    setAction(null);
  };

  const confirmAction = async () => {
    if (!action || changingBatch) return;
    setChangingBatch(true);
    try {
      if (action.kind === "retry") await batchApi.retryFailed(action.batch.id);
      else if (action.kind === "cancel") await batchApi.cancel(action.batch.id);
      else {
        await batchApi.remove(action.batch.id);
        if (notice?.id === action.batch.id) setNotice(null);
      }
      closeAction();
      await reloadBatches();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setChangingBatch(false);
    }
  };

  const actionLabel =
    action?.kind === "delete" ? "删除批次" : action?.kind === "cancel" ? "取消批次" : "恢复任务";

  return (
    <div className="mx-auto grid max-w-[1480px] grid-cols-[minmax(0,1.34fr)_minmax(320px,1fr)] items-start gap-4 px-5 py-6 xl:gap-5 xl:px-7">
      <section className="flex max-h-[calc(100dvh-108px)] min-w-0 flex-col rounded-xl border border-line bg-panel">
        <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-4 xl:px-5">
          <h2 className="mr-auto text-[15px] font-semibold text-fg">新建批次</h2>
          <VideoPresetButton
            providers={providers}
            value={{ providerId, model, durationSeconds, aspectRatio }}
            disabled={submitting || loading}
            onApply={(params) => {
              setProviderId(params.providerId);
              setModel(params.model);
              setDurationSeconds(params.durationSeconds);
              setAspectRatio(params.aspectRatio);
              formRef.current?.scrollTo({ top: 0 });
            }}
          />
          <Button variant="ghost" size="sm" onClick={() => setSection("storyboard")}>
            <StoryboardIcon className="size-4" /> 从分镜创建
          </Button>
        </header>
        <div
          ref={formRef}
          className="min-h-0 scroll-py-3 space-y-4 overflow-y-auto overscroll-contain p-4 xl:p-5"
        >
          {error && <Feedback message={error} onDismiss={() => setError(null)} />}
          {notice && (
            <Feedback
              message={
                "批次「" + notice.name + "」已创建，共 " + notice.totalJobs + " 个任务，已进入队列。"
              }
              onDismiss={() => setNotice(null)}
              success
            >
              <button
                type="button"
                className="shrink-0 cursor-pointer underline underline-offset-2"
                onClick={() => setSection("jobs", notice.id)}
              >
                查看任务
              </button>
            </Feedback>
          )}
          {!loading && !selectedModelEntry && (
            <div className="flex items-center justify-between gap-3 rounded-lg bg-base p-2.5 text-xs text-fg-muted">
              {models.length ? "默认供应商未配置视频模型，请手动选择" : "尚未配置视频模型"}
              <Button size="sm" onClick={() => setSection("settings")}>
                前往设置
              </Button>
            </div>
          )}
          <Field
            label="批次名称"
            hint={
              selectedModelEntry
                ? selectedModelEntry.provider.isMock
                  ? "离线演示"
                  : "真实调用，可能产生费用"
                : undefined
            }
          >
            <input
              ref={nameRef}
              maxLength={120}
              className="input"
              value={name}
              placeholder="例如：第一幕 · 夜景镜头"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>

          <div className="grid grid-cols-[minmax(0,1fr)_minmax(180px,42%)] gap-3">
            <Field label="服务商 / 模型">
              <Select
                aria-label="服务商 / 模型"
                value={models.length === 0 ? "" : `${providerId}::${model}`}
                disabled={!models.length}
                placeholder={models.length ? "选择供应商和模型" : "请先在「设置」配置模型服务商"}
                options={models.map((entry) => ({
                  value: `${entry.provider.id}::${entry.model.id}`,
                  label: entry.model.label,
                  description: entry.provider.displayName,
                }))}
                onChange={(next) => {
                  const match = models.find(
                    ({ provider, model }) => provider.id + "::" + model.id === next,
                  );
                  if (!match) return;
                  setProviderId(match.provider.id);
                  setModel(match.model.id);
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

          <div className="border-t border-line pt-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="field-label">提示词行 × 生成份数</span>
              <span className="num text-xs text-fg-subtle">每行 1–20 份</span>
            </div>
            <div className="grid grid-cols-[20px_minmax(0,1fr)_58px_30px] items-start gap-2">
              {lines.map((line, index) => (
                <Fragment key={line.id}>
                  <span className="meta-text mt-2.5 text-fg-subtle">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <textarea
                    className="textarea"
                    rows={2}
                    value={line.prompt}
                    aria-label={"提示词 " + (index + 1)}
                    placeholder="输入提示词，例如：夜晚霓虹街道…"
                    onChange={(event) => {
                      const prompt = event.target.value;
                      setLines((current) =>
                        current.map((item) => (item.id === line.id ? { ...item, prompt } : item)),
                      );
                    }}
                  />
                  <input
                    type="number"
                    min={1}
                    max={20}
                    className="input num px-1 text-center"
                    value={line.copies}
                    title="生成份数"
                    aria-label="生成份数"
                    onChange={(event) => {
                      const copies = event.target.value;
                      setLines((current) =>
                        current.map((item) => (item.id === line.id ? { ...item, copies } : item)),
                      );
                    }}
                  />
                  <button
                    type="button"
                    aria-label="删除提示词行"
                    title="删除提示词行"
                    disabled={lines.length === 1}
                    onClick={() => setLines((current) => current.filter((item) => item.id !== line.id))}
                    className="icon-button mt-0.5 hover:bg-danger/10 hover:text-danger"
                  >
                    <XIcon className="size-4" />
                  </button>
                </Fragment>
              ))}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2"
                disabled={lines.length >= 200}
                onClick={() => {
                  setLines((current) => [...current, newLine()]);
                  window.requestAnimationFrame(() => {
                    const prompts = formRef.current?.querySelectorAll("textarea");
                    prompts?.[prompts.length - 1]?.focus();
                  });
                }}
              >
                <PlusIcon className="size-3.5" /> 添加提示词行
              </Button>
              <span className="num text-xs text-fg-subtle">已填写 {activeLines.length} / 200 行</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 border-t border-line pt-4">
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
        </div>

        <footer className="shrink-0 space-y-3 rounded-b-xl border-t border-line bg-base/45 p-4 xl:px-5">
          <div
            aria-live="polite"
            className="num flex items-center justify-between gap-3 text-xs text-fg-muted"
          >
            <span>
              将创建 <strong className="mx-1 text-base font-semibold text-fg">{plannedJobs}</strong>{" "}
              个任务
            </span>
            <span>
              预计花费
              <strong className="ml-2 text-base font-semibold text-fg">
                {estimatedCost === null ? "—" : "$" + estimatedCost.toFixed(2)}
              </strong>
            </span>
          </div>
          {truncated && (
            <p className="text-xs text-fg-muted">
              共展开 {expandedCount} 个任务，按上限只提交前 {plannedJobs} 个。
            </p>
          )}
          {unknownPrice && (
            <p className="text-xs leading-5 text-fg-muted">
              服务商未提供单价，无法按预估费用限制提交。实际费用以服务商账单为准。
            </p>
          )}
          {validation && <Feedback message={validation} />}
          <Button
            variant="primary"
            className="w-full"
            onClick={() => void submit()}
            disabled={submitting || plannedJobs === 0 || !selectedModelEntry || !!validation}
          >
            <BatchIcon className="size-4" />
            {submitting
              ? "创建中…"
              : plannedJobs > 0
                ? "创建批次并加入队列（" + plannedJobs + " 个任务）"
                : "填写提示词后创建批次"}
          </Button>
        </footer>
      </section>

      <section className="max-h-[calc(100dvh-108px)] min-w-0 overflow-y-auto overscroll-contain rounded-xl border border-line bg-panel">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b border-line bg-panel px-4 xl:px-5">
          <h2 className="text-[15px] font-semibold text-fg">批次记录</h2>
          <span className="num rounded-md bg-elevated px-1.5 py-0.5 text-xs text-fg-muted">
            {batches.length}
          </span>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void reloadBatches()}>
            <RefreshIcon className="size-3.5" /> 刷新
          </Button>
        </header>
        {loading ? (
          <p role="status" className="py-14 text-center text-[13px] text-fg-muted">
            正在载入批次…
          </p>
        ) : !batches.length ? (
          <ListPlaceholder
            icon={<BatchIcon className="size-6" />}
            title="还没有批次"
            description="创建批次后，可以在这里跟踪进度和恢复任务。"
          />
        ) : (
          <div className="divide-y divide-line">
            {batches.map((batch) => (
              <BatchCard
                key={batch.id}
                batch={batch}
                onOpenJobs={() => setSection("jobs", batch.id)}
                onRetry={() => setAction({ kind: "retry", batch })}
                onCancel={() => setAction({ kind: "cancel", batch })}
                onDelete={() => setAction({ kind: "delete", batch })}
              />
            ))}
          </div>
        )}
      </section>

      <Dialog
        open={action !== null}
        title={actionLabel}
        onClose={() => {
          if (!changingBatch) closeAction();
        }}
        footer={
          <>
            <Button variant="ghost" disabled={changingBatch} onClick={closeAction}>
              返回
            </Button>
            <Button
              variant={action?.kind === "retry" ? "primary" : "danger"}
              disabled={changingBatch}
              onClick={() => void confirmAction()}
            >
              {changingBatch ? "处理中…" : actionLabel}
            </Button>
          </>
        }
      >
        <p className="text-sm font-medium wrap-anywhere text-fg">{action?.batch.name}</p>
        <p className="mt-2 text-[13px] leading-relaxed text-fg-muted">
          {action?.kind === "delete"
            ? "将永久删除该批次及其任务记录。生成的素材和已用于重新生成的原任务会保留。"
            : action?.kind === "cancel"
              ? "将请求取消排队和运行中的任务，跳过待确认任务。已提交的任务可能只会停止本地跟踪，远端仍可能继续执行并计费。"
              : "只恢复可安全处理的任务，跳过待确认任务。已有远端 ID 的任务只查询、下载或登记结果。未受理的任务会重新排队，提交后可能计费。"}
        </p>
        {actionError && (
          <div className="mt-3">
            <Feedback message={actionError} />
          </div>
        )}
      </Dialog>
    </div>
  );
}
