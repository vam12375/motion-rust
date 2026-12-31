import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../app/store";
import {
  jobsApi,
  onJobsChanged,
  onQueueChanged,
  type Job,
  type JobDetail,
  type ProviderInfo,
  type QueueStatus,
} from "../../shared/bridge/jobs";
import { errorMessage, formatDateTime } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import {
  JobsIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  XIcon,
} from "../../shared/ui/icons";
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
    return ["queued", "submitting", "running", "downloading", "cancel_requested"].includes(
      job.status,
    );
  }
  return job.status === filter;
}

function isActiveStatus(status: string): boolean {
  return ["submitting", "running", "downloading", "cancel_requested"].includes(status);
}

function isRetryable(status: string): boolean {
  return ["failed", "canceled", "unknown"].includes(status);
}

function JobDetailDialog({
  jobId,
  onClose,
}: {
  jobId: string | null;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!jobId) return;
    setLoading(true);
    setError(null);
    try {
      setDetail(await jobsApi.detail(jobId));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    setDetail(null);
    if (jobId) void load();
  }, [jobId, load]);

  const job = detail?.job;

  return (
    <Dialog
      open={jobId !== null}
      title="任务详情"
      description={job ? `${job.providerId} · ${job.model}` : undefined}
      onClose={onClose}
      widthClass="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshIcon className="h-3.5 w-3.5" />
            刷新
          </Button>
          <Button variant="primary" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      {!detail && !error ? (
        <div className="py-8 text-center text-xs text-fg-subtle">正在载入任务详情…</div>
      ) : null}
      {job ? (
        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          <div className="flex items-center justify-between gap-3">
            <StatusBadge status={job.status} />
            <span className="meta-text num text-fg-subtle">
              {job.id.slice(0, 8)} · 尝试 {job.attemptCount} 次
            </span>
          </div>

          <div className="rounded-xl border border-line bg-base/60 p-3.5">
            <div className="eyebrow">Prompt</div>
            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-fg-muted">
              {job.prompt}
            </p>
            {job.negativePrompt ? (
              <p className="mt-2 text-[11px] text-fg-subtle">
                负向：{job.negativePrompt}
              </p>
            ) : null}
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
            <div>
              <dt className="field-label">时长 / 画幅</dt>
              <dd className="num mt-1 text-fg-muted">
                {String(job.params.durationSeconds ?? "—")}s ·{" "}
                {String(job.params.aspectRatio ?? "—")}
              </dd>
            </div>
            <div>
              <dt className="field-label">创建时间</dt>
              <dd className="num mt-1 text-fg-muted">{formatDateTime(job.createdAt)}</dd>
            </div>
            <div>
              <dt className="field-label">远端任务 ID</dt>
              <dd className="mt-1 font-mono text-[11px] break-all text-fg-muted">
                {job.remoteTaskId ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="field-label">输出文件</dt>
              <dd className="mt-1 font-mono text-[11px] break-all text-fg-muted">
                {job.outputPath ?? "—"}
              </dd>
            </div>
          </dl>

          {job.errorMessage ? (
            <div
              role="alert"
              className="rounded-xl border border-danger/40 bg-danger/10 p-3.5 text-xs leading-relaxed text-danger"
            >
              <span className="font-mono text-[11px] opacity-80">
                {job.errorType ?? "error"} ·{" "}
              </span>
              {job.errorMessage}
            </div>
          ) : null}

          <div>
            <div className="eyebrow">Attempts / 尝试记录</div>
            {detail.attempts.length === 0 ? (
              <p className="mt-2 text-xs text-fg-subtle">尚未开始执行</p>
            ) : (
              <div className="mt-2 overflow-hidden rounded-xl border border-line bg-base/50">
                {detail.attempts.map((attempt) => (
                  <div
                    key={attempt.id}
                    className="flex items-start justify-between gap-3 border-b border-line/70 px-3.5 py-2.5 text-[11px] leading-relaxed last:border-b-0"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-fg-muted">
                        #{attempt.attemptNo} · {attempt.status}
                        {attempt.errorMessage ? (
                          <span className="ml-2 text-danger">{attempt.errorMessage}</span>
                        ) : null}
                      </div>
                      <div className="num mt-0.5 font-mono text-[11px] text-fg-subtle">
                        {formatDateTime(attempt.startedAt)}
                        {attempt.finishedAt ? ` → ${formatDateTime(attempt.finishedAt)}` : ""}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-fg-subtle">
                      {attempt.providerJobId?.slice(0, 18) ?? ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

export function JobsPage() {
  const project = useAppStore((state) => state.currentProject);
  const projectId = project?.id ?? "";

  const [jobs, setJobs] = useState<Job[]>([]);
  const [queue, setQueue] = useState<QueueStatus>({ paused: false, active: 0, queued: 0 });
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      const [jobList, status] = await Promise.all([
        jobsApi.list(projectId),
        jobsApi.status(),
      ]);
      setJobs(jobList);
      setQueue(status);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    let disposed = false;
    let unJobs: (() => void) | null = null;
    let unQueue: (() => void) | null = null;
    let reloadTimer: number | null = null;
    setLoading(true);
    void reload();
    jobsApi
      .providers()
      .then((list) => {
        if (!disposed) setProviders(list);
      })
      .catch(() => {});
    onJobsChanged((payload) => {
      if (payload.projectId !== projectId) return;
      // 进度事件较密集，合并到一次刷新。
      if (reloadTimer !== null) return;
      reloadTimer = window.setTimeout(() => {
        reloadTimer = null;
        if (!disposed) void reload();
      }, 250);
    })
      .then((fn) => {
        if (disposed) fn();
        else unJobs = fn;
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
      if (reloadTimer !== null) window.clearTimeout(reloadTimer);
      if (unJobs) unJobs();
      if (unQueue) unQueue();
    };
  }, [projectId, reload]);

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

  const visibleJobs = useMemo(
    () => jobs.filter((job) => matchesFilter(job, filter)),
    [jobs, filter],
  );

  const togglePause = async () => {
    try {
      const status = await jobsApi.pause(!queue.paused);
      setQueue(status);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const cancelJob = async (id: string) => {
    setBusyId(id);
    try {
      await jobsApi.cancel(id);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const retryJob = async (id: string) => {
    setBusyId(id);
    try {
      await jobsApi.retry(id);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1180px] px-8 py-8">
      <div className="flex items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <div className="eyebrow">Jobs</div>
          <h2 className="mt-3 font-display text-5xl italic leading-none tracking-tight text-fg">
            Queue
          </h2>
          <p className="mt-3 max-w-xl text-sm text-fg-muted">
            统一查看排队、提交、运行、下载与失败状态。任务持久化在 SQLite 中，应用重启后会恢复可查询的远端任务。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant={queue.paused ? "primary" : "secondary"}
            size="sm"
            onClick={() => void togglePause()}
          >
            {queue.paused ? (
              <PlayIcon className="h-3.5 w-3.5" />
            ) : (
              <PauseIcon className="h-3.5 w-3.5" />
            )}
            {queue.paused ? "继续派发" : "暂停派发"}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void reload()}>
            <RefreshIcon className="h-3.5 w-3.5" />
            刷新
          </Button>
        </div>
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
            className="cursor-pointer opacity-70 hover:opacity-100"
            onClick={() => setError(null)}
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-line bg-panel px-4 py-3.5">
          <div className="field-label">队列活跃</div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="num font-display text-3xl leading-none text-accent">{queue.active}</span>
            <span className="text-[11px] text-fg-subtle">
              {queue.paused ? "已暂停派发" : "运行中"}
            </span>
          </div>
        </div>
        <div className="rounded-2xl border border-line bg-panel px-4 py-3.5">
          <div className="field-label">排队等待</div>
          <div className="num mt-1.5 font-display text-3xl leading-none text-fg">{queue.queued}</div>
        </div>
        <div className="rounded-2xl border border-line bg-panel px-4 py-3.5">
          <div className="field-label">已完成</div>
          <div className="num mt-1.5 font-display text-3xl leading-none text-success">
            {counts.succeeded}
          </div>
        </div>
        <div className="rounded-2xl border border-line bg-panel px-4 py-3.5">
          <div className="field-label">失败 / 待确认</div>
          <div className="num mt-1.5 font-display text-3xl leading-none text-danger">
            {counts.failed + counts.unknown}
          </div>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-1.5">
        {FILTERS.map((item) => {
          const active = filter === item.key;
          return (
            <button
              key={item.key}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(item.key)}
              className={`num cursor-pointer rounded-full border px-3 py-1.5 text-xs transition-colors ${
                active
                  ? "border-accent/70 bg-accent/10 text-accent"
                  : "border-line bg-panel text-fg-muted hover:border-line-strong hover:text-fg"
              }`}
            >
              {item.label}
              <span
                className={`ml-1.5 font-mono text-[11px] ${active ? "text-accent/80" : "text-fg-subtle"}`}
              >
                {counts[item.key]}
              </span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="mt-6 rounded-2xl border border-line bg-panel px-6 py-12 text-center text-xs text-fg-subtle">
          正在载入任务…
        </div>
      ) : visibleJobs.length === 0 ? (
        <div className="mt-6 grid-paper flex flex-col items-center rounded-2xl border border-dashed border-line-strong px-8 py-16 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
            <JobsIcon className="h-6 w-6" />
          </div>
          <h3 className="mt-4 text-base font-semibold text-fg">
            {jobs.length === 0 ? "还没有生成任务" : "该筛选条件下没有任务"}
          </h3>
          <p className="mt-2 max-w-sm text-xs leading-relaxed text-fg-muted">
            {jobs.length === 0
              ? "到「分镜」勾选镜头提交批次，或在「批量生成」填写提示词创建批次。"
              : "切换筛选条件查看其他状态的任务。"}
          </p>
        </div>
      ) : (
        <div className="mt-4 overflow-hidden rounded-2xl border border-line bg-panel">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-line text-[11px] tracking-[0.02em] text-fg-subtle">
                  <th className="w-24 px-4 py-3 font-medium">状态</th>
                  <th className="min-w-[260px] px-3 py-3 font-medium">提示词</th>
                  <th className="w-36 px-3 py-3 font-medium">模型 / 参数</th>
                  <th className="w-28 px-3 py-3 font-medium">进度</th>
                  <th className="w-16 px-3 py-3 font-medium">尝试</th>
                  <th className="w-32 px-4 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleJobs.map((job) => {
                  const active = isActiveStatus(job.status);
                  return (
                    <tr key={job.id} className="border-b border-line/70 last:border-b-0 hover:bg-base/40">
                      <td className="px-4 py-3 align-top">
                        <StatusBadge status={job.status} />
                      </td>
                      <td className="max-w-0 px-3 py-3 align-top">
                        <div className="line-clamp-2 text-fg">{job.prompt}</div>
                        <div className="meta-text num mt-1 truncate text-fg-subtle">
                          {providerName(job.providerId)} · {formatDateTime(job.createdAt)}
                          {job.batchId ? ` · 批次 ${job.batchId.slice(0, 6)}` : ""}
                        </div>
                        {job.errorMessage ? (
                          <div className="mt-1 line-clamp-1 text-[11px] text-danger">
                            {job.errorMessage}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="meta-text truncate text-fg-muted">{job.model}</div>
                        <div className="meta-text num mt-1 text-fg-subtle">
                          {String(job.params.durationSeconds ?? "—")}s ·{" "}
                          {String(job.params.aspectRatio ?? "—")}
                        </div>
                      </td>
                      <td className="px-3 py-3 align-top">
                        {active ? (
                          <div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-base">
                              <span
                                className="block h-full rounded-full bg-accent transition-[width] duration-500"
                                style={{
                                  width: `${Math.round(Math.max(0.04, Math.min(1, job.progress)) * 100)}%`,
                                }}
                              />
                            </div>
                            <div className="meta-text num mt-1 text-fg-subtle">
                              {Math.round(job.progress * 100)}%
                            </div>
                          </div>
                        ) : (
                          <span className="meta-text text-fg-subtle">—</span>
                        )}
                      </td>
                      <td className="num px-3 py-3 align-top font-mono text-[11px] text-fg-muted">
                        {job.attemptCount}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDetailId(job.id)}
                          >
                            详情
                          </Button>
                          {active || job.status === "queued" ? (
                            <button
                              type="button"
                              aria-label="取消任务"
                              disabled={busyId === job.id}
                              onClick={() => void cancelJob(job.id)}
                              className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-danger disabled:opacity-40"
                              title="取消任务"
                            >
                              <XIcon className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                          {isRetryable(job.status) ? (
                            <button
                              type="button"
                              aria-label="重试任务"
                              disabled={busyId === job.id}
                              onClick={() => void retryJob(job.id)}
                              className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-accent disabled:opacity-40"
                              title="重试任务"
                            >
                              <RefreshIcon className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <JobDetailDialog jobId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}
