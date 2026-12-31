import type { BatchSummary } from "../../shared/bridge/batch";
import { formatDateTime } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { StatusBadge } from "../../shared/ui/StatusBadge";
import { JobsIcon, RefreshIcon, TrashIcon } from "../../shared/ui/icons";

export function BatchCard({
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
  const { counts } = batch;
  const segments = [
    { key: "成功", value: counts.succeeded, color: "bg-success" },
    { key: "进行中", value: counts.active, color: "bg-accent" },
    { key: "排队", value: counts.queued, color: "bg-line-strong" },
    { key: "失败", value: counts.failed, color: "bg-danger" },
    { key: "待确认", value: counts.unknown, color: "bg-cool" },
    { key: "取消", value: counts.canceled, color: "bg-fg-subtle" },
  ];
  const busy = counts.active + counts.queued > 0;
  const protectedBatch = busy || counts.unknown > 0;
  const status = protectedBatch
    ? batch.status
    : counts.failed
      ? "failed"
      : counts.canceled === batch.totalJobs
        ? "canceled"
        : "done";

  return (
    <article className="min-w-0 px-4 py-4 xl:px-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-fg" title={batch.name}>
            {batch.name}
          </h3>
          <div className="num mt-1 flex items-center gap-2 text-xs text-fg-subtle">
            <span className="truncate" title={batch.model}>
              {batch.model}
            </span>
            <span className="shrink-0">·</span>
            <span className="shrink-0">{formatDateTime(batch.createdAt)}</span>
          </div>
        </div>
        <StatusBadge status={status} />
      </div>
      <div className="num mt-4 flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span>共 {batch.totalJobs} 个任务</span>
        {batch.estimatedCost > 0 && <span>预计 ${batch.estimatedCost.toFixed(2)}</span>}
      </div>
      <div aria-hidden="true" className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-elevated">
        {segments.map((segment) => (
          <span
            key={segment.key}
            className={segment.color + " h-full transition-[width] duration-300"}
            style={{ width: (segment.value / Math.max(1, batch.totalJobs)) * 100 + "%" }}
          />
        ))}
      </div>
      <div className="num mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {segments
          .filter((segment) => segment.value > 0)
          .map((segment) => (
            <span key={segment.key} className="flex items-center gap-1.5">
              <span className={"size-1.5 rounded-full " + segment.color} />
              {segment.key} {segment.value}
            </span>
          ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-1">
        <Button size="sm" onClick={onOpenJobs}>
          <JobsIcon className="size-3.5" /> 查看任务
        </Button>
        {counts.retryable > 0 && (
          <Button variant="ghost" size="sm" onClick={onRetry}>
            <RefreshIcon className="size-3.5" /> 恢复（{counts.retryable}）
          </Button>
        )}
        {busy && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            取消批次
          </Button>
        )}
        <button
          type="button"
          aria-label="删除批次"
          disabled={protectedBatch}
          title={protectedBatch ? "请先处理进行中和待确认的任务" : "删除批次"}
          onClick={onDelete}
          className="icon-button ml-auto hover:bg-danger/10 hover:text-danger"
        >
          <TrashIcon className="size-3.5" />
        </button>
      </div>
    </article>
  );
}
