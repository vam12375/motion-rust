import { createContext, type ComponentType } from "react";
import type { Asset } from "../../shared/bridge/assets";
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
  { key: "accent", label: "靛蓝" },
  { key: "cool", label: "冷蓝" },
  { key: "success", label: "翠绿" },
  { key: "danger", label: "赤红" },
] as const;

export type NodeColorKey = (typeof NODE_COLOR_OPTIONS)[number]["key"];

export function nodeColorClass(color: string): string {
  switch (color) {
    case "accent":
      return "border-accent/70";
    case "cool":
      return "border-cool/70";
    case "success":
      return "border-success/70";
    case "danger":
      return "border-danger/70";
    default:
      return "border-line hover:border-accent/50";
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

export function nodeIconClass(kind: NodeKind): string {
  const tone = kind.endsWith("Gen")
    ? "bg-accent/10 text-accent"
    : kind === "image" || kind === "video"
      ? "bg-success/10 text-success"
      : kind === "text" || kind === "group"
        ? "bg-elevated text-fg-muted"
        : "bg-cool/10 text-cool";
  return `inline-flex size-6 shrink-0 items-center justify-center rounded-md ${tone}`;
}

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
    defaults: { prompt: "", providerId: "", model: "", size: "1024x1024" },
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
    defaults: { prompt: "", providerId: "", protocol: "openai", model: "", result: "" },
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
