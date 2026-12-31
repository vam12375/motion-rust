import type { UnlistenFn } from "@tauri-apps/api/event";
import { invoke, listen } from "./runtime";

export interface ModelCapability {
  id: string;
  label: string;
  durations: number[];
  aspectRatios: string[];
  supportsImageToVideo: boolean;
  supportsReferences: boolean;
  pricePerJob: number | null;
}

export interface ProviderInfo {
  id: string;
  displayName: string;
  description: string;
  models: ModelCapability[];
  concurrency: number;
  isMock: boolean;
}

export interface Job {
  id: string;
  sourceJobId: string | null;
  canRetry: boolean;
  projectId: string;
  batchId: string | null;
  shotId: string | null;
  canvasNodeId: string | null;
  providerId: string;
  model: string;
  prompt: string;
  negativePrompt: string;
  params: Record<string, unknown>;
  status: string;
  progress: number;
  remoteTaskId: string | null;
  outputPath: string | null;
  outputAssetId: string | null;
  errorType: string | null;
  errorMessage: string | null;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface JobAttempt {
  id: string;
  jobId: string;
  attemptNo: number;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  providerJobId: string | null;
  errorType: string | null;
  errorMessage: string | null;
  responseSummary: string | null;
  outputPath: string | null;
}

export interface JobDetail {
  job: Job;
  attempts: JobAttempt[];
}

export interface QueueStatus {
  paused: boolean;
  active: number;
  queued: number;
}

export const jobsApi = {
  providers: () => invoke<ProviderInfo[]>("providers_list"),
  list: (projectId: string) => invoke<Job[]>("jobs_list", { projectId }),
  detail: (id: string) => invoke<JobDetail>("job_detail", { id }),
  cancel: (id: string) => invoke<Job>("job_cancel", { id }),
  retry: (id: string) => invoke<Job>("job_retry", { id }),
  regenerate: (id: string) => invoke<Job>("job_regenerate", { id }),
  reconcile: (id: string, remoteTaskId: string | null, confirmedNotAccepted: boolean) =>
    invoke<Job>("job_reconcile", { id, remoteTaskId, confirmedNotAccepted }),
  pause: (paused: boolean) => invoke<QueueStatus>("queue_pause", { paused }),
  status: () => invoke<QueueStatus>("queue_status"),
};

export interface JobsChangedPayload {
  projectId: string;
}

export function onJobsChanged(
  handler: (payload: JobsChangedPayload) => void,
): Promise<UnlistenFn> {
  return listen<JobsChangedPayload>("jobs-changed", (payload) => handler(payload));
}

export function onQueueChanged(handler: (payload: QueueStatus) => void): Promise<UnlistenFn> {
  return listen<QueueStatus>("queue-changed", (payload) => handler(payload));
}
