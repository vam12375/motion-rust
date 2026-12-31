import { useRef, useState } from "react";
import { usePageCommands } from "../../app/pageCommands";
import type { ProviderInfo } from "../../shared/bridge/jobs";
import { aspectRatioValue } from "../../shared/bridge/types";
import { AspectRatioIcon } from "../../shared/ui/AspectRatioIcon";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { LayersIcon, PlusIcon, TrashIcon } from "../../shared/ui/icons";
import { Feedback } from "../jobs/ProductionUI";

type VideoParams = {
  providerId: string;
  model: string;
  durationSeconds: number;
  aspectRatio: string;
};

type Preset = VideoParams & { name: string };
type PresetProps = {
  providers: ProviderInfo[];
  value: VideoParams;
  onApply: (value: VideoParams) => void;
};

const STORAGE_KEY = "motion-rust.video-presets.v1";

function loadPresets(): Preset[] | null {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (
      !Array.isArray(list) ||
      !list.every(
        (item) =>
          item &&
          typeof item.name === "string" &&
          item.name.trim() &&
          typeof item.providerId === "string" &&
          typeof item.model === "string" &&
          typeof item.aspectRatio === "string" &&
          Number.isFinite(item.durationSeconds),
      )
    )
      return null;
    return list;
  } catch {
    return null;
  }
}

function describe(params: VideoParams, providers: ProviderInfo[]) {
  const provider = providers.find((entry) => entry.id === params.providerId);
  const model = provider?.models.find((entry) => entry.id === params.model);
  const supported =
    model &&
    (!model.durations.length || model.durations.includes(params.durationSeconds)) &&
    (!model.aspectRatios.length || model.aspectRatios.includes(params.aspectRatio));
  const label = [
    provider?.displayName ?? params.providerId,
    model?.label ?? params.model,
    params.durationSeconds + " 秒",
    params.aspectRatio,
  ]
    .filter(Boolean)
    .join(" · ");
  return { label, supported };
}

export function VideoPresetButton({ disabled, ...props }: PresetProps & { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  usePageCommands([
    { label: "视频参数预设", Icon: LayersIcon, terms: "preset", disabled, run: () => setOpen(true) },
  ]);
  return (
    <>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setOpen(true)}>
        <LayersIcon className="size-3.5" /> 参数预设
      </Button>
      {open && <PresetDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function PresetDialog({ providers, value, onApply, onClose }: PresetProps & { onClose: () => void }) {
  const [presets, setPresets] = useState(loadPresets);
  const [name, setName] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const trimmed = name.trim();
  const duplicate = presets?.some((item) => item.name.toLowerCase() === trimmed.toLowerCase());
  const current = describe(value, providers);
  const canSave = presets && trimmed && !duplicate && current.supported;

  function save(next: Preset[]) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setPresets(next);
      if (presets && next.length > presets.length) setName("");
      setRemoving(null);
      setError("");
      // 删除后原按钮已卸载，焦点留在弹窗内以继续使用 Tab 和 Escape。
      heading.current?.focus();
    } catch {
      setError("无法写入本地预设，请检查存储空间和权限。");
    }
  }

  return (
    <Dialog
      open
      title="视频参数预设"
      widthClass="max-w-lg"
      onClose={onClose}
      description="批量生成与画布共用本机预设。应用后仅替换模型、时长和画幅。"
    >
      {!presets ? (
        <Feedback message="无法读取本地预设，请检查存储权限或预设数据。" />
      ) : (
        <div className="space-y-4">
          <form
            className="rounded-xl border border-line bg-base/60 p-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSave) save([{ ...value, name: trimmed }, ...presets]);
            }}
          >
            <h3 className="field-label">当前参数</h3>
            <p className="mt-1 text-xs leading-5 wrap-anywhere text-fg-muted">
              {current.supported ? current.label : "请选择可用的视频模型、时长和画幅后再保存。"}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <input
                autoFocus
                className="input min-w-0 flex-1"
                aria-label="预设名称"
                maxLength={40}
                placeholder="例如：竖屏短片"
                value={name}
                disabled={!current.supported}
                onChange={(event) => setName(event.target.value)}
              />
              <Button type="submit" variant="primary" disabled={!canSave}>
                <PlusIcon className="size-4" /> 保存预设
              </Button>
            </div>
            {duplicate && (
              <p role="alert" className="mt-2 text-xs text-danger">
                预设名称已存在，请换一个名称。
              </p>
            )}
          </form>
          {error && <Feedback message={error} onDismiss={() => setError("")} />}
          <div>
            <h3 ref={heading} tabIndex={-1} aria-live="polite" className="field-label outline-none">
              我的预设 · {presets.length}
            </h3>
            {!presets.length && (
              <p className="pt-3 text-[13px] text-fg-muted">保存常用参数后，可在这里一键应用。</p>
            )}
            <ul className="mt-1 divide-y divide-line">
              {presets.map((item) => {
                const { providerId, model, durationSeconds, aspectRatio } = item;
                const { label, supported } = describe(item, providers);
                const ratio = aspectRatioValue(aspectRatio);
                return (
                  <li key={item.name} className="flex items-center gap-2 py-3 last:pb-0">
                    <span className="mr-1 grid size-9 shrink-0 place-items-center rounded-lg bg-accent/10 text-accent">
                      <AspectRatioIcon
                        width={20 * Math.min(1, ratio)}
                        height={20 * Math.min(1, 1 / ratio)}
                      />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium" title={item.name}>
                        {item.name}
                      </p>
                      <p className="mt-1 text-xs wrap-anywhere text-fg-muted">{label}</p>
                      {!supported && <p className="mt-1 text-xs text-danger">模型或参数不可用</p>}
                    </div>
                    {removing === item.name ? (
                      <>
                        <Button
                          key="cancel"
                          autoFocus
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setRemoving(null);
                            heading.current?.focus();
                          }}
                        >
                          返回
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => save(presets.filter((entry) => entry !== item))}
                        >
                          确认删除
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          disabled={!supported}
                          onClick={() => {
                            onApply({ providerId, model, durationSeconds, aspectRatio });
                            onClose();
                          }}
                        >
                          应用
                        </Button>
                        <button
                          type="button"
                          className="icon-button hover:bg-danger/10 hover:text-danger"
                          title="删除预设"
                          aria-label={"删除预设 " + item.name}
                          onClick={() => setRemoving(item.name)}
                        >
                          <TrashIcon className="size-3.5" />
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </Dialog>
  );
}
