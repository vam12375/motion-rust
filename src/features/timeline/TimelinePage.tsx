import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { convertFileSrc } from "../../shared/bridge/runtime";
import { useAppStore } from "../../app/store";
import { assetsApi, type Asset } from "../../shared/bridge/assets";
import {
  onExportProgress,
  timelineApi,
  type ExportOptions,
  type ExportRecord,
  type TimelineClip,
  type TimelineSettings,
} from "../../shared/bridge/timeline";
import { errorMessage, formatDateTime } from "../../shared/format";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import {
  CaptionIcon,
  DownloadIcon,
  MusicIcon,
  PlayIcon,
  PlusIcon,
  ScissorsIcon,
  TrashIcon,
  VideoIcon,
  XIcon,
} from "../../shared/ui/icons";
import { StatusBadge } from "../../shared/ui/StatusBadge";

const TRACKS = [
  { key: "video", label: "视频", height: "h-16", icon: VideoIcon },
  { key: "audio", label: "音频", height: "h-12", icon: MusicIcon },
  { key: "text", label: "字幕", height: "h-10", icon: CaptionIcon },
] as const;

type TrackKey = (typeof TRACKS)[number]["key"];

function uid(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clipStyle(track: string, selected: boolean): string {
  if (track === "audio") {
    return selected
      ? "border-cool/80 bg-cool/20 text-fg"
      : "border-cool/40 bg-cool/10 text-fg-muted hover:border-cool/60";
  }
  if (track === "text") {
    return selected
      ? "border-success/80 bg-success/20 text-fg"
      : "border-success/40 bg-success/10 text-fg-muted hover:border-success/60";
  }
  return selected
    ? "border-accent/80 bg-accent/20 text-fg"
    : "border-accent/40 bg-accent/10 text-fg-muted hover:border-accent/60";
}

function TrackIcon({ track }: { track: TrackKey }) {
  if (track === "audio") return <MusicIcon className="h-3.5 w-3.5" />;
  if (track === "text") return <CaptionIcon className="h-3.5 w-3.5" />;
  return <VideoIcon className="h-3.5 w-3.5" />;
}

function ExportDialog({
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

  useEffect(() => {
    if (!open) return;
    setName(defaultName);
    setWidth(settings.width);
    setHeight(settings.height);
    setFps(settings.fps);
    setCopied(false);
  }, [open, defaultName, settings]);

  const presets = [
    { label: "720p", width: 1280, height: 720 },
    { label: "1080p", width: 1920, height: 1080 },
    { label: "竖屏 1080×1920", width: 1080, height: 1920 },
  ];

  return (
    <Dialog
      open={open}
      title="导出成片"
      description="使用本机 FFmpeg 按时间线顺序合成 MP4，导出结果会保存到项目 exports 目录并登记到素材库。"
      onClose={onClose}
      widthClass="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={running}>
            {result ? "关闭" : "取消"}
          </Button>
          {!result ? (
            <Button
              variant="primary"
              disabled={running}
              onClick={() => void onStart({ name, width, height, fps })}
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
              <PlayIcon className="h-3.5 w-3.5" />
            </span>
            <div>
              <div className="text-sm font-medium text-fg">导出完成</div>
              <div className="mt-0.5 text-xs text-fg-muted">{result.name}</div>
            </div>
          </div>
          <div>
            <div className="field-label">输出路径</div>
            <div className="mt-2 flex items-start gap-2 rounded-xl border border-line bg-base/60 p-3">
              <code className="min-w-0 flex-1 break-all font-mono text-[11px] leading-relaxed text-fg-muted">
                {result.absolutePath}
              </code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(result.absolutePath);
                    setCopied(true);
                  } catch {
                    setCopied(false);
                  }
                }}
                className="shrink-0 cursor-pointer rounded-lg border border-line px-2.5 py-1 text-[11px] text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
              >
                {copied ? "已复制" : "复制"}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <Field label="文件名">
            <input
              className="input"
              value={name}
              disabled={running}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>

          <div className="grid grid-cols-3 gap-3">
            <Field label="宽">
              <input
                type="number"
                className="input"
                value={width}
                disabled={running}
                onChange={(event) => setWidth(Number(event.target.value) || 1280)}
              />
            </Field>
            <Field label="高">
              <input
                type="number"
                className="input"
                value={height}
                disabled={running}
                onChange={(event) => setHeight(Number(event.target.value) || 720)}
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

          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={running}
                onClick={() => {
                  setWidth(preset.width);
                  setHeight(preset.height);
                }}
                className={`num cursor-pointer rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors disabled:opacity-50 ${
                  width === preset.width && height === preset.height
                    ? "border-accent/70 bg-accent/10 text-accent"
                    : "border-line bg-base/60 text-fg-muted hover:text-fg"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {running ? (
            <div className="rounded-xl border border-line bg-base/60 p-4">
              <div className="flex items-center justify-between text-xs">
                <span className="text-fg-muted">{stage || "导出中…"}</span>
                <span className="font-mono text-fg-subtle">
                  {Math.round(progress * 100)}%
                </span>
              </div>
              <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-panel">
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-500"
                  style={{ width: `${Math.round(progress * 100)}%` }}
                />
              </div>
              <p className="mt-2.5 text-[11px] text-fg-subtle">
                正在用 FFmpeg 渲染片段并拼接，请稍候…
              </p>
            </div>
          ) : null}

          {error ? (
            <div className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-xs leading-relaxed text-danger">
              {error}
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

export function TimelinePage() {
  const project = useAppStore((state) => state.currentProject);
  const projectId = project?.id ?? "";

  const [clips, setClips] = useState<TimelineClip[]>([]);
  const [settings, setSettings] = useState<TimelineSettings>({
    width: 1280,
    height: 720,
    fps: 24,
  });
  const [assets, setAssets] = useState<Asset[]>([]);
  const [exports, setExports] = useState<ExportRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [pps, setPps] = useState(64);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportRunning, setExportRunning] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStage, setExportStage] = useState("");
  const [exportResult, setExportResult] = useState<ExportRecord | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const clipsRef = useRef<TimelineClip[]>([]);
  clipsRef.current = clips;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const ppsRef = useRef(pps);
  ppsRef.current = pps;
  const saveTimerRef = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const scheduleSave = useCallback(
    (nextClips: TimelineClip[]) => {
      setSaveState("saving");
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        timelineApi
          .save(projectId, { settings: settingsRef.current, clips: nextClips })
          .then(() => setSaveState("saved"))
          .catch((err) => {
            setSaveState("idle");
            setError(errorMessage(err));
          });
      }, 450);
    },
    [projectId],
  );

  const mutateClips = useCallback(
    (updater: (prev: TimelineClip[]) => TimelineClip[]) => {
      const next = updater(clipsRef.current);
      clipsRef.current = next;
      setClips(next);
      scheduleSave(next);
    },
    [scheduleSave],
  );

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      const [loaded, assetList, exportList] = await Promise.all([
        timelineApi.load(projectId),
        assetsApi.list(projectId).catch(() => [] as Asset[]),
        timelineApi.exportsList(projectId).catch(() => [] as ExportRecord[]),
      ]);
      clipsRef.current = loaded.clips;
      settingsRef.current = loaded.settings;
      setClips(loaded.clips);
      setSettings(loaded.settings);
      setAssets(assetList);
      setExports(exportList);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    setSelectedId(null);
    setPlayhead(0);
    void reload();
  }, [reload]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void timelineApi
          .save(projectId, { settings: settingsRef.current, clips: clipsRef.current })
          .catch(() => {});
      }
    };
  }, [projectId]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    onExportProgress((payload) => {
      if (disposed) return;
      setExportProgress(payload.progress);
      setExportStage(payload.stage);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, []);

  const selectedClip = useMemo(
    () => clips.find((clip) => clip.id === selectedId) ?? null,
    [clips, selectedId],
  );

  const previewClip = useMemo(() => {
    if (selectedClip?.track === "video" && selectedClip.assetAbsolutePath) {
      return selectedClip;
    }
    return (
      clips.find((clip) => clip.track === "video" && clip.assetAbsolutePath) ?? null
    );
  }, [clips, selectedClip]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !previewClip) return;
    const target =
      previewClip.trimStart +
      Math.max(
        0,
        Math.min(previewClip.duration, playhead - previewClip.startTime),
      );
    if (Number.isFinite(target) && Math.abs(video.currentTime - target) > 0.08 && video.paused) {
      try {
        video.currentTime = target;
      } catch {
        // 忽略尚未加载完成的 seek 失败
      }
    }
  }, [playhead, previewClip]);

  const totalDuration = useMemo(() => {
    const end = clips.reduce(
      (max, clip) => Math.max(max, clip.startTime + clip.duration),
      0,
    );
    return Math.max(30, Math.ceil(end + 5));
  }, [clips]);

  const timelineWidth = totalDuration * pps;

  const beginDrag = (
    event: ReactPointerEvent,
    clip: TimelineClip,
    mode: "move" | "trim-start" | "trim-end",
  ) => {
    event.stopPropagation();
    event.preventDefault();
    setSelectedId(clip.id);
    const startX = event.clientX;
    const original = { ...clip };

    const onMove = (moveEvent: PointerEvent) => {
      const delta = (moveEvent.clientX - startX) / ppsRef.current;
      mutateClips((prev) =>
        prev.map((item) => {
          if (item.id !== original.id) return item;
          if (mode === "move") {
            return { ...item, startTime: Math.max(0, round1(original.startTime + delta)) };
          }
          if (mode === "trim-end") {
            return { ...item, duration: Math.max(0.2, round1(original.duration + delta)) };
          }
          // trim-start：保持片段结束时间不变，同时调整素材裁切起点
          const desiredStart = Math.max(0, original.startTime + delta);
          const appliedDelta = desiredStart - original.startTime;
          const nextTrim = Math.max(0, round1(original.trimStart + appliedDelta));
          const finalDelta = nextTrim - original.trimStart;
          return {
            ...item,
            startTime: round1(original.startTime + finalDelta),
            trimStart: nextTrim,
            duration: Math.max(0.2, round1(original.duration - finalDelta)),
          };
        }),
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startScrub = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const apply = (clientX: number) => {
      setPlayhead(Math.max(0, round1((clientX - rect.left) / ppsRef.current)));
    };
    apply(event.clientX);
    const onMove = (moveEvent: PointerEvent) => apply(moveEvent.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const addTextClip = () => {
    const trackClips = clipsRef.current.filter((clip) => clip.track === "text");
    const clip: TimelineClip = {
      id: uid("clip"),
      projectId,
      assetId: null,
      track: "text",
      startTime: round1(playhead),
      duration: 3,
      trimStart: 0,
      transition: "none",
      transitionDuration: 0,
      textContent: "字幕文本",
      label: "字幕",
      orderIndex: trackClips.length,
    };
    mutateClips((prev) => [...prev, clip]);
    setSelectedId(clip.id);
  };

  const addAssetClip = (asset: Asset) => {
    if (asset.kind !== "video" && asset.kind !== "audio") return;
    const track: TrackKey = asset.kind === "video" ? "video" : "audio";
    const trackClips = clipsRef.current.filter((clip) => clip.track === track);
    const startTime = trackClips.reduce(
      (max, clip) => Math.max(max, clip.startTime + clip.duration),
      0,
    );
    const duration =
      asset.mediaInfo.duration > 0
        ? Math.max(0.5, Math.min(60, asset.mediaInfo.duration))
        : 5;
    const clip: TimelineClip = {
      id: uid("clip"),
      projectId,
      assetId: asset.id,
      track,
      startTime,
      duration,
      trimStart: 0,
      transition: "none",
      transitionDuration: 0.5,
      textContent: null,
      label: asset.name,
      orderIndex: trackClips.length,
      assetName: asset.name,
      assetKind: asset.kind,
      assetAbsolutePath: asset.absolutePath,
      assetDuration: asset.mediaInfo.duration,
    };
    mutateClips((prev) => [...prev, clip]);
    setSelectedId(clip.id);
    setPickerOpen(false);
  };

  const deleteClip = (id: string) => {
    mutateClips((prev) => prev.filter((clip) => clip.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const splitSelected = () => {
    const clip = selectedClip;
    if (!clip) return;
    if (
      playhead <= clip.startTime + 0.15 ||
      playhead >= clip.startTime + clip.duration - 0.15
    ) {
      setError("请先把播放头移动到所选片段内部，再进行分割");
      return;
    }
    const offset = playhead - clip.startTime;
    const right: TimelineClip = {
      ...clip,
      id: uid("clip"),
      startTime: round1(playhead),
      duration: round1(clip.duration - offset),
      trimStart: round1(clip.trimStart + offset),
      orderIndex: clip.orderIndex + 1,
    };
    mutateClips((prev) => [
      ...prev.map((item) =>
        item.id === clip.id ? { ...item, duration: round1(offset) } : item,
      ),
      right,
    ]);
    setSelectedId(right.id);
  };

  const patchClip = (id: string, patch: Partial<TimelineClip>) => {
    mutateClips((prev) =>
      prev.map((clip) => (clip.id === id ? { ...clip, ...patch } : clip)),
    );
  };

  const startExport = async (options: ExportOptions) => {
    setExportRunning(true);
    setExportProgress(0.02);
    setExportStage("准备中");
    setExportResult(null);
    setExportError(null);
    try {
      const record = await timelineApi.export(projectId, options);
      setExportResult(record);
      setExportProgress(1);
      setExportStage("导出完成");
      const [assetList, exportList] = await Promise.all([
        assetsApi.list(projectId),
        timelineApi.exportsList(projectId),
      ]);
      setAssets(assetList);
      setExports(exportList);
    } catch (err) {
      setExportError(errorMessage(err));
    } finally {
      setExportRunning(false);
    }
  };

  const mediaAssets = assets.filter(
    (asset) => asset.kind === "video" || asset.kind === "audio",
  );
  const tickStep = pps < 40 ? 2 : 1;
  const ticks = Array.from(
    { length: Math.floor(totalDuration / tickStep) + 1 },
    (_, index) => index * tickStep,
  );

  return (
    <div className="mx-auto max-w-[1180px] px-8 py-8">
      <div className="flex items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <div className="eyebrow">Timeline</div>
          <h2 className="mt-3 font-display text-5xl italic leading-none tracking-tight text-fg">
            Cut
          </h2>
          <p className="mt-3 max-w-xl text-sm text-fg-muted">
            把素材排入视频、音频与字幕轨，调整顺序与裁切，通过本机 FFmpeg 合成导出 MP4。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`text-[11px] tracking-[0.02em] ${
              saveState === "saving" ? "text-accent" : "text-fg-subtle"
            }`}
          >
            {saveState === "saving" ? "保存中…" : saveState === "saved" ? "已保存" : "自动保存"}
          </span>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setExportResult(null);
              setExportError(null);
              setExportProgress(0);
              setExportStage("");
              setExportOpen(true);
            }}
            disabled={!clips.some((clip) => clip.track === "video")}
          >
            <DownloadIcon className="h-3.5 w-3.5" />
            导出成片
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
            className="cursor-pointer rounded-full p-0.5 opacity-70 transition-opacity hover:opacity-100"
            onClick={() => setError(null)}
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="py-24 text-center text-xs text-fg-subtle">正在载入时间线…</div>
      ) : (
        <>
          <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-[1.15fr_0.85fr]">
            {/* 预览 */}
            <div className="overflow-hidden rounded-2xl border border-line bg-panel">
              <div className="flex items-center justify-between border-b border-line px-4 py-3">
                <span className="eyebrow">Preview</span>
                <span className="meta-text truncate text-fg-subtle">
                  {previewClip?.assetName ?? "未选择视频片段"}
                </span>
              </div>
              <div className="flex aspect-video items-center justify-center bg-black/70">
                {previewClip?.assetAbsolutePath ? (
                  <video
                    key={previewClip.id}
                    ref={videoRef}
                    src={convertFileSrc(previewClip.assetAbsolutePath)}
                    controls
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div className="text-center">
                    <VideoIcon className="mx-auto h-7 w-7 text-fg-subtle" />
                    <p className="mt-3 text-xs text-fg-subtle">
                      从素材库或下方按钮添加视频片段后即可预览
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* 片段属性 */}
            <div className="rounded-2xl border border-line bg-panel p-5">
              <div className="flex items-center justify-between">
                <span className="eyebrow">Clip inspector</span>
                {selectedClip ? (
                  <span className="meta-text text-fg-subtle">
                    {selectedClip.track} · {selectedClip.id.slice(0, 8)}
                  </span>
                ) : null}
              </div>
              {selectedClip ? (
                <div className="mt-4 space-y-4">
                  <Field label="标签">
                    <input
                      className="input"
                      value={selectedClip.label}
                      onChange={(event) =>
                        patchClip(selectedClip.id, { label: event.target.value })
                      }
                    />
                  </Field>

                  <div className="grid grid-cols-3 gap-3">
                    <Field label="开始（秒）">
                      <input
                        type="number"
                        min={0}
                        step={0.1}
                        className="input"
                        value={selectedClip.startTime}
                        onChange={(event) =>
                          patchClip(selectedClip.id, {
                            startTime: Math.max(0, Number(event.target.value) || 0),
                          })
                        }
                      />
                    </Field>
                    <Field label="时长（秒）">
                      <input
                        type="number"
                        min={0.2}
                        step={0.1}
                        className="input"
                        value={selectedClip.duration}
                        onChange={(event) =>
                          patchClip(selectedClip.id, {
                            duration: Math.max(0.2, Number(event.target.value) || 0.2),
                          })
                        }
                      />
                    </Field>
                    <Field label="裁切起点">
                      <input
                        type="number"
                        min={0}
                        step={0.1}
                        className="input"
                        value={selectedClip.trimStart}
                        disabled={selectedClip.track === "text"}
                        onChange={(event) =>
                          patchClip(selectedClip.id, {
                            trimStart: Math.max(0, Number(event.target.value) || 0),
                          })
                        }
                      />
                    </Field>
                  </div>

                  {selectedClip.track === "text" ? (
                    <Field label="字幕内容">
                      <textarea
                        className="textarea"
                        rows={2}
                        value={selectedClip.textContent ?? ""}
                        onChange={(event) =>
                          patchClip(selectedClip.id, { textContent: event.target.value })
                        }
                      />
                    </Field>
                  ) : (
                    <div className="grid grid-cols-2 gap-3">
                      <Field label="转场">
                        <Select
                          aria-label="转场"
                          value={selectedClip.transition}
                          options={[
                            { value: "none", label: "无" },
                            { value: "fade", label: "淡入" },
                          ]}
                          onChange={(next) =>
                            patchClip(selectedClip.id, { transition: next })
                          }
                        />
                      </Field>
                      <Field label="转场时长（秒）">
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          className="input"
                          value={selectedClip.transitionDuration}
                          disabled={selectedClip.transition === "none"}
                          onChange={(event) =>
                            patchClip(selectedClip.id, {
                              transitionDuration: Math.max(0, Number(event.target.value) || 0),
                            })
                          }
                        />
                      </Field>
                    </div>
                  )}

                  <div className="flex gap-2 pt-1">
                    <Button variant="ghost" size="sm" onClick={splitSelected}>
                      <ScissorsIcon className="h-3.5 w-3.5" />
                      在播放头处分割
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger hover:bg-danger/10 hover:text-danger"
                      onClick={() => deleteClip(selectedClip.id)}
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                      删除片段
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="mt-4 rounded-xl border border-dashed border-line-strong px-4 py-8 text-center text-xs leading-relaxed text-fg-muted">
                  点击下方时间线上的片段以编辑开始时间、裁切与转场；点击标尺可移动播放头。
                </div>
              )}
            </div>
          </div>

          {/* 时间线工具栏 */}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setPickerOpen(true)}>
              <PlusIcon className="h-3.5 w-3.5" />
              添加素材
            </Button>
            <Button variant="secondary" size="sm" onClick={addTextClip}>
              <CaptionIcon className="h-3.5 w-3.5" />
              添加字幕
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={splitSelected}
              disabled={!selectedClip}
            >
              <ScissorsIcon className="h-3.5 w-3.5" />
              分割
            </Button>
            <span className="mx-1 h-4 w-px bg-line" />
            <span className="text-[11px] text-fg-subtle">缩放</span>
            <button
              type="button"
              onClick={() => setPps((value) => Math.max(24, value - 16))}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-line text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
              aria-label="缩小时间线"
            >
              −
            </button>
            <span className="num w-12 text-center font-mono text-[11px] text-fg-muted">{pps}px/s</span>
            <button
              type="button"
              onClick={() => setPps((value) => Math.min(160, value + 16))}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-line text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
              aria-label="放大时间线"
            >
              +
            </button>
            <span className="meta-text num ml-auto text-fg-subtle">
              播放头 {playhead.toFixed(1)}s · {settings.width}×{settings.height} · {settings.fps}fps
            </span>
          </div>

          {/* 时间线主体 */}
          <div className="mt-3 overflow-hidden rounded-2xl border border-line bg-panel">
            <div className="flex">
              <div className="w-24 shrink-0 border-r border-line bg-panel">
                <div className="flex h-8 items-center px-3">
                  <span className="eyebrow">Tracks</span>
                </div>
                {TRACKS.map((track) => {
                  const Icon = track.icon;
                  return (
                    <div
                      key={track.key}
                      className={`flex ${track.height} items-center gap-2 border-t border-line px-3 text-xs text-fg-muted`}
                    >
                      <Icon className="h-3.5 w-3.5 text-fg-subtle" />
                      {track.label}
                    </div>
                  );
                })}
              </div>

              <div className="min-w-0 flex-1 overflow-x-auto">
                <div className="relative" style={{ width: timelineWidth }}>
                  {/* 标尺 */}
                  <div
                    className="relative h-8 cursor-ew-resize border-b border-line bg-base/40 select-none"
                    onPointerDown={startScrub}
                  >
                    {ticks.map((tick) => (
                      <div
                        key={tick}
                        className="absolute top-0 h-full"
                        style={{ left: tick * pps }}
                      >
                        <span className="absolute bottom-0 left-0 h-2 w-px bg-line-strong" />
                        <span className="num absolute left-1 top-1 font-mono text-[11px] text-fg-subtle">
                          {tick}s
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* 轨道 */}
                  {TRACKS.map((track) => (
                    <div
                      key={track.key}
                      className={`relative ${track.height} border-t border-line bg-base/20`}
                      onPointerDown={startScrub}
                    >
                      {clips
                        .filter((clip) => clip.track === track.key)
                        .map((clip) => {
                          const selected = clip.id === selectedId;
                          return (
                            <div
                              key={clip.id}
                              onPointerDown={(event) => beginDrag(event, clip, "move")}
                              className={`group absolute top-1.5 bottom-1.5 flex cursor-grab items-center gap-1.5 overflow-hidden rounded-lg border px-2 text-[11px] select-none transition-colors ${clipStyle(
                                clip.track,
                                selected,
                              )}`}
                              style={{
                                left: clip.startTime * pps,
                                width: Math.max(28, clip.duration * pps),
                              }}
                              title={clip.track === "text" ? clip.textContent ?? "" : clip.label}
                            >
                              <TrackIcon track={track.key} />
                              <span className="truncate font-medium">
                                {clip.track === "text"
                                  ? clip.textContent || "字幕"
                                  : clip.assetName || clip.label || "片段"}
                              </span>
                              <span className="num ml-auto shrink-0 font-mono text-[11px] opacity-75">
                                {clip.duration.toFixed(1)}s
                              </span>
                              <span
                                onPointerDown={(event) =>
                                  beginDrag(event, clip, "trim-start")
                                }
                                className="absolute left-0 top-0 h-full w-1.5 cursor-ew-resize bg-accent/70 opacity-0 transition-opacity group-hover:opacity-100"
                                title="调整素材起点"
                              />
                              <span
                                onPointerDown={(event) => beginDrag(event, clip, "trim-end")}
                                className="absolute right-0 top-0 h-full w-1.5 cursor-ew-resize bg-accent/70 opacity-0 transition-opacity group-hover:opacity-100"
                                title="调整片段时长"
                              />
                            </div>
                          );
                        })}
                    </div>
                  ))}

                  {/* 播放头 */}
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-accent"
                    style={{ left: playhead * pps }}
                  >
                    <span className="absolute -left-[5px] top-0 h-2.5 w-2.5 rounded-sm bg-accent" />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 最近导出 */}
          {exports.length > 0 ? (
            <div className="mt-6">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-sm font-semibold text-fg">最近导出</h3>
                <span className="meta-text num text-fg-subtle">
                  {exports.length} 个文件
                </span>
              </div>
              <div className="mt-2.5 overflow-hidden rounded-2xl border border-line bg-panel">
                {exports.slice(0, 5).map((record) => (
                  <div
                    key={record.id}
                    className="flex items-center justify-between gap-3 border-b border-line/70 px-4 py-3 last:border-b-0"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-fg">
                        {record.name}
                      </div>
                      <div className="meta-text num mt-0.5 truncate text-fg-subtle">
                        {record.relativePath} · {formatDateTime(record.createdAt)}
                      </div>
                    </div>
                    <StatusBadge status={record.status === "succeeded" ? "succeeded" : record.status === "failed" ? "failed" : "running"} />
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}

      {/* 素材选择对话框 */}
      <Dialog
        open={pickerOpen}
        title="添加素材到时间线"
        description="选择视频或音频素材，会自动追加到对应轨道的末尾。"
        onClose={() => setPickerOpen(false)}
        widthClass="max-w-lg"
      >
        {mediaAssets.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line-strong px-4 py-8 text-center text-xs leading-relaxed text-fg-muted">
            还没有可用的视频或音频素材。可以到「素材」页面导入，或在「任务」/「批量生成」中运行一个生成批次。
          </div>
        ) : (
          <div className="max-h-[50vh] space-y-1.5 overflow-y-auto pr-1">
            {mediaAssets.map((asset) => {
              const Icon = asset.kind === "video" ? VideoIcon : MusicIcon;
              return (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => addAssetClip(asset)}
                  className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-line bg-base/50 px-3 py-2.5 text-left transition-colors hover:border-accent/50 hover:bg-raised"
                >
                  <AssetThumbnail
                    asset={asset}
                    className="h-10 w-16 shrink-0 rounded-md"
                    fallback={
                      <span className="flex h-10 w-16 shrink-0 items-center justify-center rounded-md bg-panel text-fg-subtle">
                        <Icon className="h-4 w-4" />
                      </span>
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-fg">
                      {asset.name}
                    </span>
                    <span className="meta-text num mt-0.5 block text-fg-subtle">
                      {asset.kind === "video" ? "视频" : "音频"}
                      {asset.mediaInfo.duration > 0
                        ? ` · ${asset.mediaInfo.duration.toFixed(1)}s`
                        : ""}
                    </span>
                  </span>
                  <PlusIcon className="h-4 w-4 shrink-0 text-accent" />
                </button>
              );
            })}
          </div>
        )}
      </Dialog>

      <ExportDialog
        open={exportOpen}
        settings={settings}
        defaultName={`${project?.name ?? "成片"}-导出`}
        running={exportRunning}
        progress={exportProgress}
        stage={exportStage}
        result={exportResult}
        error={exportError}
        onClose={() => setExportOpen(false)}
        onStart={startExport}
      />
    </div>
  );
}
