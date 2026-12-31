import { invoke } from "./runtime";
import type { Job } from "./jobs";

export interface BatchParams {
  durationSeconds: number;
  aspectRatio: string;
}

export interface PromptLine {
  prompt: string;
  copies: number;
  shotId?: string | null;
  negativePrompt?: string;
  durationSeconds?: number | null;
  /** 来自画布 videoGen 节点时传入，生成结果会回填到该节点。 */
  canvasNodeId?: string | null;
  referenceAssetId?: string | null;
}

export interface BatchCreateInput {
  name: string;
  providerId?: string | null;
  model?: string | null;
  promptLines: PromptLine[];
  params: BatchParams;
  maxJobs?: number | null;
  costLimit?: number | null;
}

export interface ShotsBatchInput {
  name: string;
  shotIds: string[];
  providerId?: string | null;
  model?: string | null;
  maxJobs?: number | null;
  costLimit?: number | null;
}

export interface Batch {
  id: string;
  projectId: string;
  name: string;
  providerId: string;
  model: string;
  params: Record<string, unknown>;
  totalJobs: number;
  maxJobs: number | null;
  costLimit: number | null;
  estimatedCost: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface BatchCounts {
  queued: number;
  active: number;
  succeeded: number;
  failed: number;
  canceled: number;
  unknown: number;
  retryable: number;
}

export interface BatchSummary extends Batch {
  counts: BatchCounts;
}

export interface BatchDetail extends Batch {
  counts: BatchCounts;
  jobs: Job[];
}

export const batchApi = {
  list: (projectId: string) => invoke<BatchSummary[]>("batches_list", { projectId }),
  detail: (id: string) => invoke<BatchDetail>("batch_detail", { id }),
  create: (projectId: string, input: BatchCreateInput) =>
    invoke<BatchDetail>("batch_create", { projectId, input }),
  createFromShots: (projectId: string, input: ShotsBatchInput) =>
    invoke<BatchDetail>("batch_create_from_shots", { projectId, input }),
  cancel: (id: string) => invoke<BatchDetail>("batch_cancel", { id }),
  retryFailed: (id: string) => invoke<BatchDetail>("batch_retry_failed", { id }),
  remove: (id: string) => invoke<void>("batch_delete", { id }),
};
