import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { Asset } from "../../shared/bridge/assets";
import type { TimelineClip } from "../../shared/bridge/timeline";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { Waveform } from "./Waveform";
import { CURVES, curveRange, seconds as roundSeconds, type Curve, type DragTarget } from "./editing";
import { CaptionIcon, MusicIcon, PlayIcon, PauseIcon, PlusIcon, VideoIcon } from "../../shared/ui/icons";

function timelineTracks(clips: TimelineClip[], dragLayer: number) {
  // 拖动期间保留原轨，避免顶层短暂变空导致所有行上移。
  const top = clips.reduce((max, clip) => Math.max(max, clip.videoLayer ?? 0), dragLayer);
  return [
    ...Array.from({ length: top + 1 }, (_, index) => ({
      key: "video", layer: top - index, label: "视频 V" + (top - index + 1),
      height: top ? "h-14" : "h-16", icon: VideoIcon, color: "text-accent", fill: "bg-accent/15 border-accent/40",
    })),
    { key: "audio", layer: 0, label: "音频", height: "h-14", icon: MusicIcon, color: "text-success", fill: "bg-success/15 border-success/40" },
    { key: "text", layer: 0, label: "字幕", height: "h-12", icon: CaptionIcon, color: "text-cool", fill: "bg-cool/15 border-cool/40" },
  ];
}

function clockLabel(seconds: number, fraction = false) {
  seconds = Math.round(seconds * 100) / 100;
  const minutes = Math.floor(seconds / 60);
  const rest = (seconds % 60).toFixed(fraction ? 2 : 0).padStart(fraction ? 5 : 2, "0");
  return `${String(minutes).padStart(2, "0")}:${rest}`;
}

export function TimelineTracks({
  clips, assets, selectedId, select, videoCurve, playhead, seek, pps, zoom, beginDrag,
  duration, fps, playing, togglePlay, muted, toggleMute, snapping, toggleSnap, guide, dragLayer,
}: {
  clips: TimelineClip[];
  assets: Map<string, Asset>;
  selectedId: string | null;
  videoCurve: Curve;
  select: (id: string) => void;
  playhead: number;
  duration: number;
  fps: number;
  playing: boolean;
  togglePlay: () => void;
  muted: boolean;
  toggleMute: () => void;
  snapping: boolean;
  toggleSnap: () => void;
  guide: number | null;
  dragLayer: number;
  seek: (seconds: number) => void;
  pps: number;
  zoom: (value: number) => void;
  beginDrag: (event: PointerEvent, clip: TimelineClip, mode: DragTarget) => void;
}) {
  const tracks = timelineTracks(clips, dragLayer);
  const scrollRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(0);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    const labels = labelRef.current;
    if (!node || !labels) return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth - labels.offsetWidth));
    observer.observe(node);
    observer.observe(labels);
    return () => observer.disconnect();
  }, []);

  // 轨道较多时，新增片段和切换层级后保持所选行可见，预留吸顶标尺。
  const selection = clips.find((clip) => clip.id === selectedId);
  const rowId = selection ? selection.track + (selection.videoLayer ?? 0) : null;
  useLayoutEffect(() => {
    const node = scrollRef.current;
    const row = node?.querySelector<HTMLElement>('[data-row="' + rowId + '"]');
    if (!node || !row) return;
    const ruler = node.querySelector<HTMLElement>('[role="slider"]');
    const top = row.offsetTop - (ruler?.offsetHeight ?? 0);
    const bottom = row.offsetTop + row.offsetHeight - node.clientHeight;
    if (top < node.scrollTop) node.scrollTop = top;
    else if (bottom > node.scrollTop) node.scrollTop = bottom;
  }, [selectedId, rowId]);

  // 追加到长轨道末尾时，让新片段出现在视口中；手动选中、拖动时保持原视口。
  const previousCount = useRef(clips.length);
  useLayoutEffect(() => {
    const added = clips.length > previousCount.current;
    previousCount.current = clips.length;
    if (!added) return;
    const node = scrollRef.current;
    const selected = clips.find((clip) => clip.id === selectedId);
    if (!node || !selected) return;
    const start = selected.startTime * pps;
    if (start < node.scrollLeft || start > node.scrollLeft + width - 80) {
      node.scrollLeft = start - 80;
    }
  }, [clips, selectedId, pps]);

  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node || !width) return;
    const x = playhead * pps;
    if (x < node.scrollLeft || x >= node.scrollLeft + width - 6) {
      node.scrollLeft = Math.max(0, x - (playing ? 72 : width / 2));
    }
  }, [playhead, playing, width]);

  // 长片只渲染可见部分的标尺与轨道，缩放时保持各轨与刻度一致。
  const seconds = Math.max(30, Math.ceil(duration + 5), Math.ceil(width / pps), Math.ceil(playhead));
  const tickStep = Math.ceil(52 / pps);
  const first = Math.floor(left / (pps * tickStep));
  const ticks = Array.from({ length: Math.ceil(width / (pps * tickStep)) + 2 }, (_, index) => (first + index) * tickStep);

  const setPosition = (secondsFromStart: number) => {
    const target = Math.min(seconds, Math.max(0, roundSeconds(secondsFromStart)));
    seek(target);
    const node = scrollRef.current;
    if (node && (target * pps < node.scrollLeft || target * pps >= node.scrollLeft + width)) {
      node.scrollLeft = target * pps - width / 2;
    }
  };
  const scrub = (event: PointerEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    if (event.type === "pointerdown") {
      if (event.button !== 0) return;
      node.setPointerCapture(event.pointerId);
    } else if (!node.hasPointerCapture(event.pointerId)) return;
    const rect = node.getBoundingClientRect();
    const x = Math.min(rect.width, Math.max(0, event.clientX - rect.left));
    seek(roundSeconds(x / pps));
  };
  const setZoom = (value: number) => {
    const next = Math.min(160, Math.max(24, value));
    zoom(next);
    const scroll = scrollRef.current;
    if (!scroll) return;
    const position = playhead * pps - scroll.scrollLeft;
    const anchor = position >= 0 && position <= width ? position : 0;
    const offset = ((scroll.scrollLeft + anchor) * next) / pps - anchor;
    requestAnimationFrame(() => { scroll.scrollLeft = offset; });
  };

  return (
    <section className="surface shrink-0 overflow-hidden" aria-label="时间线轨道">
      <div className="flex h-11 items-center gap-2 border-b border-line px-4 text-xs text-fg-muted">
        <button
          type="button" title="返回起点" aria-label="返回起点" onClick={() => setPosition(0)}
          className="icon-button -ml-1.5"
        >
          <svg viewBox="0 0 20 20" className="size-4" fill="currentColor" aria-hidden="true">
            <path d="M5 4H3v12h2zm11 0L6 10l10 6Z" />
          </svg>
        </button>
        <button type="button" aria-label={playing ? "暂停预览" : "播放预览"} disabled={!duration}
          title={playing ? "暂停预览 (Space)" : "播放预览 (Space)"} onClick={togglePlay}
          className="icon-button mr-1 bg-accent text-accent-ink hover:bg-accent-hover hover:text-accent-ink">
          {playing ? <PauseIcon className="size-4" /> : <PlayIcon className="size-4 fill-current" />}
        </button>
        <span className="font-mono text-[13px] font-medium text-accent" title="播放头位置">{clockLabel(playhead, true)}</span>
        <span className="text-fg-subtle">/</span>
        <span className="font-mono" title="时间线时长">{clockLabel(duration, true)}</span>
        <span className="mx-2 h-3.5 w-px bg-line" />
        <button type="button" aria-label="预览静音" aria-pressed={muted} title={muted ? "恢复预览声音" : "预览静音"}
          onClick={toggleMute} className="icon-button aria-pressed:bg-accent/10 aria-pressed:text-accent">
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 9h4l5-5v16l-5-5H3Z" />
            <path d={muted ? "m16 9 6 6m0-6-6 6" : "M16 8q4 4 0 8M19 5q6 7 0 14"} />
          </svg>
        </button>
        <button type="button" aria-label="磁吸剪辑" aria-pressed={snapping} onClick={toggleSnap}
          title="吸附到播放头和片段边缘，按住 Alt 临时关闭"
          className="icon-button w-auto gap-1.5 px-2 aria-pressed:bg-accent/10 aria-pressed:text-accent">
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 4v9a8 8 0 0 0 16 0V4h-5v9a3 3 0 0 1-6 0V4ZM4 8h5m6 0h5" />
          </svg>磁吸
        </button>
        <span className="num ml-2 hidden xl:inline">{clips.length} 个片段</span>
        <span className="ml-auto">缩放</span>
        <button type="button" className="icon-button text-lg" aria-label="缩小时间线" disabled={pps <= 24} onClick={() => setZoom(pps - 16)}>−</button>
        <input
          type="range" min={24} max={160} step={8} value={pps}
          className="h-4 w-24 cursor-pointer accent-accent"
          aria-label="时间线缩放" aria-valuetext={`每秒 ${pps} 像素`}
          onChange={(event) => setZoom(Number(event.target.value))}
        />
        <button type="button" className="icon-button" aria-label="放大时间线" disabled={pps >= 160} onClick={() => setZoom(pps + 16)}>
          <PlusIcon className="size-4" />
        </button>
        <span className="meta-text w-13 text-right">{pps}px/s</span>
      </div>
      <div ref={scrollRef} className="max-h-[clamp(200px,calc(100vh-498px),372px)] overflow-auto select-none"
        onScroll={(event) => setLeft(event.currentTarget.scrollLeft)}>
        <div className="flex w-max">
          <div ref={labelRef} className="sticky left-0 z-40 w-24 shrink-0 border-r border-line bg-panel">
            <div className="sticky top-0 flex h-8 items-center bg-panel px-3 text-xs text-fg-subtle"
              title="上下滚动查看轨道，拖动视频或图片可切换轨道">{tracks.length} 条轨道</div>
            {tracks.map(({ key, layer, label, height, icon: Icon, color }) => (
              <div key={key + layer} className={`flex ${height} items-center gap-2 border-t border-line px-3 text-xs font-medium text-fg-muted`}>
                <Icon className={`size-4 ${color}`} />{label}
              </div>
            ))}
          </div>
          <div className="relative" style={{ width: seconds * pps }}>
            <div
              className="sticky top-0 z-[15] h-8 cursor-ew-resize overflow-hidden bg-panel touch-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
              role="slider" tabIndex={0} aria-label="播放头"
              title="方向键移动 0.1 秒，按住 Shift 移动一秒，按住 Alt 逐帧定位"
              aria-valuemin={0} aria-valuemax={seconds} aria-valuenow={roundSeconds(playhead)}
              aria-valuetext={`${playhead.toFixed(3)} 秒`}
              onPointerDown={scrub} onPointerMove={scrub}
              onKeyDown={(event) => {
                const advance = (direction: -1 | 1) => {
                  if (event.altKey) {
                    // 每次从帧号计算时间，避免累加舍入误差。
                    setPosition((Math.round(playhead * fps) + direction) / fps);
                  } else setPosition(playhead + direction * (event.shiftKey ? 1 : 0.1));
                };
                switch (event.key) {
                  case "ArrowLeft": case "ArrowDown": advance(-1); break;
                  case "ArrowRight": case "ArrowUp": advance(1); break;
                  case "Home": setPosition(0); break;
                  case "End": setPosition(duration); break;
                  default: return;
                }
                event.preventDefault();
              }}
              style={{
                background: `var(--color-panel) linear-gradient(to right, var(--color-line-strong) 1px, transparent 1px) left bottom / ${tickStep * pps / 4}px 4px repeat-x`,
              }}
            >
              {ticks.map((tick) => (
                <span key={tick} className="meta-text absolute top-1.5 bottom-0 border-l border-line-strong pl-2 text-fg-subtle" style={{ left: tick * pps }}>
                  {clockLabel(tick)}
                </span>
              ))}
            </div>
            {tracks.map(({ key, layer, height, icon: Icon, fill, color }) => (
              <div
                key={key + layer} data-row={key + layer} data-video-layer={key === "video" ? layer : undefined} onPointerDown={scrub} onPointerMove={scrub}
                className={`relative ${height} touch-none border-t border-line bg-base/75`}
                style={{
                  backgroundImage: "linear-gradient(to right, var(--color-line) 1px, transparent 1px)",
                  backgroundSize: `${tickStep * pps}px 100%`,
                }}
              >
                {clips.filter((clip) => clip.track === key && (clip.videoLayer ?? 0) === layer).map((clip) => {
                  const start = clip.startTime * pps;
                  const end = start + clip.duration * pps;
                  if (end < left - 160 || start > left + width + 160) return null;
                  const selected = clip.id === selectedId;
                  const asset = clip.assetId ? assets.get(clip.assetId) : null;
                  const name = key === "text" ? clip.textContent || "字幕" : clip.label || asset?.name || "片段";
                  const clipWidth = Math.max(14, clip.duration * pps);
                  const path = asset?.absolutePath || clip.assetAbsolutePath;
                  const offset = Math.max(0, Math.floor(left - start));
                  const waveWidth = Math.ceil(Math.min(end, left + width) - start - offset);
                  const wave = key === "audio" && path && !path.startsWith("mock://") && waveWidth > 0;
                  const curve = key === "video" ? videoCurve : "volumeKeyframes";
                  const frames = clip[curve];
                  const { min, max } = curveRange(curve);
                  const curveY = (value: number) => 13 - 10 * (value - min) / (max - min);
                  const hasFrames = Boolean(frames?.length);
                  return (
                    <button
                      type="button" key={clip.id} data-timeline-clip=""
                      className={`group absolute inset-y-1.5 flex cursor-grab items-center gap-2 overflow-hidden rounded-md border text-xs outline-offset-[-2px] transition-colors hover:border-accent active:cursor-grabbing ${fill} ${
                        selected ? "z-10 ring-2 ring-accent ring-inset" : ""
                      } ${clipWidth > 46 ? "px-2.5" : "justify-center"}`}
                      style={{ left: start, width: clipWidth, paddingBottom: wave ? 18 : hasFrames ? 9 : 0 }}
                      title={name} aria-label={name} aria-pressed={selected}
                      onPointerDown={(event) => beginDrag(event, clip, "move")}
                      onClick={() => select(clip.id)}
                    >
                      {clip.transition !== "none" && clip.transitionDuration > 0 && (
                        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 bg-linear-to-r from-accent/25 to-transparent"
                          style={{ width: clip.transitionDuration * pps,
                            ...(clip.transition === "fadeOut" ? { right: 0, transform: "scaleX(-1)" } : { left: 0 }) }} />
                      )}
                      {clipWidth < 96 ? null : key === "video" && asset && clipWidth > 146 ? (
                        <AssetThumbnail asset={asset} className="h-8 w-14 shrink-0 rounded" fallback={<Icon className="size-4 text-accent" />} />
                      ) : <Icon className={`size-3.5 shrink-0 ${color}`} />}
                      {clipWidth > 46 && <span className="truncate font-medium">{name}</span>}
                      {clipWidth > 175 && <span className="meta-text ml-auto shrink-0 text-fg-muted">{clip.duration.toFixed(1)}s</span>}
                      {wave && clip.assetId && <Waveform assetId={clip.assetId} path={path} trimStart={clip.trimStart} pps={pps} offset={offset} width={waveWidth} />}
                      {frames && hasFrames && (
                        <svg aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0.5 h-[16px] w-full overflow-visible text-accent">
                          <polyline fill="none" stroke="currentColor" strokeWidth="1.4"
                            points={frames.map((frame) => [frame.time * pps, curveY(frame.value)].join(",")).join(" ")} />
                          {frames.map((frame, index) => {
                            const x = Math.max(9, Math.min(clipWidth - 11, frame.time * pps));
                            return <path key={frame.time} transform={"translate(" + x + "," + (curveY(frame.value)) + ")"}
                              className="pointer-events-auto cursor-move hover:text-fg" data-keyframe={curve}
                              onPointerDown={(event) => beginDrag(event, clip, { keyframe: index, curve })}
                              d="M0 -4 4 0 0 4 -4 0Z" fill="currentColor" stroke="var(--color-panel)">
                              <title>{frame.time.toFixed(3)} 秒 · {CURVES[curve]} {Math.round(frame.value * 100)}% · 左右调时间，上下调{CURVES[curve]}</title>
                            </path>;
                          })}
                        </svg>
                      )}
                      {(["trim-start", "trim-end"] as const).map((mode) => (
                        <span
                          key={mode}
                          className={`absolute inset-y-0 flex w-1.5 cursor-ew-resize items-center justify-center bg-accent transition-opacity group-hover:opacity-100 ${
                            mode === "trim-start" ? "left-0" : "right-0"
                          } ${selected ? "opacity-100" : "opacity-0"}`}
                          title={mode === "trim-start" ? "调整素材起点" : "调整片段时长"}
                          onPointerDown={(event) => beginDrag(event, clip, mode)}
                        ><span className="h-2.5 w-px bg-accent-ink" /></span>
                      ))}
                    </button>
                  );
                })}
              </div>
            ))}
            {guide !== null && (
              <div className="pointer-events-none absolute inset-y-0 z-30 border-l border-dashed border-success"
                style={{ left: guide * pps }} aria-label="磁吸位置">
                <span className="num absolute top-1 left-1 rounded bg-success px-1.5 py-0.5 text-[10px] text-[color:var(--color-base)]">{clockLabel(guide, true)}</span>
              </div>
            )}
            <div
              aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-[#ed5069]"
              style={{ left: Math.min(seconds * pps - 2, playhead * pps) }}
            >
              <span className="absolute top-0 -left-1 h-3 w-2.5 bg-[#ed5069] [clip-path:polygon(0_0,100%_0,100%_60%,50%_100%,0_60%)]"
                style={{ left: playhead === 0 ? 0 : undefined }} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
