import type { CanvasGraph } from "../../shared/bridge/canvas";
import { LayersIcon, PlusIcon } from "../../shared/ui/icons";
import { Button } from "../../shared/ui/Button";
import { NODE_TEMPLATES, type NodeKind } from "./nodeMeta";

interface TemplateNode {
  type: NodeKind;
  fields: Record<string, string>;
}

export interface CanvasTemplate {
  name: string;
  tone: string;
  steps: TemplateNode[];
}

export const templates: CanvasTemplate[] = [
  {
    name: "图生短片", tone: "text-accent",
    steps: [
      { type: "textGen", fields: { prompt: "用一句中文描写晨雾中驶向山谷的红色列车，只输出画面描述。" } },
      { type: "imageGen", fields: { prompt: "电影剧照，自然光，远景构图。", size: "1280x720" } },
      { type: "videoGen", fields: { prompt: "跟随列车缓慢向前，晨雾逐渐散开。" } },
    ],
  },
  {
    name: "故事构思", tone: "text-accent",
    steps: [
      { type: "text", fields: { text: "故事起点：一封迟到十年的信，带她回到山间小镇。" } },
      { type: "textGen", fields: { prompt: "以一封迟到十年的信为线索，为山间小镇写一段三幕式短片大纲。" } },
      { type: "shot", fields: { name: "开场", description: "特写信封上的旧邮戳，切至山间远景。" } },
    ],
  },
  {
    name: "角色设计", tone: "text-success",
    steps: [
      { type: "character", fields: { name: "旅人", description: "深色短发，橙红色外套，背着旧帆布包。" } },
      { type: "imageGen", fields: { prompt: "深色短发的旅人，橙红色外套，旧帆布包，全身人物设定图，自然光。" } },
      { type: "image", fields: {} },
    ],
  },
  {
    name: "镜头预演", tone: "text-cool",
    steps: [
      { type: "scene", fields: { name: "山间湖畔", description: "傍晚，远山映在湖面，岸边的树影逐渐变长。" } },
      { type: "shot", fields: { name: "镜头 01", description: "从湖面倒影缓慢上摇至山脊。" } },
      { type: "videoGen", fields: { prompt: "傍晚山间湖畔，从湖面倒影缓慢上摇至山脊，远处飞鸟掠过落日。" } },
    ],
  },
];

/** 仅写入可编辑的节点与参考关系，不会触发任何生成调用。 */
export function templateGraph(template: CanvasTemplate, aspectRatio: string, canvasId: string): CanvasGraph {
  const nodes = template.steps.map(({ type, fields }, index) => ({
    id: `n-${canvasId}-${index}`,
    type,
    position: { x: index * 328, y: 0 },
    data: {
      ...NODE_TEMPLATES[type].defaults,
      ...fields,
      ...(type === "videoGen" ? { aspectRatio } : {}),
    },
  }));
  return {
    nodes,
    edges: nodes.slice(1).map((node, i) => ({
      id: `e-${canvasId}-${i}`, source: nodes[i].id, target: node.id, edgeType: "reference",
    })),
  };
}

export function CanvasTemplates({ disabled, onCreate, onLibrary }: {
  disabled: boolean;
  onCreate: (template: CanvasTemplate) => void;
  onLibrary: () => void;
}) {
  return (
    <section aria-label="画布模板" className="mb-7">
      <div className="mb-4 flex items-center gap-3">
        <h2 className="text-lg font-semibold">从模板开始</h2>
        <span className="text-xs text-fg-subtle">创建独立画布，不会自动生成或计费</span>
        <Button className="ml-auto" size="sm" onClick={onLibrary} disabled={disabled}>
          <LayersIcon className="size-4" />工作流模板库
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
        {templates.map((template) => (
          <button key={template.name} type="button" disabled={disabled}
            onClick={() => onCreate(template)} aria-label={`用${template.name}模板创建画布`}
            className="surface group flex min-w-0 cursor-pointer flex-col overflow-hidden transition-[box-shadow,border-color] hover:border-accent/40 hover:shadow-[var(--shadow-card-hover)] disabled:cursor-wait">
            <div className={`grid-paper flex h-24 w-full items-center justify-center border-b border-line bg-current/5 ${template.tone}`}>
              {template.steps.map(({ type }, i) => {
                const Icon = NODE_TEMPLATES[type].icon;
                return (
                  <span key={type} className="flex items-center">
                    {i > 0 && <span className="relative h-px w-[clamp(20px,2.8vw,46px)] bg-current/50 before:absolute before:-top-0.5 before:left-0 before:size-1.5 before:rounded-full before:bg-current after:absolute after:top-0 after:right-0 after:size-1.5 after:-translate-y-1/2 after:rotate-45 after:border-t after:border-r" />}
                    <span className={`flex items-center justify-center rounded-xl border shadow-xs transition-transform group-hover:-translate-y-0.5 ${i === 1 ? "size-12 border-current/40 bg-raised" : "size-10 border-line bg-panel"}`}>
                      <Icon className={i === 1 ? "size-6" : "size-5"} />
                    </span>
                  </span>
                );
              })}
            </div>
            <span className="flex w-full items-center justify-between gap-1 p-3.5 text-left xl:px-4">
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{template.name}</span>
                <span className="mt-1 block truncate text-xs text-fg-subtle">{template.steps.map(({ type }) => NODE_TEMPLATES[type].label).join(" → ")}</span>
              </span>
              <PlusIcon className="size-4 shrink-0 text-fg-subtle group-hover:text-accent" />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
