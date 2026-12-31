import { animate } from "animejs";
import { useEffect, useRef, type ComponentType } from "react";
import { CanvasHome } from "../features/canvas/CanvasHome";
import { CanvasPage } from "../features/canvas/CanvasPage";
import { StoryboardPage } from "../features/storyboard/StoryboardPage";
import { BatchPage } from "../features/batch/BatchPage";
import { JobsPage } from "../features/jobs/JobsPage";
import { AssetsPage } from "../features/assets/AssetsPage";
import { TimelinePage } from "../features/timeline/TimelinePage";
import { SettingsPage } from "../features/settings/SettingsPage";
import { prefersReducedMotion, useReveal } from "../shared/motion";
import {
  ArrowLeftIcon,
  AssetsIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  BatchIcon,
  CanvasIcon,
  JobsIcon,
  LogoMark,
  SettingsIcon,
  StoryboardIcon,
  TimelineIcon,
} from "../shared/ui/icons";
import { SECTIONS } from "./sections";
import { useAppStore, type Section } from "./store";

const SECTION_ICONS: Record<Section, ComponentType<{ className?: string }>> = {
  canvas: CanvasIcon,
  storyboard: StoryboardIcon,
  batch: BatchIcon,
  jobs: JobsIcon,
  assets: AssetsIcon,
  timeline: TimelineIcon,
  settings: SettingsIcon,
};

const SECTION_PAGES: Record<Section, ComponentType> = {
  canvas: CanvasPage,
  storyboard: StoryboardPage,
  batch: BatchPage,
  jobs: JobsPage,
  assets: AssetsPage,
  timeline: TimelinePage,
  settings: SettingsPage,
};

function navButtonClass(active: boolean) {
  return `group flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] transition-colors duration-200 ${
    active
      ? "bg-raised font-medium text-fg"
      : "text-fg-muted hover:bg-elevated/50 hover:text-fg"
  }`;
}

function navIconClass(active: boolean) {
  return `h-4 w-4 shrink-0 transition-colors duration-200 ${
    active ? "text-accent" : "text-fg-subtle group-hover:text-fg-muted"
  }`;
}

export function Workspace() {
  const project = useAppStore((state) => state.currentProject);
  const section = useAppStore((state) => state.section);
  const setSection = useAppStore((state) => state.setSection);
  const canvasId = useAppStore((state) => state.canvasId);
  const setCanvasId = useAppStore((state) => state.setCanvasId);
  const sidebarCollapsed = useAppStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useAppStore((state) => state.toggleSidebar);
  const closeProject = useAppStore((state) => state.closeProject);

  const sidebarRef = useReveal<HTMLElement>();
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const itemRefs = useRef<Partial<Record<Section, HTMLButtonElement | null>>>({});
  const firstIndicatorRun = useRef(true);

  useEffect(() => {
    const button = itemRefs.current[section];
    const indicator = indicatorRef.current;
    if (!button || !indicator) return;

    const target = button.offsetTop + button.offsetHeight / 2 - 9;
    if (firstIndicatorRun.current || prefersReducedMotion()) {
      indicator.style.transform = `translateY(${target}px)`;
      firstIndicatorRun.current = false;
      return;
    }
    animate(indicator, { translateY: target, duration: 460, ease: "outExpo" });
  }, [section]);

  useEffect(() => {
    if (!titleRef.current || prefersReducedMotion()) return;
    animate(titleRef.current, {
      opacity: [0, 1],
      translateY: [6, 0],
      duration: 420,
      ease: "outExpo",
    });
  }, [section]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

  if (!project) return null;

  const meta = SECTIONS.find((item) => item.id === section);
  const Page = SECTION_PAGES[section];

  const renderNavItem = (id: Section, label: string) => {
    const Icon = SECTION_ICONS[id];
    const active = section === id;
    return (
      <button
        key={id}
        type="button"
        ref={(element) => {
          itemRefs.current[id] = element;
        }}
        onClick={() => {
          if (id === "canvas" && section === "canvas") setCanvasId(null);
          setSection(id);
        }}
        aria-current={active ? "page" : undefined}
        aria-label={sidebarCollapsed ? label : undefined}
        title={sidebarCollapsed ? label : undefined}
        className={`${navButtonClass(active)} ${sidebarCollapsed ? "justify-center px-0" : ""}`}
      >
        <Icon className={navIconClass(active)} />
        {!sidebarCollapsed ? <span className="truncate">{label}</span> : null}
      </button>
    );
  };

  const isCanvasSection = section === "canvas";
  const isFullScreenCanvas = isCanvasSection && canvasId !== null;
  const SidebarToggleIcon = sidebarCollapsed ? ChevronRightIcon : ChevronLeftIcon;

  return (
    <div className="flex h-full bg-base">
      <aside
        ref={sidebarRef}
        className={`relative flex shrink-0 flex-col border-r border-line bg-panel/70 transition-[width] duration-300 ${
          sidebarCollapsed ? "w-[56px]" : "w-[216px]"
        }`}
      >
        {/* 顶栏：与主区 header 等高，保证两条分隔线对齐 */}
        <div
          className={`flex h-16 shrink-0 items-center border-b border-line ${
            sidebarCollapsed ? "justify-center px-2" : "justify-between gap-2 px-4"
          }`}
        >
          {!sidebarCollapsed ? (
            <div data-reveal className="flex min-w-0 items-center gap-2.5">
              <LogoMark className="logo-glow h-8 w-8 shrink-0" />
              <div className="min-w-0">
                <div className="truncate font-display text-[19px] italic leading-none tracking-tight text-fg">
                  Motion Rust
                </div>
                <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle">
                  Workbench
                </div>
              </div>
            </div>
          ) : null}
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? "展开侧边栏 (⌘B)" : "收起侧边栏 (⌘B)"}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-elevated/70 hover:text-fg"
          >
            <SidebarToggleIcon className="h-4 w-4" />
          </button>
        </div>

        {!sidebarCollapsed ? (
          <div
            data-reveal
            className="mx-3 mt-3 rounded-xl border border-line bg-base/60 p-3"
          >
            <div className="eyebrow">Current project</div>
            <div className="mt-1.5 truncate text-[13px] font-medium text-fg">{project.name}</div>
            <div className="mt-2 flex items-center gap-2">
              <span className="chip border-line-strong text-fg-muted">
                {project.aspectRatio}
              </span>
              <span className="meta-text truncate text-fg-subtle">
                {project.id.slice(0, 8)}
              </span>
            </div>
          </div>
        ) : null}

        <div className={`pt-2 ${sidebarCollapsed ? "px-2" : "px-3"}`}>
          <button
            type="button"
            onClick={closeProject}
            aria-label="所有项目"
            title="所有项目"
            className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-xs text-fg-muted transition-colors hover:bg-raised hover:text-fg ${
              sidebarCollapsed ? "justify-center" : ""
            }`}
          >
            <ArrowLeftIcon className="h-3.5 w-3.5 shrink-0" />
            {!sidebarCollapsed ? "所有项目" : null}
          </button>
        </div>

        <nav
          className={`relative mt-1 min-h-0 flex-1 overflow-y-auto pb-3 ${
            sidebarCollapsed ? "px-2" : "px-2.5"
          }`}
        >
          <span
            ref={indicatorRef}
            className={`pointer-events-none absolute top-0 h-[18px] w-[2px] rounded-full bg-accent shadow-[0_0_12px_var(--indicator-glow)] ${
              sidebarCollapsed ? "left-0" : "left-1"
            }`}
            aria-hidden="true"
          />
          {SECTIONS.map((item) => renderNavItem(item.id, item.label))}
          <div className="mx-1 my-3 h-px bg-line" />
          {renderNavItem("settings", "设置")}
        </nav>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        {!isFullScreenCanvas ? (
          <header className="flex h-16 shrink-0 items-center justify-between border-b border-line px-8">
            <div className="flex items-baseline gap-3">
              <span className="eyebrow">
                {section === "settings" ? "Preferences" : meta?.englishTitle}
              </span>
              <span className="h-px w-5 bg-line-strong" />
              <h1
                key={section}
                ref={titleRef}
                className="text-sm font-semibold tracking-tight text-fg"
              >
                {section === "settings" ? "设置" : meta?.title}
              </h1>
            </div>
            <div className="flex items-center gap-2.5">
              <span className="eyebrow">Frame</span>
              <span className="rounded-md border border-line bg-panel px-2 py-1 font-mono text-[11px] text-fg-muted">
                {project.aspectRatio}
              </span>
            </div>
          </header>
        ) : null}
        <div className={`min-h-0 flex-1 ${isFullScreenCanvas ? "overflow-hidden" : "overflow-y-auto"}`}>
          {isCanvasSection && canvasId === null ? <CanvasHome /> : <Page />}
        </div>
      </main>
    </div>
  );
}
