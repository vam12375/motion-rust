import { useEffect, useRef, useState } from "react";
import type { CanvasPoint } from "../../shared/bridge/canvas";

interface Box extends CanvasPoint {
  width: number;
  height: number;
}

export function nodeBox(node: {
  position: CanvasPoint;
  width?: number | null;
  height?: number | null;
  measured?: { width?: number; height?: number };
}): Box {
  return {
    ...node.position,
    width: node.measured?.width ?? node.width ?? 220,
    height: node.measured?.height ?? node.height ?? 90,
  };
}

export function bounds(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x, y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

type Guide = { x1: number; y1: number; x2: number; y2: number };

/** 同时比较边线和中心线。相同偏移下，优先连接离当前选区最近的节点。 */
function nearest(moving: Box, fixed: Box[], axis: "x" | "y", tolerance: number) {
  const size = axis === "x" ? "width" : "height";
  const cross = axis === "x" ? "y" : "x";
  let best: { delta: number; distance: number; at: number; target: Box } | undefined;
  for (const target of fixed) {
    const distance = Math.abs(target[cross] - moving[cross]);
    const start = target[axis] - moving[axis];
    const diff = target[size] - moving[size];
    for (const delta of [start, start + diff / 2, start + diff, start + target[size], start - moving[size]]) {
      if (Math.abs(delta) > tolerance) continue;
      if (best && (Math.abs(delta) > Math.abs(best.delta) ||
          (Math.abs(delta) === Math.abs(best.delta) && distance >= best.distance))) continue;
      const at = target[axis] + (delta === start || delta === start - moving[size]
        ? 0 : delta === start + diff / 2 ? target[size] / 2 : target[size]);
      best = { delta, distance, at, target };
    }
  }
  return best;
}

/** 同一选区只应用一个偏移量，避免拖动多个节点时破坏相对位置。 */
export function snapBounds(moving: Box, fixed: Box[], zoom: number) {
  const tolerance = 6 / zoom;
  const x = nearest(moving, fixed, "x", tolerance);
  const y = nearest(moving, fixed, "y", tolerance);
  const dx = x?.delta ?? 0;
  const dy = y?.delta ?? 0;
  const pad = 10 / zoom;
  const guides: Guide[] = [];
  if (x) guides.push({
    x1: x.at, x2: x.at,
    y1: Math.min(moving.y + dy, x.target.y) - pad,
    y2: Math.max(moving.y + dy + moving.height, x.target.y + x.target.height) + pad,
  });
  if (y) guides.push({
    y1: y.at, y2: y.at,
    x1: Math.min(moving.x + dx, y.target.x) - pad,
    x2: Math.max(moving.x + dx + moving.width, y.target.x + y.target.width) + pad,
  });
  return { dx, dy, guides };
}

export function SnapGuides({ guides }: { guides: Guide[] }) {
  if (!guides.length) return null;
  return (
    <svg aria-hidden="true" className="canvas-guides pointer-events-none absolute top-0 left-0 z-50 size-px overflow-visible text-accent">
      {guides.map((guide, i) => (
        <line key={i} {...guide} stroke="currentColor" strokeDasharray="5 3" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

export function useCanvasInteraction() {
  const [marquee, setMarquee] = useState(false);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [magnet, setMagnet] = useState(true);
  const bypass = useRef(false);
  useEffect(() => {
    function trackAlt(event: MouseEvent | KeyboardEvent) { bypass.current = event.altKey; }
    function reset() { bypass.current = false; setGuides([]); }
    function keydown(event: KeyboardEvent) {
      trackAlt(event);
      if (event.defaultPrevented || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
          document.querySelector('[aria-modal="true"]') ||
          (event.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"],[role="combobox"]')) return;
      const key = event.key.toLowerCase();
      if (key === "m") setMarquee((on) => !on);
      if (key === "escape") setMarquee(false);
      if (key === "s") setMagnet((on) => !on);
    }
    window.addEventListener("mousemove", trackAlt, true);
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", trackAlt);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("mousemove", trackAlt, true);
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", trackAlt);
      window.removeEventListener("blur", reset);
    };
  }, []);
  return {
    tools: {
      marquee, magnet,
      toggleMarquee: () => setMarquee(!marquee),
      toggleMagnet: () => setMagnet(!magnet),
    },
    bypass, guides, setGuides,
  };
}
