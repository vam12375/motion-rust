import { invoke } from "./runtime";
import type {
  AppDiagnostics,
  AppInfo,
  CreateProjectInput,
  Project,
  UpdateProjectInput,
} from "./types";

/**
 * 前后端通信边界。
 *
 * 组件只依赖这个对象，不直接调用 Tauri API；未来若增加 Web 版，
 * 只需在这里替换为 HTTP 实现。
 */
export const api = {
  app: {
    info: () => invoke<AppInfo>("app_info"),
    diagnostics: () => invoke<AppDiagnostics>("app_diagnostics"),
  },
  projects: {
    list: () => invoke<Project[]>("projects_list"),
    get: (id: string) => invoke<Project>("project_get", { id }),
    pickLocation: () => invoke<string | null>("project_pick_location"),
    create: ({ parentDir, ...input }: CreateProjectInput) =>
      invoke<Project>("project_create", { input, parentDir }),
    update: (id: string, input: UpdateProjectInput) =>
      invoke<Project>("project_update", { id, input }),
    remove: (id: string) => invoke<void>("project_delete", { id }),
  },
  settings: {
    getAll: () => invoke<Record<string, string>>("settings_get"),
    set: (key: string, value: string) =>
      invoke<void>("setting_set", { key, value }),
  },
};
