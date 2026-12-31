import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Asset } from "../../shared/bridge/assets";
import { convertFileSrc } from "../../shared/bridge/runtime";
import { VIDEO_LAYERS, type TimelineClip, type TimelineSettings } from "../../shared/bridge/timeline";
import { useAssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { FrameIcon, PlusIcon, VideoIcon } from "../../shared/ui/icons";
import { seconds, transformAt } from "./editing";

function MediaLayer({ clip, asset, time, playing, muted, active }: {
  clip: TimelineClip;
  asset?: Asset;
  time: number;
  playing: boolean;
  muted: boolean;
  active: boolean;
}) {
  const media = useRef<HTMLMediaElement | null>(null);
  const mediaRef = useCallback((el: HTMLMediaElement | null) => { media.current = el; }, []);
  const [failed, setFailed] = useState(false);
  const [sourceDuration, setSourceDuration] = useState(Infinity);
  const video = clip.track === "video";
  const poster = useAssetThumbnail(video ? asset : null);
  const path = asset?.absolutePath || clip.assetAbsolutePath;
  const src = path && !path.startsWith("mock://") && !failed ? convertFileSrc(path) : null;
  const name = clip.label || asset?.name || clip.assetName || "片段";
  const target = Math.min(clip.trimStart + time, sourceDuration);
  const { volume, opacity, transform } = transformAt(clip, time);
  const style = { opacity: active ? opacity : 0, transform };
  // 素材比片段短时与 FFmpeg 导出保持一致，画面停在末帧，声音停止。
  const shouldPlay = playing && active && target < sourceDuration;

  // 暂停时逐帧定位。播放中只在明显漂移时校正，避免连续 seek 打断解码。
  const sync = () => {
    const el = media.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, volume));
    const threshold = shouldPlay && !el.paused ? 0.1 : 0.001;
    if (el.readyState >= 1 && !(shouldPlay && el.seeking) && Math.abs(el.currentTime - target) > threshold) {
      el.currentTime = Math.min(target, el.duration || target);
    }
  };
  useLayoutEffect(sync);
  useLayoutEffect(() => {
    const el = media.current;
    if (!el || !shouldPlay) return;
    let cancelled = false;
    void el.play().catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      el.pause();
    };
  }, [src, shouldPlay]);

  if (!src) {
    if (!active) return null;
    return (
      <>
        {poster && <img src={poster} alt={name} className="absolute inset-0 size-full object-contain" style={style} />}
        <span className="absolute top-2 left-2 rounded-md bg-black/65 px-2 py-1 text-[11px] text-white">
          {poster ? "仅显示缩略图" : video ? "视频无法预览" : "音频无法预览"}
        </span>
      </>
    );
  }
  if (clip.assetKind === "image") return (
    <img src={src} alt={name} aria-hidden={!active} onError={() => setFailed(true)}
      className="absolute inset-0 size-full object-contain" style={style} />
  );
  const props = {
    ref: mediaRef,
    src, muted, "aria-label": name,
    onLoadedMetadata: sync,
    onDurationChange: () => {
      const duration = media.current?.duration;
      if (duration && Number.isFinite(duration)) setSourceDuration(duration);
    },
    onError: () => setFailed(true),
  };
  return video ? (
    <video {...props} playsInline preload="auto" poster={poster ?? undefined} aria-hidden={!active}
      className="absolute inset-0 size-full object-contain" style={style} />
  ) : <audio {...props} preload="auto" />;
}

export function TimelinePreview({ clips, assets, settings, playhead, playing, muted, openPicker }: {
  clips: TimelineClip[];
  assets: Map<string, Asset>;
  settings: TimelineSettings;
  playhead: number;
  playing: boolean;
  muted: boolean;
  openPicker: () => void;
}) {
  const ordered = useMemo(() => [...clips].sort((a, b) =>
    a.startTime - b.startTime || a.orderIndex - b.orderIndex), [clips]);
  const end = (clip: TimelineClip) => seconds(clip.startTime + clip.duration);
  const active = (clip: TimelineClip) => playhead >= clip.startTime && playhead < end(clip);
  // 同轨沿用较早片段优先的规则。按 V1 → V4 的顺序叠加，每轨提前一秒预载下一段。
  const layers = useMemo(() => Array.from({ length: VIDEO_LAYERS }, (_, layer) =>
    ordered.filter((clip) => clip.track === "video" && (clip.videoLayer ?? 0) === layer),
  ), [ordered]);
  const videos = layers.flatMap((layer) => {
    const video = layer.find(active);
    const cut = video ? end(video) : playhead;
    const next = cut <= playhead + 1 ? layer.find((clip) =>
      clip.startTime <= playhead + 1 && end(clip) > cut) : undefined;
    return [
      ...(video ? [{ clip: video, at: playhead, visible: true }] : []),
      ...(next ? [{ clip: next, at: cut, visible: false }] : []),
    ];
  });
  const audio = ordered.filter((clip) => clip.track === "audio" && active(clip));
  const nextAudio = ordered.find((clip) => clip.track === "audio" &&
    clip.startTime > playhead && clip.startTime <= playhead + 1);
  const captions = ordered.filter((clip) => clip.track === "text" && active(clip));
  const current = [...videos].reverse().find(({ visible }) => visible)?.clip ?? audio[0];
  const label = current?.label || current?.assetName;
  const ratio = settings.width / settings.height;

  return (
    <section className="surface flex min-h-0 flex-col overflow-hidden" aria-label="视频预览">
      <div className="flex h-11 shrink-0 items-center gap-2 px-4">
        <FrameIcon className="size-4 shrink-0 text-fg-muted" />
        <h2 className="shrink-0 text-[13px] font-semibold">时间线预览</h2>
        <span className="ml-auto truncate text-xs text-fg-subtle" title={label ?? ""}>{label}</span>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center bg-[#10121a] text-center [container-type:size]">
        {!clips.length ? (
          <div className="flex flex-col items-center">
            <VideoIcon className="size-8 text-[#a8afc7]" />
            <h3 className="mt-3 text-sm font-medium text-white">视频轨为空</h3>
            <button type="button" onClick={openPicker}
              className="mt-3.5 flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 text-xs text-white transition-colors hover:bg-white/20">
              <PlusIcon className="size-3.5" />选择视频片段
            </button>
          </div>
        ) : (
          <div className="relative overflow-hidden bg-black [container-type:size]"
            style={{ width: 'min(100cqw, ' + ratio * 100 + 'cqh)', height: 'min(100cqh, ' + 100 / ratio + 'cqw)' }}>
            {videos.map(({ clip, at, visible }) => (
              <MediaLayer key={clip.id} clip={clip} asset={assets.get(clip.assetId ?? "")}
                time={Math.max(0, at - clip.startTime)} playing={playing} muted={muted} active={visible} />
            ))}
            {[...audio, nextAudio].map((clip) => clip && (
              <MediaLayer key={clip.id} clip={clip} asset={assets.get(clip.assetId ?? "")}
                time={Math.max(0, playhead - clip.startTime)} playing={playing} muted={muted} active={clip !== nextAudio} />
            ))}
            <div className="absolute inset-x-[7%] bottom-[7%] flex max-h-[55%] flex-col justify-end overflow-hidden text-[max(12px,5.5cqh)] leading-[1.25] font-medium whitespace-pre-line text-white [overflow-wrap:anywhere] [text-shadow:1px_1px_3px_black]">
              {captions.map((clip) => <p key={clip.id}>{clip.textContent?.trim()}</p>)}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
