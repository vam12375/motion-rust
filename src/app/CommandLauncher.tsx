import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { openWorkflowLibrary } from "../features/canvas/WorkflowLibrary";
import { canvasApi, type CanvasSummary } from "../shared/bridge/canvas";
import { errorMessage } from "../shared/format";
import { Dialog } from "../shared/ui/Dialog";
import { THEME_OPTIONS } from "../shared/ui/ThemeSwitch";
import {
  ArrowLeftIcon, CanvasIcon, CheckIcon, FolderIcon, LayersIcon, PlusIcon,
  SearchIcon, SettingsIcon, SidebarIcon,
} from "../shared/ui/icons";
import { SECTIONS, SECTION_ICONS } from "./sections";
import { PageCommands, type PageCommand } from "./pageCommands";
import { themePreference, useAppStore, type Section } from "./store";

type LibraryActions = {
  onCreate: () => void;
  settingsOpen: boolean;
  toggleSettings: () => void;
};

type Command = PageCommand & {
  id: string;
  group: string;
  current?: boolean;
};

const hints: Partial<Record<Section, string>> = {
  canvas: "无限画布 节点",
  storyboard: "镜头 场景 shots",
  batch: "参数预设 preset 生成视频",
  jobs: "批量任务 队列 恢复任务 待确认 核对结果 重新生成 重试 取消 queue",
  assets: "导入 媒体 media",
  timeline: "剪辑 预览 字幕 导出 波形 关键帧 edit export",
};
const mod = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl";

function isShortcut(event: globalThis.KeyboardEvent) {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
}

export function CommandLauncher({ library, compact }: { library?: LibraryActions; compact?: boolean }) {
  const collapsed = useAppStore((state) => state.sidebarCollapsed) && !library;
  const registry = useContext(PageCommands);
  const [actions, setActions] = useState<PageCommand[] | null>(null);
  const open = useCallback(() => {
    setActions(registry ? [...registry.values()].flat().filter((item) => !item.disabled) : []);
  }, [registry]);
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isShortcut(event) || event.defaultPrevented || event.isComposing ||
        document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      if (!event.repeat) open();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <>
      <button type="button" aria-label="命令面板" aria-keyshortcuts="Meta+K Control+K"
        title={"命令面板 (" + mod + " K)"} onClick={open}
        className={compact ? "canvas-tool" : "flex h-9 cursor-pointer items-center gap-2.5 rounded-lg border border-line bg-base text-[13px] font-medium text-fg-muted transition-colors hover:border-line-strong hover:text-fg " +
          (library ? "px-3" : collapsed ? "mb-2 w-full justify-center" : "mb-2 w-full pr-2 pl-3")}>
        {compact ? <span className="text-[17px] font-medium">⌘</span> : <SearchIcon className="size-4 shrink-0" />}
        {!compact && !collapsed && <>命令面板<kbd className="chip ml-auto bg-panel text-fg-subtle">{mod} K</kbd></>}
      </button>
      {actions && <CommandPalette library={library} actions={actions} close={() => setActions(null)} />}
    </>
  );
}

function CommandPalette({ library, actions, close }: {
  library?: LibraryActions;
  actions: PageCommand[];
  close: () => void;
}) {
  const { currentProject, projects, section, setSection, canvasId, setCanvasId, sidebarCollapsed,
    toggleSidebar, openProject, closeProject, setSetting, settings } = useAppStore();
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const projectId = currentProject?.id;
  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    void canvasApi.list(projectId).then((items) => {
      if (!disposed) setCanvases(items);
    }).catch((err) => { if (!disposed) setError(errorMessage(err)); });
    return () => { disposed = true; };
  }, [projectId]);

  function goCanvas(id: string | null) {
    setCanvasId(id);
    setSection("canvas");
  }

  const commands: Command[] = [];
  if (library) {
    commands.push(
      { id: "new", group: "快捷操作", Icon: PlusIcon, label: "新建项目", terms: "create project", run: library.onCreate },
      { id: "settings", group: "快捷操作", Icon: library.settingsOpen ? ArrowLeftIcon : SettingsIcon,
        label: library.settingsOpen ? "返回项目库" : "设置", terms: library.settingsOpen ? "library" : "settings 模型 连接", run: library.toggleSettings },
      ...projects.map((project) => ({
        id: "project-" + project.id, group: "打开项目", Icon: FolderIcon, label: project.name,
        detail: project.aspectRatio, run: () => void openProject(project.id),
      })),
    );
  } else if (currentProject) {
    commands.push(
      ...actions.map((action) => ({ ...action, id: action.label, group: "当前页面" })),
      { id: "workflows", group: "快捷操作", label: "工作流模板库", terms: "workflow templates", Icon: LayersIcon, run: openWorkflowLibrary },
      ...(section === "canvas" && canvasId ? [] : [{ id: "sidebar", group: "快捷操作", Icon: SidebarIcon, label: sidebarCollapsed ? "展开侧边栏" : "收起侧边栏",
        terms: "sidebar 折叠 切换", detail: mod + " B", run: toggleSidebar }]),
      { id: "back", group: "快捷操作", Icon: ArrowLeftIcon, label: "返回项目库", terms: "所有项目 library", run: closeProject },
      ...SECTIONS.map(({ id, label, title }) => ({
        id, group: "工作区", label: id === "batch" ? label : title, terms: [label, id, hints[id]].join(" "),
        current: section === id && (id !== "canvas" || !canvasId), Icon: SECTION_ICONS[id],
        run: () => id === "canvas" ? goCanvas(null) : setSection(id),
      })),
      { id: "settings", group: "工作区", Icon: SettingsIcon, label: "设置", terms: "settings 模型 连接 环境诊断",
        current: section === "settings", run: () => setSection("settings") },
      ...canvases.map((canvas) => ({
        id: "canvas-" + canvas.id, group: "打开画布", Icon: CanvasIcon, label: canvas.name,
        current: section === "canvas" && canvasId === canvas.id,
        detail: canvas.nodeCount.toLocaleString() + " 节点", run: () => goCanvas(canvas.id),
      })),
    );
  }
  for (const { value, label, Icon } of THEME_OPTIONS) {
    commands.push({ id: "theme-" + value, group: "外观", Icon, label: label + "模式",
      terms: "主题 theme " + value + (value === "dark" ? " 深色 暗色" : value === "light" ? " 浅色 亮色" : ""),
      current: themePreference(settings) === value, run: () => void setSetting("theme", value) });
  }

  const words = query.trim().toLowerCase().split(/\s+/);
  const visible = commands.filter((command) => {
    const text = [command.label, command.group, command.terms].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const selected = visible[index];
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected?.id, query]);

  function execute(command: Command) {
    close();
    command.run();
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (isShortcut(event.nativeEvent)) {
      event.preventDefault();
      if (!event.repeat) close();
    } else if (visible.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setIndex((index + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length);
    } else if (event.key === "Enter" && selected) {
      event.preventDefault();
      if (!event.repeat) execute(selected);
    }
  }

  return (
    <Dialog open title="命令面板" onClose={close} widthClass="max-w-[560px]" footer={
      <div className="flex w-full items-center gap-4 text-xs text-fg-subtle">
        <span className="mr-auto truncate" aria-live="polite">{visible.length} 条结果</span>
        <span><kbd className="chip">↑ ↓</kbd> 选择</span>
        <span><kbd className="chip">Enter</kbd> 执行</span>
        <span><kbd className="chip">Esc</kbd> 关闭</span>
      </div>
    }>
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-3 left-3.5 size-4.5 text-fg-subtle" />
        <input autoFocus role="combobox" aria-label="搜索命令" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={selected && listId + "-" + index} aria-autocomplete="list"
          className="input h-[42px] bg-base pl-10 text-sm" value={query} autoComplete="off" spellCheck={false}
          placeholder={library ? "搜索操作或项目…" : "搜索操作、页面或画布…"}
          onChange={(event) => { setQuery(event.target.value); setIndex(0); }} onKeyDown={handleKey} />
      </div>
      {error && <p role="alert" className="mt-3 text-xs text-danger">无法读取画布列表，{error}</p>}
      <div role="listbox" id={listId} ref={list} aria-label="搜索结果"
        className="-mx-1 mt-3 h-[min(44vh,352px)] scroll-py-1 overflow-y-auto overscroll-contain px-1">
        {visible.map(({ id, Icon, label, group, detail, current }, i) => (
          <div role="presentation" key={id}>
            {visible[i - 1]?.group !== group && (
              <div className="px-3 pt-3 pb-1.5 text-xs font-medium text-fg-subtle" aria-hidden="true">{group}</div>
            )}
            <div role="option" id={listId + "-" + i} aria-selected={i === index} aria-label={label}
              className="flex h-10 cursor-pointer items-center gap-3 rounded-lg px-3 text-[13px] text-fg-muted aria-selected:bg-accent/10 aria-selected:font-semibold aria-selected:text-accent"
              onMouseDown={(event) => event.preventDefault()} onPointerMove={() => setIndex(i)} onClick={() => execute(visible[i])}>
              <Icon className="size-4 shrink-0" />
              <span className="flex-1 truncate" title={label}>{label}</span>
              {detail && <span className="num text-xs font-normal text-fg-subtle">{detail}</span>}
              {current && <CheckIcon className="size-4 shrink-0 text-accent" aria-label="当前" />}
              {index === i && <span aria-hidden="true" className="text-base leading-none">↵</span>}
            </div>
          </div>
        ))}
        {!visible.length && <div role="status" className="py-16 text-center text-[13px] text-fg-muted">没有匹配的命令，试试其他关键词</div>}
      </div>
    </Dialog>
  );
}
