import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { CheckIcon, ChevronDownIcon } from "./icons";

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
}

export interface ComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  placeholder?: string;
  disabled?: boolean;
  emptyText?: string;
  className?: string;
  inputClassName?: string;
  id?: string;
  "aria-label"?: string;
}

interface PopupPosition {
  style: CSSProperties;
  placement: "bottom" | "top";
}

const GAP = 6;
const VIEWPORT_MARGIN = 12;
const MAX_POPUP_HEIGHT = 264;

/**
 * 可输入的下拉选择框：替代原生 input[list] + datalist 在各平台不一致的弹层。
 * 既可以直接输入任意模型名，也可以从服务端获取的候选中选择；
 * 弹层通过 Portal 渲染为 fixed 定位，外观与 Select 保持一致。
 */
export function Combobox({
  value,
  onChange,
  options,
  placeholder = "请选择或输入",
  disabled = false,
  emptyText = "暂无候选项",
  className = "",
  inputClassName = "",
  id,
  "aria-label": ariaLabel,
}: ComboboxProps) {
  const autoId = useId();
  const inputId = id ?? `${autoId}-input`;
  const listboxId = `${autoId}-listbox`;

  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<(HTMLDivElement | null)[]>([]);

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [position, setPosition] = useState<PopupPosition | null>(null);

  const filtered = useMemo(() => {
    const query = value.trim().toLowerCase();
    if (!query) return options;
    const exact = options.some((option) => option.value.toLowerCase() === query);
    if (exact) return options;
    return options.filter(
      (option) =>
        option.value.toLowerCase().includes(query) ||
        option.label.toLowerCase().includes(query),
    );
  }, [options, value]);

  const selectedIndex = filtered.findIndex((option) => option.value === value);

  const updatePosition = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const rect = input.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const width = Math.min(
      Math.max(rect.width, 220),
      viewportWidth - VIEWPORT_MARGIN * 2,
    );
    const left = Math.min(
      Math.max(rect.left, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN),
    );
    const spaceBelow = viewportHeight - rect.bottom - GAP - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - GAP - VIEWPORT_MARGIN;
    const wantedHeight = Math.min(
      MAX_POPUP_HEIGHT,
      Math.max(1, filtered.length) * 48 + 12,
    );
    const placement: "bottom" | "top" =
      spaceBelow >= wantedHeight || spaceBelow >= spaceAbove ? "bottom" : "top";
    const maxHeight = Math.max(
      96,
      Math.min(MAX_POPUP_HEIGHT, placement === "bottom" ? spaceBelow : spaceAbove),
    );
    const style: CSSProperties = {
      left,
      width,
      maxHeight,
      ...(placement === "bottom"
        ? { top: rect.bottom + GAP }
        : { bottom: viewportHeight - rect.top + GAP }),
    };
    setPosition({ style, placement });
  }, [filtered.length]);

  const closePopup = useCallback(() => {
    setOpen(false);
    setPosition(null);
    setActiveIndex(-1);
  }, []);

  const openPopup = useCallback(() => {
    if (disabled) return;
    updatePosition();
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : -1);
    setOpen(true);
  }, [disabled, selectedIndex, updatePosition]);

  const commit = useCallback(
    (index: number) => {
      const option = filtered[index];
      if (!option) return;
      onChange(option.value);
      closePopup();
      inputRef.current?.focus();
    },
    [closePopup, filtered, onChange],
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
      if (wrapperRef.current?.contains(target)) return;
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

  const moveActive = (step: 1 | -1) => {
    if (filtered.length === 0) return;
    setActiveIndex((current) => {
      if (current < 0) return step === 1 ? 0 : filtered.length - 1;
      const next = (current + step + filtered.length) % filtered.length;
      return next;
    });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (disabled || event.nativeEvent.isComposing) return;
    const { key } = event;
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openPopup();
        setActiveIndex(key === "ArrowDown" ? 0 : filtered.length - 1);
      } else {
        moveActive(key === "ArrowDown" ? 1 : -1);
      }
      return;
    }
    if (key === "Escape") {
      if (open) {
        event.preventDefault();
        closePopup();
      }
      return;
    }
    if (key === "Tab") {
      if (open) closePopup();
      return;
    }
    if (key === "Enter" && open && activeIndex >= 0) {
      event.preventDefault();
      commit(activeIndex);
    }
  };

  const activeOption = open && activeIndex >= 0 ? filtered[activeIndex] : undefined;

  return (
    <div ref={wrapperRef} className={`relative ${className}`}>
      <input
        ref={inputRef}
        id={inputId}
        className={`input pr-9 font-mono text-xs ${inputClassName}`}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={
          activeOption ? `${listboxId}-option-${activeIndex}` : undefined
        }
        aria-label={ariaLabel}
        onChange={(event) => {
          onChange(event.target.value);
          if (!open && options.length > 0) openPopup();
        }}
        onClick={() => {
          if (!open) openPopup();
        }}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={ariaLabel ? `${ariaLabel}候选列表` : "展开候选列表"}
        disabled={disabled}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => (open ? closePopup() : openPopup())}
        className={`absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-fg-subtle transition-colors duration-150 hover:bg-elevated hover:text-fg-muted disabled:cursor-not-allowed disabled:opacity-40 ${
          open ? "bg-elevated text-accent" : ""
        }`}
      >
        <ChevronDownIcon
          className={`h-3.5 w-3.5 transition-transform duration-200 ${
            open ? "rotate-180" : ""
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
              data-combobox-popup="true"
              data-placement={position.placement}
              style={position.style}
              className="select-popup fixed z-[80] flex flex-col overflow-y-auto overscroll-contain rounded-xl border border-line bg-raised p-1 shadow-[var(--shadow-float)] outline-none"
            >
              {filtered.length === 0 ? (
                <div className="px-2.5 py-2 text-xs leading-relaxed text-fg-subtle">
                  {options.length === 0
                    ? emptyText
                    : `没有匹配「${value.trim()}」的模型，可直接使用当前输入`}
                </div>
              ) : (
                filtered.map((option, index) => {
                  const isSelected = option.value === value;
                  const isActive = index === activeIndex;
                  return (
                    <div
                      key={option.value}
                      ref={(node) => {
                        optionRefs.current[index] = node;
                      }}
                      id={`${listboxId}-option-${index}`}
                      role="option"
                      aria-selected={isSelected}
                      data-active={isActive || undefined}
                      onPointerMove={() => {
                        if (activeIndex !== index) setActiveIndex(index);
                      }}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => commit(index)}
                      className={`flex shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors duration-100 ${
                        isActive
                          ? "bg-accent/10 text-fg"
                          : isSelected
                            ? "bg-elevated/60 text-fg"
                            : "text-fg-muted hover:bg-elevated/60 hover:text-fg"
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate font-mono text-[12px] leading-5 ${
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
    </div>
  );
}
