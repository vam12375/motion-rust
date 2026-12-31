import type { CanvasChangedPayload } from "../../shared/bridge/canvas";

/** 保持编辑器中的节点与队列回填一致，避免下次保存时覆盖生成历史。 */
export function withGenerationResult(
  data: Record<string, unknown>, { assetId, name }: Pick<CanvasChangedPayload, "assetId" | "name">,
) {
  const history = Array.isArray(data.history) ? data.history : [];
  const existing = history.find((item) => item?.assetId === assetId);
  return {
    ...data,
    assetId,
    name,
    history: [
      ...history.filter((item) => item?.assetId !== assetId),
      { assetId, name, createdAt: existing?.createdAt ?? new Date().toISOString() },
    ].slice(-8),
  };
}
