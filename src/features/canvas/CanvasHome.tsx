import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../../app/store";
import { canvasApi, type CanvasSummary } from "../../shared/bridge/canvas";
import { errorMessage, formatDateTime } from "../../shared/format";
import { useReveal } from "../../shared/motion";
import { Button } from "../../shared/ui/Button";
import { CropMarks } from "../../shared/ui/CropMarks";
import {
  CanvasIcon,
  CornerDownRightIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
} from "../../shared/ui/icons";

/** 拾景纸刊式首页的胶片齿孔边饰：在「实景为锚、纸面呼吸」的版式里作为真实的胶片隐喻。 */
function Perforations() {
  return (
    <div
      className="flex items-center justify-between px-2.5 py-1.5"
      aria-hidden="true"
    >
      {Array.from({ length: 14 }).map((_, index) => (
        <span
          key={index}
          className="h-1.5 w-2.5 rounded-[2px] bg-base shadow-[inset_0_1px_0_var(--perf-shadow)]"
        />
      ))}
    </div>
  );
}

function CanvasCard({
  canvas,
  index,
  onOpen,
  onRename,
  onDelete,
  canDelete,
}: {
  canvas: CanvasSummary;
  index: number;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  canDelete: boolean;
}) {
  const empty = canvas.nodeCount === 0;
  return (
    <article
      data-reveal
      role="button"
      tabIndex={0}
      aria-label={`打开画布 ${canvas.name}`}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className="group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-line bg-panel transition-[border-color,transform,box-shadow] duration-300 hover:-translate-y-1 hover:border-accent/45 hover:shadow-[var(--shadow-card-hover)] focus-visible:border-accent/70"
    >
      <Perforations />

      <div className="grid-paper relative mx-2.5 flex h-36 items-center justify-center overflow-hidden rounded-lg border border-line/70 bg-base">
        <CropMarks className="border-accent/40 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
        <div
          className={`flex items-center justify-center rounded-sm border transition-transform duration-500 group-hover:scale-[1.05] ${
            empty
              ? "h-[42%] w-[58%] border-dashed border-line-strong text-fg-subtle"
              : "border-accent/45 bg-accent/[0.07]"
          }`}
        >
          {empty ? (
            <CanvasIcon className="h-5 w-5" />
          ) : (
            <span className="font-display text-3xl leading-none text-accent">
              {String(canvas.nodeCount).padStart(2, "0")}
            </span>
          )}
        </div>
        <span className="num absolute left-2.5 top-2 font-mono text-[10px] tracking-[0.12em] text-fg-subtle">
          {String(index + 1).padStart(2, "0")}
        </span>
        <span className="chip absolute right-2.5 top-2 border-line bg-panel/80 text-fg-muted backdrop-blur-sm">
          {canvas.nodeCount} 节点
        </span>
        <span className="absolute bottom-2 left-2.5 font-mono text-[10px] uppercase tracking-[0.14em] text-accent opacity-0 transition-opacity duration-300 group-hover:opacity-100">
          进入画布 →
        </span>
      </div>

      <Perforations />

      <div className="flex flex-1 flex-col gap-2.5 px-4 pb-4 pt-1">
        <h2 className="truncate text-sm font-medium text-fg">{canvas.name}</h2>
        <div className="flex items-center justify-between gap-2">
          <p className="meta-text num truncate text-fg-subtle">
            {empty
              ? "空白画布"
              : `${canvas.nodeCount} 节点 · ${canvas.edgeCount} 连线 · ${formatDateTime(canvas.updatedAt)}`}
          </p>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              aria-label={`重命名画布 ${canvas.name}`}
              onClick={(event) => {
                event.stopPropagation();
                onRename();
              }}
              className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-fg"
            >
              <PencilIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={`删除画布 ${canvas.name}`}
              disabled={!canDelete}
              title={canDelete ? "删除画布" : "至少保留一个画布"}
              onClick={(event) => {
                event.stopPropagation();
                onDelete();
              }}
              className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-danger disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-fg-subtle"
            >
              <TrashIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

function NewCanvasCard({ onCreate }: { onCreate: () => void }) {
  return (
    <button
      type="button"
      data-reveal
      onClick={onCreate}
      className="group flex min-h-[228px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-line-strong px-6 text-center transition-colors hover:border-accent/60 hover:bg-accent/[0.03]"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent transition-transform duration-300 group-hover:scale-105">
        <PlusIcon className="h-5 w-5" />
      </span>
      <span className="text-sm font-medium text-fg">新建画布</span>
      <span className="max-w-[220px] text-xs leading-relaxed text-fg-subtle">
        从一张空白画布开始组织创意、角色与镜头。
      </span>
    </button>
  );
}

/** 画布库主页：项目打开后先看到这里，选中或新建画布后进入全屏画布。 */
export function CanvasHome() {
  const project = useAppStore((state) => state.currentProject);
  const setCanvasId = useAppStore((state) => state.setCanvasId);
  const projectId = project?.id ?? "";
  const rootRef = useReveal<HTMLDivElement>();

  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<CanvasSummary | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleting, setDeleting] = useState<CanvasSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      setCanvases(await canvasApi.list(projectId));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload]);

  const createCanvas = useCallback(async () => {
    if (!projectId || creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await canvasApi.create(projectId, `画布 ${canvases.length + 1}`);
      setCanvasId(created.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  }, [projectId, creating, canvases.length, setCanvasId]);

  const startRename = (canvas: CanvasSummary) => {
    setRenaming(canvas);
    setRenameValue(canvas.name);
    window.setTimeout(() => renameInputRef.current?.select(), 30);
  };

  const submitRename = async () => {
    if (!renaming) return;
    const name = renameValue.trim();
    if (!name || name === renaming.name) {
      setRenaming(null);
      return;
    }
    setBusy(true);
    try {
      await canvasApi.rename(renaming.id, name);
      setRenaming(null);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await canvasApi.remove(deleting.id);
      setDeleting(null);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={rootRef} className="app-atmosphere relative h-full overflow-y-auto bg-base">
      <div className="relative z-10 mx-auto max-w-[1180px] px-8 pb-16 pt-8">
        <div className="flex items-end justify-between gap-6 border-b border-line pb-6">
          <div>
            <div data-reveal className="eyebrow">
              Canvas library / 画布库
            </div>
            <h2
              data-reveal
              className="mt-3 font-display text-5xl italic leading-none tracking-tight text-fg"
            >
              Canvases
            </h2>
            <p data-reveal className="mt-3 max-w-xl text-sm text-fg-muted">
              {`${project?.name ?? "当前项目"}的独立画布。每个画布有自己的节点、连线与视口，进入后全屏编辑。`}
            </p>
          </div>
          <div data-reveal className="flex items-end gap-3 pb-1">
            <span className="num font-display text-[64px] leading-[0.8] text-fg">
              {String(canvases.length).padStart(2, "0")}
            </span>
            <span className="pb-1 font-mono text-[10px] uppercase leading-relaxed tracking-[0.16em] text-fg-subtle">
              local
              <br />
              boards
            </span>
          </div>
        </div>

        {error ? (
          <div
            role="alert"
            className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs text-danger"
          >
            <span>{error}</span>
            <button
              type="button"
              className="cursor-pointer underline underline-offset-2"
              onClick={() => setError(null)}
            >
              知道了
            </button>
          </div>
        ) : null}

        {loading ? (
          <div className="mt-10 rounded-2xl border border-line bg-panel px-6 py-12 text-center text-xs text-fg-subtle">
            正在载入画布…
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {canvases.map((canvas, index) => (
              <CanvasCard
                key={canvas.id}
                canvas={canvas}
                index={index}
                canDelete={canvases.length > 1}
                onOpen={() => setCanvasId(canvas.id)}
                onRename={() => startRename(canvas)}
                onDelete={() => setDeleting(canvas)}
              />
            ))}
            <NewCanvasCard onCreate={() => void createCanvas()} />
          </div>
        )}

        {canvases.length > 0 && !loading ? (
          <div className="mt-6 flex items-center gap-2 text-xs text-fg-subtle">
            <CornerDownRightIcon className="h-3.5 w-3.5" />
            进入画布后，可按 ⌘/Ctrl + B 隐藏或展开左侧栏，获得完整的全屏画布。
          </div>
        ) : null}
      </div>

      {renaming ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
          <div
            className="absolute inset-0 bg-[var(--scrim)] backdrop-blur-[3px]"
            onClick={() => setRenaming(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="重命名画布"
            className="relative w-full max-w-md rounded-2xl border border-line-strong bg-raised p-6 shadow-[var(--shadow-dialog)]"
          >
            <h2 className="text-base font-semibold tracking-tight text-fg">重命名画布</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-fg-muted">
              画布名称只用于在画布库中区分不同画布。
            </p>
            <form
              className="mt-5"
              onSubmit={(event) => {
                event.preventDefault();
                void submitRename();
              }}
            >
              <input
                ref={renameInputRef}
                autoFocus
                className="input text-sm"
                value={renameValue}
                maxLength={60}
                placeholder="例如：第一幕 · 雨夜开场"
                onChange={(event) => setRenameValue(event.target.value)}
              />
              <div className="mt-6 flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setRenaming(null)} disabled={busy}>
                  取消
                </Button>
                <Button variant="primary" onClick={() => void submitRename()} disabled={busy}>
                  {busy ? "保存中…" : "保存"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {deleting ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
          <div
            className="absolute inset-0 bg-[var(--scrim)] backdrop-blur-[3px]"
            onClick={() => setDeleting(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="删除画布"
            className="relative w-full max-w-md rounded-2xl border border-line-strong bg-raised p-6 shadow-[var(--shadow-dialog)]"
          >
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-danger/40 bg-danger/10 text-danger">
                <TrashIcon className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-base font-semibold tracking-tight text-fg">
                  删除画布「{deleting.name}」？
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-fg-muted">
                  画布中的 {deleting.nodeCount} 个节点与 {deleting.edgeCount} 条连线会一并删除，且无法恢复。素材库与生成任务不受影响。
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeleting(null)} disabled={busy}>
                取消
              </Button>
              <Button
                variant="danger"
                onClick={() => void submitDelete()}
                disabled={busy}
              >
                {busy ? "删除中…" : "删除画布"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
