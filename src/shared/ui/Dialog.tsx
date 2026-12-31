import { createTimeline } from "animejs";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { prefersReducedMotion } from "../motion";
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

export function Dialog({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  widthClass = "max-w-md",
}: DialogProps) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useLayoutEffect(() => {
    if (!open || prefersReducedMotion()) return;
    const timeline = createTimeline({ defaults: { ease: "outExpo" } });
    if (backdropRef.current) {
      timeline.add(
        backdropRef.current,
        { opacity: [0, 1], duration: 260, ease: "outQuad" },
        0,
      );
    }
    if (panelRef.current) {
      timeline.add(
        panelRef.current,
        {
          opacity: [0, 1],
          scale: [0.96, 1],
          translateY: [12, 0],
          duration: 480,
        },
        30,
      );
    }
    return () => {
      timeline.revert();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
      <div
        ref={backdropRef}
        className="absolute inset-0 bg-[var(--scrim)] backdrop-blur-[3px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative max-h-[calc(100vh-3rem)] w-full ${widthClass} overflow-y-auto overscroll-contain rounded-2xl border border-line-strong bg-raised p-6 shadow-[var(--shadow-dialog)]`}
      >
        <span
          className="pointer-events-none absolute left-7 top-0 h-px w-10 bg-accent"
          aria-hidden="true"
        />
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-fg">{title}</h2>
            {description ? (
              <p className="mt-1.5 text-sm leading-relaxed text-fg-muted">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="-mr-1.5 -mt-1.5 cursor-pointer rounded-full p-2 text-fg-subtle transition-colors hover:bg-elevated hover:text-fg"
            aria-label="关闭"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5">{children}</div>
        {footer ? <div className="mt-6 flex justify-end gap-2">{footer}</div> : null}
      </div>
    </div>
  );
}
