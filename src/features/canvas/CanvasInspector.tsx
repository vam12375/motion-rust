import { TimelineAction } from "./WorkflowControls";
import { useContext } from "react";
import type { Node } from "@xyflow/react";
import { ASPECT_RATIOS } from "../../shared/bridge/types";
import type { Asset } from "../../shared/bridge/assets";
import { useAssetThumbnail } from "../../shared/ui/AssetThumbnail";
import type { ProviderInfo } from "../../shared/bridge/jobs";
import { Button } from "../../shared/ui/Button";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { CanvasIcon, CheckIcon, TrashIcon } from "../../shared/ui/icons";
import {
  CanvasAssetsContext,
  NODE_COLOR_OPTIONS,
  NODE_TEMPLATES,
  nodeColorDotClass,
  nodeIconClass,
  nodeKindOf,
  numberOf,
  textOf,
} from "./nodeMeta";

type FlowNode = Node<Record<string, unknown>, string>;

interface InspectorProps {
  node: FlowNode | null;
  nodeCount: number;
  selectionCount: number;
  edgeCount: number;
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
      aria-pressed={active}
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
  nodeCount,
  selectionCount,
  edgeCount,
  providers,
  onPatch,
  onDelete,
  onFocusHistory,
}: InspectorProps) {
  const assetsById = useContext(CanvasAssetsContext);
  if (!node) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="flex h-14 items-center gap-2 border-b border-line px-5 text-sm font-semibold">
          <CanvasIcon className="size-4 text-accent" />画布概览
        </div>
        <dl className="mx-5 grid grid-cols-2 border-b border-line py-5">
          <div>
            <dt className="text-xs text-fg-subtle">节点</dt>
            <dd className="num mt-1 text-xl font-semibold">{nodeCount.toLocaleString()}</dd>
          </div>
          <div className="border-l border-line pl-4">
            <dt className="text-xs text-fg-subtle">连线</dt>
            <dd className="num mt-1 text-xl font-semibold">{edgeCount.toLocaleString()}</dd>
          </div>
        </dl>
        <div className="px-5 py-5">
          <h3 className="text-[13px] font-semibold text-fg">{selectionCount > 1 ? `已选中 ${selectionCount} 个节点` : "节点属性"}</h3>
          <p className="mt-2 text-xs leading-5 text-fg-muted">{selectionCount > 1
            ? "拖动选区可同时移动节点。保存为工作流后，可在其他画布复用选中的节点和连线。"
            : "选中节点后，可以在这里修改内容、调整生成参数或查看历史结果。"}</p>
          <dl className="mt-6 space-y-3 text-xs text-fg-muted">
            {[["添加节点", "双击空白处"], ["框选工具", "M"], ["节点吸附", "S"], ["临时关闭吸附", "Alt + 拖动"],
              ["平移画布", "拖动空白处"], ["缩放画布", "滚轮或触控板"], ["撤销操作", "⌘ / Ctrl + Z"]].map(([label, action]) => (
              <div key={label} className="flex items-center justify-between gap-2">
                <dt>{label}</dt>
                <dd className="rounded-md border border-line bg-base px-1.5 py-0.5 text-[11px] text-fg-subtle">{action}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    );
  }

  const data = node.data;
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
  const selectedAsset = assetsById.get(textOf(data.assetId));
  const template = NODE_TEMPLATES[kind];
  const TemplateIcon = template.icon;
  const models = providers.flatMap((provider) =>
    provider.models.map((model) => ({ providerId: provider.id, providerName: provider.displayName, model })),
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
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <span className={nodeIconClass(kind)}><TemplateIcon className="size-4" /></span>
        <h3 className="text-sm font-semibold text-fg">{template.label}</h3>
        <span className="ml-auto text-xs text-fg-subtle">节点属性</span>
      </div>

      <div key={node.id} className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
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

            {kind === "imageGen" ? (
              <Field label="生图模型">
                <input
                  className="input text-xs"
                  value={textOf(data.model)}
                  placeholder="使用设置中的默认模型"
                  onChange={(event) => onPatch(node.id, { model: event.target.value })}
                />
              </Field>
            ) : (
            <Field label="服务商 / 模型">
              <Select
                aria-label="服务商 / 模型"
                value={currentProvider + "::" + currentModel}
                placeholder="请选择视频供应商"
                options={[
                  { value: "::", label: "跟随视频默认设置", description: providers[0]?.displayName },
                  ...(!hasCurrentModel && currentProvider ? [{ value: currentProvider + "::" + currentModel, label: "原模型已不可用", disabled: true }] : []),
                  ...models.map((entry) => ({
                    value: entry.providerId + "::" + entry.model.id,
                    label: entry.model.label,
                    description: entry.providerName,
                  })),
                ]}
                onChange={(next) => {
                  const entry = models.find((item) => item.providerId + "::" + item.model.id === next);
                  onPatch(node.id, { providerId: entry?.providerId ?? "", model: entry?.model.id ?? "" });
                }}
              />
            </Field>

            )}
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

        {selectedAsset && <TimelineAction projectId={selectedAsset.projectId} ids={[selectedAsset.id]} />}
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
                    onPatch(node.id, { protocol: next, providerId: "", model: "" })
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
                        aria-pressed={active}
                        onClick={() =>
                          onPatch(node.id, {
                            prompt: entryPrompt,
                            providerId: textOf(item.providerId),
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
        <fieldset className="border-t border-line pt-4">
          <legend className="sr-only">颜色标签</legend>
          <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
            颜色标签
            <span className="text-fg-subtle">{NODE_COLOR_OPTIONS.find((option) => option.key === color)?.label}</span>
          </div>
          <div className="mt-2 flex gap-2">
            {NODE_COLOR_OPTIONS.map((option) => {
              const active = color === option.key;
              return (
                <button
                  key={option.key || "none"}
                  type="button"
                  aria-label={`颜色 ${option.label}`}
                  aria-pressed={active}
                  title={option.label}
                  onClick={() => onPatch(node.id, { color: option.key || null })}
                  className={`flex size-7 cursor-pointer items-center justify-center rounded-full border transition-colors ${
                    active ? "border-fg-muted" : "border-transparent hover:border-line-strong"
                  }`}
                >
                  <span className={`flex size-5 items-center justify-center rounded-full text-panel ${nodeColorDotClass(option.key)}`}>
                    {active ? <CheckIcon className="size-3.5" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>
      </div>

      <div className="border-t border-line p-3">
        <Button
          variant="ghost"
          size="sm"
          className="w-full text-danger hover:bg-danger/10 hover:text-danger"
          onClick={() => onDelete(node.id)}
        >
          <TrashIcon className="h-3.5 w-3.5" />
          删除节点
        </Button>
      </div>
    </div>
  );
}
