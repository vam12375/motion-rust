import { VIDEO_LAYERS, type TimelineClip, type Keyframe } from "../../shared/bridge/timeline";

export const VIDEO_TRACK_OPTIONS = Array.from({ length: VIDEO_LAYERS }, (_, index) => ({
  value: String(index), label: "V" + (index + 1), description: index ? "叠加轨" : "主轨",
}));
export const CURVES = {
  opacityKeyframes: "不透明度", volumeKeyframes: "音量",
  xKeyframes: "位置 X", yKeyframes: "位置 Y", scaleKeyframes: "缩放",
} as const;
export type Curve = keyof typeof CURVES;
export function curveRange(curve: Curve) {
  switch (curve) {
    case "xKeyframes": case "yKeyframes": return { min: -1, max: 1, initial: 0 };
    case "scaleKeyframes": return { min: 0.1, max: 2, initial: 1 };
    default: return { min: 0, max: 1, initial: 1 };
  }
}

type DragMode = "move" | "trim-start" | "trim-end";
export type DragTarget = DragMode | { keyframe: number; curve: Curve };

// 保存和导出均使用毫秒精度，避免连续裁切产生极短的空隙或重复的关键帧。
export function seconds(value: number) {
  return Math.round(value * 1000) / 1000;
}

export function valueAt(frames: Keyframe[] = [], time: number, fallback = 1): number {
  if (!frames.length) return fallback;
  const index = frames.findIndex((frame) => frame.time >= time);
  if (index === -1) return frames[frames.length - 1].value;
  if (index === 0) return frames[0].value;
  const from = frames[index - 1];
  const to = frames[index];
  return from.value + ((to.value - from.value) * (time - from.time)) / (to.time - from.time);
}

/** 截取片段内的关键帧曲线，在裁切边界保留对应的插值或端点值。 */
function trimCurve(frames: Keyframe[] = [], start: number, end: number) {
  if (!frames.length) return [];
  const kept = frames.filter((frame) => frame.time >= start && frame.time <= end);
  if (frames[0].time < start && kept[0]?.time !== start) {
    kept.unshift({ time: start, value: valueAt(frames, start) });
  }
  if (frames[frames.length - 1].time > end && kept[kept.length - 1]?.time !== end) {
    kept.push({ time: end, value: valueAt(frames, end) });
  }
  return kept.map(({ time, value }) => ({ time: seconds(time - start), value }));
}

export function trimClip(clip: TimelineClip, start: number, end: number): TimelineClip {
  const duration = seconds(end - start);
  return {
    ...clip,
    startTime: seconds(clip.startTime + start),
    duration,
    trimStart: clip.track === "text" || clip.assetKind === "image" ? 0 : seconds(clip.trimStart + start),
    transitionDuration: Math.min(clip.transitionDuration, duration),
    volumeKeyframes: trimCurve(clip.volumeKeyframes, start, end),
    opacityKeyframes: trimCurve(clip.opacityKeyframes, start, end),
    xKeyframes: trimCurve(clip.xKeyframes, start, end),
    yKeyframes: trimCurve(clip.yKeyframes, start, end),
    scaleKeyframes: trimCurve(clip.scaleKeyframes, start, end),
  };
}

// 新剪辑不能拖出源素材范围。旧项目已有的超长片段仍可缩短，不在载入时改写。
export function maxDuration(clip: TimelineClip) {
  if (clip.assetKind === "image" || !clip.assetDuration || clip.assetDuration <= 0) return 3600;
  return Math.min(3600, Math.max(clip.duration, seconds(clip.assetDuration - clip.trimStart)));
}

/** 左右移动关键帧，纵向每像素调整一个百分点，避免跨过相邻帧。 */
export function dragKeyframe(clip: TimelineClip, curve: Curve, index: number, delta: number, dy: number) {
  const frames = clip[curve] ?? [];
  const source = frames[index];
  const min = index ? seconds(frames[index - 1].time + 0.001) : 0;
  const max = index + 1 < frames.length ? seconds(frames[index + 1].time - 0.001) : clip.duration;
  const time = Math.min(max, Math.max(min, seconds(source.time + delta)));
  const range = curveRange(curve);
  const value = Math.max(range.min, Math.min(range.max, source.value - dy / 100));
  const updated = frames.map((frame, i) => i === index ? { time, value } : frame);
  return { next: { ...clip, [curve]: updated }, position: seconds(clip.startTime + time) };
}

export function dragClip(
  clip: TimelineClip, mode: DragMode, delta: number, targets: number[], tolerance: number,
): { next: TimelineClip; guide: number | null } {
  const start = clip.startTime;
  const end = start + clip.duration;
  const min = mode === "trim-end" ? 0.1 - clip.duration
    : mode === "trim-start" ? Math.max(-start, clip.duration - 3600, clip.track === "text" || clip.assetKind === "image" ? -Infinity : -clip.trimStart)
    : -start;
  const max = mode === "trim-start" ? clip.duration - 0.1
    : mode === "trim-end" ? maxDuration(clip) - clip.duration
    : Infinity;
  let applied = Math.max(min, Math.min(max, delta));
  let guide: number | null = null;
  const edges = mode === "move" ? [start, end] : [mode === "trim-start" ? start : end];
  for (const edge of edges) {
    for (const target of targets) {
      const candidate = target - edge;
      const distance = Math.abs(candidate - delta);
      if (distance <= tolerance && candidate >= min - 1e-6 && candidate <= max + 1e-6) {
        tolerance = distance;
        applied = candidate;
        guide = target;
      }
    }
  }
  const next = mode === "move" ? { ...clip, startTime: seconds(start + applied) }
    : mode === "trim-start" ? trimClip(clip, seconds(applied), clip.duration)
    : trimClip(clip, 0, seconds(clip.duration + applied));
  return { next, guide };
}


/** 位置以输出画面的宽、高为单位。转场在关键帧基础上另行计算，保持原有曲线。 */
export function transformAt(clip: TimelineClip, time: number) {
  let x = valueAt(clip.xKeyframes, time, 0);
  let y = valueAt(clip.yKeyframes, time, 0);
  let scale = valueAt(clip.scaleKeyframes, time);
  let level = 1;
  const duration = clip.transitionDuration;
  if (duration > 0) {
    const progress = Math.min(1, time / duration);
    switch (clip.transition) {
      case "slideLeft": x += 1 - progress; break;
      case "slideRight": x -= 1 - progress; break;
      case "rise": y += 1 - progress; break;
      case "zoomIn": scale *= 0.6 + 0.4 * progress; level = progress; break;
      case "fade": level = progress; break;
      case "fadeOut": level = Math.max(0, Math.min(1, (clip.duration - time) / duration)); break;
    }
  }
  return {
    opacity: level * valueAt(clip.opacityKeyframes, time),
    transform: 'translate(' + (100 * x) + '%, ' + (100 * y) + '%) scale(' + scale + ')',
    volume: valueAt(clip.volumeKeyframes, time) * (clip.track === "audio" ? 0.65 * level : 1),
  };
}
