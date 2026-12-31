import type { Asset } from "../../shared/bridge/assets";
import type { TimelineClip } from "../../shared/bridge/timeline";

export function clipId(): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `clip-${random}`;
}

/** 素材库快捷操作与时间线选材共用同一套追加规则。 */
export function createMediaClip(asset: Asset, clips: TimelineClip[]): TimelineClip {
  const track = asset.kind === "video" ? "video" : "audio";
  const trackClips = clips.filter((clip) => clip.track === track);
  return {
    id: clipId(),
    projectId: asset.projectId,
    assetId: asset.id,
    track,
    startTime: trackClips.reduce(
      (max, clip) => Math.max(max, clip.startTime + clip.duration), 0,
    ),
    duration: asset.mediaInfo.duration > 0
      ? Math.max(0.5, Math.min(60, asset.mediaInfo.duration))
      : 5,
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
}
