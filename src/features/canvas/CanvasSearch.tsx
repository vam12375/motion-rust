import { useEffect, useId, useRef, useState } from "react";
import { canvasApi, type CanvasSearchHit } from "../../shared/bridge/canvas";
import { errorMessage } from "../../shared/format";
import { SearchIcon, XIcon } from "../../shared/ui/icons";
import { NODE_TEMPLATES, nodeIconClass, nodeKindOf } from "./nodeMeta";

/** 在整个画布范围内搜索，包含未渲染的大图节点。 */
export function CanvasSearch({
  canvasId,
  onLocate,
  beforeSearch,
}: {
  canvasId: string;
  onLocate: (hit: CanvasSearchHit) => void;
  beforeSearch?: () => Promise<void> | void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CanvasSearchHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    const trimmed = query.trim();
    setError(null);
    setHits([]);
    setLoading(Boolean(trimmed));
    if (!trimmed) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        await beforeSearch?.();
        if (cancelled) return;
        const results = await canvasApi.search(canvasId, trimmed, 30);
        if (!cancelled) setHits(results);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canvasId, query, beforeSearch]);

  const choose = (hit: CanvasSearchHit) => {
    onLocate(hit);
    inputRef.current?.focus();
    setOpen(false);
  };
  const expanded = open && Boolean(query.trim());

  return (
    <div
      className="relative min-w-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          inputRef.current?.focus();
          setOpen(false);
          return;
        }
        if (!hits.length) return;
        if (event.key === "Enter" && event.target === inputRef.current) {
          event.preventDefault();
          choose(hits[0]);
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setOpen(true);
          const buttons = Array.from(listRef.current?.querySelectorAll("button") ?? []);
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          const next = event.key === "ArrowDown" ? index + 1 : index - 1;
          if (next < 0 || next >= buttons.length) inputRef.current?.focus();
          else buttons[next].focus();
        }
      }}
    >
      <div className="canvas-search flex h-[30px] w-44 max-w-full items-center gap-2 rounded-lg px-2 transition-colors focus-within:bg-base focus-within:ring-2 focus-within:ring-accent/60">
        <SearchIcon className="size-4 shrink-0 text-fg-subtle" />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          placeholder="搜索节点"
          aria-label="搜索画布节点"
          aria-controls={expanded ? listId : undefined}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
        />
        {query ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            className="cursor-pointer text-fg-subtle hover:text-fg"
          >
            <XIcon className="size-3.5" />
          </button>
        ) : null}
      </div>
      {expanded ? (
        <div id={listId} ref={listRef} className="absolute -right-12 top-full z-40 mt-3.5 max-h-[min(52vh,420px)] w-80 overflow-y-auto overscroll-contain rounded-xl border border-line bg-raised p-1.5 shadow-[var(--shadow-dialog)]">
          {loading ? <div role="status" className="p-2 text-xs text-fg-subtle">搜索中…</div> : null}
          {error ? <div role="alert" className="p-2 text-xs text-danger">{error}</div> : null}
          {!loading && !error && !hits.length ? (
            <div role="status" className="p-2 text-xs text-fg-subtle">没有匹配的节点</div>
          ) : null}
          {hits.map((hit) => {
            const kind = nodeKindOf({ kind: hit.type });
            const { icon: Icon, label } = NODE_TEMPLATES[kind];
            return (
              <button
                key={hit.id}
                type="button"
                title={hit.summary}
                onClick={() => choose(hit)}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-left hover:bg-elevated focus-visible:bg-elevated"
              >
                <span className={nodeIconClass(kind)}><Icon className="size-3.5" /></span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{hit.summary}</span>
                <span className="text-xs text-fg-subtle">{label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
