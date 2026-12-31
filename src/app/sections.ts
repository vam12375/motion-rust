import type { Section } from "./store";

export interface SectionMeta {
  id: Section;
  label: string;
  title: string;
  englishTitle: string;
}

export const SECTIONS: SectionMeta[] = [
  { id: "canvas", label: "画布", title: "无限画布", englishTitle: "Canvas" },
  { id: "storyboard", label: "分镜", title: "分镜与镜头表", englishTitle: "Storyboard" },
  { id: "batch", label: "批量生成", title: "批量视频生成", englishTitle: "Batch" },
  { id: "jobs", label: "任务", title: "任务中心", englishTitle: "Jobs" },
  { id: "assets", label: "素材", title: "素材库", englishTitle: "Library" },
  { id: "timeline", label: "时间线", title: "时间线", englishTitle: "Timeline" },
];
