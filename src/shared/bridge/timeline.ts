import type { UnlistenFn } from "@tauri-apps/api/event";
import { invoke, listen } from "./runtime";

export interface TimelineSettings {
  width: number;
  height: number;
  fps: number;
}

export interface TimelineClip {
  id: string;
  projectId: string;
  assetId: string | null;
  track: "video" | "audio" | "text" | string;
  startTime: number;
  duration: number;
  trimStart: number;
  transition: "none" | "fade" | string;
  transitionDuration: number;
  textContent: string | null;
  label: string;
  orderIndex: number;
  assetName?: string | null;
  assetKind?: string | null;
  assetRelativePath?: string | null;
  assetAbsolutePath?: string | null;
  assetDuration?: number | null;
}

export interface TimelineLoad {
  settings: TimelineSettings;
  clips: TimelineClip[];
}

export interface ExportOptions {
  name: string;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
}

export interface ExportRecord {
  id: string;
  projectId: string;
  name: string;
  relativePath: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
  absolutePath: string;
}

export interface ExportProgress {
  exportId: string;
  progress: number;
  stage: string;
}

export const timelineApi = {
  load: (projectId: string) => invoke<TimelineLoad>("timeline_load", { projectId }),
  save: (projectId: string, input: TimelineLoad) =>
    invoke<TimelineLoad>("timeline_save", { projectId, input }),
  export: (projectId: string, options: ExportOptions) =>
    invoke<ExportRecord>("timeline_export", { projectId, options }),
  exportsList: (projectId: string) =>
    invoke<ExportRecord[]>("exports_list", { projectId }),
};

export function onExportProgress(
  handler: (payload: ExportProgress) => void,
): Promise<UnlistenFn> {
  return listen<ExportProgress>("export-progress", (payload) => handler(payload));
}
