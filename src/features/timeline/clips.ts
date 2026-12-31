import type { Asset } from "../../shared/bridge/assets";
import { seconds } from "./editing";
import type { TimelineClip } from "../../shared/bridge/timeline";

export function clipId(): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `clip-${random}`;
}

/** 素材库快捷操作与时间线选材共用同一套追加规则。 */
export function createMediaClip(asset: Asset, clips: TimelineClip[], videoLayer = 0): TimelineClip {
  const track = asset.kind === "audio" ? "audio" : "video";
  const layer = track === "video" ? videoLayer : 0;
  const trackClips = clips.filter((clip) => clip.track === track && (clip.videoLayer ?? 0) === layer);
  const duration = asset.kind !== "image" && asset.mediaInfo.duration > 0
    ? Math.max(0.1, Math.min(60, seconds(asset.mediaInfo.duration)))
    : 5;
  return {
    id: clipId(),
    projectId: asset.projectId,
    assetId: asset.id,
    track,
    videoLayer: layer,
    startTime: seconds(trackClips.reduce(
      (max, clip) => Math.max(max, clip.startTime + clip.duration), 0,
    )),
    duration,
    trimStart: 0,
    transition: "none",
    transitionDuration: Math.min(0.5, duration),
    textContent: null,
    label: asset.name,
    orderIndex: trackClips.length,
    assetName: asset.name,
    assetKind: asset.kind,
    assetAbsolutePath: asset.absolutePath,
    assetDuration: asset.mediaInfo.duration,
  };
}
