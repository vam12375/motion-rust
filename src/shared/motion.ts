import { createTimeline } from "animejs";
import { useLayoutEffect, useRef } from "react";

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * 页面级入场编排：容器内所有 [data-reveal] 元素按 DOM 顺序错峰上浮淡入。
 * 传入空数组时仅在挂载时播放一次。
 */
export function useReveal<T extends HTMLElement>(deps: unknown[] = []) {
  const ref = useRef<T>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || prefersReducedMotion()) return;

    const targets = root.querySelectorAll<HTMLElement>("[data-reveal]");
    if (targets.length === 0) return;

    const timeline = createTimeline({
      defaults: { duration: 260, ease: "outExpo" },
    });
    timeline.add(targets, {
      opacity: [0, 1],
      translateY: [5, 0],
      delay: (_: unknown, index = 0) => Math.min(index, 5) * 24,
    });

    return () => {
      timeline.revert();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return ref;
}
