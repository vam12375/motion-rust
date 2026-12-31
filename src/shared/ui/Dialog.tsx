import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "./icons";

interface DialogProps {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  widthClass?: string;
}

export function Dialog({ open, ...props }: DialogProps) {
  return open ? createPortal(<DialogPanel {...props} />, document.body) : null;
}

function DialogPanel({
  title, description, onClose, children, footer, widthClass = "max-w-md",
}: Omit<DialogProps, "open">) {
  const ref = useRef<HTMLDivElement>(null);
  const descriptionId = useId();
  // 记录触发控件需早于子元素 autoFocus。
  const [trigger] = useState(() => document.activeElement);
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    const root = document.getElementById("root");
    root?.setAttribute("inert", "");
    return () => {
      queueMicrotask(() => {
        if (panel.isConnected) return;
        if (!document.querySelector('[aria-modal="true"]')) root?.removeAttribute("inert");
        if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
      });
    };
  }, [trigger]);

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    // 弹层内的快捷键不应作用到背后的画布。下拉框优先处理 Escape。
    event.stopPropagation();
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
    if (event.key !== "Tab") return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'button, input, textarea, select, a[href], [tabindex], [contenteditable="true"], video[controls], audio[controls]',
    )).filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey ? document.activeElement === first || document.activeElement === ref.current : document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-5">
      <div className="absolute inset-0 bg-[var(--scrim)] backdrop-blur-[3px]" onClick={onClose} aria-hidden="true" />
      <div
        ref={ref} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        aria-describedby={description ? descriptionId : undefined} onKeyDown={handleKeys}
        className={`dialog-panel relative flex max-h-[calc(100vh-2.5rem)] w-full ${widthClass} flex-col overflow-hidden rounded-2xl border border-line bg-raised text-fg shadow-[var(--shadow-dialog)] outline-none`}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 px-6 pt-5">
          <div className="min-w-0">
            <h2 title={title} className="truncate text-[17px] font-semibold tracking-tight">{title}</h2>
            {description && <p id={descriptionId} className="mt-1 text-[13px] leading-relaxed text-fg-muted">{description}</p>}
          </div>
          <button type="button" onClick={onClose} className="icon-button -mt-1 -mr-1.5" aria-label="关闭">
            <XIcon className="size-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-6 py-5">{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-base/55 px-6 py-3.5">{footer}</div>}
      </div>
    </div>
  );
}
