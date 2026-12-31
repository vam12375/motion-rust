import { memo, useState } from "react";
import { jobsApi, type Job } from "../../shared/bridge/jobs";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { StatusBadge, statusLabel } from "../../shared/ui/StatusBadge";

export type JobAction = { kind: "cancel" | "retry"; jobs: Job[] };
export type JobActionResult = { accepted: Set<string>; errors: string[]; message: string };

export function actionFor(job: Job) {
  if (["queued", "submitting", "running", "downloading"].includes(job.status)) return "cancel";
  if (["failed", "canceled", "unknown"].includes(job.status)) return "retry";
  return null;
}

// 确认清单是本次操作的快照，进度变化时无需重绘每一行。
const ActionList = memo(function ActionList({ jobs }: { jobs: Job[] }) {
  return (
    <ul className="max-h-[40vh] divide-y divide-line overflow-y-auto rounded-lg border border-line bg-base/55 px-3">
      {jobs.map((job) => (
        <li key={job.id} className="flex items-center gap-3 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px]" title={job.prompt}>
              {job.prompt}
            </p>
            <p className="num mt-1 truncate text-xs text-fg-subtle">
              {job.id.slice(0, 8)} · {job.model}
            </p>
          </div>
          <StatusBadge status={job.status} />
        </li>
      ))}
    </ul>
  );
});

export function JobActionDialog({
  action,
  currentJobs,
  onClose,
  onFinish,
}: {
  action: JobAction;
  currentJobs: Job[];
  onClose: () => void;
  onFinish: (result: JobActionResult) => Promise<void>;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const busy = progress !== null;
  const retry = action.kind === "retry";
  const label = retry ? "重试" : "取消";
  const count = action.jobs.length;
  const pending = action.jobs.filter((job) => job.status === "unknown").length;

  async function confirm() {
    if (busy) return;
    setProgress(0);
    const latest = new Map(currentJobs.map((job) => [job.id, job]));
    const accepted = new Set<string>();
    const errors: string[] = [];
    // 串行提交，避免大批次占满 IPC。确认期间可能已有任务完成，以服务端返回的状态为准。
    for (const item of action.jobs) {
      const job = latest.get(item.id);
      let error = "";
      if (!job || actionFor(job) !== action.kind) {
        error = "任务状态已变化";
      } else {
        try {
          const result = await jobsApi[action.kind](job.id);
          if (
            retry ? result.status === "queued" : ["cancel_requested", "canceled"].includes(result.status)
          ) {
            accepted.add(job.id);
          } else {
            error = "当前状态为" + statusLabel(result.status);
          }
        } catch (err) {
          error = errorMessage(err) || "请求失败";
        }
      }
      if (error) errors.push(item.id.slice(0, 8) + " · " + error);
      setProgress(accepted.size + errors.length);
    }
    const summary = retry
      ? accepted.size + " 个任务已重新排队"
      : "已请求取消 " + accepted.size + " 个任务";
    const message = !accepted.size
      ? count + " 个任务均未处理，请查看原因。"
      : summary + (errors.length ? "，另有 " + errors.length + " 个未处理。" : "。");
    await onFinish({ accepted, errors, message });
  }

  return (
    <Dialog
      open
      title={label + " " + count + " 个任务"}
      onClose={() => {
        if (!busy) onClose();
      }}
      description={
        retry
          ? "以下任务将重新加入队列，可能再次计费。"
          : "排队中的任务将被取消。已提交的任务会请求停止，仍可能计费。"
      }
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            返回
          </Button>
          <Button variant={retry ? "primary" : "danger"} disabled={busy} onClick={() => void confirm()}>
            {busy ? "处理中 " + progress + " / " + count : "确认" + label}
          </Button>
        </>
      }
    >
      {pending > 0 && (
        <p className="mb-3 text-[13px] text-danger">
          有 {pending} 个任务的远端状态待确认，请先与服务商核对，避免重复生成。
        </p>
      )}
      <ActionList jobs={action.jobs} />
    </Dialog>
  );
}
