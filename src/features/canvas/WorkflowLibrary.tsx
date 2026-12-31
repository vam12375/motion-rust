import { useState } from "react";
import { create } from "zustand";
import { useAppStore } from "../../app/store";
import type { CanvasGraph } from "../../shared/bridge/canvas";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { SearchInput } from "../../shared/ui/LibraryControls";
import { LayersIcon, PencilIcon, PlusIcon, TrashIcon } from "../../shared/ui/icons";
import { NodeMap } from "./CanvasPreview";
import { templates, templateGraph } from "./CanvasTemplates";
import { nodeBox } from "./SnapGuides";
import { readWorkflows, writeWorkflows, type Workflow } from "./workflows";

// 命令面板可在画布页挂载之前打开模板库。
const useLibrary = create<{ open: boolean; selection?: CanvasGraph }>(() => ({ open: false }));

export function openWorkflowLibrary() {
  const app = useAppStore.getState();
  if (!app.currentProject) return;
  if (app.section !== "canvas") {
    app.setCanvasId(null);
    app.setSection("canvas");
  }
  useLibrary.setState({ open: true, selection: undefined });
}

export function saveAsWorkflow(selection: CanvasGraph) {
  useLibrary.setState({ open: true, selection });
}

function close() {
  useLibrary.setState({ open: false, selection: undefined });
}

type Props = {
  creating?: boolean;
  disabled?: boolean;
  selection?: CanvasGraph;
  onUse: (workflow: Workflow) => Promise<void> | void;
};

export function WorkflowLibrary(props: Props) {
  const { open, selection } = useLibrary();
  return open ? <LibraryDialog {...props} selection={selection} /> : null;
}

function Diagram({ graph }: { graph: CanvasGraph }) {
  return (
    <div className="grid-paper flex h-12 w-24 shrink-0 items-center rounded-md border border-line bg-base" aria-hidden="true">
      <NodeMap points={graph.nodes.slice(0, 100).map((node) => ({ id: node.id, type: node.type, ...nodeBox(node) }))} />
    </div>
  );
}

function summary(graph: CanvasGraph) {
  return graph.nodes.length + " 个节点 · " + graph.edges.length + " 条连线";
}

function LibraryDialog({ creating, selection, onUse, disabled }: Props) {
  const aspectRatio = useAppStore((s) => s.currentProject?.aspectRatio ?? "16:9");
  const [items, setItems] = useState(readWorkflows);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ item: Workflow; remove: boolean } | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const alert = (error || !items) && <p role="alert" className="mt-3 text-xs text-danger">{error || "无法读取本机工作流，请检查本地存储。"}</p>;

  function cancel() {
    if (busy) return;
    setError("");
    if (editing) setEditing(null);
    else close();
  }

  function save() {
    if (!items) return;
    const trimmed = name.trim();
    if (!editing?.remove && !trimmed) return;
    if (!editing?.remove && items.some((item) => item !== editing?.item && item.name === trimmed)) {
      setError("已有同名工作流，请使用其他名称。");
      return;
    }
    const next = selection ? [{ name: trimmed, graph: selection }, ...items] :
      editing?.remove ? items.filter((item) => item !== editing.item) :
      items.map((item) => item === editing?.item ? { ...item, name: trimmed } : item);
    try {
      writeWorkflows(next);
      setItems(next);
      setQuery("");
      cancel();
    } catch {
      setError("写入失败，请检查本机存储空间后重试。");
    }
  }

  async function apply(item: Workflow) {
    if (busy || disabled) return;
    setBusy(true);
    try {
      await onUse(item);
      close();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const graph = selection ?? editing?.item.graph;
  if (graph) {
    const remove = editing?.remove;
    return (
      <Dialog open title={remove ? "删除工作流" : selection ? "保存为工作流" : "重命名工作流"} onClose={cancel}
        footer={<>
          <Button variant="ghost" onClick={cancel}>取消</Button>
          <Button type="submit" form="workflow-form" variant={remove ? "danger" : "primary"} disabled={!items || (!remove && !name.trim())}>
            {remove ? "确认删除" : selection ? "保存工作流" : "保存"}
          </Button>
        </>}>
        <form id="workflow-form" onSubmit={(event) => { event.preventDefault(); save(); }}>
          <div className="mb-4 flex items-center gap-3 text-[13px] text-fg-muted"><Diagram graph={graph} />{summary(graph)}</div>
          {remove ? <p className="text-sm leading-relaxed break-all">确定删除「{editing.item.name}」？已插入画布的节点会保留。</p> :
            <Field label="工作流名称">
              <input autoFocus onFocus={(event) => event.target.select()} className="input" value={name} maxLength={40}
                placeholder="例如：角色设定与镜头预演" onChange={(event) => { setName(event.target.value); setError(""); }} />
            </Field>}
          {selection && <p className="mt-3 text-xs leading-5 text-fg-muted">保存在本机，所有项目均可使用。保留节点内容、参数、分组和内部连线，素材和生成结果需要重新添加。</p>}
          {alert}
        </form>
      </Dialog>
    );
  }

  const action = creating ? "创建画布" : "插入";
  const matches = (item: Workflow) => item.name.toLowerCase().includes(query.trim().toLowerCase());
  const custom = (items ?? []).filter(matches);
  const builtins = templates.map((t) => ({ name: t.name, graph: templateGraph(t, aspectRatio, "preview") })).filter(matches);
  const row = (item: Workflow, editable: boolean) => (
    <div key={item.name} className="flex items-center gap-2 rounded-xl border border-line bg-panel p-2.5">
      <Diagram graph={item.graph} />
      <div className="mx-1 min-w-0 flex-1">
        <h4 className="truncate text-[13px] font-semibold" title={item.name}>{item.name}</h4>
        <p className="mt-1 text-xs text-fg-subtle">{summary(item.graph)}</p>
      </div>
      {editable && <>
        <button className="icon-button" title="重命名" aria-label={"重命名 " + item.name} disabled={busy}
          onClick={() => { setError(""); setEditing({ item, remove: false }); setName(item.name); }}><PencilIcon className="size-4" /></button>
        <button className="icon-button hover:text-danger" title="删除" aria-label={"删除 " + item.name} disabled={busy}
          onClick={() => { setError(""); setEditing({ item, remove: true }); }}><TrashIcon className="size-4" /></button>
      </>}
      <Button size="sm" aria-label={action + " " + item.name} disabled={busy || disabled} onClick={() => void apply(item)}>
        <PlusIcon className="size-3.5" />{action}
      </Button>
    </div>
  );
  return (
    <Dialog open title="工作流模板库" widthClass="max-w-xl" onClose={cancel}
      description={creating ? "从模板创建独立画布，不会自动生成或计费。" : "向当前画布插入一组可编辑节点，不会自动生成或计费。"}>
      <SearchInput value={query} onChange={setQuery} placeholder="搜索工作流" className="w-full" />
      {alert}
      {(custom.length > 0 || !query) && <div className="mt-5 space-y-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold"><LayersIcon className="size-4 text-accent" />我的工作流</h3>
        {custom.map((item) => row(item, true))}
        {!custom.length && items && <p className="rounded-lg bg-base p-3 text-xs text-fg-muted">在画布中选中节点，点击「保存为工作流」即可跨项目复用。</p>}
      </div>}
      {!!builtins.length && <div className="mt-5 space-y-2">
        <h3 className="text-[13px] font-semibold">内置模板</h3>
        {builtins.map((item) => row(item, false))}
      </div>}
      {!builtins.length && !custom.length && <p className="py-8 text-center text-sm text-fg-muted">没有匹配的工作流</p>}
    </Dialog>
  );
}
