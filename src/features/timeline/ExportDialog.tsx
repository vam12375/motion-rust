import { useEffect, useState } from "react";
import type { ExportRecord, ExportOptions, TimelineSettings } from "../../shared/bridge/timeline";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { CheckIcon, DownloadIcon } from "../../shared/ui/icons";

export function ExportDialog({
  open,
  settings,
  defaultName,
  running,
  progress,
  stage,
  result,
  error,
  onClose,
  onStart,
}: {
  open: boolean;
  settings: TimelineSettings;
  defaultName: string;
  running: boolean;
  progress: number;
  stage: string;
  result: ExportRecord | null;
  error: string | null;
  onClose: () => void;
  onStart: (options: ExportOptions) => Promise<void>;
}) {
  const [name, setName] = useState(defaultName);
  const [width, setWidth] = useState(settings.width);
  const [height, setHeight] = useState(settings.height);
  const [fps, setFps] = useState(settings.fps);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(defaultName);
    setWidth(settings.width);
    setHeight(settings.height);
    setFps(settings.fps);
    setCopyError(false);
    setCopied(false);
  }, [open, defaultName, settings]);

  const presets = [
    { label: "横屏 720p", width: 1280, height: 720 },
    { label: "横屏 1080p", width: 1920, height: 1080 },
    { label: "竖屏 1080p", width: 1080, height: 1920 },
  ];

  return (
    <Dialog
      open={open}
      title="导出成片"
      description={result ? "成片已加入素材库。" : "在本机合成 MP4，保存到项目的 exports 目录。"}
      onClose={onClose}
      widthClass="max-w-lg"
      footer={
        <>
          <Button variant={result ? "primary" : "ghost"} onClick={onClose} disabled={running}>
            {result ? "关闭" : "取消"}
          </Button>
          {!result ? (
            <Button
              variant="primary"
              disabled={running}
              type="submit"
              form="timeline-export"
            >
              <DownloadIcon className="h-4 w-4" />
              {running ? "导出中…" : "开始导出"}
            </Button>
          ) : null}
        </>
      }
    >
      {result ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-success/20 text-success">
              <CheckIcon className="size-4" />
            </span>
            <div>
              <div className="text-sm font-medium text-fg">导出完成</div>
              <div className="mt-0.5 break-all text-xs text-fg-muted">{result.name}</div>
            </div>
          </div>
          <div>
            <div className="field-label">输出路径</div>
            <div className="mt-2 flex items-start gap-2 rounded-xl border border-line bg-base/60 p-3">
              <code className="min-w-0 flex-1 select-all break-all font-mono text-[11px] leading-relaxed text-fg-muted">
                {result.absolutePath}
              </code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(result.absolutePath);
                    setCopied(true);
                    setCopyError(false);
                  } catch {
                    setCopied(false);
                    setCopyError(true);
                  }
                }}
                className="shrink-0 cursor-pointer rounded-md border border-line px-2.5 py-1 text-[11px] text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
              >
                {copied ? "已复制" : "复制"}
              </button>
            </div>
            {copyError && <p role="alert" className="mt-2 text-xs text-danger">无法访问剪贴板，请手动复制上面的路径。</p>}
          </div>
        </div>
      ) : (
        <form
          id="timeline-export"
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!running) void onStart({ name, width, height, fps });
          }}
        >
          <Field label="文件名" hint="MP4">
            <input
              className="input"
              value={name}
              maxLength={80}
              disabled={running}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>

          <fieldset className="grid grid-cols-3 gap-2">
            <legend className="field-label mb-2">分辨率预设</legend>
            {presets.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={running}
                aria-pressed={width === preset.width && height === preset.height}
                onClick={() => {
                  setWidth(preset.width);
                  setHeight(preset.height);
                }}
                className="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border border-line-strong px-2 py-3 text-xs font-medium text-fg-muted transition-colors hover:bg-base aria-pressed:border-accent aria-pressed:bg-accent/5 aria-pressed:text-accent disabled:opacity-50"
              >
                <span className="flex h-5 items-center" aria-hidden="true">
                  <span className="rounded-[3px] border-[1.5px] border-current" style={{
                    width: preset.width / 96,
                    height: preset.height / 96,
                  }} />
                </span>
                {preset.label}
                <span className="meta-text">{preset.width} × {preset.height}</span>
              </button>
            ))}
          </fieldset>
          <div className="grid grid-cols-3 gap-3">
            <Field label="宽度" hint="px">
              <input
                type="number"
                className="input"
                value={width || ""}
                min={160}
                max={3840}
                required
                disabled={running}
                onChange={(event) => setWidth(Number(event.target.value))}
              />
            </Field>
            <Field label="高度" hint="px">
              <input
                type="number"
                className="input"
                value={height || ""}
                min={160}
                max={2160}
                required
                disabled={running}
                onChange={(event) => setHeight(Number(event.target.value))}
              />
            </Field>
            <Field label="帧率">
              <Select
                aria-label="帧率"
                value={String(fps)}
                disabled={running}
                options={[
                  { value: "24", label: "24 fps" },
                  { value: "25", label: "25 fps" },
                  { value: "30", label: "30 fps" },
                ]}
                onChange={(next) => setFps(Number(next))}
              />
            </Field>
          </div>

          {running ? (
            <div className="rounded-xl border border-line bg-base/60 p-4">
              <div className="flex items-center justify-between text-xs">
                <span className="text-fg-muted">{stage || "导出中…"}</span>
                <span className="font-mono text-fg-subtle">
                  {Math.round(progress * 100)}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="导出进度"
                aria-valuenow={Math.round(progress * 100)}
                className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-elevated"
              >
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-500"
                  style={{ width: `${Math.round(progress * 100)}%` }}
                />
              </div>
            </div>
          ) : null}

          {error ? (
            <div role="alert" className="break-all rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-xs leading-relaxed text-danger">
              {error}
            </div>
          ) : null}
        </form>
      )}
    </Dialog>
  );
}
