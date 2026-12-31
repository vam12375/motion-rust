import { useContext } from "react";
import type { Node } from "@xyflow/react";
import { ASPECT_RATIOS } from "../../shared/bridge/types";
import type { Asset } from "../../shared/bridge/assets";
import { useAssetThumbnail } from "../../shared/ui/AssetThumbnail";
import type { ProviderInfo } from "../../shared/bridge/jobs";
import { Button } from "../../shared/ui/Button";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { TrashIcon } from "../../shared/ui/icons";
import {
  CanvasAssetsContext,
  NODE_COLOR_OPTIONS,
  NODE_TEMPLATES,
  nodeColorDotClass,
  nodeKindOf,
  numberOf,
  textOf,
} from "./nodeMeta";

type FlowNode = Node<Record<string, unknown>, string>;

interface InspectorProps {
  node: FlowNode | null;
  assets: Asset[];
  providers: ProviderInfo[];
  onPatch: (id: string, patch: Record<string, unknown>) => void;
  onDelete: (id: string) => void;
  onFocusHistory: () => void;
}

function HistoryThumbButton({
  asset,
  name,
  active,
  onSelect,
}: {
  asset: Asset | undefined;
  name: string;
  active: boolean;
  onSelect: () => void;
}) {
  const url = useAssetThumbnail(asset ?? null);
  return (
    <button
      type="button"
      title={name}
      onClick={onSelect}
      className={`relative h-14 w-20 shrink-0 overflow-hidden rounded-md border ${
        active
          ? "border-accent ring-2 ring-accent/20"
          : "border-line hover:border-accent/50"
      }`}
    >
      {url ? (
        <img src={url} alt={name} className="h-full w-full object-cover" />
      ) : (
        <span className="flex h-full items-center justify-center bg-base px-1 text-[11px] text-fg-subtle">
          {name.slice(0, 8)}
        </span>
      )}
    </button>
  );
}

export function CanvasInspector({
  node,
  assets,
  providers,
  onPatch,
  onDelete,
  onFocusHistory,
}: InspectorProps) {
  if (!node) {
    return (
      <div className="flex h-full flex-col justify-between p-5">
        <div>
          <div className="eyebrow">Inspector</div>
          <h3 className="mt-2 text-sm font-semibold text-fg">节点属性</h3>
          <p className="mt-2 text-xs leading-relaxed text-fg-muted">
            选中画布上的任意节点，在这里编辑文本、提示词、角色设定或生成参数。
          </p>
          <div className="mt-5 space-y-2 rounded-xl border border-line bg-base/50 p-3.5 text-[11px] leading-relaxed text-fg-subtle">
            <div>拖拽空白处平移 · 滚轮缩放</div>
            <div>从节点右侧圆点拖出连线表达参考关系</div>
            <div>⌘/Ctrl + Z 撤销 · ⇧⌘/Ctrl + Z 重做</div>
            <div>Delete 删除选中 · ⌘/Ctrl + C / V 复制粘贴</div>
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          画布会自动保存，节点只描述创作意图；生成时的参数会记录为独立的任务快照。
        </p>
      </div>
    );
  }

  const data = node.data;
  const assetsById = useContext(CanvasAssetsContext);
  const kind = nodeKindOf(data);
  const color = textOf(data.color);
  const historyItems =
    kind === "imageGen" || kind === "videoGen"
      ? (Array.isArray(data.history) ? data.history : [])
          .filter(
            (item): item is Record<string, unknown> =>
              typeof item === "object" && item !== null && typeof (item as Record<string, unknown>).assetId === "string",
          )
          .slice(-8)
      : [];
  const textHistory =
    kind === "textGen"
      ? (Array.isArray(data.history) ? data.history : [])
          .filter(
            (item): item is Record<string, unknown> =>
              typeof item === "object" &&
              item !== null &&
              typeof (item as Record<string, unknown>).result === "string",
          )
          .slice(-8)
      : [];
  const template = NODE_TEMPLATES[kind];
  const TemplateIcon = template.icon;
  const models = providers.flatMap((provider) =>
    provider.models.map((model) => ({ providerId: provider.id, model })),
  );
  const currentProvider = textOf(data.providerId);
  const currentModel = textOf(data.model);
  const modelEntry =
    models.find(
      (entry) =>
        entry.providerId === currentProvider && entry.model.id === currentModel,
    ) ?? models[0];
  const hasCurrentModel = models.some(
    (entry) =>
      entry.providerId === currentProvider && entry.model.id === currentModel,
  );
  const durations = modelEntry?.model.durations ?? [3, 5, 8, 10];
  const ratios = modelEntry?.model.aspectRatios ?? [...ASPECT_RATIOS];

  return (
    <div
      className="flex h-full flex-col"
      onFocusCapture={onFocusHistory}
    >
      <div className="border-b border-line p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="eyebrow">Inspector</div>
          <span className="meta-text text-fg-subtle">
            {node.id.slice(0, 8)}
          </span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <TemplateIcon className="h-4 w-4 text-accent" />
          <h3 className="text-sm font-semibold text-fg">{template.label}</h3>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        {kind === "text" ? (
          <Field label="文本内容">
            <textarea
              className="textarea"
              rows={8}
              value={textOf(data.text)}
              placeholder="记录创意、故事梗概或提示词草稿…"
              onChange={(event) => onPatch(node.id, { text: event.target.value })}
            />
          </Field>
        ) : null}

        {kind === "character" || kind === "scene" || kind === "shot" ? (
          <>
            <Field label="名称">
              <input
                className="input"
                value={textOf(data.name)}
                placeholder={kind === "shot" ? "镜头 1" : `例如：${template.label}名称`}
                onChange={(event) => onPatch(node.id, { name: event.target.value })}
              />
            </Field>
            {kind !== "shot" ? (
              <Field label="描述 / 设定">
                <textarea
                  className="textarea"
                  rows={6}
                  value={textOf(data.description)}
                  placeholder={
                    kind === "character"
                      ? "外貌、服装、性格等一致性参考…"
                      : "时间、地点、光线与氛围…"
                  }
                  onChange={(event) =>
                    onPatch(node.id, { description: event.target.value })
                  }
                />
              </Field>
            ) : (
              <>
                <Field label="镜头描述">
                  <textarea
                    className="textarea"
                    rows={3}
                    value={textOf(data.description)}
                    placeholder="画面构图、运动与氛围…"
                    onChange={(event) =>
                      onPatch(node.id, { description: event.target.value })
                    }
                  />
                </Field>
                <Field label="提示词">
                  <textarea
                    className="textarea"
                    rows={4}
                    value={textOf(data.prompt)}
                    placeholder="用于生成的提示词…"
                    onChange={(event) =>
                      onPatch(node.id, { prompt: event.target.value })
                    }
                  />
                </Field>
              </>
            )}
          </>
        ) : null}

        {kind === "image" || kind === "video" ? (
          <>
            <Field
              label={kind === "image" ? "关联图片素材" : "关联视频素材"}
              description="素材库暂无对应类型素材时，可先到「素材」页面导入或通过生成任务产出。"
            >
              <Select
                aria-label={kind === "image" ? "关联图片素材" : "关联视频素材"}
                value={textOf(data.assetId)}
                options={[
                  { value: "", label: "未选择素材" },
                  ...assets
                    .filter((asset) =>
                      kind === "image"
                        ? asset.kind === "image"
                        : asset.kind === "video",
                    )
                    .map((asset) => ({ value: asset.id, label: asset.name })),
                ]}
                onChange={(next) => {
                  const asset = assets.find((item) => item.id === next);
                  onPatch(node.id, {
                    assetId: next || null,
                    name: asset?.name ?? "",
                  });
                }}
              />
            </Field>
          </>
        ) : null}

        {kind === "imageGen" || kind === "videoGen" ? (
          <>
            <Field label="提示词">
              <textarea
                className="textarea"
                rows={5}
                value={textOf(data.prompt)}
                placeholder={
                  kind === "videoGen"
                    ? "例如：夜晚霓虹街道，镜头缓慢推进，电影感光影…"
                    : "例如：电影感概念场景，暖色钨丝灯…"
                }
                onChange={(event) => onPatch(node.id, { prompt: event.target.value })}
              />
            </Field>

            <Field label="服务商 / 模型">
              <Select
                aria-label="服务商 / 模型"
                value={
                  hasCurrentModel
                    ? `${currentProvider}::${currentModel}`
                    : models.length > 0
                      ? `${models[0].providerId}::${models[0].model.id}`
                      : ""
                }
                placeholder="请先在「设置」配置模型服务商"
                options={[
                  ...(!hasCurrentModel && currentProvider && currentModel
                    ? [
                        {
                          value: `${currentProvider}::${currentModel}`,
                          label: `${currentModel}（未配置）`,
                        },
                      ]
                    : []),
                  ...models.map((entry) => ({
                    value: `${entry.providerId}::${entry.model.id}`,
                    label: entry.model.label,
                    description: entry.model.id,
                  })),
                ]}
                onChange={(next) => {
                  if (!next) return;
                  const [providerId, model] = next.split("::");
                  onPatch(node.id, { providerId, model });
                }}
              />
            </Field>

            {kind === "videoGen" ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="时长">
                    <Select
                      aria-label="时长"
                      value={String(numberOf(data.durationSeconds, 5))}
                      options={durations.map((duration) => ({
                        value: String(duration),
                        label: `${duration} 秒`,
                      }))}
                      onChange={(next) =>
                        onPatch(node.id, {
                          durationSeconds: Number(next),
                        })
                      }
                    />
                  </Field>
                  <Field label="画幅">
                    <Select
                      aria-label="画幅"
                      value={textOf(data.aspectRatio) || "16:9"}
                      options={ratios.map((ratio) => ({ value: ratio, label: ratio }))}
                      onChange={(next) => onPatch(node.id, { aspectRatio: next })}
                    />
                  </Field>
                </div>
                <Field label="负向提示词">
                  <input
                    className="input"
                    value={textOf(data.negativePrompt)}
                    placeholder="可选：模糊、畸变、水印…"
                    onChange={(event) =>
                      onPatch(node.id, { negativePrompt: event.target.value })
                    }
                  />
                </Field>
              </>
            ) : null}
          </>
        ) : null}

        <Field label="颜色标签">
          <div className="flex flex-wrap gap-1.5">
            {NODE_COLOR_OPTIONS.map((option) => {
              const active = color === option.key;
              return (
                <button
                  key={option.key || "none"}
                  type="button"
                  aria-label={`颜色 ${option.label}`}
                  aria-pressed={active}
                  title={option.label}
                  onClick={() =>
                    onPatch(node.id, { color: option.key === "" ? null : option.key })
                  }
                  className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] transition-colors ${
                    active
                      ? "border-accent/70 bg-accent/10 text-accent"
                      : "border-line bg-base/60 text-fg-muted hover:border-line-strong hover:text-fg"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${nodeColorDotClass(option.key)}`}
                  />
                  {option.label}
                </button>
              );
            })}
          </div>
        </Field>

        {historyItems.length > 0 ? (
          <Field label={`生成历史（${historyItems.length}）`}>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {historyItems.map((item, index) => {
                const assetId = String(item.assetId);
                const name =
                  typeof item.name === "string" ? item.name : assetId.slice(0, 8);
                return (
                  <HistoryThumbButton
                    key={`${assetId}-${index}`}
                    asset={assetsById.get(assetId)}
                    name={name}
                    active={assetId === textOf(data.assetId)}
                    onSelect={() => onPatch(node.id, { assetId, name })}
                  />
                );
              })}
            </div>
          </Field>
        ) : null}

        {kind === "textGen" ? (
          <>
            <Field label="提示词">
              <textarea
                className="textarea"
                rows={6}
                value={textOf(data.prompt)}
                placeholder="例如：写一段 15 秒短片的分镜脚本…"
                onChange={(event) => onPatch(node.id, { prompt: event.target.value })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="文本接口">
                <Select
                  aria-label="文本接口"
                  value={textOf(data.protocol) === "anthropic" ? "anthropic" : "openai"}
                  options={[
                    { value: "openai", label: "OpenAI 兼容" },
                    { value: "anthropic", label: "Anthropic 兼容" },
                  ]}
                  onChange={(next) =>
                    onPatch(node.id, { protocol: next, model: "" })
                  }
                />
              </Field>
              <Field label="模型">
                <input
                  className="input font-mono text-xs"
                  value={textOf(data.model)}
                  placeholder="在设置中配置"
                  onChange={(event) => onPatch(node.id, { model: event.target.value })}
                />
              </Field>
            </div>
            {textOf(data.result) ? (
              <Field label="生成结果">
                <textarea
                  className="textarea"
                  rows={8}
                  readOnly
                  value={textOf(data.result)}
                />
              </Field>
            ) : null}
            {textHistory.length > 0 ? (
              <Field label={`生成历史（${textHistory.length}）`}>
                <div className="space-y-1.5">
                  {textHistory.map((item, index) => {
                    const result = String(item.result ?? "");
                    const entryPrompt =
                      typeof item.prompt === "string" ? item.prompt : "";
                    const active =
                      result === textOf(data.result) &&
                      entryPrompt === textOf(data.prompt);
                    return (
                      <button
                        key={`${index}-${entryPrompt.slice(0, 12)}`}
                        type="button"
                        title={result}
                        onClick={() =>
                          onPatch(node.id, {
                            prompt: entryPrompt,
                            result,
                            protocol:
                              typeof item.protocol === "string"
                                ? item.protocol
                                : textOf(data.protocol),
                            model:
                              typeof item.model === "string"
                                ? item.model
                                : textOf(data.model),
                          })
                        }
                        className={`w-full cursor-pointer rounded-lg border px-2.5 py-2 text-left text-[11px] leading-relaxed ${
                          active
                            ? "border-accent/70 bg-accent/10 text-fg"
                            : "border-line bg-base/50 text-fg-muted hover:border-line-strong hover:text-fg"
                        }`}
                      >
                        <div className="line-clamp-2">{result}</div>
                        <div className="meta-text mt-1 text-fg-subtle">
                          {String(item.model ?? "")} ·{" "}
                          {String(item.createdAt ?? "")
                            .slice(0, 19)
                            .replace("T", " ")}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </Field>
            ) : null}
          </>
        ) : null}

        {kind === "group" ? (
          <Field label="分组名称">
            <input
              className="input"
              value={textOf(data.label)}
              placeholder="例如：第一幕"
              onChange={(event) => onPatch(node.id, { label: event.target.value })}
            />
          </Field>
        ) : null}
      </div>

      <div className="border-t border-line p-4">
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-danger hover:bg-danger/10 hover:text-danger"
          onClick={() => onDelete(node.id)}
        >
          <TrashIcon className="h-3.5 w-3.5" />
          删除节点
        </Button>
      </div>
    </div>
  );
}
