import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../app/store";
import {
  jobsApi,
  onQueueChanged,
  type Job,
  type ProviderInfo,
  type QueueStatus,
} from "../../shared/bridge/jobs";
import { errorMessage, formatDateTime } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { JobDetailDialog } from "./JobDetailDialog";
import { actionFor, JobActionDialog, type JobAction, type JobActionResult } from "./JobActionDialog";
import {
  JobsIcon,
  SearchIcon,
  PlusIcon,
  VideoIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  XIcon,
} from "../../shared/ui/icons";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { useJobUpdates } from "./useJobUpdates";
import { Feedback, ListPlaceholder } from "./ProductionUI";
import { SearchInput } from "../../shared/ui/LibraryControls";
import { StatusBadge } from "../../shared/ui/StatusBadge";

type FilterKey = "all" | "active" | "succeeded" | "failed" | "canceled" | "unknown";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "active", label: "进行中" },
  { key: "succeeded", label: "已完成" },
  { key: "failed", label: "失败" },
  { key: "canceled", label: "已取消" },
  { key: "unknown", label: "待确认" },
];

function matchesFilter(job: Job, filter: FilterKey): boolean {
  if (filter === "all") return true;
  if (filter === "active") {
    return ["queued", "submitting", "running", "downloading", "cancel_requested"].includes(job.status);
  }
  return job.status === filter;
}

function isActiveStatus(status: string): boolean {
  return ["submitting", "running", "downloading", "cancel_requested"].includes(status);
}

export function JobsPage() {
  const project = useAppStore((state) => state.currentProject);
  const projectId = project?.id ?? "";

  const setSection = useAppStore((state) => state.setSection);
  const [query, setQuery] = useState("");
  const batchId = useAppStore((state) => state.jobsBatchId);
  const [jobList, setJobs] = useState<Job[]>([]);
  const jobs = useMemo(
    () => (batchId ? jobList.filter((job) => job.batchId === batchId) : jobList),
    [jobList, batchId],
  );
  const [queue, setQueue] = useState<QueueStatus>({ paused: false, active: 0, queued: 0 });
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [changingPause, setChangingPause] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set<string>());
  const [action, setAction] = useState<JobAction | null>(null);
  const [result, setResult] = useState<JobActionResult | null>(null);
  const latestRequest = useRef(0);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [batchId, filter, query, projectId]);

  const clearFilters = () => {
    setFilter("all");
    setQuery("");
    if (batchId) setSection("jobs");
  };

  const reload = useCallback(async () => {
    if (!projectId) return;
    const request = ++latestRequest.current;
    try {
      const [jobList, status] = await Promise.all([jobsApi.list(projectId), jobsApi.status()]);
      if (request !== latestRequest.current) return;
      setJobs(jobList);
      setQueue(status);
      setError(null);
    } catch (err) {
      if (request === latestRequest.current) setError(errorMessage(err));
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    let disposed = false;
    let unQueue: (() => void) | null = null;
    setLoading(true);
    void reload();
    jobsApi
      .providers()
      .then((list) => {
        if (!disposed) setProviders(list);
      })
      .catch(() => {});
    onQueueChanged((status) => {
      if (!disposed) setQueue(status);
    })
      .then((fn) => {
        if (disposed) fn();
        else unQueue = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (unQueue) unQueue();
    };
  }, [projectId, reload]);

  useJobUpdates(projectId, reload);

  const providerName = useMemo(() => {
    const map = new Map(providers.map((provider) => [provider.id, provider.displayName]));
    return (id: string) => map.get(id) ?? id;
  }, [providers]);

  const counts = useMemo(() => {
    const result: Record<FilterKey, number> = {
      all: jobs.length,
      active: 0,
      succeeded: 0,
      failed: 0,
      canceled: 0,
      unknown: 0,
    };
    for (const job of jobs) {
      if (matchesFilter(job, "active")) result.active += 1;
      else if (job.status === "succeeded") result.succeeded += 1;
      else if (job.status === "failed") result.failed += 1;
      else if (job.status === "canceled") result.canceled += 1;
      else if (job.status === "unknown") result.unknown += 1;
    }
    return result;
  }, [jobs]);

  const visibleJobs = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return jobs.filter((job) => {
      if (!matchesFilter(job, filter)) return false;
      if (!normalized) return true;
      return [
        job.prompt,
        job.model,
        job.id,
        job.sourceJobId,
        job.batchId,
        job.remoteTaskId,
        providerName(job.providerId),
      ].some((value) => value?.toLowerCase().includes(normalized));
    });
  }, [jobs, filter, providerName, query]);

  const togglePause = async () => {
    setChangingPause(true);
    try {
      const status = await jobsApi.pause(!queue.paused);
      setQueue(status);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setChangingPause(false);
    }
  };

  const selectable = visibleJobs.filter(actionFor);
  const selected = selectable.filter((job) => selectedIds.has(job.id));
  const retryable = selected.filter((job) => actionFor(job) === "retry");
  const cancelable = selected.filter((job) => actionFor(job) === "cancel");
  const allSelected = selectable.length > 0 && selected.length === selectable.length;

  const finish = async (result: JobActionResult) => {
    setSelectedIds((ids) => new Set([...ids].filter((id) => !result.accepted.has(id))));
    setResult(result);
    await reload();
    setAction(null);
  };

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 px-5 py-6 xl:px-7">
      <section
        aria-label="全局任务队列"
        className="flex items-center gap-4 rounded-xl border border-line bg-panel px-5 py-4 xl:gap-6"
      >
        <div className="flex shrink-0 items-center gap-3">
          <span className="grid size-10 place-items-center rounded-xl bg-accent/[0.09] text-accent">
            <JobsIcon className="size-5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-fg">全局队列</h2>
            <div role="status" className="mt-1 flex items-center gap-1.5 text-xs text-fg-muted">
              <span
                className={"size-1.5 rounded-full " + (queue.paused ? "bg-fg-subtle" : "bg-success")}
              />
              {queue.paused ? "已暂停派发" : "自动派发中"}
            </div>
          </div>
        </div>
        <div className="h-8 w-px bg-line" aria-hidden="true" />
        <dl className="flex gap-6 xl:gap-10">
          <div className="flex items-baseline gap-2">
            <dt className="text-[13px] text-fg-muted">运行中</dt>
            <dd className="num text-xl font-semibold text-fg">{queue.active}</dd>
          </div>
          <div className="flex items-baseline gap-2">
            <dt className="text-[13px] text-fg-muted">排队等待</dt>
            <dd className="num text-xl font-semibold text-fg">{queue.queued}</dd>
          </div>
        </dl>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="ghost" onClick={() => void reload()}>
            <RefreshIcon className="size-4" /> 刷新
          </Button>
          <Button
            variant={queue.paused ? "primary" : "secondary"}
            disabled={changingPause || loading}
            onClick={() => void togglePause()}
            title={
              queue.paused
                ? "继续派发所有项目的排队任务"
                : "暂停所有项目的新任务派发，运行中的任务会继续"
            }
          >
            {queue.paused ? <PlayIcon className="size-4" /> : <PauseIcon className="size-4" />}
            {queue.paused ? "继续派发" : "暂停派发"}
          </Button>
        </div>
      </section>

      {error && <Feedback message={error} onDismiss={() => setError(null)} />}

      <section aria-label="当前项目任务">
        <div className="mb-3.5 flex items-center justify-between gap-4">
          <h2 className="text-[15px] font-semibold text-fg">项目任务</h2>
          {batchId && (
            <button
              type="button"
              onClick={clearFilters}
              aria-label="清除批次筛选"
              title={batchId}
              className="flex cursor-pointer items-center gap-1.5 rounded-md bg-accent/10 px-2 py-1 text-xs text-accent hover:bg-accent/15"
            >
              批次 {batchId.slice(0, 6)} <XIcon className="size-3.5" />
            </button>
          )}
          <SearchInput
            value={query}
            onChange={setQuery}
            className="ml-auto w-60"
            placeholder="搜索提示词、模型或任务 ID"
          />
        </div>
        <div className="overflow-clip rounded-xl border border-line bg-panel">
          <div className="sticky top-0 z-10 bg-panel">
            <div
              className="flex items-center gap-4 border-b border-line bg-panel px-4 xl:gap-6"
              role="group"
              aria-label="任务状态"
            >
              {FILTERS.map((item) => {
                const active = filter === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(item.key)}
                    className={
                      "relative flex h-12 cursor-pointer items-center gap-1.5 text-[13px] whitespace-nowrap transition-colors focus-visible:outline-offset-[-3px] " +
                      (active ? "font-semibold text-accent" : "text-fg-muted hover:text-fg")
                    }
                  >
                    {item.label}
                    <span
                      className={
                        "num min-w-5 rounded-md px-1.5 py-0.5 text-center text-[11px] leading-4 " +
                        (active ? "bg-accent/10" : "bg-elevated/80 text-fg-muted")
                      }
                    >
                      {counts[item.key]}
                    </span>
                    {active && (
                      <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-t bg-accent" />
                    )}
                  </button>
                );
              })}
            </div>

            {selected.length > 0 && (
              <div
                className="flex items-center gap-2 border-b border-line bg-accent/[0.06] px-4 py-2"
                role="group"
                aria-label="批量操作"
              >
                <span className="num text-[13px] font-medium text-accent">
                  已选 {selected.length} 个任务
                </span>
                <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>
                  清空选择
                </Button>
                <Button
                  size="sm"
                  className="ml-auto"
                  disabled={!retryable.length}
                  onClick={() => setAction({ kind: "retry", jobs: retryable })}
                >
                  <RefreshIcon className="size-3.5" /> 批量恢复（{retryable.length}）
                </Button>
                <Button
                  size="sm"
                  disabled={!cancelable.length}
                  onClick={() => setAction({ kind: "cancel", jobs: cancelable })}
                >
                  <XIcon className="size-3.5" /> 批量取消（{cancelable.length}）
                </Button>
              </div>
            )}
            {result && (
              <div className="border-b border-line px-3 py-2">
                <Feedback
                  message={result.message}
                  success={!result.errors.length}
                  onDismiss={() => setResult(null)}
                />
                {result.errors.length > 0 && (
                  <details className="mt-2 max-h-24 overflow-auto text-xs leading-5 text-fg-muted">
                    <summary className="cursor-pointer">查看未处理原因</summary>
                    {result.errors.map((message, index) => (
                      <p key={index} className="wrap-anywhere">
                        {message}
                      </p>
                    ))}
                  </details>
                )}
              </div>
            )}
          </div>

          {loading ? (
            <p role="status" className="py-16 text-center text-[13px] text-fg-muted">
              正在载入任务…
            </p>
          ) : !visibleJobs.length ? (
            <div className="flex min-h-[min(43vh,400px)] items-center justify-center">
              {!jobList.length && !batchId ? (
                <ListPlaceholder
                  icon={<JobsIcon className="size-6" />}
                  title="还没有生成任务"
                  description="提交分镜或批次后，可以在这里跟踪每个视频的生成进度。"
                >
                  <Button onClick={() => setSection("storyboard")}>前往分镜</Button>
                  <Button variant="primary" onClick={() => setSection("batch")}>
                    <PlusIcon className="size-4" /> 新建批次
                  </Button>
                </ListPlaceholder>
              ) : (
                <ListPlaceholder
                  icon={<SearchIcon className="size-6" />}
                  title="没有匹配的任务"
                  description="尝试其他关键词或任务状态。"
                >
                  <Button onClick={clearFilters}>清除筛选</Button>
                </ListPlaceholder>
              )}
            </div>
          ) : (
            <table className="w-full table-fixed text-left text-xs">
              <thead className="border-b border-line bg-base/65 text-fg-muted">
                <tr className="h-10 [&>th]:font-medium">
                  <th className="w-11 pl-4">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      disabled={!selectable.length}
                      aria-label="全选当前可操作任务"
                      title="全选当前列表中可取消或恢复的任务"
                      className="block size-4 cursor-pointer accent-accent disabled:cursor-default"
                      ref={(input) => {
                        if (input) input.indeterminate = selected.length > 0 && !allSelected;
                      }}
                      onChange={() =>
                        setSelectedIds(new Set(allSelected ? [] : selectable.map((job) => job.id)))
                      }
                    />
                  </th>
                  <th>提示词</th>
                  <th className="w-[20%]">模型 / 参数</th>
                  <th className="w-22 xl:w-26">状态</th>
                  <th className="w-24 xl:w-32">进度</th>
                  <th className="w-14">尝试</th>
                  <th className="w-28 pr-5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleJobs.map((job) => {
                  const active = isActiveStatus(job.status);
                  const kind = actionFor(job);
                  const checked = !!kind && selectedIds.has(job.id);
                  const complete = job.status === "succeeded";
                  const progress = complete
                    ? 100
                    : Math.round(Math.max(0, Math.min(1, job.progress)) * 100);
                  const meta = [
                    providerName(job.providerId),
                    formatDateTime(job.createdAt),
                    job.batchId && "批次 " + job.batchId.slice(0, 6),
                    job.sourceJobId && "来自任务 " + job.sourceJobId.slice(0, 8),
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <tr
                      key={job.id}
                      className={
                        "border-b border-line transition-colors last:border-b-0 " +
                        (checked ? "bg-accent/[0.055]" : "hover:bg-base/60")
                      }
                    >
                      <td className="pl-4">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!kind}
                          className="block size-4 cursor-pointer accent-accent disabled:cursor-default"
                          aria-label={"选择任务 " + job.id.slice(0, 8)}
                          onChange={() =>
                            setSelectedIds((ids) => {
                              const next = new Set(ids);
                              if (checked) next.delete(job.id);
                              else next.add(job.id);
                              return next;
                            })
                          }
                        />
                      </td>
                      <td className="py-3.5 pr-4">
                        <div className="flex items-center gap-3">
                          {job.outputAssetId && (
                            <AssetThumbnail
                              key={job.outputAssetId}
                              asset={{ id: job.outputAssetId, name: "生成结果" }}
                              className="h-10 w-16 shrink-0 rounded-md border border-line bg-base text-fg-subtle"
                              fallback={<VideoIcon className="size-4" />}
                            />
                          )}
                          <div className="min-w-0">
                            <p
                              className="line-clamp-2 text-[13px] leading-5 wrap-anywhere text-fg"
                              title={job.prompt}
                            >
                              {job.prompt}
                            </p>
                            <div className="num mt-1 truncate text-fg-subtle" title={meta}>
                              {meta}
                            </div>
                            {job.errorMessage && (
                              <div className="mt-1 truncate text-danger" title={job.errorMessage}>
                                {job.errorMessage}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="pr-4">
                        <div className="truncate text-[13px] text-fg" title={job.model}>
                          {job.model}
                        </div>
                        <div className="num mt-1 truncate text-fg-subtle">
                          {String(job.params.durationSeconds ?? "—")}s ·{" "}
                          {String(job.params.aspectRatio ?? "—")}
                        </div>
                      </td>
                      <td>
                        <StatusBadge status={job.status} />
                      </td>
                      <td className="pr-5">
                        {active || complete ? (
                          <div role="progressbar" aria-label="生成进度" aria-valuenow={progress}>
                            <span className="num text-fg-muted">{progress}%</span>
                            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-elevated">
                              <span
                                className={
                                  "block h-full rounded-full transition-[width] duration-300 " +
                                  (complete ? "bg-success" : "bg-accent")
                                }
                                style={{ width: progress + "%" }}
                              />
                            </div>
                          </div>
                        ) : (
                          <span className="text-fg-subtle">—</span>
                        )}
                      </td>
                      <td className="num text-fg-muted">{job.attemptCount} 次</td>
                      <td className="pr-3">
                        <div className="flex items-center justify-end gap-1">
                          {kind === "cancel" && (
                            <button
                              type="button"
                              aria-label="取消任务"
                              onClick={() => setAction({ kind, jobs: [job] })}
                              className="icon-button hover:bg-danger/10 hover:text-danger"
                              title="取消任务"
                            >
                              <XIcon className="size-3.5" />
                            </button>
                          )}
                          {kind === "retry" && (
                            <button
                              type="button"
                              aria-label="恢复任务"
                              onClick={() => setAction({ kind, jobs: [job] })}
                              className="icon-button hover:bg-accent/10 hover:text-accent"
                              title="恢复任务"
                            >
                              <RefreshIcon className="size-3.5" />
                            </button>
                          )}
                          <Button variant="ghost" size="sm" onClick={() => setDetailId(job.id)}>
                            详情
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {action && (
        <JobActionDialog
          action={action}
          currentJobs={jobs}
          onClose={() => setAction(null)}
          onFinish={finish}
        />
      )}
      {detailId && (
        <JobDetailDialog
          key={detailId}
          jobId={detailId}
          providerName={providerName}
          status={jobList.find((job) => job.id === detailId)?.status}
          regenerated={jobList.filter((job) => job.sourceJobId === detailId)}
          onOpen={setDetailId}
          onUpdated={reload}
          onClose={() => setDetailId(null)}
        />
      )}
    </div>
  );
}
