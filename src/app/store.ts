import { create } from "zustand";
import { api } from "../shared/bridge/client";
import {
  DEFAULT_ASPECT_RATIO,
  isAspectRatio,
  type AppInfo,
  type AspectRatio,
  type CreateProjectInput,
  type Project,
  type UpdateProjectInput,
} from "../shared/bridge/types";
import { errorMessage } from "../shared/format";

export type Section =
  | "canvas"
  | "storyboard"
  | "batch"
  | "jobs"
  | "assets"
  | "timeline"
  | "settings";

export type ThemePreference = "auto" | "light" | "dark";

export function themePreference(settings: Record<string, string>): ThemePreference {
  const value = settings.theme;
  return value === "light" || value === "dark" ? value : "auto";
}

/** 同步到 localStorage，供 index.html 在首帧渲染前读取，避免主题闪烁。 */
function mirrorThemePreference(preference: ThemePreference): void {
  try {
    localStorage.setItem("motion-rust.theme", preference);
  } catch {
    // 存储不可用时忽略，主题仍会由应用在加载后应用。
  }
}

interface AppStore {
  ready: boolean;
  busy: boolean;
  appInfo: AppInfo | null;
  projects: Project[];
  currentProject: Project | null;
  section: Section;
  jobsBatchId: string | null;
  /** 当前打开的画布 id；null 表示停留在画布库主页。 */
  canvasId: string | null;
  sidebarCollapsed: boolean;
  settings: Record<string, string>;
  error: string | null;

  init: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  createProject: (input: CreateProjectInput) => Promise<boolean>;
  updateProject: (id: string, input: UpdateProjectInput) => Promise<boolean>;
  deleteProject: (id: string) => Promise<boolean>;
  openProject: (id: string) => Promise<void>;
  closeProject: () => void;
  setSection: (section: Section, jobsBatchId?: string) => void;
  setCanvasId: (canvasId: string | null) => void;
  toggleSidebar: () => void;
  setSetting: (key: string, value: string) => Promise<boolean>;
  clearError: () => void;
}

export function defaultAspectRatio(settings: Record<string, string>): AspectRatio {
  const value = settings.defaultAspectRatio;
  return isAspectRatio(value) ? value : DEFAULT_ASPECT_RATIO;
}

function initialSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem("motion-rust.sidebar") === "collapsed";
  } catch {
    return false;
  }
}

export const useAppStore = create<AppStore>((set, get) => ({
  ready: false,
  busy: false,
  appInfo: null,
  projects: [],
  currentProject: null,
  section: "canvas",
  jobsBatchId: null,
  canvasId: null,
  sidebarCollapsed: initialSidebarCollapsed(),
  settings: {},
  error: null,

  init: async () => {
    try {
      const [appInfo, settings, projects] = await Promise.all([
        api.app.info(),
        api.settings.getAll(),
        api.projects.list(),
      ]);
      mirrorThemePreference(themePreference(settings));
      set({ appInfo, settings, projects });
    } catch (err) {
      set({ error: errorMessage(err) });
    } finally {
      set({ ready: true });
    }
  },

  refreshProjects: async () => {
    try {
      const projects = await api.projects.list();
      set({ projects });
    } catch (err) {
      set({ error: errorMessage(err) });
    }
  },

  createProject: async (input) => {
    set({ busy: true, error: null });
    try {
      const project = await api.projects.create(input);
      set((state) => ({
        projects: [project, ...state.projects],
        currentProject: project,
        section: "canvas",
        canvasId: null,
      }));
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  updateProject: async (id, input) => {
    set({ busy: true, error: null });
    try {
      const updated = await api.projects.update(id, input);
      set((state) => ({
        projects: state.projects.map((item) => (item.id === id ? { ...item, ...updated } : item)),
        currentProject:
          state.currentProject?.id === id ? updated : state.currentProject,
      }));
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  deleteProject: async (id) => {
    set({ busy: true, error: null });
    try {
      await api.projects.remove(id);
      set((state) => ({
        projects: state.projects.filter((item) => item.id !== id),
        currentProject:
          state.currentProject?.id === id ? null : state.currentProject,
      }));
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      return false;
    } finally {
      set({ busy: false });
    }
  },

  openProject: async (id) => {
    try {
      const project = await api.projects.get(id);
      set({ currentProject: project, section: "canvas", canvasId: null, error: null });
    } catch (err) {
      set({ error: errorMessage(err) });
      await get().refreshProjects();
    }
  },

  closeProject: () => {
    set({ currentProject: null, canvasId: null, jobsBatchId: null });
    void get().refreshProjects();
  },

  setSection: (section, jobsBatchId) =>
    set({ section, jobsBatchId: section === "jobs" ? jobsBatchId ?? null : null }),

  setCanvasId: (canvasId) => set({ canvasId }),

  toggleSidebar: () =>
    set((state) => {
      const next = !state.sidebarCollapsed;
      try {
        localStorage.setItem("motion-rust.sidebar", next ? "collapsed" : "expanded");
      } catch {
        // 忽略存储不可用
      }
      return { sidebarCollapsed: next };
    }),

  setSetting: async (key, value) => {
    try {
      await api.settings.set(key, value);
      if (key === "theme") {
        mirrorThemePreference(themePreference({ theme: value }));
      }
      set((state) => ({
        settings: { ...state.settings, [key]: value },
      }));
      return true;
    } catch (err) {
      set({ error: errorMessage(err) });
      return false;
    }
  },

  clearError: () => set({ error: null }),
}));
