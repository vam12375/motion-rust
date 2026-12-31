import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc } from "../../shared/bridge/runtime";
import { useAppStore } from "../../app/store";
import {
  assetsApi,
  onAssetsChanged,
  pickMediaFiles,
  type Asset,
} from "../../shared/bridge/assets";
import { timelineApi, type TimelineClip } from "../../shared/bridge/timeline";
import { errorMessage } from "../../shared/format";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import {
  AssetsIcon,
  FrameIcon,
  MusicIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
  VideoIcon,
} from "../../shared/ui/icons";

const KIND_FILTERS = [
  { key: "all", label: "全部" },
  { key: "video", label: "视频" },
  { key: "image", label: "图片" },
  { key: "audio", label: "音频" },
  { key: "other", label: "其他" },
] as const;

type KindFilter = (typeof KIND_FILTERS)[number]["key"];

function kindIcon(kind: string) {
  if (kind === "video") return VideoIcon;
  if (kind === "image") return FrameIcon;
  if (kind === "audio") return MusicIcon;
  return AssetsIcon;
}

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "—";
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function sourceLabel(source: string): string {
  if (source === "generated") return "生成";
  if (source === "export") return "导出";
  return "导入";
}

function uid(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

function PreviewDialog({
  asset,
  onClose,
}: {
  asset: Asset | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={asset !== null}
      title={asset?.name ?? ""}
      description={asset ? `${sourceLabel(asset.source)} · ${asset.relativePath}` : undefined}
      onClose={onClose}
      widthClass="max-w-3xl"
      footer={
        <Button variant="primary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      {asset ? (
        <div className="overflow-hidden rounded-xl border border-line bg-base">
          {asset.kind === "video" ? (
            <video
              key={asset.id}
              src={convertFileSrc(asset.absolutePath)}
              controls
              className="max-h-[55vh] w-full bg-black"
            />
          ) : asset.kind === "image" ? (
            <img
              src={convertFileSrc(asset.absolutePath)}
              alt={asset.name}
              className="max-h-[55vh] w-full object-contain"
            />
          ) : asset.kind === "audio" ? (
            <div className="flex flex-col items-center gap-4 px-6 py-10">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
                <MusicIcon className="h-7 w-7" />
              </div>
              <audio src={convertFileSrc(asset.absolutePath)} controls className="w-full" />
            </div>
          ) : (
            <div className="px-6 py-10 text-center text-xs text-fg-subtle">
              该类型素材暂不支持预览
            </div>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}

function AssetEditDialog({
  asset,
  onClose,
  onSubmit,
}: {
  asset: Asset | null;
  onClose: () => void;
  onSubmit: (id: string, name: string, tags: string[]) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  const [tags, setTags] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!asset) return;
    setName(asset.name);
    setTags(asset.tags.join(", "));
    setSubmitting(false);
    setLocalError(null);
  }, [asset]);

  const submit = async () => {
    if (!asset) return;
    if (!name.trim()) {
      setLocalError("请输入素材名称");
      return;
    }
    const tagList = tags
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean);
    setSubmitting(true);
    const ok = await onSubmit(asset.id, name.trim(), tagList);
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={asset !== null}
      title="编辑素材"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={submitting}>
            {submitting ? "保存中…" : "保存"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="名称">
          <input
            autoFocus
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="标签（逗号分隔）" description="用逗号分隔多个标签，便于筛选与搜索。">
          <input
            className="input"
            value={tags}
            placeholder="例如：夜景, 开场, 角色参考"
            onChange={(event) => setTags(event.target.value)}
          />
        </Field>
        {localError ? <p className="text-xs text-danger">{localError}</p> : null}
      </div>
    </Dialog>
  );
}

export function AssetsPage() {
  const project = useAppStore((state) => state.currentProject);
  const projectId = project?.id ?? "";

  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [query, setQuery] = useState("");
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<Asset | null>(null);
  const [editing, setEditing] = useState<Asset | null>(null);
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [timelineBusy, setTimelineBusy] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      const list = await assetsApi.list(projectId);
      setAssets(list);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    setLoading(true);
    void reload();
    onAssetsChanged(projectId, () => void reload())
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [projectId, reload]);

  const importFiles = async () => {
    try {
      setImporting(true);
      setError(null);
      const paths = await pickMediaFiles();
      if (paths.length === 0) return;
      const imported = await assetsApi.import(projectId, paths);
      setNotice(`已导入 ${imported.length} 个素材`);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  const saveEdit = async (id: string, name: string, tags: string[]) => {
    try {
      await assetsApi.update(id, { name, tags });
      await reload();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await assetsApi.remove(deleting.id);
      setDeleting(null);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
      setDeleting(null);
    }
  };

  const addToTimeline = async (asset: Asset) => {
    if (asset.kind !== "video" && asset.kind !== "audio") return;
    setTimelineBusy(asset.id);
    try {
      const loaded = await timelineApi.load(projectId);
      const track = asset.kind === "video" ? "video" : "audio";
      const trackClips = loaded.clips.filter((clip) => clip.track === track);
      const startTime = trackClips.reduce(
        (max, clip) => Math.max(max, clip.startTime + clip.duration),
        0,
      );
      const duration =
        asset.mediaInfo.duration > 0
          ? Math.max(0.5, Math.min(60, asset.mediaInfo.duration))
          : 5;
      const clip: TimelineClip = {
        id: uid("clip"),
        projectId,
        assetId: asset.id,
        track,
        startTime,
        duration,
        trimStart: 0,
        transition: "none",
        transitionDuration: 0.5,
        textContent: null,
        label: asset.name,
        orderIndex: trackClips.length,
      };
      await timelineApi.save(projectId, {
        settings: loaded.settings,
        clips: [...loaded.clips, clip],
      });
      setNotice(
        `已将「${asset.name}」添加到时间线的${track === "video" ? "视频" : "音频"}轨`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setTimelineBusy(null);
    }
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((asset) => {
      if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        asset.name.toLowerCase().includes(q) ||
        asset.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [assets, kindFilter, query]);

  return (
    <div className="mx-auto max-w-[1180px] px-8 py-8">
      <div className="flex items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <div className="eyebrow">Library</div>
          <h2 className="mt-3 font-display text-5xl italic leading-none tracking-tight text-fg">
            Assets
          </h2>
          <p className="mt-3 max-w-xl text-sm text-fg-muted">
            管理角色参考、场景图、生成视频与导出结果。文件保存在项目目录内，记录内容哈希与媒体信息。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void reload()}>
            <RefreshIcon className="h-3.5 w-3.5" />
            刷新
          </Button>
          <Button variant="primary" size="sm" onClick={() => void importFiles()} disabled={importing}>
            <UploadIcon className="h-3.5 w-3.5" />
            {importing ? "导入中…" : "导入素材"}
          </Button>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs leading-relaxed text-danger"
        >
          {error}
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-2.5 text-xs text-success"
        >
          <span>{notice}</span>
          <button
            type="button"
            className="cursor-pointer underline underline-offset-2"
            onClick={() => setNotice(null)}
          >
            知道了
          </button>
        </div>
      ) : null}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {KIND_FILTERS.map((item) => {
            const count =
              item.key === "all"
                ? assets.length
                : assets.filter((asset) => asset.kind === item.key).length;
            const active = kindFilter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                onClick={() => setKindFilter(item.key)}
                className={`num cursor-pointer rounded-full border px-3 py-1.5 text-xs transition-colors ${
                  active
                    ? "border-accent/70 bg-accent/10 text-accent"
                    : "border-line bg-panel text-fg-muted hover:border-line-strong hover:text-fg"
                }`}
              >
                {item.label}
                <span className="ml-1.5 font-mono text-[11px] opacity-70">{count}</span>
              </button>
            );
          })}
        </div>
        <input
          className="input w-56"
          value={query}
          placeholder="搜索名称或标签…"
          aria-label="搜索素材"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {loading ? (
        <div className="mt-6 rounded-2xl border border-line bg-panel px-6 py-12 text-center text-xs text-fg-subtle">
          正在载入素材…
        </div>
      ) : visible.length === 0 ? (
        <div className="grid-paper mt-6 flex flex-col items-center rounded-2xl border border-dashed border-line-strong px-8 py-16 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
            <AssetsIcon className="h-6 w-6" />
          </div>
          <h3 className="mt-4 text-base font-semibold text-fg">
            {assets.length === 0 ? "素材库还是空的" : "没有匹配的素材"}
          </h3>
          <p className="mt-2 max-w-sm text-xs leading-relaxed text-fg-muted">
            {assets.length === 0
              ? "导入本机的视频、图片或音频，或从任务中心运行一个生成批次，结果会自动进入素材库。"
              : "尝试更换筛选条件或搜索关键词。"}
          </p>
          {assets.length === 0 ? (
            <Button variant="primary" size="sm" className="mt-5" onClick={() => void importFiles()}>
              <PlusIcon className="h-3.5 w-3.5" />
              导入素材
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((asset) => {
            const Icon = kindIcon(asset.kind);
            return (
              <article
                key={asset.id}
                className="group flex flex-col overflow-hidden rounded-2xl border border-line bg-panel transition-colors hover:border-line-strong"
              >
                <button
                  type="button"
                  onClick={() => setPreview(asset)}
                  className="grid-paper relative flex h-40 cursor-pointer items-center justify-center overflow-hidden border-b border-line bg-base"
                  aria-label={`预览 ${asset.name}`}
                >
                  <AssetThumbnail
                    asset={asset}
                    className="h-full w-full"
                    fallback={
                      <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-panel text-fg-subtle">
                        <Icon className="h-5 w-5" />
                      </div>
                    }
                  />
                  <span className="chip absolute left-2.5 top-2 border-line bg-panel/85 text-fg-muted backdrop-blur-sm">
                    {sourceLabel(asset.source)}
                  </span>
                  {asset.mediaInfo.duration > 0 ? (
                    <span className="chip num absolute bottom-2 right-2.5 border-line bg-panel/85 text-fg-muted backdrop-blur-sm">
                      {formatDuration(asset.mediaInfo.duration)}
                    </span>
                  ) : null}
                  <span className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent text-accent-ink">
                      <PlayIcon className="h-4 w-4" />
                    </span>
                  </span>
                </button>

                <div className="flex flex-1 flex-col gap-2.5 p-4">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-medium text-fg">{asset.name}</h3>
                    <p className="meta-text num mt-1 truncate text-fg-subtle">
                      {asset.kind}
                      {asset.mediaInfo.width > 0
                        ? ` · ${asset.mediaInfo.width}×${asset.mediaInfo.height}`
                        : ""}
                      {asset.mediaInfo.fps > 0 ? ` · ${asset.mediaInfo.fps.toFixed(1)}fps` : ""}
                    </p>
                  </div>

                  {asset.tags.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {asset.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full border border-line bg-base/60 px-2 py-0.5 text-[11px] leading-4 text-fg-muted"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  <div className="mt-auto flex items-center gap-1 pt-1.5">
                    {(asset.kind === "video" || asset.kind === "audio") ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={timelineBusy === asset.id}
                        onClick={() => void addToTimeline(asset)}
                      >
                        {timelineBusy === asset.id ? "添加中…" : "加入时间线"}
                      </Button>
                    ) : (
                      <Button variant="secondary" size="sm" onClick={() => setPreview(asset)}>
                        预览
                      </Button>
                    )}
                    <button
                      type="button"
                      aria-label="编辑素材"
                      onClick={() => setEditing(asset)}
                      className="ml-auto cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-fg"
                    >
                      <PencilIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="删除素材"
                      onClick={() => setDeleting(asset)}
                      className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-danger"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <PreviewDialog asset={preview} onClose={() => setPreview(null)} />
      <AssetEditDialog asset={editing} onClose={() => setEditing(null)} onSubmit={saveEdit} />

      <Dialog
        open={deleting !== null}
        title="删除素材"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>
              删除素材
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-fg-muted">
          将删除「{deleting?.name}」及其项目目录内的文件。若素材仍被时间线或画布节点引用，需先解除引用后才能删除。此操作无法撤销。
        </p>
      </Dialog>
    </div>
  );
}
