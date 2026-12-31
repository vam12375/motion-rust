import type { TimelineClip, Keyframe } from "../../shared/bridge/timeline";
import { ChevronLeftIcon, ChevronRightIcon } from "../../shared/ui/icons";
import { CURVES, curveRange, seconds, valueAt, type Curve } from "./editing";

export function KeyframeEditor({ clip, curve, selectCurve, playhead, seek, change }: {
  clip: TimelineClip;
  curve: Curve;
  selectCurve: (curve: Curve) => void;
  playhead: number;
  seek: (time: number) => void;
  change: (frames: Keyframe[]) => void;
}) {
  const frames = clip[curve] ?? [];
  const label = CURVES[curve];
  const local = seconds(playhead - clip.startTime);
  const time = Math.max(0, Math.min(local, clip.duration));
  const atFrame = frames.some((frame) => frame.time === time);
  const full = !atFrame && frames.length >= 64;
  const previous = [...frames].reverse().find((frame) => frame.time < local);
  const next = frames.find((frame) => frame.time > local);
  const { min, max, initial } = curveRange(curve);
  const current = valueAt(frames, time, initial);
  const percent = Math.round(current * 100);
  const jump = (offset: number) => seek(seconds(clip.startTime + offset));
  const edit = (value?: number) => {
    jump(time);
    const updated = frames.filter((frame) => frame.time !== time);
    if (value !== undefined) updated.push({ time, value });
    change(updated.sort((a, b) => a.time - b.time));
  };
  const action = (atFrame ? "删除" : "添加") + label + "关键帧";

  return (
    <div className="rounded-lg border border-line bg-base/70 px-2.5 py-1.5 text-xs">
      <div className="flex items-center">
        {clip.track === "video" ? (
          <div className="-mx-1 flex flex-1 justify-between" role="group" aria-label="关键帧属性">
            {(Object.keys(CURVES) as Curve[]).filter((key) => clip.assetKind !== "image" || key !== "volumeKeyframes").map((key) => (
              <button type="button" key={key} aria-pressed={curve === key}
                className="h-6 cursor-pointer rounded-md px-1 whitespace-nowrap text-fg-muted transition-colors hover:bg-elevated aria-pressed:bg-accent/15 aria-pressed:font-medium aria-pressed:text-accent"
                title={CURVES[key] + "关键帧"} onClick={() => selectCurve(key)}>
                {CURVES[key]}
              </button>
            ))}
          </div>
        ) : <span className="font-medium">音量关键帧</span>}
      </div>
      <div className="my-1 flex items-center">
        <input type="range" min={min * 100} max={max * 100} step={1} value={percent} disabled={full}
          aria-label={"关键帧" + label} aria-valuetext={percent + "%"}
          className="h-4 min-w-0 flex-1 cursor-pointer accent-accent" onChange={(event) => edit(event.target.valueAsNumber / 100)} />
        <span className="num mr-1 w-11 text-right text-accent">{percent}%</span>
        <button type="button" className="icon-button ml-auto size-6" disabled={!previous}
          title="上一关键帧" aria-label="上一关键帧" onClick={() => previous && jump(previous.time)}>
          <ChevronLeftIcon className="size-3.5" />
        </button>
        <button type="button" className="icon-button size-6 text-accent" disabled={full}
          title={action} aria-label={action} onClick={() => edit(atFrame ? undefined : current)}>
          <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4" fill={atFrame ? "currentColor" : "none"}>
            <path d="M8 1.5 14.5 8 8 14.5 1.5 8Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          </svg>
        </button>
        <button type="button" className="icon-button -mr-1 size-6" disabled={!next}
          title="下一关键帧" aria-label="下一关键帧" onClick={() => next && jump(next.time)}>
          <ChevronRightIcon className="size-3.5" />
        </button>
      </div>
      <p className="text-[11px] leading-4 text-fg-subtle">
        <span className="num mr-1" title="片段内位置">{time.toFixed(3)}s</span>
        {full ? "已达 64 帧上限，删除一帧后可继续添加" : local !== time ? "播放头在片段外，调整时将定位到最近端点" : frames.length ? frames.length + " 帧 · 拖动菱形调整时间与" + label : "调节滑块添加关键帧"}
      </p>
    </div>
  );
}
