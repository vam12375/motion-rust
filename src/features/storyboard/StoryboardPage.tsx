import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../app/store";
import { usePageCommands } from "../../app/pageCommands";
import { batchApi } from "../../shared/bridge/batch";
import { jobsApi, type ProviderInfo } from "../../shared/bridge/jobs";
import { storyboardApi, type Scene, type Shot, type Storyboard } from "../../shared/bridge/storyboard";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import {
  ClapperIcon,
  BatchIcon,
  SearchIcon,
  StoryboardIcon,
  DownloadIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
  UploadIcon,
} from "../../shared/ui/icons";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { useJobUpdates } from "../jobs/useJobUpdates";
import { Feedback, ListPlaceholder } from "../jobs/ProductionUI";
import { SearchInput } from "../../shared/ui/LibraryControls";

import {
  SceneDialog,
  ShotDialog,
  ImportDialog,
  ExportDialog,
  type ShotDialogState,
} from "./StoryboardDialogs";
import { ShotTable } from "./ShotTable";

/* ------------------------------ 页面 ------------------------------ */

export function StoryboardPage() {
  const project = useAppStore((state) => state.currentProject);
  const setSection = useAppStore((state) => state.setSection);
  const projectId = project?.id ?? "";
  const defaultAspectRatio = project?.aspectRatio ?? "16:9";

  const [board, setBoard] = useState<Storyboard>({ scenes: [], shots: [] });
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sceneDialog, setSceneDialog] = useState<{ mode: "create" | "edit"; scene?: Scene } | null>(
    null,
  );
  const [shotDialog, setShotDialog] = useState<ShotDialogState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: "scene" | "shot";
    id: string;
    label: string;
  } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const videoModels = providers.flatMap((provider) => provider.models.map((model) => ({
    value: provider.id + "::" + model.id, label: provider.displayName + " · " + model.label, providerId: provider.id, model: model.id,
  })));
  const [batchModel, setBatchModel] = useState("");
  const [batchName, setBatchName] = useState("");
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [sceneFilter, setSceneFilter] = useState("");
  const [query, setQuery] = useState("");

  const resetFilters = () => {
    setQuery("");
    setSceneFilter("");
  };

  const loadRevision = useRef(0);
  const reload = useCallback(
    async (background = false) => {
      if (!projectId) return;
      const revision = ++loadRevision.current;
      try {
        const nextBoard = await storyboardApi.load(projectId);
        if (revision !== loadRevision.current) return;
        setBoard(nextBoard);
        if (!background) setError(null);
      } catch (err) {
        if (revision === loadRevision.current) setError(errorMessage(err));
      } finally {
        if (revision === loadRevision.current) setLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    setLoading(true);
    setSelected(new Set());
    resetFilters();
    let disposed = false;
    void jobsApi
      .providers()
      .then((list) => {
        if (!disposed) setProviders(list);
      })
      .catch(() => {});
    void reload();
    return () => {
      disposed = true;
    };
  }, [reload]);

  // 生成结果落库后，正在查看的分镜表也要显示成片和最终状态。
  const awaitingResults = board.shots.some(
    (shot) => shot.status === "queued" || shot.status === "running",
  );
  const refreshResults = useCallback(() => reload(true), [reload]);
  useJobUpdates(awaitingResults ? projectId : "", refreshResults, 750);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.kind === "scene") {
        await storyboardApi.deleteScene(deleteTarget.id);
        if (sceneFilter === deleteTarget.id) setSceneFilter("");
      } else {
        await storyboardApi.deleteShot(deleteTarget.id);
        setSelected((current) => {
          const next = new Set(current);
          next.delete(deleteTarget.id);
          return next;
        });
      }
      setDeleteTarget(null);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
      setDeleteTarget(null);
    }
  };

  const importShots = async (format: "csv" | "json", content: string) => {
    await storyboardApi.importShots(projectId, format, content);
    resetFilters();
    await reload();
    return true;
  };

  const exportShots = useCallback(
    async (format: "csv" | "json") => {
      try {
        return await storyboardApi.exportShots(projectId, format);
      } catch (err) {
        setError(errorMessage(err));
        return null;
      }
    },
    [projectId],
  );

  const submitBatch = async () => {
    const name = batchName.trim();
    if (!name) {
      setBatchError("请输入批次名称");
      return;
    }
    setBatchSubmitting(true);
    try {
      const choice = videoModels.find((option) => option.value === batchModel);
      await batchApi.createFromShots(projectId, {
        providerId: choice?.providerId,
        model: choice?.model,
        name,
        shotIds: Array.from(selected),
      });
      setBatchOpen(false);
      setSelected(new Set());
      setSection("jobs");
    } catch (err) {
      setBatchError(errorMessage(err));
    } finally {
      setBatchSubmitting(false);
    }
  };

  const selectShots = (shots: Shot[], checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const shot of shots) {
        if (checked) next.add(shot.id);
        else next.delete(shot.id);
      }
      return next;
    });
  };

  // 让每个场景与未分组镜头共用一套过滤、全选与编辑逻辑。
  const groups = useMemo(() => {
    const byScene = new Map(board.scenes.map((scene) => [scene.id, [] as Shot[]]));
    const loose: Shot[] = [];
    for (const shot of board.shots) {
      const group = shot.sceneId ? byScene.get(shot.sceneId) : undefined;
      (group ?? loose).push(shot);
    }
    const list: { scene: Scene | null; shots: Shot[] }[] = board.scenes.map((scene) => ({
      scene,
      shots: byScene.get(scene.id) ?? [],
    }));
    if (loose.length > 0 || sceneFilter === "ungrouped") list.push({ scene: null, shots: loose });
    return list;
  }, [board, sceneFilter]);

  const visibleGroups = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return groups.flatMap(({ scene, shots }) => {
      if (sceneFilter && (scene?.id ?? "ungrouped") !== sceneFilter) return [];
      if (!normalized || scene?.title.toLowerCase().includes(normalized)) return [{ scene, shots }];
      const matches = shots.filter((shot) =>
        [shot.title, shot.prompt, shot.model].some((text) => text.toLowerCase().includes(normalized)),
      );
      return matches.length ? [{ scene, shots: matches }] : [];
    });
  }, [groups, query, sceneFilter]);

  const duration = board.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0);
  const selectedDuration = board.shots.reduce(
    (sum, shot) => sum + (selected.has(shot.id) ? shot.durationSeconds : 0),
    0,
  );
  const createShot = (sceneId: string | null = null) => setShotDialog({ mode: "create", sceneId });
  const empty = board.scenes.length === 0 && board.shots.length === 0;
  usePageCommands([
    { label: "新建镜头", Icon: ClapperIcon, run: () => createShot(sceneFilter && sceneFilter !== "ungrouped" ? sceneFilter : null) },
    { label: "新建场景", Icon: PlusIcon, run: () => setSceneDialog({ mode: "create" }) },
    { label: "导入镜头表", Icon: UploadIcon, run: () => setImportOpen(true) },
    { label: "导出镜头表", Icon: DownloadIcon, disabled: !board.shots.length, run: () => setExportOpen(true) },
  ]);

  return (
    <div className="mx-auto max-w-[1600px] px-5 py-6 xl:px-7">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="num flex items-center gap-3 text-[13px] whitespace-nowrap text-fg-muted">
          <h2 className="text-lg font-semibold text-fg">镜头表</h2>
          <span className="h-3.5 w-px bg-line-strong" aria-hidden="true" />
          <span>{board.scenes.length} 个场景</span>
          <span>{board.shots.length} 个镜头</span>
          <span>{Number(duration.toFixed(2))} 秒</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!empty && (
            <>
              <Button variant="ghost" size="sm" onClick={() => setImportOpen(true)}>
                <UploadIcon className="size-4" />
                导入
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!board.shots.length}
                onClick={() => setExportOpen(true)}
              >
                <DownloadIcon className="size-4" />
                导出
              </Button>
            </>
          )}
          <Button onClick={() => setSceneDialog({ mode: "create" })}>
            <PlusIcon className="size-4" />
            新建场景
          </Button>
          {!empty && (
            <Button
              variant="primary"
              onClick={() => createShot(sceneFilter && sceneFilter !== "ungrouped" ? sceneFilter : null)}
            >
              <PlusIcon className="size-4" />
              新建镜头
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="mt-4">
          <Feedback message={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {loading ? (
        <p role="status" className="py-24 text-center text-sm text-fg-muted">
          正在载入分镜…
        </p>
      ) : empty ? (
        <section className="mt-5 flex min-h-[min(58vh,540px)] items-center justify-center rounded-xl border border-line bg-panel">
          <ListPlaceholder
            icon={<ClapperIcon className="size-6" />}
            title="还没有分镜"
            description="新建一个镜头记录画面和运镜，或导入已有的镜头表。"
          >
            <Button aria-label="导入镜头表" onClick={() => setImportOpen(true)}>
              <UploadIcon className="size-4" /> 导入镜头表
            </Button>
            <Button variant="primary" onClick={() => createShot()}>
              <PlusIcon className="size-4" /> 新建镜头
            </Button>
          </ListPlaceholder>
        </section>
      ) : (
        <>
          <div className="sticky top-0 z-10 flex items-center gap-2 bg-base py-4">
            <SearchInput
              value={query}
              onChange={setQuery}
              className="w-56"
              placeholder="搜索镜头、提示词或模型"
            />
            <div className="w-40">
              <Select
                aria-label="筛选场景"
                className="h-8.5"
                value={sceneFilter}
                options={[
                  { value: "", label: "全部场景" },
                  ...groups.map(({ scene }) => ({
                    value: scene?.id ?? "ungrouped",
                    label: scene?.title ?? "未分组镜头",
                  })),
                ]}
                onChange={setSceneFilter}
              />
            </div>
            <div className="ml-auto flex items-center gap-1.5 text-xs text-fg-muted">
              {selected.size ? (
                <>
                  <span className="num text-accent" role="status">
                    已选择 {selected.size} 个镜头
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
                    取消选择
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setBatchModel("");
                      setBatchName((project?.name ?? "项目").slice(0, 113) + " · 分镜批次");
                      setBatchError(null);
                      setBatchOpen(true);
                    }}
                  >
                    <BatchIcon className="size-4" /> 创建生成批次
                  </Button>
                </>
              ) : (
                <span className="text-fg-subtle">勾选镜头后可批量生成视频</span>
              )}
            </div>
          </div>

          <div className="space-y-4">
            {visibleGroups.length === 0 && (
              <ListPlaceholder
                icon={<SearchIcon className="size-6" />}
                title="没有匹配的镜头"
                description="尝试其他关键词或场景。"
              >
                <Button onClick={resetFilters}>清除筛选</Button>
              </ListPlaceholder>
            )}
            {visibleGroups.map(({ scene, shots }) => {
              return (
                <section
                  key={scene?.id ?? "ungrouped"}
                  className="overflow-hidden rounded-xl border border-line bg-panel"
                >
                  <header className="flex items-center justify-between gap-4 border-b border-line px-4 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <StoryboardIcon className="size-4 shrink-0 text-accent" />
                        <h3 className="truncate text-sm font-semibold text-fg" title={scene?.title}>
                          {scene?.title ?? "未分组镜头"}
                        </h3>
                        <span className="num shrink-0 text-xs text-fg-subtle">
                          {shots.length} 个镜头
                        </span>
                      </div>
                      {scene?.summary && (
                        <p className="mt-1 truncate pl-6 text-xs text-fg-muted" title={scene.summary}>
                          {scene.summary}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button variant="ghost" size="sm" onClick={() => createShot(scene?.id)}>
                        <PlusIcon className="size-3.5" /> 添加镜头
                      </Button>
                      {scene && (
                        <>
                          <span className="mx-1 h-4 w-px bg-line" />
                          <button
                            type="button"
                            title="编辑场景"
                            aria-label="编辑场景"
                            className="icon-button"
                            onClick={() => setSceneDialog({ mode: "edit", scene })}
                          >
                            <PencilIcon className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            title="删除场景"
                            aria-label="删除场景"
                            className="icon-button hover:bg-danger/10 hover:text-danger"
                            onClick={() =>
                              setDeleteTarget({ kind: "scene", id: scene.id, label: scene.title })
                            }
                          >
                            <TrashIcon className="size-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </header>
                  {!shots.length ? (
                    <button
                      type="button"
                      onClick={() => createShot(scene?.id)}
                      className="flex w-full cursor-pointer items-center justify-center gap-2 py-8 text-[13px] text-fg-muted transition-colors hover:bg-accent/5 hover:text-accent"
                    >
                      <PlusIcon className="size-4" /> 为这个场景添加第一个镜头
                    </button>
                  ) : (
                    <ShotTable
                      shots={shots}
                      selected={selected}
                      onSelect={selectShots}
                      onEdit={(shot) => setShotDialog({ mode: "edit", shot })}
                      onDelete={(shot, label) => setDeleteTarget({ kind: "shot", id: shot.id, label })}
                    />
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}

      <SceneDialog
        state={sceneDialog}
        onClose={() => setSceneDialog(null)}
        onSubmit={async (input) => {
          if (!sceneDialog) return false;
          if (sceneDialog.mode === "edit" && sceneDialog.scene) {
            await storyboardApi.updateScene(sceneDialog.scene.id, input);
          } else {
            await storyboardApi.createScene(projectId, input);
            resetFilters();
          }
          await reload();
          return true;
        }}
      />

      <ShotDialog
        state={shotDialog}
        scenes={board.scenes}
        providers={providers}
        defaultAspectRatio={defaultAspectRatio}
        onClose={() => setShotDialog(null)}
        onSubmit={async (input) => {
          if (!shotDialog) return false;
          if (shotDialog.mode === "edit" && shotDialog.shot) {
            await storyboardApi.updateShot(shotDialog.shot.id, input);
          } else {
            await storyboardApi.createShot(projectId, input);
            setQuery("");
          }
          if (sceneFilter && (input.sceneId ?? "ungrouped") !== sceneFilter) setSceneFilter("");
          await reload();
          return true;
        }}
      />

      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} onImport={importShots} />
      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} onExport={exportShots} />

      <Dialog
        open={deleteTarget !== null}
        title={deleteTarget?.kind === "scene" ? "删除场景" : "删除镜头"}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>
              确认删除
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed wrap-anywhere text-fg-muted">
          {deleteTarget?.kind === "scene"
            ? `将删除场景「${deleteTarget?.label}」，其中的镜头会保留并变为未分组。`
            : `将删除镜头「${deleteTarget?.label}」，此操作无法撤销。`}
        </p>
      </Dialog>

      <Dialog
        open={batchOpen}
        title="创建生成批次"
        description="每个镜头按自己的时长和画幅生成一个视频。"
        onClose={() => {
          if (!batchSubmitting) setBatchOpen(false);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setBatchOpen(false)} disabled={batchSubmitting}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => void submitBatch()}
              disabled={batchSubmitting || selected.size === 0}
            >
              {batchSubmitting ? "创建中…" : "创建并加入队列"}
            </Button>
          </>
        }
      >
        <div className="num mb-4 flex items-center gap-3 rounded-lg border border-line bg-base p-3 text-[13px] text-fg-muted">
          <BatchIcon className="size-4 text-accent" />
          <span className="font-medium text-fg">已选 {selected.size} 个镜头</span>
          <span>共 {Number(selectedDuration.toFixed(2))} 秒</span>
          <span className="ml-auto text-accent">{selected.size} 个任务</span>
        </div>
        <Field label="批次名称">
          <input
            maxLength={120}
            autoFocus
            className="input"
            value={batchName}
            onChange={(event) => setBatchName(event.target.value)}
            placeholder="例如：第一幕生成批次"
          />
        </Field>
        <Field label="视频供应商与模型" className="mt-4">
          <Select aria-label="视频供应商与模型" value={batchModel} onChange={setBatchModel} options={[
            { value: "", label: "默认供应商 · 保留各镜头模型" }, ...videoModels,
          ]} />
        </Field>
        <p className="mt-3 text-xs leading-5 text-fg-muted">
          调用模型可能产生费用。任务完成后，视频会自动加入素材库。
        </p>
        {batchOpen && board.shots.some((shot) => selected.has(shot.id) && shot.status === "unknown") && (
          <p className="mt-3 text-xs leading-5 text-danger" role="alert">
            所选镜头中有待确认的任务。创建新批次可能再次计费，建议先到任务中心核对结果。
          </p>
        )}
        {batchError && (
          <div className="mt-3">
            <Feedback message={batchError} />
          </div>
        )}
      </Dialog>
    </div>
  );
}
