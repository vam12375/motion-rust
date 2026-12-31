import { useEffect, useRef, useState } from "react";
import { usePageCommands } from "../../app/pageCommands";
import { useAppStore } from "../../app/store";
import { assetsApi } from "../../shared/bridge/assets";
import { canvasApi, type CanvasGraph } from "../../shared/bridge/canvas";
import { gatewayApi, type GatewayDirectory } from "../../shared/bridge/gateway";
import { jobsApi } from "../../shared/bridge/jobs";
import { timelineApi } from "../../shared/bridge/timeline";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { PlayIcon, TimelineIcon, XIcon } from "../../shared/ui/icons";
import { createMediaClip } from "../timeline/clips";
import { buildPlan, stepInput, type Plan } from "./executionPlan";
import { NODE_TEMPLATES, type NodeKind } from "./nodeMeta";
import { checkJobs, dismissRun, startRun, stopRun, subscribeEditor, useRuns, type OutputListener, type RunStep } from "./runWorkflow";

const states = {
  waiting: ["等待", "bg-elevated text-fg-muted"], running: ["运行中", "bg-accent/10 text-accent"],
  succeeded: ["已完成", "bg-success/10 text-success"], failed: ["失败", "bg-danger/10 text-danger"],
  skipped: ["已跳过", "bg-elevated text-fg-subtle"],
};

export function RunBadge({ step }: { step?: RunStep }) {
  if (!step) return null;
  const [label, style] = states[step.state];
  return <span className={"ml-auto flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium " + style}
    title={step.provider + " · " + step.model + " · " + step.detail}>
    {step.state === "running" && <span className="pulse-soft size-1.5 rounded-full bg-current" />}{label}
  </span>;
}

export function TimelineAction({ projectId, ids, label = "加入时间线并剪辑" }: { projectId: string; ids: string[]; label?: string }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function append() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const [timeline, assets] = await Promise.all([timelineApi.load(projectId), assetsApi.list(projectId)]);
      const clips = [...timeline.clips];
      for (const id of ids) {
        const asset = assets.find((entry) => entry.id === id);
        if (!asset) throw new Error("素材已移除，请重新选择");
        clips.push(createMediaClip(asset, clips));
      }
      await timelineApi.save(projectId, { ...timeline, clips });
      const app = useAppStore.getState();
      if (app.currentProject?.id === projectId) app.setSection("timeline");
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }
  return <div>
    <Button size="sm" className="w-full" disabled={busy} onClick={() => void append()}><TimelineIcon className="size-4" />{label}</Button>
    {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
  </div>;
}

interface Options {
  canvasId: string;
  projectId: string;
  selection: string[];
  // 只有普通画布允许全图运行。大图通过后端按选区读取上游。
  snapshot?: () => Promise<CanvasGraph>;
  onOutput: OutputListener;
}

export function useWorkflow({ canvasId, projectId, selection, snapshot, onOutput }: Options) {
  const [directory, setDirectory] = useState<GatewayDirectory>();
  const [dialog, setDialog] = useState(false);
  const [error, setError] = useState("");
  const [plan, setPlan] = useState<Plan>();
  const [loading, setLoading] = useState(false);
  const [limited, setLimited] = useState(false);
  const run = useRuns((runs) => runs[canvasId]);
  const setSection = useAppStore((app) => app.setSection);
  const listener = useRef(onOutput);
  listener.current = onOutput;
  useEffect(() => subscribeEditor(canvasId, (...args) => listener.current(...args)), [canvasId]);
  useEffect(() => {
    void gatewayApi.list().then(setDirectory).catch(() => {});
  }, [canvasId]);

  async function prepare(ids: string[], single: boolean) {
    if (!snapshot && !ids.length) throw new Error("大图模式下请先选择要运行的终点，将自动读取屏幕外的上游节点。");
    const [graph, connections, videos] = await Promise.all([
      snapshot ? snapshot() : canvasApi.workflowInputs(canvasId, ids), gatewayApi.list(), jobsApi.providers(),
    ]);
    setDirectory(connections);
    const prepared = buildPlan(graph, ids, single, connections, videos);
    await checkJobs(projectId, prepared);
    return prepared;
  }

  async function preview(onlySelection = !snapshot) {
    if (loading || run?.active) return;
    setLimited(onlySelection);
    setLoading(true);
    setDialog(true);
    setError("");
    setPlan(undefined);
    try { setPlan(await prepare(onlySelection ? selection : [], false)); }
    catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }
  async function single(id: string) {
    if (loading || run?.active) return;
    setLoading(true);
    try { void startRun(canvasId, projectId, await prepare([id], true)); }
    finally { setLoading(false); }
  }
  usePageCommands([{ label: "运行工作流", Icon: PlayIcon, run: () => void preview(), disabled: loading || run?.active }]);
  const planned = new Set(plan?.steps.map((entry) => entry.node.id));
  const count = run?.steps.filter((item) => item.state === "succeeded").length ?? 0;
  const failed = run?.steps.find((item) => item.state === "failed");
  const running = run?.steps.find((item) => item.state === "running");
  const results = run?.steps.filter((item) => item.assetId) ?? [];
  const videos = results.filter((item) => item.jobId);
  const outputIds = (videos.length ? videos : results).map((item) => item.assetId!);
  const [expanded, setExpanded] = useState(true);
  useEffect(() => {
    if (run && !run.active) setExpanded(true);
  }, [run?.active]);
  const controls = <>
    <Button className="workflow-start" size="sm" variant="primary" title="运行工作流" aria-label="运行工作流"
      disabled={loading || (run?.single && run.active)} onClick={() => run?.active ? setExpanded(!expanded) : void preview()}>
      <PlayIcon className="size-3.5" /><span>{run?.active ? count + "/" + run.steps.length : "运行工作流"}</span>
    </Button>
    {run && !run.single && expanded && <div className="canvas-dock absolute top-full right-0 mt-2 w-72 flex-col items-stretch gap-2 p-3 text-xs" aria-label="工作流进度">
      <div className="flex items-center gap-2" role="status">
        <strong className={failed ? "text-danger" : "text-fg"}>{run.active ? run.stopping ? "正在停止" : "工作流运行中" : failed ? "工作流失败" : count === run.steps.length ? "工作流已完成" : "工作流已停止"}</strong>
        <span className="num text-fg-subtle">{count} / {run.steps.length}</span>
        <button type="button" className="canvas-tool ml-auto size-6" aria-label={run.active ? "收起进度" : "关闭进度"}
          onClick={() => run.active ? setExpanded(false) : dismissRun(canvasId)}><XIcon className="size-4" /></button>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-elevated"><div className="h-full bg-accent" style={{ width: (count / run.steps.length * 100) + "%" }} /></div>
      <div className="max-h-[28vh] divide-y divide-line overflow-y-auto">
        {run.steps.map((item) => <div key={item.id} className="flex items-center gap-2 py-1.5"><span className="truncate" title={item.model}>{item.provider} · {item.model}</span><RunBadge step={item} /></div>)}
      </div>
      {failed && <p className="max-h-24 overflow-y-auto leading-5 wrap-anywhere text-danger" role="alert">{failed.detail}</p>}
      {running && <p className="text-fg-muted">{running.detail}</p>}
      {run.active && <div className="flex items-center justify-between gap-2">
        <button type="button" className="cursor-pointer text-accent" onClick={() => setSection("jobs")}>任务中心 →</button>
        <Button size="sm" disabled={run.stopping} onClick={() => stopRun(canvasId)}>停止后续步骤</Button>
      </div>}
      {!run.active && !!outputIds.length && <TimelineAction projectId={projectId} ids={outputIds} label={"将 " + outputIds.length + (videos.length ? " 个视频" : " 张图片") + "加入时间线"} />}
    </div>}
    <Dialog open={dialog} onClose={() => setDialog(false)} title="运行工作流" widthClass="max-w-lg"
      description="按连线依次执行。每个生成节点调用一次，供应商可能收费。" footer={<>
        <Button variant="ghost" onClick={() => setDialog(false)}>取消</Button>
        {error ? <Button onClick={() => setSection("settings")}>前往设置</Button> :
          <Button disabled={!plan || loading} variant="primary" onClick={() => {
            if (!plan) return;
            setDialog(false);
            setExpanded(true);
            void startRun(canvasId, projectId, plan);
          }}>确认运行{plan && "（" + plan.steps.length + " 步）"}</Button>}
      </>}>
      {snapshot && !!selection.length && <div className="mb-4 flex gap-2">
        {[false, true].map((selected) => <Button key={String(selected)} size="sm" disabled={loading} aria-pressed={limited === selected}
          variant={limited === selected ? "primary" : "secondary"} onClick={() => void preview(selected)}>{selected ? "选中节点及其上游" : "整张画布"}</Button>)}
      </div>}
      {loading && <p role="status" className="text-sm text-fg-muted">正在检查上游和模型配置…</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <ol className="divide-y divide-line">
        {plan?.steps.map((step, i) => {
          const input = stepInput(step, planned);
          return <li key={step.node.id} className="flex gap-3 py-3">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent/10 text-xs font-semibold text-accent">{i + 1}</span>
            <div className="min-w-0 flex-1 text-[13px] leading-5">
              <div className="flex items-center gap-2"><strong>{NODE_TEMPLATES[step.node.type as NodeKind].label}</strong>
                {input.frame && <span className="chip text-accent">上游图片作为首帧</span>}</div>
              <div className="mt-1 break-all text-xs text-accent">{step.providerName} · {step.model}</div>
              <p className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-fg-muted">{input.prompt}</p>
            </div>
          </li>;
        })}
      </ol>
      {plan && <p className="mt-2 text-xs leading-5 text-fg-subtle">本次按以上配置执行。离开画布后仍将继续，请保持应用打开。停止后续步骤不会取消已提交的任务。</p>}
    </Dialog>
  </>;
  return { controls, directory, single, busy: loading || !!run?.active, run };
}
