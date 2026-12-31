import { useCallback, useEffect, useRef, useState } from "react";

/** 以单调时钟为准，每帧按实际经过的时间计算播放头，解码慢或黑场时也保持同步。 */
export function usePlayback(duration: number, blocked: boolean) {
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const position = useRef(0);

  const pause = useCallback(() => setPlaying(false), []);
  const seek = useCallback((time: number) => {
    setPlaying(false);
    position.current = time;
    setPlayhead(time);
  }, []);
  const toggle = useCallback(() => {
    if (!duration || blocked) return;
    if (position.current >= duration) seek(0);
    setPlaying(!playing);
  }, [duration, blocked, playing, seek]);

  useEffect(() => {
    if (blocked) pause();
    if (!playing || blocked) return;
    const origin = performance.now() - position.current * 1000;
    let id: number;
    const tick = (now: number) => {
      const time = Math.min(duration, Math.max(0, (now - origin) / 1000));
      position.current = time;
      setPlayhead(time);
      if (time === duration) pause();
      else id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest('[aria-modal="true"]')) pause();
    };
    document.addEventListener("visibilitychange", pause);
    document.addEventListener("focusin", onFocus);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("visibilitychange", pause);
      document.removeEventListener("focusin", onFocus);
    };
  }, [playing, duration, blocked, pause]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.defaultPrevented || event.isComposing || event.repeat ||
          event.ctrlKey || event.metaKey || event.altKey || document.querySelector('[aria-modal="true"]')) return;
      if (event.target instanceof Element && event.target.closest(
        'input,textarea,select,[contenteditable],button:not([data-timeline-clip]):focus-visible,[role="combobox"]',
      )) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggle]);

  return { playhead, playing, muted, setMuted, seek, toggle, pause };
}
