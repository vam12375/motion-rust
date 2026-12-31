import { useRef } from "react";
import { GridIcon, ListIcon, SearchIcon, XIcon } from "./icons";

export type LibraryView = "grid" | "list";

export function SearchInput({ value, onChange, placeholder, className = "w-50", "aria-label": label }: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
  "aria-label"?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={`relative min-w-0 ${className}`}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-subtle" />
      <input
        ref={input}
        type="search"
        className="input h-8.5 border-line-strong pr-8 pl-8.5 text-[13px] [&::-webkit-search-cancel-button]:hidden"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label ?? placeholder}
      />
      {value && (
        <button
          type="button"
          className="icon-button absolute top-1/2 right-1 size-6 -translate-y-1/2"
          aria-label="清空搜索"
          onClick={() => { onChange(""); input.current?.focus(); }}
        >
          <XIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
}

export function ViewSwitch({ value, onChange }: {
  value: LibraryView;
  onChange: (value: LibraryView) => void;
}) {
  return (
    <div role="group" aria-label="显示方式" className="flex shrink-0 gap-0.5 rounded-lg border border-line bg-elevated/75 p-0.5">
      {([ ["grid", "网格视图", GridIcon], ["list", "列表视图", ListIcon] ] as const).map(([mode, label, Icon]) => (
        <button
          type="button" key={mode} title={label} aria-label={label}
          aria-pressed={value === mode} onClick={() => onChange(mode)}
          className="icon-button h-7 w-8 rounded-md aria-pressed:bg-raised aria-pressed:text-accent aria-pressed:shadow-sm"
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}
