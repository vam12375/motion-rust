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
import { SearchInput } from "../../shared/ui/LibraryControls";
import { MediaPreview } from "../assets/MediaPreview";
import { clipId, createMediaClip } from "./clips";
import { ClipInspector } from "./ClipInspector";
import { ExportDialog } from "./ExportDialog";
import { TimelineTracks } from "./TimelineTracks";
import {
  CaptionIcon,
  DownloadIcon,
  MusicIcon,
  CheckIcon,
  JobsIcon,
  AssetsIcon,
  FrameIcon,
  PlusIcon,
  ScissorsIcon,
  TrashIcon,
  VideoIcon,
  XIcon,
} from "../../shared/ui/icons";
import { StatusBadge } from "../../shared/ui/StatusBadge";

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function TimelinePage() {
  const project = useAppStore((state) => state.currentProject);
  const setSection = useAppStore((state) => state.setSection);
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
  const [search, setSearch] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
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
  const persisted = useRef<TimelineClip[] | null>(null);

  const scheduleSave = useCallback(
    (nextClips: TimelineClip[]) => {
      setSaveState("saving");
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        timelineApi
          .save(projectId, { settings: settingsRef.current, clips: nextClips })
          .then(() => {
            persisted.current = nextClips;
            if (clipsRef.current === nextClips) setSaveState("saved");
          })
          .catch((err) => {
            if (clipsRef.current !== nextClips) return;
            setSaveState("idle");
            setError(errorMessage(err));
          });
      }, 450);
    },
    [projectId],
  );

  const mutateClips = useCallback(
    (updater: (prev: TimelineClip[]) => TimelineClip[]) => {
      // 裁短片段后同步限制转场长度，防止边界值导致整条时间线无法保存。
      const next = updater(clipsRef.current).map((clip) =>
        clip.transitionDuration > clip.duration
          ? { ...clip, transitionDuration: clip.duration }
          : clip,
      );
      clipsRef.current = next;
      setClips(next);
      setError(null);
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
      persisted.current = loaded.clips;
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

  const beginDrag = (
    event: ReactPointerEvent,
    clip: TimelineClip,
    mode: "move" | "trim-start" | "trim-end",
  ) => {
    event.stopPropagation();
    if (event.button !== 0) return;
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
            return { ...item, duration: Math.min(3600, Math.max(0.2, round1(original.duration + delta))) };
          }
          // trim-start：保持片段结束时间不变，同时调整素材裁切起点
          const desiredStart = Math.min(
            original.startTime + original.duration - 0.2,
            Math.max(0, original.startTime + original.duration - 3600, original.startTime + delta),
          );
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
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const addTextClip = () => {
    const trackClips = clipsRef.current.filter((clip) => clip.track === "text");
    const clip: TimelineClip = {
      id: clipId(),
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
    const clip = createMediaClip(asset, clipsRef.current);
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
      id: clipId(),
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
      // 导出读取已保存的时间线。提交前先完成最后一次修改，避免导出旧版本。
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const snapshot = clipsRef.current;
      if (persisted.current !== snapshot) {
        await timelineApi.save(projectId, { settings, clips: snapshot });
        persisted.current = snapshot;
        setSaveState("saved");
        setError(null);
      }
      const record = await timelineApi.export(projectId, options);
      setExportResult(record);
      setExportProgress(1);
      setExportStage("导出完成");
      void assetsApi.list(projectId).then(setAssets).catch((err) => setError(errorMessage(err)));
    } catch (err) {
      setSaveState((state) => state === "saving" ? "idle" : state);
      setExportError(errorMessage(err));
    } finally {
      void timelineApi.exportsList(projectId).then(setExports).catch((err) => setError(errorMessage(err)));
      setExportRunning(false);
    }
  };

  const mediaAssets = useMemo(() => assets.filter(
    (asset) => asset.kind === "video" || asset.kind === "audio",
  ), [assets]);
  const matchingAssets = useMemo(() => {
    const query = search.toLowerCase().trim();
    return mediaAssets.filter((asset) => asset.name.toLowerCase().includes(query));
  }, [mediaAssets, search]);
  const assetMap = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const previewAsset = previewClip?.assetId ? assetMap.get(previewClip.assetId) : null;
  const hasVideo = clips.some((clip) => clip.track === "video");
  const openPicker = () => {
    setSearch("");
    setPickerOpen(true);
    // 页面打开后，后台生成任务也可能刚完成。
    void assetsApi.list(projectId).then(setAssets).catch((err) => setError(errorMessage(err)));
  };

  if (loading) {
    return <div role="status" className="py-24 text-center text-sm text-fg-muted">正在载入时间线…</div>;
  }

  return (
    <div className="flex h-full min-h-[608px] flex-col gap-4 px-5 py-5 xl:px-7 xl:py-6">
      <div className="flex shrink-0 items-center gap-2">
        <Button onClick={openPicker}>
          <PlusIcon className="size-4" />添加素材
        </Button>
        <Button onClick={addTextClip}>
          <CaptionIcon className="size-4" />添加字幕
        </Button>
        <span className="mx-1 h-5 w-px bg-line-strong" />
        <Button variant="ghost" size="sm" onClick={splitSelected} disabled={!selectedClip} title="在播放头处分割">
          <ScissorsIcon className="size-4" />分割
        </Button>
        <button
          type="button" aria-label="删除片段" title="删除片段" disabled={!selectedClip}
          className="icon-button hover:bg-danger/10 hover:text-danger"
          onClick={() => selectedClip && deleteClip(selectedClip.id)}
        >
          <TrashIcon className="size-4" />
        </button>
        <span role="status" className={`mr-1 ml-auto flex items-center gap-1.5 text-xs ${saveState === "saving" ? "text-accent" : "text-fg-subtle"}`}>
          {saveState === "saved" && <CheckIcon className="size-3.5 text-success" />}
          {saveState === "saving" ? "保存中…" : saveState === "saved" ? "已保存" : "自动保存"}
        </span>
        {exports.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setHistoryOpen(true)}>
            <JobsIcon className="size-4" />最近导出
          </Button>
        )}
        <Button
          variant="primary"
          onClick={() => {
            if (!exportRunning) {
              setExportResult(null);
              setExportError(null);
              setExportProgress(0);
              setExportStage("");
            }
            setExportOpen(true);
          }}
          title={hasVideo ? "导出成片" : "先添加视频片段"}
          disabled={!hasVideo && !exportRunning}
        >
          <DownloadIcon className="size-4" />
          {exportRunning ? `导出中 ${Math.round(exportProgress * 100)}%` : "导出成片"}
        </Button>
      </div>

      {error && (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger/5 py-1.5 pr-1.5 pl-3 text-xs text-danger">
          <span className="break-all">{error}</span>
          <button type="button" aria-label="关闭错误提示" className="icon-button" onClick={() => setError(null)}>
            <XIcon className="size-3.5" />
          </button>
        </div>
      )}

      <div className="grid min-h-[244px] flex-1 grid-cols-[minmax(0,1fr)_clamp(300px,31%,400px)] grid-rows-1 gap-4">
        <section className="surface flex min-h-0 flex-col overflow-hidden" aria-label="视频预览">
          <div className="flex h-11 shrink-0 items-center gap-2 px-4">
            <FrameIcon className="size-4 shrink-0 text-fg-muted" />
            <h2 className="shrink-0 text-[13px] font-semibold">素材预览</h2>
            <span className="ml-auto truncate text-xs text-fg-subtle" title={previewClip?.assetName ?? ""}>
              {previewClip?.assetName}
            </span>
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-[#10121a] text-center">
            {previewAsset ? (
              <MediaPreview key={previewClip?.id} asset={previewAsset} videoRef={videoRef} />
            ) : previewClip?.assetAbsolutePath ? (
              <video key={previewClip.id} ref={videoRef} src={convertFileSrc(previewClip.assetAbsolutePath)} controls className="h-full w-full object-contain" />
            ) : (
              <div className="flex flex-col items-center">
                <VideoIcon className="size-8 text-[#a8afc7]" />
                <h3 className="mt-3 text-sm font-medium text-white">{hasVideo ? "无法读取视频文件" : "视频轨为空"}</h3>
                <button
                  type="button" onClick={openPicker}
                  className="mt-3.5 flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 text-xs text-white transition-colors hover:bg-white/20"
                >
                  <PlusIcon className="size-3.5" />选择视频片段
                </button>
              </div>
            )}
          </div>
        </section>
        <ClipInspector
          clip={selectedClip}
          settings={settings}
          patch={(changes) => selectedClip && patchClip(selectedClip.id, changes)}
          deselect={() => setSelectedId(null)}
        />
      </div>

      <TimelineTracks
        clips={clips}
        assets={assetMap}
        selectedId={selectedId}
        select={setSelectedId}
        playhead={playhead}
        seek={setPlayhead}
        pps={pps}
        zoom={setPps}
        beginDrag={beginDrag}
      />

      <Dialog
        open={historyOpen}
        title="最近导出"
        description={`当前项目共 ${exports.length} 条导出记录`}
        onClose={() => setHistoryOpen(false)}
        widthClass="max-w-xl"
      >
        <div className="max-h-[55vh] divide-y divide-line overflow-y-auto">
          {exports.map((record) => (
            <div key={record.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-fg" title={record.name}>{record.name}</div>
                <div className="mt-1 select-all break-all text-xs text-fg-muted">{record.absolutePath}</div>
                <div className="num mt-1 text-xs text-fg-subtle">{formatDateTime(record.createdAt)}</div>
                {record.errorMessage && <div className="mt-1 break-all text-xs text-danger">{record.errorMessage}</div>}
              </div>
              <StatusBadge status={record.status} />
            </div>
          ))}
        </div>
      </Dialog>

      <Dialog
        open={pickerOpen}
        title="添加素材到时间线"
        description="视频或音频将追加到对应轨道的末尾。"
        onClose={() => setPickerOpen(false)}
        widthClass="max-w-lg"
      >
        {mediaAssets.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong bg-base px-4 py-8 text-center text-[13px] text-fg-muted">
            <AssetsIcon className="size-6 text-fg-subtle" />
            还没有可用的视频或音频素材
            <Button size="sm" onClick={() => setSection("assets")}>前往素材库</Button>
          </div>
        ) : (
          <>
            <SearchInput value={search} onChange={setSearch} placeholder="搜索视频或音频" className="w-full" />
            <div className="mt-3 max-h-[45vh] divide-y divide-line overflow-y-auto">
              {matchingAssets.length === 0 && <p className="py-6 text-center text-xs text-fg-muted">没有匹配的素材</p>}
              {matchingAssets.map((asset) => {
                const Icon = asset.kind === "video" ? VideoIcon : MusicIcon;
                return (
                  <button
                    key={asset.id} type="button" onClick={() => addAssetClip(asset)}
                    className="flex w-full cursor-pointer items-center gap-3 rounded-lg p-2.5 text-left transition-colors hover:bg-base focus-visible:outline-offset-[-2px]"
                  >
                    <AssetThumbnail
                      asset={asset}
                      className="h-10 w-16 shrink-0 rounded-md bg-elevated"
                      fallback={<Icon className="size-4 text-accent" />}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-fg">{asset.name}</span>
                      <span className="num mt-1 block text-xs text-fg-subtle">
                        {asset.kind === "video" ? "视频" : "音频"}
                        {asset.mediaInfo.duration > 0 ? ` · ${asset.mediaInfo.duration.toFixed(1)} 秒` : ""}
                      </span>
                    </span>
                    <PlusIcon className="size-4 shrink-0 text-accent" />
                  </button>
                );
              })}
            </div>
          </>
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
