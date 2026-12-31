import { useState } from "react";
import { jobsApi, type Job } from "../../shared/bridge/jobs";
import { errorMessage, formatDateTime } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Feedback } from "./ProductionUI";

export function JobResolutionDialog({
  job, lastAttemptAt, provider, mode, onBack, onSuccess,
}: {
  job: Job;
  lastAttemptAt?: string;
  provider: string;
  mode: "reconcile" | "regenerate";
  onBack: () => void;
  onSuccess: (next: Job) => void;
}) {
  const [remoteId, setRemoteId] = useState("");
  const [notAccepted, setNotAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const regenerate = mode === "regenerate";
  const label = regenerate ? "确认重新生成" : notAccepted ? "结束原任务" : "恢复查询";

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = regenerate
        ? await jobsApi.regenerate(job.id)
        : await jobsApi.reconcile(job.id, notAccepted ? null : remoteId.trim(), notAccepted);
      onSuccess(next);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={regenerate ? "重新生成" : "核对结果"}
      description={regenerate
        ? "将使用原参数创建一个独立任务，可能再次计费。原任务及其记录会保留，新任务不计入原批次。"
        : "请在服务商后台核对提交记录。若仍无法确定是否受理，请返回并保持待确认。"}
      onClose={() => { if (!busy) onBack(); }}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onBack}>返回</Button>
          <Button
            variant="primary"
            disabled={busy || (!regenerate && !notAccepted && !remoteId.trim())}
            onClick={() => void confirm()}
          >
            {busy ? "处理中…" : label}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-[13px] leading-relaxed">
        {regenerate && job.status === "unknown" && (
          <p className="text-danger">原任务可能已受理并计费。建议先返回核对结果，避免重复生成。</p>
        )}
        <div className="rounded-lg border border-line bg-base/55 p-3 wrap-anywhere">
          <p className="font-medium">{provider} · {job.model}</p>
          <p className="meta-text mt-1 text-fg-subtle">
            {job.id.slice(0, 8)} · {lastAttemptAt ? "最近尝试 " + formatDateTime(lastAttemptAt) : "创建于 " + formatDateTime(job.createdAt)}
          </p>
          <p className="meta-text mt-1 text-fg-muted">
            {String(job.params.durationSeconds ?? "—")}s · {String(job.params.aspectRatio ?? "—")}
          </p>
          <p className="mt-2 whitespace-pre-wrap text-fg-muted">{job.prompt}</p>
        </div>
        {!regenerate && (
          <>
            <label className="block">
              <span className="field-label">远端任务 ID</span>
              <input
                className="input mt-1.5"
                value={remoteId}
                placeholder="填写服务商返回的任务 ID，仅查询已有结果"
                disabled={busy || notAccepted}
                onChange={(event) => {
                  setRemoteId(event.target.value);
                  setError(null);
                }}
              />
              <span className="mt-1.5 block text-xs text-fg-muted">确认后将绑定此 ID，请核对服务商、提示词和提交时间。</span>
            </label>
            <label className="flex items-start gap-2 border-t border-line pt-4">
              <input
                className="mt-0.5 size-4 shrink-0 accent-accent"
                type="checkbox"
                disabled={busy || !!remoteId.trim()}
                checked={notAccepted}
                onChange={(event) => {
                  setNotAccepted(event.target.checked);
                  setError(null);
                }}
              />
              我已向服务商确认该请求未受理。将原任务标为已取消，之后可手动恢复。
            </label>
          </>
        )}
        {error && <Feedback message={error} />}
      </div>
    </Dialog>
  );
}
