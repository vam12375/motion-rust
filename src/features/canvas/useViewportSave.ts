import { useCallback, useEffect, useRef } from "react";
import { canvasApi, type CanvasViewport } from "../../shared/bridge/canvas";

/** 连续平移／缩放只保存最后一次，切换画布时不丢弃尚未落盘的视口。 */
export function useViewportSave(canvasId: string) {
  const pending = useRef<{ viewport: CanvasViewport; timer: number } | null>(null);

  const flush = useCallback(() => {
    const next = pending.current;
    if (!next) return;
    window.clearTimeout(next.timer);
    pending.current = null;
    void canvasApi.saveViewport(canvasId, next.viewport).catch(() => {});
  }, [canvasId]);

  useEffect(() => flush, [flush]);

  return useCallback((viewport: CanvasViewport) => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = { viewport, timer: window.setTimeout(flush, 400) };
  }, [flush]);
}
