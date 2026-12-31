export const ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:3", "21:9"] as const;

export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const DEFAULT_ASPECT_RATIO: AspectRatio = "16:9";

export interface Project {
  id: string;
  name: string;
  aspectRatio: string;
  rootDir: string;
  coverAssetId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectInput {
  name: string;
  aspectRatio: string;
  parentDir?: string;
}

export interface UpdateProjectInput {
  name: string;
  aspectRatio: string;
}

export interface AppInfo {
  version: string;
  dataDir: string;
  projectsDir: string;
}

export function isAspectRatio(value: string | undefined): value is AspectRatio {
  return value !== undefined && (ASPECT_RATIOS as readonly string[]).includes(value);
}

/** 将 "16:9" 之类的画幅转换为 CSS aspect-ratio 数值。 */
export function aspectRatioValue(ratio: string): number {
  const [w, h] = ratio.split(":").map(Number);
  if (!w || !h) return 16 / 9;
  return w / h;
}

export interface AppDiagnostics {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string | null;
}
