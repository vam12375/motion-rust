import { useContext } from "react";
import { useAssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { GroupIcon } from "../../shared/ui/icons";
import {
  CanvasAssetsContext, NODE_KINDS, NODE_TEMPLATES, nodeColorClass, nodeColorDotClass,
  nodeIconClass, nodeKindOf, numberOf, textOf,
} from "./nodeMeta";
import { useAppStore } from "../../app/store";
import { RunBadge } from "./WorkflowControls";
import { useRuns } from "./runWorkflow";
import { Handle, Position, type NodeProps, type NodeTypes } from "@xyflow/react";

export function WorkbenchNode({ id, data, selected }: NodeProps) {
  const canvasId = useAppStore((app) => app.canvasId);
  const step = useRuns((runs) => canvasId ? runs[canvasId]?.steps.find((item) => item.id === id) : undefined);
  const kind = nodeKindOf(data);
  const template = NODE_TEMPLATES[kind];
  const Icon = template.icon;
  const assets = useContext(CanvasAssetsContext);
  const assetId = textOf(data.assetId);
  const asset = assetId ? assets.get(assetId) : undefined;
  const thumbnail = useAssetThumbnail(asset);
  let title = "";
  let body = "";

  switch (kind) {
    case "text":
      body = textOf(data.text).trim() || "在右侧编辑文本内容";
      break;
    case "character":
    case "scene":
      title = textOf(data.name).trim() || `未命名${template.label}`;
      body = textOf(data.description).trim();
      break;
    case "shot":
      title = textOf(data.name).trim() || "未命名镜头";
      body = textOf(data.prompt).trim() || textOf(data.description).trim();
      break;
    case "image":
    case "video":
      title = asset?.name || textOf(data.name).trim() || "未选择素材";
      break;
    case "imageGen":
      body = textOf(data.prompt).trim() || "填写提示词生成图片";
      break;
    case "videoGen":
      body = textOf(data.prompt).trim() || "填写提示词生成视频";
      break;
    case "textGen":
      body =
        textOf(data.result).trim() ||
        textOf(data.prompt).trim() ||
        "填写提示词生成文本";
      break;
    case "group":
      title = textOf(data.label).trim() || "分组";
      break;
  }

  const meta =
    kind === "videoGen"
      ? `${textOf(data.model) || "默认模型"} · ${numberOf(data.durationSeconds, 5)}s · ${textOf(data.aspectRatio) || "16:9"}`
      : kind === "imageGen"
        ? textOf(data.model) || "默认模型"
        : kind === "textGen"
          ? `${textOf(data.protocol) || "openai"} · ${textOf(data.model) || "默认模型"}`
          : null;

  const color = textOf(data.color);

  if (kind === "group" && data.container) {
    return (
      <div
        className={`h-full w-full rounded-2xl border-2 border-dashed px-3 py-2 transition-colors ${
          selected
            ? "border-accent bg-accent/[0.04]"
            : color
              ? nodeColorClass(color)
              : "border-line-strong bg-base/25 hover:border-accent/40"
        }`}
      >
        <div className="flex items-center gap-2 text-xs font-medium text-fg-muted">
          <GroupIcon className="h-3.5 w-3.5 text-accent" />
          <span className="truncate">{textOf(data.label) || "分组"}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative w-[220px] rounded-xl border p-3 text-left shadow-[var(--canvas-shadow)] transition-[border-color,box-shadow] duration-150 ${
        selected
          ? "border-accent bg-panel ring-2 ring-accent/25"
          : `bg-panel ${nodeColorClass(color)}`
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
      />
      <div className="flex items-center gap-2">
        <span className={nodeIconClass(kind)}>
          <Icon className="h-3.5 w-3.5" />
        </span>
        <span className="text-[13px] font-semibold text-fg">
          {template.label}
        </span>
        <RunBadge step={step} />
        {color ? (
          <span
            className={`ml-auto h-2 w-2 shrink-0 rounded-full ${nodeColorDotClass(color)}`}
            title="颜色标签"
          />
        ) : null}
      </div>

      {title ? (
        <div className="mt-2 truncate text-sm font-medium text-fg">{title}</div>
      ) : null}

      {thumbnail ? (
        <div className="relative mt-2 overflow-hidden rounded-lg border border-line bg-base">
          <img
            src={thumbnail}
            alt={asset?.name ?? title}
            className="h-24 w-full object-cover"
            draggable={false}
          />
          {kind === "video" || kind === "videoGen" ? (
            <span className="num absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
              {asset && asset.mediaInfo.duration > 0
                ? `${asset.mediaInfo.duration.toFixed(1)}s`
                : "视频"}
            </span>
          ) : null}
        </div>
      ) : null}

      {body ? (
        <div className="mt-2 line-clamp-3 text-xs leading-relaxed text-fg-muted [overflow-wrap:anywhere]">
          {body}
        </div>
      ) : null}

      {meta ? (
        <div className="meta-text mt-2.5 truncate border-t border-line pt-2 text-fg-subtle">
          {meta}
        </div>
      ) : null}

      <Handle
        type="source"
        position={Position.Right}
      />
    </div>
  );
}

export const nodeTypes: NodeTypes = Object.fromEntries(
  NODE_KINDS.map((kind) => [kind, WorkbenchNode]),
);
