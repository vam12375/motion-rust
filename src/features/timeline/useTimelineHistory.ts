import { useCallback, useEffect, useRef } from "react";
import type { TimelineClip } from "../../shared/bridge/timeline";

interface Snapshot {
  clips: TimelineClip[];
  selectedId: string | null;
  playhead: number;
}

/** 片段不可变更新，历史只保存数组引用。一次拖动或连续输入共用一个撤销步骤。 */
export function useTimelineHistory(current: Snapshot, restore: (snapshot: Snapshot) => void) {
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const previousGroup = useRef<symbol | null>(null);
  const inputGroup = useRef<symbol | null>(null);
  const reset = useCallback(() => {
    past.current = [];
    future.current = [];
    previousGroup.current = null;
    inputGroup.current = null;
  }, []);
  const record = (group?: symbol | null) => {
    if (!group || group !== previousGroup.current) {
      past.current.push(current);
      if (past.current.length > 100) past.current.shift();
    }
    previousGroup.current = group ?? null;
    future.current = [];
  };
  const step = (redo = false) => {
    const target = (redo ? future : past).current.pop();
    if (!target) return;
    previousGroup.current = null;
    (redo ? past : future).current.push(current);
    restore(target);
  };

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || (!event.metaKey && !event.ctrlKey) ||
          document.querySelector('[aria-modal="true"]')) return;
      if (event.target instanceof Element && event.target.closest('input:not([type="range"]),textarea,select,[contenteditable]')) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      step(key === "y" || event.shiftKey);
    };
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  });

  useEffect(() => {
    let source: Element | null = null;
    const groupStart = (event: Event) => {
      if (event.target instanceof Element && event.target.matches(
        event.type === "pointerdown" ? 'input[type="range"]' : 'input:not([type="range"]),textarea',
      )) {
        source = event.target;
        inputGroup.current = Symbol();
      }
    };
    const groupEnd = (event: Event) => {
      if (event.type === "focusout" ? event.target !== source : !source?.matches('input[type="range"]')) return;
      source = null;
      inputGroup.current = null;
    };
    document.addEventListener("focusin", groupStart);
    document.addEventListener("focusout", groupEnd);
    document.addEventListener("pointerdown", groupStart);
    window.addEventListener("pointerup", groupEnd);
    window.addEventListener("pointercancel", groupEnd);
    return () => {
      document.removeEventListener("focusin", groupStart);
      document.removeEventListener("focusout", groupEnd);
      document.removeEventListener("pointerdown", groupStart);
      window.removeEventListener("pointerup", groupEnd);
      window.removeEventListener("pointercancel", groupEnd);
    };
  }, []);
  return {
    reset, record, inputGroup,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    undo: () => step(), redo: () => step(true),
  };
}
