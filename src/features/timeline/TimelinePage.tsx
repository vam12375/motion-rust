import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAppStore } from "../../app/store";
import { usePageCommands } from "../../app/pageCommands";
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
import { VIDEO_TRACK_OPTIONS, dragClip, dragKeyframe, seconds, trimClip, type Curve, type DragTarget } from "./editing";
import { Select } from "../../shared/ui/Select";
import { useTimelineHistory } from "./useTimelineHistory";
import { usePlayback } from "./usePlayback";
import { TimelinePreview } from "./TimelinePreview";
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
  PlusIcon,
  ScissorsIcon,
  TrashIcon,
  VideoIcon,
  XIcon,
} from "../../shared/ui/icons";
import { StatusBadge } from "../../shared/ui/StatusBadge";

function UndoIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
      strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="m9 5-6 6 6 6M3 11h12a6 6 0 0 1 6 6v2" />
    </svg>
  );
}

function RedoIcon({ className }: { className?: string }) {
  return <UndoIcon className={(className ?? "") + " -scale-x-100"} />;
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
  const [videoCurve, setVideoCurve] = useState<Curve>("opacityKeyframes");
  const [snapping, setSnapping] = useState(true);
  const [dragLayer, setDragLayer] = useState(0);
  const [guide, setGuide] = useState<number | null>(null);
  const [pps, setPps] = useState(64);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [pickerLayer, setPickerLayer] = useState(0);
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
  const dragCleanup = useRef<(() => void) | null>(null);
  const duration = useMemo(() => clips.reduce((max, clip) => Math.max(max, seconds(clip.startTime + clip.duration)), 0), [clips]);
  const { playhead, playing, muted, setMuted, seek, toggle, pause } = usePlayback(
    duration, loading || pickerOpen || historyOpen || exportOpen,
  );

  const saveSnapshot = useCallback(async (snapshot: TimelineClip[]) => {
    setSaveState("saving");
    setError(null);
    try {
      await timelineApi.save(projectId, { settings: settingsRef.current, clips: snapshot });
      if (clipsRef.current === snapshot) setSaveState("saved");
      return null;
    } catch (err) {
      const message = errorMessage(err);
      if (clipsRef.current === snapshot) {
        setSaveState("failed");
        setError(message);
      }
      return message;
    }
  }, [projectId]);

  const scheduleSave = useCallback(
    (nextClips: TimelineClip[]) => {
      setSaveState("saving");
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void saveSnapshot(nextClips);
      }, 450);
    },
    [saveSnapshot],
  );

  const applyClips = (next: TimelineClip[]) => {
    clipsRef.current = next;
    setClips(next);
    setError(null);
    scheduleSave(next);
  };
  const history = useTimelineHistory({ clips, selectedId, playhead }, (snapshot) => {
    dragCleanup.current?.();
    setSelectedId(snapshot.selectedId);
    seek(snapshot.playhead);
    applyClips(snapshot.clips);
  });
  const mutateClips = (updater: (prev: TimelineClip[]) => TimelineClip[], group?: symbol | null) => {
    const next = updater(clipsRef.current).map((clip) =>
      clip.transitionDuration > clip.duration ? { ...clip, transitionDuration: clip.duration } : clip,
    );
    history.record(group);
    applyClips(next);
  };

  const { reset: resetHistory } = history;
  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      const [loaded, assetList, exportList] = await Promise.all([
        timelineApi.load(projectId),
        assetsApi.list(projectId).catch(() => [] as Asset[]),
        timelineApi.exportsList(projectId).catch(() => [] as ExportRecord[]),
      ]);
      resetHistory();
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
  }, [projectId, resetHistory]);

  useEffect(() => {
    setLoading(true);
    setSelectedId(null);
    seek(0);
    void reload();
  }, [reload, seek]);

  useEffect(() => {
    return () => {
      dragCleanup.current?.();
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

  const activeCurve = selectedClip?.assetKind === "image" && videoCurve === "volumeKeyframes"
    ? "opacityKeyframes" : videoCurve;

  const beginDrag = (event: ReactPointerEvent, clip: TimelineClip, mode: DragTarget) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    event.preventDefault();
    // 先提交属性面板中尚未失焦的时长，再记录拖动起点。
    event.currentTarget.closest("button")?.focus({ preventScroll: true });
    const original = clipsRef.current.find((item) => item.id === clip.id) ?? clip;
    pause();
    setSelectedId(clip.id);
    dragCleanup.current?.();
    const startX = event.clientX;
    const startY = event.clientY;
    if (typeof mode === "object") {
      const frame = original[mode.curve]?.[mode.keyframe];
      if (!frame) return;
      seek(seconds(original.startTime + frame.time));
    }
    const targets = [0, playhead];
    for (const other of clipsRef.current) {
      if (other.id !== clip.id) targets.push(other.startTime, other.startTime + other.duration);
    }
    const dragGroup = Symbol();
    if (mode === "move") setDragLayer(clip.videoLayer ?? 0);
    let dragging = false;
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = typeof mode === "object" || (mode === "move" && clip.track === "video") ? moveEvent.clientY - startY : 0;
      if (!dragging && Math.hypot(dx, dy) < 2) return;
      dragging = true;
      const pps = ppsRef.current;
      const result = typeof mode === "object"
        ? dragKeyframe(original, mode.curve, mode.keyframe, dx / pps, dy)
        : dragClip(original, mode, dx / pps, snapping && !moveEvent.altKey ? targets : [], 7 / pps);
      if ("position" in result) seek(result.position);
      else setGuide(result.guide);
      if (mode === "move" && clip.track === "video") {
        const row = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest<HTMLElement>("[data-video-layer]");
        if (row) result.next.videoLayer = Number(row.dataset.videoLayer);
      }
      mutateClips((prev) => prev.map((item) => item.id === clip.id ? result.next : item), dragGroup);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", onUp);
      dragCleanup.current = null;
      setDragLayer(0);
      setGuide(null);
    };
    dragCleanup.current = onUp;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", onUp);
  };

  const addTextClip = () => {
    pause();
    const trackClips = clipsRef.current.filter((clip) => clip.track === "text");
    const clip: TimelineClip = {
      id: clipId(),
      projectId,
      assetId: null,
      track: "text",
      startTime: seconds(playhead),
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
    if (!["video", "image", "audio"].includes(asset.kind)) return;
    const clip = createMediaClip(asset, clipsRef.current, pickerLayer);
    mutateClips((prev) => [...prev, clip]);
    setSelectedId(clip.id);
    seek(clip.startTime);
    setPickerOpen(false);
  };

  const deleteClip = (id: string) => {
    pause();
    mutateClips((prev) => prev.filter((clip) => clip.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const splitSelected = () => {
    const clip = selectedClip;
    if (!clip) return;
    pause();
    const offset = seconds(playhead - clip.startTime);
    if (offset < 0.1 || seconds(clip.duration - offset) < 0.1) {
      setError("请先把播放头移动到所选片段内部，两侧至少保留 0.1 秒");
      return;
    }
    const left = trimClip(clip, 0, offset);
    if (clip.transition === "fadeOut") left.transition = "none";
    const right: TimelineClip = {
      ...trimClip(clip, offset, clip.duration),
      id: clipId(),
      transition: clip.transition === "fadeOut" ? "fadeOut" : "none",
      orderIndex: clip.orderIndex + 1,
    };
    mutateClips((prev) => [...prev.map((item) => item.id === clip.id ? left : item), right]);
    setSelectedId(right.id);
  };

  const patchClip = (id: string, patch: Partial<TimelineClip>) => {
    pause();
    mutateClips((prev) => prev.map((clip) => {
      if (clip.id !== id) return clip;
      return patch.duration !== undefined ? trimClip(clip, 0, patch.duration) : { ...clip, ...patch };
    }), history.inputGroup.current);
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
      const saveError = await saveSnapshot(clipsRef.current);
      if (saveError !== null) {
        setExportError("时间线保存失败，未开始导出。" + saveError);
        return;
      }
      const record = await timelineApi.export(projectId, options);
      setExportResult(record);
      setExportProgress(1);
      setExportStage("导出完成");
      void assetsApi.list(projectId).then(setAssets).catch((err) => setError(errorMessage(err)));
    } catch (err) {
      setExportError(errorMessage(err));
    } finally {
      void timelineApi.exportsList(projectId).then(setExports).catch((err) => setError(errorMessage(err)));
      setExportRunning(false);
    }
  };

  const mediaAssets = useMemo(() => assets.filter(
    (asset) => ["video", "image", "audio"].includes(asset.kind),
  ), [assets]);
  const matchingAssets = useMemo(() => {
    const query = search.toLowerCase().trim();
    return mediaAssets.filter((asset) => asset.name.toLowerCase().includes(query));
  }, [mediaAssets, search]);
  const assetMap = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const hasVideo = clips.some((clip) => clip.track === "video");
  const openPicker = () => {
    setSearch("");
    setPickerLayer(selectedClip?.videoLayer ?? 0);
    setPickerOpen(true);
    // 页面打开后，后台生成任务也可能刚完成。
    void assetsApi.list(projectId).then(setAssets).catch((err) => setError(errorMessage(err)));
  };

  function openExport() {
    if (!exportRunning) {
      setExportResult(null);
      setExportError(null);
      setExportProgress(0);
      setExportStage("");
    }
    setExportOpen(true);
  }

  usePageCommands(loading ? [] : [
    { label: "撤销", Icon: UndoIcon, run: history.undo, disabled: !history.canUndo },
    { label: "重做", Icon: RedoIcon, run: history.redo, disabled: !history.canRedo },
    { label: "添加素材", Icon: PlusIcon, run: openPicker },
    { label: "添加字幕", Icon: CaptionIcon, run: addTextClip },
    { label: "分割片段", Icon: ScissorsIcon, disabled: !selectedClip, run: splitSelected },
    { label: "导出成片", Icon: DownloadIcon, disabled: !hasVideo && !exportRunning, run: openExport },
  ]);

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
        <button type="button" className="icon-button" aria-label="撤销" title="撤销 (⌘/Ctrl + Z)"
          disabled={!history.canUndo} onClick={history.undo}>
          <UndoIcon className="size-4" />
        </button>
        <button type="button" className="icon-button" aria-label="重做" title="重做 (⇧⌘/Ctrl + Z)"
          disabled={!history.canRedo} onClick={history.redo}>
          <RedoIcon className="size-4" />
        </button>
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
        <span role="status" className={`mr-1 ml-auto flex items-center gap-1.5 text-xs ${saveState === "failed" ? "text-danger" : saveState === "saving" ? "text-accent" : "text-fg-subtle"}`}>
          {saveState === "saved" && <CheckIcon className="size-3.5 text-success" />}
          {saveState === "failed" ? "保存失败" : saveState === "saving" ? "保存中…" : saveState === "saved" ? "已保存" : "自动保存"}
        </span>
        {saveState === "failed" && (
          <Button size="sm" onClick={() => void saveSnapshot(clipsRef.current)}>重试保存</Button>
        )}
        {exports.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setHistoryOpen(true)}>
            <JobsIcon className="size-4" />最近导出
          </Button>
        )}
        <Button
          variant="primary"
          onClick={openExport}
          title={hasVideo ? "导出成片" : "先添加视频或图片"}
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
        <TimelinePreview clips={clips} assets={assetMap} settings={settings} playhead={playhead}
          playing={playing} muted={muted} openPicker={openPicker} />
        <ClipInspector
          clip={selectedClip}
          asset={assetMap.get(selectedClip?.assetId ?? "")}
          curve={selectedClip?.track === "video" ? activeCurve : "volumeKeyframes"}
          selectCurve={setVideoCurve}
          playhead={playhead}
          seek={seek}
          settings={settings}
          patch={(changes) => selectedClip && patchClip(selectedClip.id, changes)}
          deselect={() => setSelectedId(null)}
        />
      </div>

      <TimelineTracks
        clips={clips}
        assets={assetMap}
        selectedId={selectedId}
        videoCurve={activeCurve}
        select={setSelectedId}
        playhead={playhead}
        duration={duration}
        fps={settings.fps}
        seek={seek}
        playing={playing}
        togglePlay={toggle}
        muted={muted}
        toggleMute={() => setMuted(!muted)}
        snapping={snapping}
        toggleSnap={() => setSnapping(!snapping)}
        guide={guide}
        dragLayer={dragLayer}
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
        description="视频和图片追加到所选轨道，编号较大的轨道显示在上层。音频追加到音频轨。"
        onClose={() => setPickerOpen(false)}
        widthClass="max-w-lg"
      >
        {mediaAssets.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong bg-base px-4 py-8 text-center text-[13px] text-fg-muted">
            <AssetsIcon className="size-6 text-fg-subtle" />
            还没有可用的视频、图片或音频素材
            <Button size="sm" onClick={() => setSection("assets")}>前往素材库</Button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <SearchInput value={search} onChange={setSearch} placeholder="搜索素材" className="min-w-0 flex-1" />
              <span className="text-xs text-fg-muted">视频轨道</span>
              <div className="w-20">
                <Select aria-label="添加到视频轨道" value={String(pickerLayer)} options={VIDEO_TRACK_OPTIONS}
                  onChange={(value) => setPickerLayer(Number(value))} />
              </div>
            </div>
            <div className="mt-3 max-h-[45vh] divide-y divide-line overflow-y-auto">
              {matchingAssets.length === 0 && <p className="py-6 text-center text-xs text-fg-muted">没有匹配的素材</p>}
              {matchingAssets.map((asset) => {
                const Icon = asset.kind === "audio" ? MusicIcon : VideoIcon;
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
                        {asset.kind === "video" ? "视频" : asset.kind === "image" ? "图片" : "音频"}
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
