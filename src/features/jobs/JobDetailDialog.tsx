import { useCallback, useEffect, useRef, useState } from "react";
import { jobsApi, type Job, type JobDetail } from "../../shared/bridge/jobs";
import { errorMessage, formatDateTime } from "../../shared/format";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { StatusBadge, statusLabel } from "../../shared/ui/StatusBadge";
import { RefreshIcon, VideoIcon } from "../../shared/ui/icons";
import { Feedback } from "./ProductionUI";
import { JobResolutionDialog } from "./JobResolutionDialog";

export function JobDetailDialog({
  jobId,
  providerName,
  status,
  regenerated,
  onOpen,
  onUpdated,
  onClose,
}: {
  jobId: string;
  providerName: (id: string) => string;
  status?: string;
  regenerated: Job[];
  onOpen: (jobId: string) => void;
  onUpdated: () => Promise<void>;
  onClose: () => void;
}) {
  const [resolution, setResolution] = useState<"reconcile" | "regenerate" | null>(null);
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    setError(null);
    try {
      const result = await jobsApi.detail(jobId);
      if (request === latest.current) setDetail(result);
    } catch (err) {
      if (request === latest.current) setError(errorMessage(err));
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    void load();
  }, [jobId, status, load]);

  const job = detail?.job;
  const sourceId = job?.sourceJobId;
  if (job && resolution) {
    return (
      <JobResolutionDialog
        job={job}
        lastAttemptAt={detail.attempts[detail.attempts.length - 1]?.startedAt}
        provider={providerName(job.providerId)}
        mode={resolution}
        onBack={() => setResolution(null)}
        onSuccess={(next) => {
          setResolution(null);
          if (next.id === jobId) void load();
          else onOpen(next.id);
          void onUpdated();
        }}
      />
    );
  }

  return (
    <Dialog
      open
      title="任务详情"
      onClose={onClose}
      widthClass="max-w-2xl"
      footer={
        <>
          {job && ["succeeded", "failed", "unknown", "canceled"].includes(job.status) && (
            <Button className="mr-auto" disabled={loading} onClick={() => setResolution("regenerate")}>
              重新生成
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshIcon className="h-3.5 w-3.5" />
            刷新
          </Button>
          {job?.status === "unknown" ? (
            <Button variant="primary" disabled={loading} onClick={() => setResolution("reconcile")}>
              核对结果
            </Button>
          ) : (
            <Button variant="primary" onClick={onClose}>关闭</Button>
          )}
        </>
      }
    >
      {error && <Feedback message={error} />}
      {!detail && !error ? (
        <div className="py-8 text-center text-xs text-fg-subtle">正在载入任务详情…</div>
      ) : null}
      {job && detail ? (
        <div className="space-y-4 text-[13px]">
          <div className="flex items-center gap-3">
            {job.outputAssetId && (
              <AssetThumbnail
                key={job.outputAssetId}
                asset={{ id: job.outputAssetId, name: "生成结果" }}
                className="h-12 w-20 shrink-0 rounded-md border border-line bg-base text-fg-subtle"
                fallback={<VideoIcon className="size-4" />}
              />
            )}
            <div className="min-w-0 flex-1">
              <p className="font-medium wrap-anywhere text-fg">
                {providerName(job.providerId)} · {job.model}
              </p>
              <p className="meta-text mt-1 text-fg-subtle" title={job.id}>
                {job.id.slice(0, 8)} · 尝试 {job.attemptCount} 次
              </p>
            </div>
            <StatusBadge status={job.status} />
          </div>

          {(sourceId || regenerated.length > 0) && (
            <div className="flex flex-wrap gap-2">
              {sourceId && (
                <Button size="sm" title={sourceId} onClick={() => onOpen(sourceId)}>
                  原任务 {sourceId.slice(0, 8)}
                </Button>
              )}
              {regenerated.map((item) => (
                <Button key={item.id} size="sm" title={item.id} onClick={() => onOpen(item.id)}>
                  新任务 {item.id.slice(0, 8)} · {statusLabel(item.status)}
                </Button>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-line bg-base/70 p-3.5">
            <h3 className="font-medium text-fg">提示词</h3>
            <p className="mt-1.5 leading-relaxed whitespace-pre-wrap wrap-anywhere text-fg-muted">
              {job.prompt}
            </p>
            {job.negativePrompt && (
              <div className="mt-3 border-t border-line pt-3">
                <h3 className="font-medium text-fg">负向提示词</h3>
                <p className="mt-1.5 leading-relaxed whitespace-pre-wrap wrap-anywhere text-fg-muted">
                  {job.negativePrompt}
                </p>
              </div>
            )}
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
            <div>
              <dt className="field-label">时长 / 画幅</dt>
              <dd className="num mt-1 text-fg-muted">
                {String(job.params.durationSeconds ?? "—")}s · {String(job.params.aspectRatio ?? "—")}
              </dd>
            </div>
            <div>
              <dt className="field-label">创建时间</dt>
              <dd className="num mt-1 text-fg-muted">{formatDateTime(job.createdAt)}</dd>
            </div>
            {typeof job.params.referenceAssetId === "string" && <div className="col-span-2">
              <dt className="field-label">首帧素材 ID</dt>
              <dd className="mt-1 font-mono break-all text-fg-muted">{job.params.referenceAssetId}</dd>
            </div>}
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
              className="rounded-lg border border-danger/25 bg-danger/[0.06] p-3.5 text-xs leading-relaxed wrap-anywhere text-danger"
            >
              <span className="font-mono text-[11px] opacity-80">{job.errorType ?? "error"} · </span>
              {job.errorMessage}
            </div>
          ) : null}

          <div>
            <h3 className="font-medium text-fg">Attempts / 尝试记录</h3>
            {detail.attempts.length === 0 ? (
              <p className="mt-2 text-xs text-fg-subtle">尚未开始执行</p>
            ) : (
              <div className="mt-2 overflow-hidden rounded-lg border border-line">
                {detail.attempts.map((attempt) => (
                  <div
                    key={attempt.id}
                    className="flex items-start justify-between gap-3 border-b border-line/70 px-3.5 py-2.5 text-[11px] leading-relaxed last:border-b-0"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs wrap-anywhere text-fg-muted">
                        #{attempt.attemptNo} · {statusLabel(attempt.status)}
                        {attempt.responseSummary && <span className="ml-2">{attempt.responseSummary}</span>}
                        {attempt.errorMessage ? (
                          <span className="ml-2 text-danger">{attempt.errorMessage}</span>
                        ) : null}
                      </div>
                      <div className="num mt-0.5 font-mono text-[11px] text-fg-subtle">
                        {formatDateTime(attempt.startedAt)}
                        {attempt.finishedAt ? ` → ${formatDateTime(attempt.finishedAt)}` : ""}
                      </div>
                    </div>
                    {attempt.providerJobId && (
                      <span className="max-w-[42%] select-all font-mono text-[11px] break-all text-fg-subtle">
                        {attempt.providerJobId}
                      </span>
                    )}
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
