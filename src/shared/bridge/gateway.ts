import type { Asset } from "./assets";
import { invoke, listen } from "./runtime";

export interface GatewayRoutes {
  openai: string;
  anthropic: string;
  image: string;
  video: string;
}

export type Capability = keyof GatewayRoutes;
export interface GatewayDirectory {
  providers: GatewayPublicConfig[];
  routes: GatewayRoutes;
}

export const modelFields = {
  openai: "textModelOpenai", anthropic: "textModelAnthropic", image: "imageModel", video: "videoModel",
} as const;

export interface GatewayPublicConfig {
  id: string;
  displayName: string;
  baseUrl: string;
  textModelOpenai: string;
  textModelAnthropic: string;
  imageModel: string;
  imageApi: "async" | "openai";
  videoModel: string;
  videoResolution: string;
  videoApi: string;
  hasKey: boolean;
  keyHint: string | null;
}

export interface GatewayConfigInput {
  id?: string;
  displayName?: string;
  baseUrl: string;
  textModelOpenai?: string | null;
  textModelAnthropic?: string | null;
  imageModel?: string | null;
  imageApi?: "async" | "openai";
  videoModel?: string | null;
  videoResolution?: string | null;
  videoApi?: string | null;
  apiKey?: string | null;
  clearKey?: boolean | null;
}

export interface GatewayModelOption {
  id: string;
  /** text-openai | text-anthropic | image | video */
  kind: string;
}

export interface GatewayTextResult {
  protocol: string;
  model: string;
  reply: string;
  latencyMs: number;
}

export interface ImageProgressEvent {
  requestId?: string | null;
  /** submitting | polling | downloading | saving */
  stage: string;
  message: string;
  taskId?: string | null;
  status?: string | null;
  /** 0..1，服务商返回的生成进度 */
  progress?: number | null;
  downloadedBytes?: number | null;
  totalBytes?: number | null;
  /** 0..100，下载百分比 */
  percent?: number | null;
  elapsedMs?: number;
}

export interface ImageGenInput {
  model?: string | null;
  prompt: string;
  size?: string | null;
  quality?: string | null;
  n?: number | null;
}

export const gatewayApi = {
  list: () => invoke<GatewayDirectory>("gateway_list"),
  setRoutes: (routes: GatewayRoutes) => invoke<void>("gateway_set_routes", { routes }),
  remove: (id: string) => invoke<void>("gateway_delete", { id }),
  getConfig: () => invoke<GatewayPublicConfig>("gateway_get_config"),
  setConfig: (input: GatewayConfigInput) =>
    invoke<GatewayPublicConfig>("gateway_set_config", { input }),
  fetchModels: (providerId?: string) => invoke<GatewayModelOption[]>("gateway_fetch_models", { providerId }),
  testText: (protocol: "openai" | "anthropic", model?: string, prompt?: string, providerId?: string) =>
    invoke<GatewayTextResult>("gateway_test_text", {
      protocol, providerId,
      model: model ?? null,
      prompt: prompt ?? null,
    }),
  generateImage: (projectId: string, input: ImageGenInput, providerId?: string, requestId?: string) =>
    invoke<Asset[]>("gateway_generate_image", { projectId, input, providerId, requestId }),
  onImageProgress: (handler: (event: ImageProgressEvent) => void) =>
    listen<ImageProgressEvent>("gateway-image-progress", handler),
};
