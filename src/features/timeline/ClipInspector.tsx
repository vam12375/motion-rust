import { useId, useState } from "react";
import { TRANSITIONS, VIDEO_TRANSITIONS, type TimelineClip, type TimelineSettings } from "../../shared/bridge/timeline";
import { maxDuration, seconds, VIDEO_TRACK_OPTIONS, type Curve } from "./editing";
import type { Asset } from "../../shared/bridge/assets";
import { TransitionLibrary } from "./TransitionLibrary";
import { KeyframeEditor } from "./KeyframeEditor";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { SettingsIcon, XIcon } from "../../shared/ui/icons";

// 允许暂时留空或输入 0.，避免把输入中的小数强制改成最小时长。
function TimeField({ label, value, min = 0, max, disabled, change, defer }: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  defer?: boolean;
  change: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Field label={label}>
      <input
        type="number"
        min={min}
        max={max}
        step={0.1}
        className="input num h-8 px-2.5"
        value={draft ?? value}
        disabled={disabled}
        onChange={({ currentTarget }) => {
          setDraft(currentTarget.value);
          const next = currentTarget.valueAsNumber;
          if (!defer && next >= min && (max === undefined || next <= max)) change(seconds(next));
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        onBlur={({ currentTarget }) => {
          const next = currentTarget.valueAsNumber;
          if (draft !== null && Number.isFinite(next)) {
            const final = seconds(Math.max(min, Math.min(next, max ?? Infinity)));
            if (value !== final) change(final);
          }
          setDraft(null);
        }}
      />
    </Field>
  );
}

// 空字幕会导致后端拒绝整条时间线。临时清空时保留最后一个有效值供自动保存。
function SubtitleField({ value, change }: { value: string; change: (text: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const hintId = useId();
  return (
    <Field label="字幕内容" hint={draft !== null && (
      <span id={hintId} className="text-danger">留空将恢复原字幕</span>
    )}>
      <textarea
        className="textarea py-1.5"
        aria-label="字幕内容"
        aria-invalid={draft !== null}
        aria-describedby={draft !== null ? hintId : undefined}
        rows={2}
        value={draft ?? value}
        onChange={({ currentTarget }) => {
          const text = currentTarget.value;
          if (text.trim()) {
            setDraft(null);
            change(text);
          } else {
            setDraft(text);
          }
        }}
        onBlur={() => setDraft(null)}
      />
    </Field>
  );
}

export function ClipInspector({ clip, asset, settings, curve, selectCurve, playhead, seek, patch, deselect }: {
  clip: TimelineClip | null;
  asset?: Asset;
  settings: TimelineSettings;
  curve: Curve;
  selectCurve: (curve: Curve) => void;
  playhead: number;
  seek: (time: number) => void;
  patch: (changes: Partial<TimelineClip>) => void;
  deselect: () => void;
}) {
  const applyTransition = (transition: string) => {
    if (!clip) return;
    patch({ transition, transitionDuration: clip.transitionDuration || Math.min(0.5, clip.duration) });
  };
  return (
    <aside className="surface flex min-h-0 flex-col overflow-hidden">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <SettingsIcon className="size-4 text-fg-muted" />
        <h2 className="text-[13px] font-semibold">片段属性</h2>
        {clip && <>
          <input aria-label="标签" placeholder="片段标签" title="编辑片段标签" value={clip.label}
            className="input ml-auto h-7 min-w-0 flex-1 truncate border-transparent bg-base px-2 text-xs"
            onChange={(event) => patch({ label: event.target.value })} />
          {clip.track === "video" && (
            <div className="w-16 shrink-0" title="切换视频轨道，编号越大越靠前">
              <Select size="sm" aria-label="视频轨道" value={String(clip.videoLayer ?? 0)}
                options={VIDEO_TRACK_OPTIONS} onChange={(next) => patch({ videoLayer: Number(next) })} />
            </div>
          )}
          <button type="button" className="icon-button -mr-2" aria-label="取消选择片段" title="取消选择片段" onClick={deselect}>
            <XIcon className="size-3.5" />
          </button>
        </>}
      </div>
      {clip ? (
        <div key={clip.id} className="space-y-2 overflow-y-auto px-4 py-3 [&_label>div]:mt-1">
          <div className="grid grid-cols-3 gap-2">
            <TimeField
              label="开始（秒）" value={clip.startTime}
              change={(startTime) => patch({ startTime })}
            />
            <TimeField
              label="时长（秒）" value={clip.duration} min={0.1} max={maxDuration(clip)} defer
              change={(duration) => patch({ duration })}
            />
            <TimeField
              label="裁切起点" value={clip.trimStart} disabled={clip.track === "text" || clip.assetKind === "image"}
              max={clip.assetDuration ? Math.max(0, seconds(clip.assetDuration - clip.duration)) : undefined}
              change={(trimStart) => patch({ trimStart })}
            />
          </div>

          {clip.track !== "text" && (
            <KeyframeEditor clip={clip} curve={curve} selectCurve={selectCurve} playhead={playhead} seek={seek}
              change={(frames) => patch({ [curve]: frames })} />
          )}
          {clip.track === "text" ? (
            <SubtitleField value={clip.textContent ?? ""} change={(textContent) => patch({ textContent })} />
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0">
                <div className="mb-1 flex items-center justify-between">
                  <span className="field-label">转场</span>
                  {clip.track === "video" && <TransitionLibrary clip={clip} asset={asset} apply={applyTransition} />}
                </div>
                <Select
                  size="sm"
                  aria-label="转场"
                  value={clip.transition}
                  options={clip.track === "video" ? VIDEO_TRANSITIONS : TRANSITIONS}
                  onChange={applyTransition}
                />
              </div>
              <TimeField
                label="转场时长（秒）" value={clip.transitionDuration} max={clip.duration}
                disabled={clip.transition === "none"}
                change={(transitionDuration) => patch({ transitionDuration })}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col justify-between gap-3 overflow-y-auto p-4 text-xs text-fg-muted">
          <dl className="divide-y divide-line">
            <div className="flex items-center justify-between pb-3">
              <dt>分辨率</dt>
              <dd className="font-mono text-fg">{settings.width} × {settings.height}</dd>
            </div>
            <div className="flex items-center justify-between py-3">
              <dt>帧率</dt>
              <dd className="font-mono text-fg">{settings.fps} fps</dd>
            </div>
            <div className="flex items-center justify-between pt-3">
              <dt>输出格式</dt>
              <dd className="font-mono text-fg">MP4</dd>
            </div>
          </dl>
          <p className="rounded-lg bg-base px-3 py-2.5 leading-5 text-fg-muted">
            空格播放或暂停，拖动标尺定位。选中片段可切换视频轨道，编辑位置、缩放、透明度和转场。
          </p>
        </div>
      )}
    </aside>
  );
}
