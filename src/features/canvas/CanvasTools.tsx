import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { CommandLauncher } from "../../app/CommandLauncher";
import { useAppStore } from "../../app/store";
import { usePageCommands } from "../../app/pageCommands";
import { prefersReducedMotion } from "../../shared/motion";
import { Button } from "../../shared/ui/Button";
import { ArrowLeftIcon, FrameIcon, LayersIcon, PlusIcon, SidebarIcon, TrashIcon } from "../../shared/ui/icons";
import { openWorkflowLibrary } from "./WorkflowLibrary";
import type { useCanvasInteraction } from "./SnapGuides";
import { NODE_KINDS, NODE_TEMPLATES, nodeIconClass, type NodeKind } from "./nodeMeta";
import { CanvasSearch } from "./CanvasSearch";
import type { CanvasSearchHit } from "../../shared/bridge/canvas";
import "./canvas.css";

function Mark({ path, mirror = false }: { path: string; mirror?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={mirror ? "size-4 -scale-x-100" : "size-4"}>
      <path d={path} />
    </svg>
  );
}

const undoPath = "M9 5 3 11l6 6M4 11h10a7 7 0 0 1 7 7v1";

export function CanvasTools({
  canvasId, onLocate, beforeSearch, onAdd, adding, onUndo, onRedo, canUndo, canRedo,
  workflow, onDelete, inspectorOpen, onToggleInspector, tools, onSaveWorkflow, children,
}: {
  canvasId: string;
  workflow: ReactNode;
  onLocate: (hit: CanvasSearchHit) => void;
  beforeSearch?: () => Promise<void>;
  onAdd: () => void;
  adding: boolean;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onDelete?: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  tools: ReturnType<typeof useCanvasInteraction>["tools"];
  onSaveWorkflow?: () => void;
  children?: ReactNode;
}) {
  const back = useAppStore((state) => state.setCanvasId);
  const toggleLabel = inspectorOpen ? "收起属性面板" : "展开属性面板";
  usePageCommands([
    { label: "保存为工作流", Icon: LayersIcon, run: () => onSaveWorkflow?.(), disabled: !onSaveWorkflow },
    { label: tools.marquee ? "关闭框选工具" : "开启框选工具", Icon: FrameIcon, run: tools.toggleMarquee, detail: "M" },
    { label: tools.magnet ? "关闭节点吸附" : "开启节点吸附", Icon: FrameIcon, run: tools.toggleMagnet, detail: "S", terms: "辅助线" },
    { label: toggleLabel, Icon: SidebarIcon, run: onToggleInspector },
  ]);
  return (
    <div className="large-ui pointer-events-none absolute inset-x-4 top-4 z-30 flex items-start justify-between gap-3">
      <div role="group" aria-label="节点工具" className="canvas-dock shrink-0">
        <button type="button" className="canvas-tool exit-canvas w-auto gap-1.5 px-2 text-xs font-medium" title="退出画布，返回画布库" aria-label="返回画布库" onClick={() => back(null)}>
          <ArrowLeftIcon className="size-4" /><span>退出画布</span>
        </button>
        <span className="canvas-divider" />
        <Button variant="primary" size="sm" onClick={onAdd} data-node-picker aria-expanded={adding}>
          <PlusIcon className="size-4" />添加节点
        </Button>
        <span className="canvas-divider" />
        <button type="button" className="canvas-tool" title="框选工具 (M) · 拖动空白处框选" aria-label="框选工具" aria-pressed={tools.marquee} onClick={tools.toggleMarquee}>
          <Mark path="M3 7V4a1 1 0 0 1 1-1h3m4 0h2m4 0h3a1 1 0 0 1 1 1v3M3 11v2m18-2v1M3 17v3a1 1 0 0 0 1 1h3m4 0h1m1-8 8 3-3 2-2 3z" />
        </button>
        <button type="button" className="canvas-tool" title="节点吸附 (S) · 按住 Alt 临时关闭" aria-label="节点吸附" aria-pressed={tools.magnet} onClick={tools.toggleMagnet}>
          <Mark path="M4 4h5v10a3 3 0 1 0 6 0V4h5v10a8 8 0 0 1-16 0zM4 8h5m6 0h5" />
        </button>
        <button type="button" className="canvas-tool" title="工作流模板库" aria-label="工作流模板库" onClick={openWorkflowLibrary}>
          <LayersIcon className="size-4" />
        </button>
        {onSaveWorkflow && !children && <button type="button" className="canvas-tool" title="将选中节点保存为工作流" aria-label="保存为工作流" onClick={onSaveWorkflow}>
          <Mark path="M5 21V5q0-2 2-2h10q2 0 2 2v16l-7-4zM9 10h6m-3-3v6" />
        </button>}
        <span className="canvas-divider" />
        <button type="button" className="canvas-tool" title="撤销 (⌘/Ctrl + Z)" aria-label="撤销" onClick={onUndo} disabled={!canUndo}>
          <Mark path={undoPath} />
        </button>
        <button type="button" className="canvas-tool" title="重做 (⇧⌘/Ctrl + Z)" aria-label="重做" onClick={onRedo} disabled={!canRedo}>
          <Mark path={undoPath} mirror />
        </button>
        <button type="button" className="canvas-tool" title="删除选中 (Delete)" aria-label="删除选中" disabled={!onDelete} onClick={onDelete}>
          <TrashIcon className="size-4" />
        </button>
      </div>
      <div className="canvas-dock min-w-0">
        {workflow}
        <span className="canvas-divider" />
        <CommandLauncher compact />
        <CanvasSearch canvasId={canvasId} onLocate={onLocate} beforeSearch={beforeSearch} />
        <span className="canvas-divider" />
        <button type="button" className="canvas-tool" title={toggleLabel} aria-label={toggleLabel} aria-expanded={inspectorOpen} onClick={onToggleInspector}>
          <SidebarIcon className="size-4 -scale-x-100" />
        </button>
      </div>
      {children}
    </div>
  );
}

interface ViewToolsProps {
  zoom: number;
  onZoom: (zoom: number) => void;
  fit: () => void;
  onShortcuts: () => void;
  onStress?: () => void;
  children: ReactNode;
}

export function CanvasViewTools({ zoom, onZoom, fit, onShortcuts, onStress, children }: ViewToolsProps) {
  const fitLabel = onStress ? "适应画布" : "适应全部";
  return (
    <div className="large-ui pointer-events-none absolute inset-x-4 bottom-4 z-20 flex items-center justify-between gap-2">
      <div className="canvas-dock shrink-0" role="group" aria-label="画布视图">
        <button type="button" className="canvas-tool" aria-label="缩小画布" title="缩小画布" onClick={() => onZoom(zoom / 1.25)}>
          <Mark path="M5 12h14" />
        </button>
        <button type="button" className="canvas-tool num min-w-12 font-mono text-xs" title="恢复 100%" onClick={() => onZoom(1)}>
          {zoom < 0.01 ? (zoom * 100).toFixed(1) : Math.round(zoom * 100)}%
        </button>
        <button type="button" className="canvas-tool" aria-label="放大画布" title="放大画布" onClick={() => onZoom(zoom * 1.25)}>
          <PlusIcon className="size-4" />
        </button>
        <span className="canvas-divider" />
        <button type="button" className="canvas-tool" aria-label={fitLabel} title={fitLabel} onClick={fit}>
          <Mark path="M9 4H4v5m11-5h5v5m0 6v5h-5M4 15v5h5" />
        </button>
        <button type="button" className="canvas-tool" title="快捷键与画布操作" aria-label="快捷键" onClick={onShortcuts}>
          <Mark path="M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8" />
        </button>
        {onStress ? (
          <button type="button" className="canvas-tool" title="压测 · 向当前画布写入 10 万个节点" aria-label="压测" onClick={onStress}>
            <Mark path="M3 17a9.5 9.5 0 1 1 18 0M12 14l4-5M6 14h1m10 0h1M8 9l1 1" />
          </button>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/** 将缩放订阅限制在控制条，避免拖动画布时重新渲染整个编辑器。 */
export function FlowViewTools(props: Omit<ViewToolsProps, "zoom" | "onZoom" | "fit">) {
  const { zoom } = useViewport();
  const { zoomTo, fitView } = useReactFlow();
  return (
    <CanvasViewTools
      {...props}
      zoom={zoom}
      onZoom={(next) => void zoomTo(next, { duration: prefersReducedMotion() ? 0 : 160 })}
      fit={() => void fitView({ padding: { x: 40, y: 80 }, maxZoom: 1.25, duration: prefersReducedMotion() ? 0 : 240 })}
    />
  );
}

/** 根据实际内容高度限制弹层边界，节点的创建位置仍然使用原始画布坐标。 */
export function CanvasMenu({ x, y, children, onDismiss }: {
  x: number;
  y: number;
  children: ReactNode;
  onDismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    const stage = menu?.parentElement;
    if (!menu || !stage) return;
    const update = () => {
      menu.style.left = Math.max(8, Math.min(x, stage.clientWidth - menu.offsetWidth - 8)) + "px";
      menu.style.top = Math.max(8, Math.min(y, stage.clientHeight - menu.offsetHeight - 8)) + "px";
    };
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    observer.observe(menu);
    update();
    const trigger = document.activeElement;
    if (trigger instanceof HTMLElement && trigger.matches(":focus-visible")) {
      menu.querySelector("button")?.focus({ preventScroll: true });
    }
    return () => {
      observer.disconnect();
      if (trigger instanceof HTMLElement && menu.contains(document.activeElement)) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [x, y]);

  useLayoutEffect(() => {
    const close = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!ref.current?.contains(target) && !target.closest("[data-node-picker]")) onDismiss();
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [onDismiss]);

  return (
    <div
      ref={ref}
      className="large-ui absolute z-50 max-h-[calc(100%-1rem)] cursor-default overflow-y-auto overscroll-contain rounded-xl border border-line bg-raised p-1.5 shadow-[var(--shadow-dialog)]"
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}

export function NodePicker({ onSelect, quick = false, children }: {
  onSelect: (kind: NodeKind) => void;
  quick?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="w-64">
      <div className="px-2.5 py-1.5 text-xs font-medium text-fg-subtle">{quick ? "快速添加节点" : "选择节点类型"}</div>
      <div className="grid grid-cols-2 gap-1">
        {NODE_KINDS.map((kind) => {
          const template = NODE_TEMPLATES[kind];
          const Icon = template.icon;
          return (
            <button
              key={kind}
              type="button"
              onClick={() => onSelect(kind)}
              className="flex cursor-pointer items-center gap-2 rounded-lg p-2 text-left text-[13px] text-fg-muted transition-colors hover:bg-elevated hover:text-fg"
            >
              <span className={nodeIconClass(kind)}><Icon className="size-3.5" /></span>
              {template.label}
            </button>
          );
        })}
      </div>
      {children}
    </div>
  );
}
