import { useEffect, useRef, useState } from "react";
import { canvasApi, type CanvasSearchHit } from "../../shared/bridge/canvas";
import { errorMessage } from "../../shared/format";
import { SearchIcon, XIcon } from "../../shared/ui/icons";

/** 画布节点搜索与定位：查询走 Rust 侧（或浏览器 Mock）全量搜索。 */
export function CanvasSearch({
  projectId,
  onLocate,
  beforeSearch,
  className = "relative",
}: {
  projectId: string;
  onLocate: (hit: CanvasSearchHit) => void;
  beforeSearch?: () => Promise<void> | void;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CanvasSearchHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequenceRef = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setOpen(false);
      setLoading(false);
      setError(null);
      return;
    }
    const sequence = ++sequenceRef.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      Promise.resolve(beforeSearch?.())
        .then(() => canvasApi.search(projectId, trimmed, 30))
        .then((results) => {
          if (sequence !== sequenceRef.current) return;
          setHits(results);
          setOpen(true);
          setError(null);
        })
        .catch((err) => {
          if (sequence !== sequenceRef.current) return;
          setError(errorMessage(err));
          setOpen(true);
        })
        .finally(() => {
          if (sequence === sequenceRef.current) setLoading(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [projectId, query, beforeSearch]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className={className}>
      <div className="flex items-center gap-2 rounded-xl border border-line bg-panel/95 px-2.5 py-1.5 shadow-[0_12px_32px_-22px_rgba(0,0,0,0.7)] backdrop-blur-md transition-[border-color,box-shadow] focus-within:border-accent/70 focus-within:ring-2 focus-within:ring-accent/15">
        <SearchIcon className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => {
            if (hits.length > 0) setOpen(true);
          }}
          placeholder="搜索节点（名称 / 文本 / 提示词）"
          aria-label="搜索画布节点"
          className="w-48 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
        />
        {query ? (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              setQuery("");
              setOpen(false);
            }}
            className="cursor-pointer text-fg-subtle hover:text-fg"
          >
            <XIcon className="h-3 w-3" />
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="absolute right-0 top-full z-40 mt-2 w-80 overflow-hidden rounded-xl border border-line-strong bg-raised shadow-[var(--shadow-dialog)]">
          {loading ? (
            <div className="px-3 py-3 text-xs text-fg-subtle">搜索中…</div>
          ) : null}
          {error ? <div className="px-3 py-3 text-xs text-danger">{error}</div> : null}
          {!loading && !error && hits.length === 0 ? (
            <div className="px-3 py-3 text-xs text-fg-subtle">没有匹配的节点</div>
          ) : null}
          {hits.map((hit) => (
            <button
              key={hit.id}
              type="button"
              onClick={() => {
                onLocate(hit);
                setOpen(false);
              }}
              className="flex w-full cursor-pointer items-center gap-2 border-b border-line/60 px-3 py-2.5 text-left last:border-b-0 hover:bg-elevated/60"
            >
              <span className="chip shrink-0 text-fg-subtle">
                {hit.type}
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-fg-muted">
                {hit.summary}
              </span>
              <span className="meta-text num shrink-0 text-fg-subtle">
                {Math.round(hit.x)},{Math.round(hit.y)}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
