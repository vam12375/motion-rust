import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { Asset } from "../../shared/bridge/assets";
import type { TimelineClip } from "../../shared/bridge/timeline";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { CaptionIcon, MusicIcon, PlusIcon, VideoIcon } from "../../shared/ui/icons";

const TRACKS = [
  { key: "video", label: "视频", height: "h-16", icon: VideoIcon, color: "text-accent", fill: "bg-accent/15 border-accent/40" },
  { key: "audio", label: "音频", height: "h-12", icon: MusicIcon, color: "text-success", fill: "bg-success/15 border-success/40" },
  { key: "text", label: "字幕", height: "h-12", icon: CaptionIcon, color: "text-cool", fill: "bg-cool/15 border-cool/40" },
] as const;

function clockLabel(seconds: number, fraction = false) {
  seconds = Math.round(seconds * 10) / 10;
  const minutes = Math.floor(seconds / 60);
  const rest = (seconds % 60).toFixed(fraction ? 1 : 0).padStart(fraction ? 4 : 2, "0");
  return `${String(minutes).padStart(2, "0")}:${rest}`;
}

export function TimelineTracks({
  clips, assets, selectedId, select, playhead, seek, pps, zoom, beginDrag,
}: {
  clips: TimelineClip[];
  assets: Map<string, Asset>;
  selectedId: string | null;
  select: (id: string) => void;
  playhead: number;
  seek: (seconds: number) => void;
  pps: number;
  zoom: (value: number) => void;
  beginDrag: (event: PointerEvent, clip: TimelineClip, mode: "move" | "trim-start" | "trim-end") => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(0);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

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
    if (start < node.scrollLeft || start > node.scrollLeft + node.clientWidth - 80) {
      node.scrollLeft = start - 80;
    }
  }, [clips, selectedId, pps]);

  // 长片只渲染可见部分的标尺，缩放时保持各轨与刻度一致。
  const duration = clips.reduce((max, clip) => Math.max(max, clip.startTime + clip.duration), 0);
  const seconds = Math.max(30, Math.ceil(duration + 5), Math.ceil(width / pps), Math.ceil(playhead));
  const tickStep = Math.ceil(52 / pps);
  const first = Math.floor(left / (pps * tickStep));
  const ticks = Array.from({ length: Math.ceil(width / (pps * tickStep)) + 2 }, (_, index) => (first + index) * tickStep);

  const setPosition = (secondsFromStart: number) => {
    const target = Math.min(seconds, Math.max(0, Math.round(secondsFromStart * 10) / 10));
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
    seek(Math.round((x / pps) * 10) / 10);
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
        <span className="font-mono text-[13px] font-medium text-accent" title="播放头位置">{clockLabel(playhead, true)}</span>
        <span className="text-fg-subtle">/</span>
        <span className="font-mono" title="时间线时长">{clockLabel(duration, true)}</span>
        <span className="mx-2 h-3.5 w-px bg-line" />
        <span className="num">{clips.length} 个片段</span>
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
      <div className="flex select-none">
        <div className="w-24 shrink-0 border-r border-line">
          <div className="flex h-8 items-center px-4 text-xs text-fg-subtle">轨道</div>
          {TRACKS.map(({ key, label, height, icon: Icon, color }) => (
            <div key={key} className={`flex ${height} items-center gap-2 border-t border-line px-4 text-xs font-medium text-fg-muted`}>
              <Icon className={`size-4 ${color}`} />{label}
            </div>
          ))}
        </div>
        <div
          ref={scrollRef}
          className="min-w-0 flex-1 overflow-x-auto"
          onScroll={(event) => setLeft(event.currentTarget.scrollLeft)}
        >
          <div className="relative overflow-hidden" style={{ width: seconds * pps }}>
            <div
              className="relative h-8 cursor-ew-resize touch-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
              role="slider" tabIndex={0} aria-label="播放头"
              aria-valuemin={0} aria-valuemax={seconds} aria-valuenow={playhead}
              aria-valuetext={`${playhead.toFixed(1)} 秒`}
              onPointerDown={scrub} onPointerMove={scrub}
              onKeyDown={(event) => {
                const step = event.shiftKey ? 1 : 0.1;
                switch (event.key) {
                  case "ArrowLeft": case "ArrowDown": setPosition(playhead - step); break;
                  case "ArrowRight": case "ArrowUp": setPosition(playhead + step); break;
                  case "Home": setPosition(0); break;
                  case "End": setPosition(duration); break;
                  default: return;
                }
                event.preventDefault();
              }}
              style={{
                background: `linear-gradient(to right, var(--color-line-strong) 1px, transparent 1px) left bottom / ${tickStep * pps / 4}px 4px repeat-x`,
              }}
            >
              {ticks.map((tick) => (
                <span key={tick} className="meta-text absolute top-1.5 bottom-0 border-l border-line-strong pl-2 text-fg-subtle" style={{ left: tick * pps }}>
                  {clockLabel(tick)}
                </span>
              ))}
            </div>
            {TRACKS.map(({ key, height, icon: Icon, fill, color }) => (
              <div
                key={key} onPointerDown={scrub} onPointerMove={scrub}
                className={`relative ${height} touch-none border-t border-line bg-base/75`}
                style={{
                  backgroundImage: "linear-gradient(to right, var(--color-line) 1px, transparent 1px)",
                  backgroundSize: `${tickStep * pps}px 100%`,
                }}
              >
                {clips.filter((clip) => clip.track === key).map((clip) => {
                  const selected = clip.id === selectedId;
                  const asset = clip.assetId ? assets.get(clip.assetId) : null;
                  const name = key === "text" ? clip.textContent || "字幕" : clip.label || asset?.name || "片段";
                  const clipWidth = Math.max(18, clip.duration * pps);
                  return (
                    <button
                      type="button" key={clip.id}
                      className={`group absolute inset-y-1.5 flex cursor-grab items-center gap-2 overflow-hidden rounded-md border text-xs outline-offset-[-2px] transition-colors hover:border-accent active:cursor-grabbing ${fill} ${
                        selected ? "z-10 ring-2 ring-accent ring-inset" : ""
                      } ${clipWidth > 46 ? "px-2.5" : "justify-center"}`}
                      style={{ left: clip.startTime * pps, width: clipWidth }}
                      title={name} aria-label={name} aria-pressed={selected}
                      onPointerDown={(event) => beginDrag(event, clip, "move")}
                      onClick={() => select(clip.id)}
                    >
                      {clipWidth <= 25 ? null : key === "video" && asset && clipWidth > 146 ? (
                        <AssetThumbnail asset={asset} className="h-8 w-14 shrink-0 rounded" fallback={<Icon className="size-4 text-accent" />} />
                      ) : <Icon className={`size-3.5 shrink-0 ${color}`} />}
                      {clipWidth > 46 && <span className="truncate font-medium">{name}</span>}
                      {clipWidth > 175 && <span className="meta-text ml-auto shrink-0 text-fg-muted">{clip.duration.toFixed(1)}s</span>}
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
