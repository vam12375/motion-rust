import { useState } from "react";
import type { TimelineClip, TimelineSettings } from "../../shared/bridge/timeline";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { SettingsIcon, XIcon } from "../../shared/ui/icons";

// 允许暂时留空或输入 0.，避免把输入中的小数强制改成最小时长。
function TimeField({ label, value, min = 0, max, disabled, change }: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  disabled?: boolean;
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
          if (next >= min && (max === undefined || next <= max)) change(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        onBlur={({ currentTarget }) => {
          const next = currentTarget.valueAsNumber;
          if (next < min) change(min);
          if (max !== undefined && next > max) change(max);
          setDraft(null);
        }}
      />
    </Field>
  );
}

export function ClipInspector({ clip, settings, patch, deselect }: {
  clip: TimelineClip | null;
  settings: TimelineSettings;
  patch: (changes: Partial<TimelineClip>) => void;
  deselect: () => void;
}) {
  return (
    <aside className="surface flex min-h-0 flex-col overflow-hidden">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <SettingsIcon className="size-4 text-fg-muted" />
        <h2 className="text-[13px] font-semibold">片段属性</h2>
        {clip && <>
          <span className="ml-auto text-xs text-fg-muted">
            {clip.track === "text" ? "字幕" : clip.track === "audio" ? "音频" : "视频"}
          </span>
          <button type="button" className="icon-button -mr-2" aria-label="取消选择片段" title="取消选择片段" onClick={deselect}>
            <XIcon className="size-3.5" />
          </button>
        </>}
      </div>
      {clip ? (
        <div key={clip.id} className="space-y-3 overflow-y-auto p-4 [&_label>div]:mt-1.5">
          <Field label="标签">
            <input
              className="input num h-8 px-2.5"
              value={clip.label}
              onChange={(event) =>
                patch({ label: event.target.value })
              }
            />
          </Field>

          <div className="grid grid-cols-3 gap-2">
            <TimeField
              label="开始（秒）" value={clip.startTime}
              change={(startTime) => patch({ startTime })}
            />
            <TimeField
              label="时长（秒）" value={clip.duration} min={0.2} max={3600}
              change={(duration) => patch({ duration })}
            />
            <TimeField
              label="裁切起点" value={clip.trimStart} disabled={clip.track === "text"}
              change={(trimStart) => patch({ trimStart })}
            />
          </div>

          {clip.track === "text" ? (
            <Field label="字幕内容" hint={!clip.textContent?.trim() && <span className="text-danger">请输入字幕</span>}>
              <textarea
                className="textarea py-1.5"
                aria-invalid={!clip.textContent?.trim()}
                rows={2}
                value={clip.textContent ?? ""}
                onChange={(event) =>
                  patch({ textContent: event.target.value })
                }
              />
            </Field>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Field label="转场">
                <Select
                  size="sm"
                  aria-label="转场"
                  value={clip.transition}
                  options={[
                    { value: "none", label: "无" },
                    { value: "fade", label: "淡入" },
                  ]}
                  onChange={(next) =>
                    patch({ transition: next })
                  }
                />
              </Field>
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
            选中轨道上的片段可编辑时长、裁切和转场。拖动标尺可定位播放头。
          </p>
        </div>
      )}
    </aside>
  );
}
