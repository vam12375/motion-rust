import { useEffect, useRef, useState } from "react";
import { canvasApi, type CanvasSummary, type NodePoint } from "../../shared/bridge/canvas";
import { CanvasIcon } from "../../shared/ui/icons";

export function NodeMap({ points }: { points: NodePoint[] }) {
  const minX = Math.min(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y));
  const width = Math.max(...points.map((p) => p.x + p.width)) - minX;
  const height = Math.max(...points.map((p) => p.y + p.height)) - minY;
  const scale = Math.min(220 / width, 96 / height, 0.48);
  return (
    <svg viewBox="0 0 260 128" className="size-full">
      <g transform={`translate(${130 - width * scale / 2} ${64 - height * scale / 2})`}>
        {points.map((p) => {
          const w = Math.max(3, p.width * scale);
          const h = Math.max(2, p.height * scale);
          return (
            <g key={p.id} transform={`translate(${(p.x - minX) * scale} ${(p.y - minY) * scale})`}
              className={p.type.endsWith("Gen") ? "text-accent" : p.type === "text" ? "text-fg-muted" : "text-cool"}>
              <rect width={w} height={h} rx={Math.min(4, h * .12)} fill="var(--color-panel)" stroke="currentColor" strokeOpacity=".65" />
              <rect width={w} height={Math.max(2, h * .35)} rx={Math.min(3, h * .1)} fill="currentColor" opacity=".24" />
              {w > 14 && h > 8 && <path d={`M${w*.13} ${h*.56}h${w*.62}M${w*.13} ${h*.74}h${w*.36}`} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity=".5" />}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

/** 只加载可见卡片的节点坐标，大画布也只采样 100 个节点。 */
export function CanvasPreview({ canvas }: { canvas: CanvasSummary }) {
  const container = useRef<HTMLDivElement>(null);
  const [points, setPoints] = useState<NodePoint[]>([]);
  useEffect(() => {
    if (!canvas.nodeCount || !container.current) return;
    let stale = false;
    const load = () => {
      void canvasApi.overview(canvas.id, 100).then((data) => {
        if (!stale) setPoints(data);
      }).catch(() => { /* 预览不可用时仍可打开画布 */ });
    };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer?.disconnect();
      load();
    }, { rootMargin: "160px" });
    if (observer) observer.observe(container.current);
    else load();
    return () => { stale = true; observer?.disconnect(); };
  }, [canvas.id, canvas.nodeCount]);

  return (
    <div ref={container} className="grid-paper flex size-full items-center justify-center bg-base text-fg-subtle">
      {points.length ? <NodeMap points={points} /> : <CanvasIcon className="size-[24%]" />}
    </div>
  );
}
