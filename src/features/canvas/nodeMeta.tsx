import { createContext, useContext, type ComponentType } from "react";
import { Handle, Position, type NodeProps, type NodeTypes } from "@xyflow/react";
import type { Asset } from "../../shared/bridge/assets";
import { useAssetThumbnail } from "../../shared/ui/AssetThumbnail";
import {
  ClapperIcon,
  FrameIcon,
  GroupIcon,
  ImageIcon,
  SparklesIcon,
  TypeIcon,
  UserIcon,
  VideoIcon,
} from "../../shared/ui/icons";

/** 画布节点通过 Context 访问素材库，用于展示真实缩略图。 */
export const CanvasAssetsContext = createContext<Map<string, Asset>>(new Map());

export const NODE_COLOR_OPTIONS = [
  { key: "", label: "默认" },
  { key: "accent", label: "琥珀" },
  { key: "cool", label: "冷蓝" },
  { key: "success", label: "翠绿" },
  { key: "danger", label: "赤红" },
] as const;

export type NodeColorKey = (typeof NODE_COLOR_OPTIONS)[number]["key"];

export function nodeColorClass(color: string): string {
  switch (color) {
    case "accent":
      return "border-accent/70 bg-accent/[0.05]";
    case "cool":
      return "border-cool/70 bg-cool/[0.06]";
    case "success":
      return "border-success/70 bg-success/[0.06]";
    case "danger":
      return "border-danger/70 bg-danger/[0.06]";
    default:
      return "border-line-strong hover:border-accent/40";
  }
}

export function nodeColorDotClass(color: string): string {
  switch (color) {
    case "accent":
      return "bg-accent";
    case "cool":
      return "bg-cool";
    case "success":
      return "bg-success";
    case "danger":
      return "bg-danger";
    default:
      return "bg-fg-subtle/40";
  }
}

export type NodeKind =
  | "text"
  | "image"
  | "video"
  | "character"
  | "scene"
  | "shot"
  | "imageGen"
  | "videoGen"
  | "textGen"
  | "group";

export interface NodeTemplate {
  kind: NodeKind;
  label: string;
  icon: ComponentType<{ className?: string }>;
  defaults: Record<string, unknown>;
}

export const NODE_TEMPLATES: Record<NodeKind, NodeTemplate> = {
  text: {
    kind: "text",
    label: "文本",
    icon: TypeIcon,
    defaults: { text: "" },
  },
  image: {
    kind: "image",
    label: "图片素材",
    icon: ImageIcon,
    defaults: { assetId: null, name: "" },
  },
  video: {
    kind: "video",
    label: "视频素材",
    icon: VideoIcon,
    defaults: { assetId: null, name: "" },
  },
  character: {
    kind: "character",
    label: "角色",
    icon: UserIcon,
    defaults: { name: "", description: "" },
  },
  scene: {
    kind: "scene",
    label: "场景",
    icon: ClapperIcon,
    defaults: { name: "", description: "" },
  },
  shot: {
    kind: "shot",
    label: "镜头",
    icon: FrameIcon,
    defaults: { name: "", description: "", prompt: "" },
  },
  imageGen: {
    kind: "imageGen",
    label: "图片生成",
    icon: SparklesIcon,
    defaults: { prompt: "", providerId: "", model: "" },
  },
  videoGen: {
    kind: "videoGen",
    label: "视频生成",
    icon: VideoIcon,
    defaults: {
      prompt: "",
      negativePrompt: "",
      providerId: "",
      model: "",
      durationSeconds: 5,
      aspectRatio: "16:9",
    },
  },
  textGen: {
    kind: "textGen",
    label: "AI 文本",
    icon: SparklesIcon,
    defaults: { prompt: "", protocol: "openai", model: "", result: "" },
  },
  group: {
    kind: "group",
    label: "分组",
    icon: GroupIcon,
    defaults: { label: "分组" },
  },
};

export const NODE_KINDS = Object.keys(NODE_TEMPLATES) as NodeKind[];

export function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function numberOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function nodeKindOf(data: Record<string, unknown>): NodeKind {
  const kind = textOf(data.kind);
  return kind in NODE_TEMPLATES ? (kind as NodeKind) : "text";
}

export function WorkbenchNode({ data, selected }: NodeProps) {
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
      title = "AI 文本";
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
      ? `${textOf(data.model) || "未选择模型"} · ${numberOf(data.durationSeconds, 5)}s · ${textOf(data.aspectRatio) || "16:9"}`
      : kind === "imageGen"
        ? textOf(data.model) || "未选择模型"
        : kind === "textGen"
          ? `${textOf(data.protocol) || "openai"} · ${textOf(data.model) || "未选择模型"}`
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
        <div className="flex items-center gap-2 font-mono text-[10px] tracking-[0.08em] text-fg-subtle">
          <GroupIcon className="h-3.5 w-3.5 text-accent" />
          <span className="truncate">{textOf(data.label) || "分组"}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative w-[220px] rounded-xl border px-3.5 py-3 text-left shadow-[0_12px_32px_-18px_rgba(0,0,0,0.65)] transition-[border-color,box-shadow] duration-200 ${
        selected
          ? "border-accent bg-panel ring-2 ring-accent/20"
          : `bg-panel ${nodeColorClass(color)}`
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2.5 !w-2.5 !rounded-full !border-2 !border-panel !bg-accent"
      />
      <div className="flex items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-accent/10 text-accent">
          <Icon className="h-3.5 w-3.5" />
        </span>
        <span className="font-mono text-[10px] tracking-[0.08em] text-fg-subtle">
          {template.label}
        </span>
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

      {(kind === "image" ||
        kind === "video" ||
        kind === "imageGen" ||
        kind === "videoGen") &&
        thumbnail
        ? (() => {
            return (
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
            );
          })()
        : null}

      {body ? (
        <div
          className={`${title ? "mt-1" : "mt-2"} line-clamp-3 text-xs leading-relaxed ${
            kind === "text" ? "text-fg-muted" : "text-fg-muted"
          }`}
        >
          {body}
        </div>
      ) : null}

      {meta ? (
        <div className="meta-text mt-2.5 border-t border-line pt-2 text-fg-subtle">
          {meta}
        </div>
      ) : null}

      <Handle
        type="source"
        position={Position.Right}
        className="!h-2.5 !w-2.5 !rounded-full !border-2 !border-panel !bg-accent"
      />
    </div>
  );
}

export const nodeTypes: NodeTypes = Object.fromEntries(
  NODE_KINDS.map((kind) => [kind, WorkbenchNode]),
);
