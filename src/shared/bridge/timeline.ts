import type { UnlistenFn } from "@tauri-apps/api/event";
import { invoke, listen } from "./runtime";

export interface TimelineSettings {
  width: number;
  height: number;
  fps: number;
}

export const VIDEO_LAYERS = 4;
export const TRANSITIONS = [
  { value: "none", label: "无" },
  { value: "fade", label: "淡入" },
  { value: "fadeOut", label: "淡出" },
];
export const VIDEO_TRANSITIONS = [
  ...TRANSITIONS,
  { value: "slideLeft", label: "向左滑入" },
  { value: "slideRight", label: "向右滑入" },
  { value: "rise", label: "上移入场" },
  { value: "zoomIn", label: "渐显放大" },
];

/** 时间相对于片段起点。位置是画幅宽高的偏移比例，缩放为倍率。 */
export interface Keyframe {
  time: number;
  value: number;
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
  volumeKeyframes?: Keyframe[];
  opacityKeyframes?: Keyframe[];
  videoLayer?: number;
  xKeyframes?: Keyframe[];
  yKeyframes?: Keyframe[];
  scaleKeyframes?: Keyframe[];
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

// 切换页面时仍可能在写入最后一次编辑。按项目串行保存，确保画布和素材库追加前读到最新快照。
const saves = new Map<string, Promise<TimelineLoad>>();

function save(projectId: string, input: TimelineLoad) {
  const write = () => invoke<TimelineLoad>("timeline_save", { projectId, input });
  const previous = saves.get(projectId);
  const pending = previous ? previous.then(write, write) : write();
  saves.set(projectId, pending);
  const clear = () => { if (saves.get(projectId) === pending) saves.delete(projectId); };
  void pending.then(clear, clear);
  return pending;
}

export const timelineApi = {
  load: async (projectId: string) => {
    await saves.get(projectId);
    return invoke<TimelineLoad>("timeline_load", { projectId });
  },
  save,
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
