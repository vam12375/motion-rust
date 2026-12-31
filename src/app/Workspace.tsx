import { useEffect, useState, type ComponentType } from "react";
import { CanvasHome } from "../features/canvas/CanvasHome";
import { CanvasPage } from "../features/canvas/CanvasPage";
import { StoryboardPage } from "../features/storyboard/StoryboardPage";
import { BatchPage } from "../features/batch/BatchPage";
import { JobsPage } from "../features/jobs/JobsPage";
import { AssetsPage } from "../features/assets/AssetsPage";
import { TimelinePage } from "../features/timeline/TimelinePage";
import { SettingsPage } from "../features/settings/SettingsPage";
import { ThemeSwitch } from "../shared/ui/ThemeSwitch";
import {
  ArrowLeftIcon,
  SidebarIcon,
  FolderIcon,
  ChevronRightIcon,
  LogoMark,
} from "../shared/ui/icons";
import { CommandLauncher } from "./CommandLauncher";
import { PageCommands, type PageCommand } from "./pageCommands";
import { SECTIONS, SECTION_ICONS } from "./sections";
import { useAppStore, type Section } from "./store";

const SECTION_PAGES: Record<Section, ComponentType> = {
  canvas: CanvasPage,
  storyboard: StoryboardPage,
  batch: BatchPage,
  jobs: JobsPage,
  assets: AssetsPage,
  timeline: TimelinePage,
  settings: SettingsPage,
};

const GROUPS = ["前期创作", "生成管理", "后期制作"];

export function Workspace() {
  const [commands] = useState(() => new Map<string, PageCommand[]>());
  const project = useAppStore((state) => state.currentProject);
  const section = useAppStore((state) => state.section);
  const setSection = useAppStore((state) => state.setSection);
  const canvasId = useAppStore((state) => state.canvasId);
  const setCanvasId = useAppStore((state) => state.setCanvasId);
  const collapsed = useAppStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useAppStore((state) => state.toggleSidebar);
  const closeProject = useAppStore((state) => state.closeProject);

  const fullCanvas = section === "canvas" && canvasId !== null;
  useEffect(() => {
    if (fullCanvas) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar, fullCanvas]);

  if (!project) return null;
  const Page = SECTION_PAGES[section];

  const toggleLabel = collapsed ? "展开侧边栏" : "收起侧边栏";
  const itemStyle = `flex h-10 w-full cursor-pointer items-center gap-3 rounded-lg text-[13px] font-medium text-fg-muted transition-colors hover:bg-base hover:text-fg aria-[current=page]:bg-accent/10 aria-[current=page]:font-semibold aria-[current=page]:text-accent ${collapsed ? "justify-center" : "px-3"}`;

  const navItem = (id: Section, label: string) => {
    const Icon = SECTION_ICONS[id];
    return (
      <button
        key={id} type="button" className={itemStyle}
        aria-current={section === id ? "page" : undefined}
        aria-label={label} title={collapsed ? label : undefined}
        onClick={() => {
          if (id === "canvas" && section === "canvas") setCanvasId(null);
          setSection(id);
        }}
      >
        <Icon className="size-4.5 shrink-0" />
        {!collapsed && label}
      </button>
    );
  };

  return (
    <PageCommands.Provider value={commands}>
    <div className="flex h-full bg-base">
      {!fullCanvas && <aside className={`flex shrink-0 flex-col overflow-hidden border-r border-line bg-panel transition-[width] duration-200 ${collapsed ? "w-[60px]" : "w-[208px]"}`}>
        <div className={`flex h-15 shrink-0 items-center border-b border-line ${collapsed ? "justify-center" : "justify-between pr-3 pl-4"}`}>
          {!collapsed && (
            <div className="flex items-center gap-2 whitespace-nowrap">
              <LogoMark className="size-7" />
              <span className="text-[17px] font-bold tracking-[-0.04em]">Motion Rust</span>
            </div>
          )}
          <button type="button" className="icon-button" onClick={toggleSidebar}
            aria-label={toggleLabel} aria-expanded={!collapsed} title={`${toggleLabel} (⌘/Ctrl+B)`}>
            <SidebarIcon className="size-4.5" />
          </button>
        </div>
        <nav aria-label="项目工作区" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2.5 pt-3 whitespace-nowrap">
          <CommandLauncher />
          <button type="button" onClick={closeProject} aria-label="所有项目" title="所有项目" className={itemStyle}>
            <ArrowLeftIcon className="size-4.5 shrink-0" />
            {!collapsed && "所有项目"}
          </button>
          {GROUPS.map((group, index) => (
            <div role="group" aria-label={group} key={group} className="mt-5 space-y-1">
              {collapsed ? <div className="mx-2 mb-4 h-px bg-line" /> : <div className="mb-1.5 px-3 text-xs font-medium text-fg-subtle">{group}</div>}
              {SECTIONS.slice(index * 2, index * 2 + 2).map((item) => navItem(item.id, item.label))}
            </div>
          ))}
        </nav>
        <div className="m-2.5 border-t border-line pt-2.5">{navItem("settings", "设置")}</div>
      </aside>}

      <main className="flex min-w-0 flex-1 flex-col">
        {!fullCanvas && (
          <header className="flex h-15 shrink-0 items-center justify-between gap-4 border-b border-line bg-panel px-5 xl:px-7">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <button type="button" onClick={closeProject} title={`${project.name} · 返回项目库`} className="flex min-w-0 cursor-pointer items-center gap-2 text-fg-muted hover:text-accent">
                <FolderIcon className="size-4 shrink-0" />
                <span className="truncate">{project.name}</span>
              </button>
              <ChevronRightIcon className="size-3.5 shrink-0 text-fg-subtle" />
              <h1 className="shrink-0 text-[15px] font-semibold">{SECTIONS.find((s) => s.id === section)?.title ?? "设置"}</h1>
            </div>
            <div className="flex shrink-0 items-center gap-4">
              <span className="flex items-center gap-2 text-xs text-fg-subtle">项目画幅 <span className="font-mono text-fg-muted">{project.aspectRatio}</span></span>
              <span className="h-4 w-px bg-line" />
              <ThemeSwitch />
            </div>
          </header>
        )}
        <div key={fullCanvas ? canvasId : section} className={`min-h-0 flex-1 ${fullCanvas ? "overflow-hidden" : "overflow-y-auto"}`}>
          {section === "canvas" && !canvasId ? <CanvasHome /> : <Page />}
        </div>
      </main>
    </div>
    </PageCommands.Provider>
  );
}
