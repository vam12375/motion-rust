import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "../../app/store";
import { usePageCommands } from "../../app/pageCommands";
import { canvasApi, type CanvasSummary } from "../../shared/bridge/canvas";
import { errorMessage, formatDateTime } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { SearchInput, ViewSwitch, type LibraryView } from "../../shared/ui/LibraryControls";
import { LibraryItem, LibraryItems } from "../../shared/ui/LibraryItem";
import { PlusIcon } from "../../shared/ui/icons";
import { dismissRun, useRuns } from "./runWorkflow";
import { CanvasPreview } from "./CanvasPreview";
import { CanvasTemplates, templateGraph, type CanvasTemplate } from "./CanvasTemplates";
import { openWorkflowLibrary, WorkflowLibrary } from "./WorkflowLibrary";
import { instantiateWorkflow, type Workflow } from "./workflows";

type EditAction = { mode: "rename" | "delete"; canvas: CanvasSummary };

export function CanvasHome() {
  const project = useAppStore((s) => s.currentProject);
  const setCanvasId = useAppStore((s) => s.setCanvasId);
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<EditAction | null>(null);
  const [name, setName] = useState("");
  const [view, setView] = useState<LibraryView>("grid");
  const [query, setQuery] = useState("");
  const projectId = project?.id;
  const runs = useRuns();

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      setCanvases(await canvasApi.list(projectId));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void reload(); }, [reload]);

  async function create(template?: CanvasTemplate | Workflow) {
    if (!project || busy) return;
    setBusy(true);
    setError("");
    try {
      const names = new Set(canvases.map((c) => c.name));
      let index = template ? 1 : names.size + 1;
      const base = template?.name ?? "画布";
      while (names.has(`${base} ${index}`)) index++;
      const canvas = await canvasApi.create(project.id, `${base} ${index}`);
      if (template) {
        const graph = "graph" in template ? instantiateWorkflow(template.graph) : templateGraph(template, project.aspectRatio, canvas.id);
        await canvasApi.save(canvas.id, graph);
      }
      const state = useAppStore.getState();
      if (state.currentProject?.id === project.id && state.section === "canvas" && !state.canvasId) {
        setCanvasId(canvas.id);
      }
    } catch (err) {
      setError(errorMessage(err));
      await reload();
      if (template && "graph" in template) throw err;
    } finally {
      setBusy(false);
    }
  }

  function closeDialog() {
    if (busy) return;
    setEdit(null);
    setError("");
  }

  async function submit() {
    if (!edit || busy) return;
    setError("");
    setBusy(true);
    try {
      if (edit.mode === "delete") {
        if (useRuns.getState()[edit.canvas.id]?.active) throw new Error("工作流正在运行，请等待完成后再删除画布");
        await canvasApi.remove(edit.canvas.id);
        dismissRun(edit.canvas.id);
      } else if (name.trim() && name.trim() !== edit.canvas.name) {
        await canvasApi.rename(edit.canvas.id, name.trim());
        setQuery("");
      }
      setEdit(null);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const visible = canvases.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));
  const deleting = edit?.mode === "delete";
  usePageCommands([
    { label: "新建画布", Icon: PlusIcon, disabled: busy || loading, run: () => void create() },
  ]);
  const alert = error && <p role="alert" className="my-3 break-all rounded-lg bg-danger/10 p-3 text-xs text-danger">{error}</p>;
  return (
    <div className="mx-auto max-w-[1600px] px-5 py-6 xl:px-7">
      <CanvasTemplates disabled={busy || loading} onCreate={create} onLibrary={openWorkflowLibrary} />
      <WorkflowLibrary creating disabled={busy || loading} onUse={create} />
      <section aria-label="我的画布">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold">我的画布 <span className="num rounded-md bg-elevated px-2 text-xs leading-5 text-fg-muted">{canvases.length}</span></h2>
          <div className="flex items-center gap-3">
            <SearchInput value={query} onChange={setQuery} placeholder="搜索画布" />
            <ViewSwitch value={view} onChange={setView} />
            <Button variant="primary" disabled={busy || loading} onClick={() => void create()}>
              <PlusIcon className="size-4" />新建画布
            </Button>
          </div>
        </div>
        {!edit && alert}
        {loading ? <p role="status" className="py-14 text-center text-sm text-fg-subtle">正在载入画布…</p> : visible.length ? (
          <LibraryItems view={view}>
            {visible.map((canvas) => (
              <LibraryItem
                key={canvas.id} name={canvas.name} kind="画布" view={view}
                badge={canvas.nodeCount ? `${canvas.nodeCount} 节点 · ${canvas.edgeCount} 连线` : "空白画布"}
                meta={runs[canvas.id]?.active ? "工作流运行中" : formatDateTime(canvas.updatedAt)} preview={<CanvasPreview canvas={canvas} />}
                onOpen={() => setCanvasId(canvas.id)} canDelete={canvases.length > 1}
                onEdit={() => { setError(""); setEdit({ mode: "rename", canvas }); setName(canvas.name); }}
                onDelete={() => { setError(""); setEdit({ mode: "delete", canvas }); }}
              />
            ))}
          </LibraryItems>
        ) : (
          <div className="py-14 text-center text-sm text-fg-muted">
            {query ? <>没有找到匹配的画布 <Button variant="ghost" size="sm" onClick={() => setQuery("")}>显示全部</Button></> :
              error ? <Button onClick={() => { setError(""); void reload(); }}>重新加载</Button> : "还没有画布，请新建画布或选择模板。"}
          </div>
        )}
      </section>
      <Dialog
        open={!!edit} title={deleting ? "删除画布" : "重命名画布"} onClose={closeDialog}
        footer={<>
          <Button variant="ghost" disabled={busy} onClick={closeDialog}>取消</Button>
          <Button type="submit" form="canvas-edit" variant={deleting ? "danger" : "primary"} disabled={busy || (!deleting && !name.trim())}>
            {busy ? "处理中…" : deleting ? "删除画布" : "保存"}
          </Button>
        </>}
      >
        <form id="canvas-edit" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          {deleting ? <p className="break-all text-sm leading-relaxed text-fg-muted">
            将永久删除「{edit.canvas.name}」及其中的 {edit.canvas.nodeCount} 个节点和 {edit.canvas.edgeCount} 条连线。已有素材和生成任务会保留。
          </p> : <Field label="画布名称">
            <input autoFocus onFocus={(event) => event.target.select()} className="input" value={name} maxLength={60}
              placeholder="例如：第一幕 · 雨夜开场" onChange={(event) => setName(event.target.value)} />
          </Field>}
          {alert}
        </form>
      </Dialog>
    </div>
  );
}
