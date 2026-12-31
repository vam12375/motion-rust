import { invoke } from "./runtime";

export interface Scene {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
}

export interface Shot {
  id: string;
  projectId: string;
  sceneId: string | null;
  title: string;
  prompt: string;
  negativePrompt: string;
  durationSeconds: number;
  aspectRatio: string;
  model: string;
  status: string;
  outputAssetId: string | null;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
}

export interface Storyboard {
  scenes: Scene[];
  shots: Shot[];
}

export interface SceneInput {
  title: string;
  summary?: string;
}

export interface ShotInput {
  sceneId?: string | null;
  title: string;
  prompt: string;
  negativePrompt?: string;
  durationSeconds: number;
  aspectRatio: string;
  model: string;
  status?: string | null;
  orderIndex?: number | null;
}

export const storyboardApi = {
  load: (projectId: string) =>
    invoke<Storyboard>("storyboard_load", { projectId }),
  createScene: (projectId: string, input: SceneInput) =>
    invoke<Scene>("scene_create", { projectId, input }),
  updateScene: (id: string, input: SceneInput) =>
    invoke<Scene>("scene_update", { id, input }),
  deleteScene: (id: string) => invoke<void>("scene_delete", { id }),
  createShot: (projectId: string, input: ShotInput) =>
    invoke<Shot>("shot_create", { projectId, input }),
  updateShot: (id: string, input: ShotInput) =>
    invoke<Shot>("shot_update", { id, input }),
  deleteShot: (id: string) => invoke<void>("shot_delete", { id }),
  importShots: (projectId: string, format: "csv" | "json", content: string) =>
    invoke<Shot[]>("shots_import", { projectId, format, content }),
  exportShots: (projectId: string, format: "csv" | "json") =>
    invoke<string>("shots_export", { projectId, format }),
};
