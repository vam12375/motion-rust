import { useState } from "react";
import type { Asset } from "../../shared/bridge/assets";
import { VIDEO_TRANSITIONS, type TimelineClip } from "../../shared/bridge/timeline";
import { useAssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { Dialog } from "../../shared/ui/Dialog";
import { CheckIcon, LayersIcon } from "../../shared/ui/icons";
import { transformAt } from "./editing";

export function TransitionLibrary({ clip, asset, apply }: {
  clip: TimelineClip;
  asset?: Asset;
  apply: (transition: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const thumbnail = useAssetThumbnail(open ? asset : null);
  const poster = asset?.kind === "image" && asset.absolutePath.startsWith("blob:") ? asset.absolutePath : thumbnail;
  const choose = (value: string) => {
    if (value !== clip.transition) apply(value);
    setOpen(false);
  };

  return (
    <>
      <button type="button" className="flex cursor-pointer items-center gap-1 text-xs font-medium text-accent hover:underline"
        onClick={() => setOpen(true)}>
        <LayersIcon className="size-3.5" />转场库
      </button>
      <Dialog open={open} title="转场库" widthClass="max-w-xl" onClose={() => setOpen(false)}
        description="悬停或聚焦预览效果，点击应用到所选片段。叠加轨的透明区域会显示下层画面。"
        footer={<button type="button" className="cursor-pointer text-[13px] text-fg-muted hover:text-accent disabled:cursor-default disabled:opacity-50"
          disabled={clip.transition === "none"} onClick={() => choose("none")}>移除转场</button>}>
        <div className="grid grid-cols-3 gap-3">
          {VIDEO_TRANSITIONS.filter(({ value }) => value !== "none").map(({ value, label }) => {
            // 示意图单独演示转场，不叠加当前片段已有的位移和透明度关键帧。
            const demo = { ...clip, transition: value, duration: 1, transitionDuration: 1,
              xKeyframes: [], yKeyframes: [], scaleKeyframes: [], opacityKeyframes: [] };
            const frame = (time: number) => {
              const { opacity, transform } = transformAt(demo, time);
              return { opacity, transform };
            };
            const preview = (button: HTMLButtonElement) => {
              if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
              const picture = button.querySelector("[data-picture]");
              picture?.getAnimations().forEach((motion) => motion.cancel());
              picture?.animate([frame(0), frame(1)], { duration: 850 });
            };
            return (
              <button key={value} type="button" aria-pressed={value === clip.transition}
                className="cursor-pointer rounded-xl border border-line-strong bg-panel p-1.5 text-xs font-medium hover:border-accent aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent"
                onMouseEnter={(event) => preview(event.currentTarget)} onFocus={(event) => preview(event.currentTarget)}
                onClick={() => choose(value)}>
                <span className="relative block aspect-video overflow-hidden rounded-md bg-[#191d32]">
                  <span className="absolute inset-0 bg-linear-to-br from-[#776dff] to-[#f9baa5]" data-picture="" style={frame(value === "fadeOut" ? 0.7 : 0.55)}>
                    {poster && <img src={poster} alt="" className="size-full object-cover" />}
                  </span>
                </span>
                <span className="flex items-center justify-between px-1 pt-2 pb-1">{label}
                  {value === clip.transition && <CheckIcon className="size-3.5" />}
                </span>
              </button>
            );
          })}
        </div>
      </Dialog>
    </>
  );
}
