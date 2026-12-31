import type { Section } from "./store";

export interface SectionMeta {
  id: Section;
  label: string;
  title: string;
}

export const SECTIONS: SectionMeta[] = [
  { id: "canvas", label: "画布", title: "画布库" },
  { id: "storyboard", label: "分镜", title: "分镜与镜头表" },
  { id: "batch", label: "批量生成", title: "批量视频生成" },
  { id: "jobs", label: "任务", title: "任务中心" },
  { id: "assets", label: "素材", title: "素材库" },
  { id: "timeline", label: "时间线", title: "时间线" },
];
