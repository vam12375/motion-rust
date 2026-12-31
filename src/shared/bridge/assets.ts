import type { UnlistenFn } from "@tauri-apps/api/event";
import { invoke, listen, pickFiles } from "./runtime";

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  hasAudio: boolean;
}

export interface Asset {
  id: string;
  projectId: string;
  name: string;
  kind: string;
  relativePath: string;
  contentHash: string;
  thumbnailPath: string | null;
  mediaInfo: MediaInfo;
  tags: string[];
  groupName?: string;
  favorite?: boolean;
  source: string;
  jobId: string | null;
  createdAt: string;
  updatedAt: string;
  absolutePath: string;
  thumbnailDataUrl: string | null;
}

export interface UpdateAssetInput {
  name: string;
  tags: string[];
}

export const assetsApi = {
  list: (projectId: string) => invoke<Asset[]>("assets_list", { projectId }),
  import: (projectId: string, sourcePaths: (string | File)[]) =>
    invoke<Asset[]>("assets_import", { projectId, sourcePaths }),
  update: (id: string, input: UpdateAssetInput) =>
    invoke<Asset>("asset_update", { id, input }),
  organize: (projectId: string, ids: string[], changes: { groupName?: string; favorite?: boolean }) =>
    invoke<void>("assets_organize", { projectId, ids, ...changes }),
  remove: (id: string) => invoke<void>("asset_delete", { id }),
  thumbnail: (id: string) => invoke<string | null>("asset_thumbnail", { id }),
  /** 桌面端由 FFmpeg 流式解码，每秒 100 个峰值。 */
  waveform: (id: string) => invoke<number[]>("asset_waveform", { id }),
};

const thumbnailCache = new Map<string, string | null>();
const thumbnailPending = new Map<string, Promise<string | null>>();

export function cachedAssetThumbnail(id: string): string | null | undefined {
  return thumbnailCache.get(id);
}

export function rememberAssetThumbnail(id: string, url: string | null): void {
  if (url) thumbnailCache.set(id, url);
}

/** 按需加载素材缩略图（带内存缓存与并发去重）；列表接口不再携带 Base64 缩略图。 */
export function loadAssetThumbnail(id: string): Promise<string | null> {
  const cached = thumbnailCache.get(id);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = thumbnailPending.get(id);
  if (pending) return pending;
  const request = assetsApi
    .thumbnail(id)
    .then((url) => {
      const value = url ?? null;
      thumbnailCache.set(id, value);
      thumbnailPending.delete(id);
      return value;
    })
    .catch(() => {
      thumbnailPending.delete(id);
      return null;
    });
  thumbnailPending.set(id, request);
  return request;
}

/** 桌面端返回系统路径，浏览器模式保留 File 供本地解码。 */
export async function pickMediaFiles(): Promise<(string | File)[]> {
  return pickFiles([
    {
      name: "媒体文件",
      extensions: ["mp4", "mov", "webm", "mkv", "m4v", "jpg", "jpeg", "png", "webp", "mp3", "wav", "m4a", "aac"],
    },
  ]);
}

/** 仅当素材库内容发生变化（导入、生成完成、导出完成、编辑、删除）时触发。 */
export function onAssetsChanged(
  projectId: string,
  handler: () => void,
): Promise<UnlistenFn> {
  return listen<{ projectId: string }>("assets-changed", (payload) => {
    if (payload.projectId === projectId) handler();
  });
}
