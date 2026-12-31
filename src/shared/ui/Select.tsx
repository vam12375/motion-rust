import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { CheckIcon, ChevronDownIcon } from "./icons";

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  className?: string;
  id?: string;
  "aria-label"?: string;
}

interface PopupPosition {
  style: CSSProperties;
  placement: "bottom" | "top";
}

const GAP = 6;
const VIEWPORT_MARGIN = 12;
const MAX_POPUP_HEIGHT = 288;

/**
 * 自定义下拉选择器：替代系统原生 select，统一跨平台外观与键盘交互。
 * 弹层通过 Portal 渲染为 fixed 定位，避免被滚动容器或画布面板裁切。
 */
export function Select({
  value,
  onChange,
  options,
  placeholder = "请选择",
  disabled = false,
  size = "md",
  className = "",
  id,
  "aria-label": ariaLabel,
}: SelectProps) {
  const autoId = useId();
  const triggerId = id ?? `${autoId}-trigger`;
  const listboxId = `${autoId}-listbox`;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<(HTMLDivElement | null)[]>([]);
  const typeaheadRef = useRef({ text: "", timer: 0 });

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [position, setPosition] = useState<PopupPosition | null>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const firstEnabledIndex = useCallback(
    (from: number, step: 1 | -1) => {
      if (options.length === 0) return -1;
      for (let offset = 0; offset < options.length; offset += 1) {
        const index = (((from + step * offset) % options.length) + options.length) % options.length;
        if (!options[index]?.disabled) return index;
      }
      return -1;
    },
    [options],
  );

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const preferredWidth = Math.max(rect.width, 132);
    const width = Math.min(preferredWidth, viewportWidth - VIEWPORT_MARGIN * 2);
    const left = Math.min(
      Math.max(rect.left, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN),
    );
    const spaceBelow = viewportHeight - rect.bottom - GAP - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - GAP - VIEWPORT_MARGIN;
    const wantedHeight = Math.min(
      MAX_POPUP_HEIGHT,
      options.length * 38 + 12,
    );
    const placement: "bottom" | "top" =
      spaceBelow >= wantedHeight || spaceBelow >= spaceAbove ? "bottom" : "top";
    const maxHeight = Math.max(96, Math.min(MAX_POPUP_HEIGHT, placement === "bottom" ? spaceBelow : spaceAbove));
    const style: CSSProperties = {
      left,
      width,
      maxHeight,
      ...(placement === "bottom"
        ? { top: rect.bottom + GAP }
        : { bottom: viewportHeight - rect.top + GAP }),
    };
    setPosition({ style, placement });
  }, [options.length]);

  const openPopup = useCallback(() => {
    if (disabled) return;
    updatePosition();
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : firstEnabledIndex(0, 1));
    setOpen(true);
  }, [disabled, firstEnabledIndex, selectedIndex, updatePosition]);

  const closePopup = useCallback((restoreFocus = false) => {
    setOpen(false);
    setPosition(null);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const commit = useCallback(
    (index: number) => {
      const option = options[index];
      if (!option || option.disabled) return;
      onChange(option.value);
      closePopup(true);
    },
    [closePopup, onChange, options],
  );

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const handle = () => updatePosition();
    window.addEventListener("resize", handle);
    window.addEventListener("scroll", handle, true);
    return () => {
      window.removeEventListener("resize", handle);
      window.removeEventListener("scroll", handle, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popupRef.current?.contains(target)) return;
      closePopup();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [closePopup, open]);

  useEffect(() => {
    if (!open) return;
    const node = optionRefs.current[activeIndex];
    if (node) node.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  useEffect(
    () => () => {
      window.clearTimeout(typeaheadRef.current.timer);
    },
    [],
  );

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || event.nativeEvent.isComposing) return;
    const { key } = event;

    if (!open) {
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " ") {
        event.preventDefault();
        openPopup();
      }
      return;
    }

    if (key === "Escape") {
      event.preventDefault();
      closePopup(true);
      return;
    }
    if (key === "Tab") {
      closePopup();
      return;
    }
    if (key === "Enter" || key === " ") {
      event.preventDefault();
      if (activeIndex >= 0) commit(activeIndex);
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      const step = key === "ArrowDown" ? 1 : -1;
      const next = firstEnabledIndex(activeIndex + step, step);
      if (next >= 0) setActiveIndex(next);
      return;
    }
    if (key === "Home" || key === "End") {
      event.preventDefault();
      const next = key === "Home" ? firstEnabledIndex(0, 1) : firstEnabledIndex(options.length - 1, -1);
      if (next >= 0) setActiveIndex(next);
      return;
    }

    // 输入首字母快速定位
    if (key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const buffer = typeaheadRef.current;
      window.clearTimeout(buffer.timer);
      buffer.text += key.toLowerCase();
      buffer.timer = window.setTimeout(() => {
        buffer.text = "";
      }, 600);
      const matchIndex = options.findIndex(
        (option) =>
          !option.disabled &&
          option.label.toLowerCase().startsWith(buffer.text),
      );
      if (matchIndex >= 0) {
        setActiveIndex(matchIndex);
      } else if (buffer.text.length > 1) {
        const single = options.findIndex(
          (option) =>
            !option.disabled && option.label.toLowerCase().startsWith(buffer.text.slice(-1)),
        );
        buffer.text = buffer.text.slice(-1);
        if (single >= 0) setActiveIndex(single);
      }
    }
  };

  const sizeClass =
    size === "sm"
      ? "h-8 rounded-lg px-2.5 text-xs"
      : "h-9 rounded-lg px-3 text-[13px]";

  const activeOption = open && activeIndex >= 0 ? options[activeIndex] : undefined;

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={
          activeOption ? `${listboxId}-option-${activeIndex}` : undefined
        }
        aria-label={ariaLabel}
        disabled={disabled}
        data-select="true"
        data-value={value}
        onClick={() => (open ? closePopup() : openPopup())}
        onKeyDown={onKeyDown}
        className={`group flex w-full cursor-pointer items-center justify-between gap-2 border bg-panel text-left outline-none transition-[border-color,box-shadow,background-color] duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${sizeClass} ${
          open
            ? "border-accent/70 ring-2 ring-accent/15"
            : "border-[var(--color-field-border)] hover:border-[var(--color-field-border-hover)] focus-visible:border-accent/70 focus-visible:ring-2 focus-visible:ring-accent/15"
        } ${className}`}
      >
        <span
          className={`min-w-0 flex-1 truncate ${selected ? "text-fg" : "text-fg-subtle"}`}
        >
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDownIcon
          className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
            open ? "rotate-180 text-accent" : "text-fg-subtle group-hover:text-fg-muted"
          }`}
        />
      </button>

      {open && position
        ? createPortal(
            <div
              ref={popupRef}
              role="listbox"
              id={listboxId}
              aria-label={ariaLabel ? `${ariaLabel}选项` : undefined}
              data-select-popup="true"
              data-placement={position.placement}
              style={position.style}
              className="select-popup fixed z-[80] flex flex-col overflow-y-auto overscroll-contain rounded-xl border border-line bg-raised p-1 shadow-[var(--shadow-float)] outline-none"
            >
              {options.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-fg-subtle">暂无可选项</div>
              ) : (
                options.map((option, index) => {
                  const isSelected = index === selectedIndex;
                  const isActive = index === activeIndex;
                  return (
                    <div
                      key={`${option.value}-${index}`}
                      ref={(node) => {
                        optionRefs.current[index] = node;
                      }}
                      id={`${listboxId}-option-${index}`}
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={option.disabled || undefined}
                      data-active={isActive || undefined}
                      onPointerMove={() => {
                        if (!option.disabled && activeIndex !== index) setActiveIndex(index);
                      }}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => commit(index)}
                      className={`flex shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] leading-5 transition-colors duration-100 ${
                        option.disabled
                          ? "cursor-not-allowed opacity-40"
                          : isActive
                            ? "bg-accent/10 text-fg"
                            : isSelected
                              ? "bg-elevated/60 text-fg"
                              : "text-fg-muted hover:bg-elevated/60 hover:text-fg"
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate ${
                            isSelected ? "font-medium text-fg" : ""
                          }`}
                        >
                          {option.label}
                        </span>
                        {option.description ? (
                          <span className="meta-text mt-0.5 block truncate text-fg-subtle">
                            {option.description}
                          </span>
                        ) : null}
                      </span>
                      {isSelected ? (
                        <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent" />
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
