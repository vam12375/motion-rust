import type { Asset } from "./assets";
import { invoke, listen } from "./runtime";

export interface GatewayPublicConfig {
  baseUrl: string;
  textModelOpenai: string;
  textModelAnthropic: string;
  imageModel: string;
  videoModel: string;
  videoResolution: string;
  videoApi: string;
  hasKey: boolean;
  keyHint: string | null;
}

export interface GatewayConfigInput {
  baseUrl: string;
  textModelOpenai?: string | null;
  textModelAnthropic?: string | null;
  imageModel?: string | null;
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
  getConfig: () => invoke<GatewayPublicConfig>("gateway_get_config"),
  setConfig: (input: GatewayConfigInput) =>
    invoke<GatewayPublicConfig>("gateway_set_config", { input }),
  fetchModels: () => invoke<GatewayModelOption[]>("gateway_fetch_models"),
  testText: (protocol: "openai" | "anthropic", model?: string, prompt?: string) =>
    invoke<GatewayTextResult>("gateway_test_text", {
      protocol,
      model: model ?? null,
      prompt: prompt ?? null,
    }),
  generateImage: (projectId: string, input: ImageGenInput) =>
    invoke<Asset[]>("gateway_generate_image", { projectId, input }),
  onImageProgress: (handler: (event: ImageProgressEvent) => void) =>
    listen<ImageProgressEvent>("gateway-image-progress", handler),
};
