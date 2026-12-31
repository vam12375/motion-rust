import { useCallback, useEffect, useMemo, useState } from "react";
import { browserMockEnabled, listenFileDrop } from "../../shared/bridge/runtime";
import { useAppStore } from "../../app/store";
import { usePageCommands } from "../../app/pageCommands";
import {
  assetsApi,
  onAssetsChanged,
  pickMediaFiles,
  type Asset,
} from "../../shared/bridge/assets";
import { timelineApi } from "../../shared/bridge/timeline";
import { errorMessage, formatDateTime } from "../../shared/format";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { SearchInput, ViewSwitch } from "../../shared/ui/LibraryControls";
import { createMediaClip } from "../timeline/clips";
import { CompareDialog, ExportAssetsDialog, GroupDialog, Star } from "./AssetActions";
import { Select } from "../../shared/ui/Select";
import { MediaPreview } from "./MediaPreview";
import { Field } from "../../shared/ui/Field";
import {
  AssetsIcon,
  ImageIcon,
  DownloadIcon,
  FolderIcon,
  LayersIcon,
  CheckIcon,
  XIcon,
  SearchIcon,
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
  if (kind === "image") return ImageIcon;
  if (kind === "audio") return MusicIcon;
  return AssetsIcon;
}

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "—";
  const minutes = Math.floor(Math.round(seconds) / 60);
  const rest = Math.round(seconds) % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function sourceLabel(source: string): string {
  if (source === "generated") return "生成";
  if (source === "export") return "导出";
  return "导入";
}

function mediaDetails(asset: Asset): string {
  const { width, height, fps, codec } = asset.mediaInfo;
  return [
    KIND_FILTERS.find((item) => item.key === asset.kind)?.label ?? "其他",
    width && height ? `${width} × ${height}` : "",
    fps > 0 && asset.kind === "video" ? `${Number(fps.toFixed(2))} fps` : "",
    codec?.toUpperCase(),
  ].filter(Boolean).join("  ·  ");
}

function MediaStack() {
  return (
    <svg viewBox="0 0 192 110" className="h-28 w-48 text-accent" aria-hidden="true">
      <g transform="rotate(-14 66 65)">
        <rect x="20" y="23" width="89" height="72" rx="10" fill="var(--color-raised)" stroke="var(--color-line-strong)" />
        <rect x="26" y="29" width="77" height="60" rx="6" fill="currentColor" opacity=".1" />
        <circle cx="43" cy="44" r="6" fill="#faad65" />
        <path d="M26 77 49 55 65 70 87 49 103 65V83Q103 89 97 89H32Q26 89 26 83Z" fill="currentColor" opacity=".35" />
      </g>
      <g transform="rotate(13 129 57)">
        <rect x="90" y="22" width="80" height="72" rx="10" fill="var(--color-raised)" stroke="var(--color-line-strong)" />
        <path d="M132 51v16m6-25v34m6-28v22m6-15v10m6-15v19m6-13v6" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity=".65" />
      </g>
      <rect x="55" y="31" width="82" height="70" rx="11" fill="var(--color-raised)" stroke="var(--color-line-strong)" />
      <rect x="60" y="36" width="72" height="60" rx="7" fill="currentColor" />
      <path d="M90 56Q90 54 92 55L108 65Q110 66 108 67L92 77Q90 78 90 76Z" fill="var(--color-accent-ink)" />
      <path d="M66 42H126M66 90H126" stroke="var(--color-accent-ink)" strokeWidth="4" strokeDasharray="6 5" opacity=".48" />
    </svg>
  );
}

function PreviewDialog({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  return (
    <Dialog
      open
      title={asset.name}
      description={mediaDetails(asset)}
      onClose={onClose}
      widthClass="max-w-3xl"
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      <div className="flex h-[min(48vh,400px)] items-center justify-center overflow-hidden rounded-lg bg-[#11131b]">
        <MediaPreview asset={asset} />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span className="chip bg-base">{sourceLabel(asset.source)}</span>
        {asset.mediaInfo.duration > 0 && <span className="num">{formatDuration(asset.mediaInfo.duration)}</span>}
        <span>{formatDateTime(asset.createdAt)}</span>
        {asset.tags.map((tag, index) => (
          <span key={index} className="max-w-full truncate text-accent">#{tag}</span>
        ))}
      </div>
      <p className="meta-text mt-2 break-all select-text text-fg-subtle">{asset.relativePath}</p>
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
  onSubmit: (id: string, name: string, tags: string[]) => Promise<void>;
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
    setLocalError(null);
    try {
      await onSubmit(asset.id, name.trim(), [...new Set(tagList)]);
      onClose();
    } catch (err) {
      setLocalError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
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
          <Button variant="primary" type="submit" form="asset-editor" disabled={submitting}>
            {submitting ? "保存中…" : "保存"}
          </Button>
        </>
      }
    >
      <form id="asset-editor" className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (!submitting) void submit();
      }}>
        <Field label="名称">
          <input
            autoFocus
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="标签" hint="用逗号分隔">
          <input
            className="input"
            value={tags}
            placeholder="例如：夜景, 开场, 角色参考"
            onChange={(event) => setTags(event.target.value)}
          />
        </Field>
        {localError ? <p role="alert" className="text-xs text-danger">{localError}</p> : null}
      </form>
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
  const [view, setView] = useState<"grid" | "list">("grid");
  const [query, setQuery] = useState("");
  const [groupFilter, setGroup] = useState<string | null>(null);
  const [favorites, setFavorites] = useState(false);
  const [selected, setSelected] = useState(() => new Set<string>());
  const [action, setAction] = useState<"group" | "export" | "compare" | null>(null);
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

  const importFiles = useCallback(async (dropped?: (string | File)[]) => {
    try {
      setImporting(true);
      setError(null);
      const paths = dropped ?? (await pickMediaFiles());
      if (paths.length === 0) return;
      const imported = await assetsApi.import(projectId, paths);
      setQuery("");
      setKindFilter("all");
      setGroup(null);
      setFavorites(false);
      setSelected(new Set());
      setNotice(`已导入 ${imported.length} 个素材`);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setImporting(false);
    }
  }, [projectId, reload]);

  const canDrop = !action && !importing && !editing && !deleting && !preview;
  usePageCommands([
    { label: "导入素材", Icon: UploadIcon, disabled: !canDrop, run: () => void importFiles() },
  ]);
  useEffect(() => {
    if (!canDrop || browserMockEnabled()) return;
    let disposed = false;
    const listener = listenFileDrop((paths) => {
      if (!disposed) void importFiles(paths);
    }).catch(() => null);
    return () => {
      disposed = true;
      void listener.then((unlisten) => unlisten?.());
    };
  }, [canDrop, importFiles]);

  const saveEdit = async (id: string, name: string, tags: string[]) => {
    await assetsApi.update(id, { name, tags });
    await reload();
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setNotice(null);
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
    if (!["video", "audio", "image"].includes(asset.kind)) return;
    setError(null);
    setNotice(null);
    setTimelineBusy(asset.id);
    try {
      const loaded = await timelineApi.load(projectId);
      const clip = createMediaClip(asset, loaded.clips);
      await timelineApi.save(projectId, {
        settings: loaded.settings,
        clips: [...loaded.clips, clip],
      });
      setNotice(
        `已将「${asset.name}」添加到时间线的${clip.track === "video" ? "视频" : "音频"}轨`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setTimelineBusy(null);
    }
  };

  const groups = useMemo(() => [...new Set(assets.map((asset) => asset.groupName || "").filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "zh")), [assets]);
  // 删除或移走分组的最后一项后，回到全部分组。
  const group = groupFilter && !groups.includes(groupFilter) ? null : groupFilter;
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((asset) => {
      if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
      if (favorites && !asset.favorite) return false;
      if (group !== null && (asset.groupName || "") !== group) return false;
      if (!q) return true;
      return (
        asset.name.toLowerCase().includes(q) ||
        asset.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [assets, kindFilter, query, group, favorites]);

  const checked = visible.filter((asset) => selected.has(asset.id));
  const allSelected = visible.length > 0 && checked.length === visible.length;
  const canCompare = checked.length === 2 && checked.every((a) => ["image", "video", "audio"].includes(a.kind));
  const allStarred = checked.every((a) => a.favorite);

  async function favorite(rows: Asset[], active: boolean) {
    setError(null);
    setNotice(null);
    try {
      await assetsApi.organize(projectId, rows.map((a) => a.id), { favorite: active });
      if (favorites && !active) setSelected(new Set());
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function moveGroup(name: string) {
    await assetsApi.organize(projectId, checked.map((a) => a.id), { groupName: name });
    setNotice(name ? "已将 " + checked.length + " 个素材移入「" + name + "」" : "已将选中素材移出分组");
    if (group !== null) setGroup(name);
    setSelected(new Set());
    await reload();
  }

  function resetFilters() {
    setFavorites(false);
    setGroup(null);
    setSelected(new Set());
    setKindFilter("all");
    setQuery("");
  }

  const list = view === "list";
  const empty = assets.length === 0;
  return (
    <div
      className="flex min-h-full flex-col gap-5 px-5 py-6 xl:px-7"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        if (canDrop && browserMockEnabled() && event.dataTransfer.files.length > 0) {
          void importFiles(Array.from(event.dataTransfer.files));
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1" role="group" aria-label="素材类型">
          {KIND_FILTERS.map((item) => {
            const count = item.key === "all"
              ? assets.length
              : assets.filter((asset) => asset.kind === item.key).length;
            const active = kindFilter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                onClick={() => { setSelected(new Set()); setKindFilter(item.key); }}
                className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium transition-colors xl:px-3 ${
                  active
                    ? "bg-accent/10 text-accent"
                    : "text-fg-muted hover:bg-elevated hover:text-fg"
                }`}
              >
                {item.label}
                <span className={`num text-xs ${active ? "" : "text-fg-subtle"}`}>{count}</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          <SearchInput
            aria-label="搜索素材"
            placeholder="搜索名称或标签"
            value={query}
            onChange={(next) => { setSelected(new Set()); setQuery(next); }}
            className="w-40 xl:w-50"
          />
          <ViewSwitch value={view} onChange={setView} />
          <button type="button" className="icon-button" aria-label="刷新" title="刷新素材库" onClick={() => void reload()}>
            <RefreshIcon className="size-4" />
          </button>
          <Button variant="primary" onClick={() => void importFiles()} disabled={importing}>
            <UploadIcon className="size-4" />
            {importing ? "导入中…" : "导入素材"}
          </Button>
        </div>
      </div>

      {!empty && (
        <div className="sticky top-0 z-10 -my-2 flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-base py-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-fg-muted">
            <input type="checkbox" className="size-4 cursor-pointer accent-accent" checked={allSelected}
              ref={(element) => { if (element) element.indeterminate = checked.length > 0 && !allSelected; }}
              onChange={() => setSelected(new Set(allSelected ? [] : visible.map((a) => a.id)))}
              disabled={!visible.length} aria-label="全选可见素材" />
            {checked.length ? "已选 " + checked.length : "全选"}
          </label>
          <span className="h-4 w-px bg-line-strong" />
          {checked.length ? <>
            <Button size="sm" onClick={() => setAction("group")}><FolderIcon className="size-4" />设置分组</Button>
            <Button size="sm" onClick={() => void favorite(checked, !allStarred)}><Star active={allStarred} />{allStarred ? "取消收藏" : "收藏选中"}</Button>
            <Button size="sm" disabled={!canCompare} title="选择两个图片、视频或音频素材进行对比" onClick={() => setAction("compare")}>
              <LayersIcon className="size-4" />版本对比
            </Button>
            <Button size="sm" onClick={() => setAction("export")}><DownloadIcon className="size-4" />批量导出</Button>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>取消选择</Button>
          </> : <>
            <div className="w-40">
              <Select size="sm" aria-label="筛选分组" value={group === null ? "all" : "group:" + group}
                onChange={(next) => { setSelected(new Set()); setGroup(next === "all" ? null : next.slice(6)); }}
                options={[
                  { label: "全部分组", value: "all" },
                  { label: "未分组", value: "group:" },
                  ...groups.map((name) => ({ label: name, value: "group:" + name })),
                ]} />
            </div>
            <Button size="sm" variant={favorites ? "primary" : "ghost"} aria-pressed={favorites}
              onClick={() => { setSelected(new Set()); setFavorites(!favorites); }}><Star active={favorites} />仅看收藏</Button>
            <span className="ml-auto text-xs text-fg-subtle">勾选素材可分组、对比或批量导出</span>
          </>}
        </div>
      )}

      {error || notice ? (
        <div
          role={error ? "alert" : "status"}
          className={`flex items-center gap-2 rounded-lg border py-1.5 pl-3 pr-1.5 text-xs ${
            error ? "border-danger/30 bg-danger/5 text-danger" : "border-success/25 bg-success/5 text-success"
          }`}
        >
          {!error && <CheckIcon className="size-4 shrink-0" />}
          <span className="break-all">{error ?? notice}</span>
          <button
            type="button"
            className="icon-button ml-auto"
            aria-label="关闭提示"
            onClick={() => { setError(null); setNotice(null); }}
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}

      {loading ? (
        <div role="status" className="m-auto py-12 text-center text-sm text-fg-subtle">正在载入素材…</div>
      ) : visible.length === 0 ? (
        <div className="flex min-h-80 flex-1 flex-col items-center justify-center rounded-xl border border-line bg-panel px-8 py-14 text-center">
          {empty ? <MediaStack /> : <SearchIcon className="size-8 text-fg-subtle" />}
          <h2 className="mt-5 text-lg font-semibold text-fg">
            {empty ? "素材库还是空的" : "没有匹配的素材"}
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-fg-muted">
            {empty ? "拖入视频、图片或音频。生成的素材和导出的成片也会保存在这里。" : "试试其他关键词，或清除当前筛选条件。"}
          </p>
          {empty ? (
            <Button className="mt-5" disabled={importing} onClick={() => void importFiles()}>
              <PlusIcon className="size-4" />选择本地文件
            </Button>
          ) : (
            <Button className="mt-5" onClick={resetFilters}>
              清除筛选
            </Button>
          )}
        </div>
      ) : (
        <div className={list
          ? "divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel"
          : "grid grid-cols-[repeat(auto-fill,minmax(234px,1fr))] gap-4"}
        >
          {visible.map((asset) => {
            const Icon = kindIcon(asset.kind);
            const playable = asset.kind === "video" || asset.kind === "audio";
            const selectedAsset = selected.has(asset.id);
            const PreviewIcon = playable ? PlayIcon : SearchIcon;
            return (
              <article
                key={asset.id}
                className={`relative flex min-w-0 transition-colors ${selectedAsset ? (list ? "bg-accent/5" : "ring-2 ring-accent") : ""} ${list
                  ? "items-center gap-4 px-4 py-3 hover:bg-accent/5"
                  : "flex-col overflow-hidden rounded-xl border border-line bg-panel hover:border-line-strong"}`}
              >
                <div className={list ? "flex items-center gap-2" : "absolute top-2 right-2 z-[1] flex items-center gap-0.5 rounded-lg bg-panel/95 px-1.5 shadow-xs"}>
                  <input type="checkbox" className="size-4 cursor-pointer accent-accent" checked={selectedAsset}
                    aria-label={"选择 " + asset.name} onChange={() => {
                      const next = new Set(selected);
                      if (selectedAsset) next.delete(asset.id);
                      else next.add(asset.id);
                      setSelected(next);
                    }} />
                  <button type="button" aria-label={"收藏 " + asset.name} title={asset.favorite ? "取消收藏" : "收藏"}
                    aria-pressed={!!asset.favorite} className="icon-button aria-pressed:text-accent"
                    onClick={() => void favorite([asset], !asset.favorite)}><Star active={asset.favorite} /></button>
                </div>
                <button
                  type="button"
                  onClick={() => setPreview(asset)}
                  className={`group relative flex shrink-0 cursor-pointer items-center justify-center overflow-hidden bg-elevated focus-visible:outline-offset-[-3px] ${list
                    ? "h-[54px] w-24 rounded-md" : "aspect-video w-full border-b border-line"}`}
                  aria-label={`预览 ${asset.name}`}
                >
                  <AssetThumbnail
                    asset={asset}
                    className="h-full w-full"
                    fallback={<Icon className={`text-accent transition-opacity group-hover:opacity-0 group-focus-visible:opacity-0 ${list ? "size-5" : "size-9"}`} />}
                  />
                  {!list && (
                    <span className="absolute top-2 left-2 flex items-center gap-1 rounded bg-black/55 px-1.5 py-1 text-[11px] leading-none text-white backdrop-blur-sm">
                      <Icon className="size-3.5" />{sourceLabel(asset.source)}
                    </span>
                  )}
                  {!list && asset.mediaInfo.duration > 0 && (
                    <span className="absolute right-1.5 bottom-1.5 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[11px] text-white">
                      {formatDuration(asset.mediaInfo.duration)}
                    </span>
                  )}
                  <span className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity hover:opacity-100 group-focus-visible:opacity-100">
                    <span className="flex size-9 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/35">
                      <PreviewIcon className="size-4" />
                    </span>
                  </span>
                </button>

                <div className={`min-w-0 flex-1 ${list ? "" : "p-3.5"}`}>
                  <h3 title={asset.name} className="truncate text-sm font-semibold text-fg">{asset.name}</h3>
                  <p className="num mt-1 truncate text-xs text-fg-subtle" title={mediaDetails(asset)}>
                    {mediaDetails(asset)}
                    {list && asset.mediaInfo.duration > 0 && ` · ${formatDuration(asset.mediaInfo.duration)}`}
                  </p>
                  {asset.groupName && <button type="button" title={asset.groupName}
                    className="mt-1.5 flex max-w-full cursor-pointer items-center gap-1.5 text-xs text-fg-muted hover:text-accent"
                    onClick={() => { setSelected(new Set()); setGroup(asset.groupName!); }}>
                    <FolderIcon className="size-3.5 shrink-0" /><span className="truncate">{asset.groupName}</span>
                  </button>}
                  {asset.tags.length > 0 && (
                    <div className="mt-2 flex gap-1.5 overflow-hidden">
                      {asset.tags.slice(0, 3).map((tag, index) => (
                        <button
                          key={index}
                          type="button"
                          title={tag}
                          onClick={() => { setSelected(new Set()); setQuery(tag); }}
                          className="cursor-pointer truncate rounded-md bg-elevated/65 px-1.5 py-0.5 text-[11px] text-fg-muted hover:text-accent"
                        >
                          #{tag}
                        </button>
                      ))}
                      {asset.tags.length > 3 && <span className="text-xs text-fg-subtle">+{asset.tags.length - 3}</span>}
                    </div>
                  )}
                </div>
                {list && (
                  <div className="text-right text-xs text-fg-muted">
                    {sourceLabel(asset.source)}
                    <p className="num mt-1 text-fg-subtle">{formatDateTime(asset.createdAt)}</p>
                  </div>
                )}
                <div className={`flex items-center gap-1 ${list ? "w-48" : "border-t border-line px-3 py-2.5"}`}>
                  {playable || asset.kind === "image" ? (
                    <Button
                      size="sm"
                      disabled={timelineBusy !== null}
                      onClick={() => void addToTimeline(asset)}
                    >
                      <PlusIcon className="size-3.5" />
                      {timelineBusy === asset.id ? "添加中…" : "加入时间线"}
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => setPreview(asset)}>预览</Button>
                  )}
                  <button type="button" title="编辑素材" aria-label="编辑素材" onClick={() => setEditing(asset)} className="icon-button ml-auto">
                    <PencilIcon className="size-3.5" />
                  </button>
                  <button type="button" title="删除素材" aria-label="删除素材" onClick={() => setDeleting(asset)} className="icon-button hover:bg-danger/10 hover:text-danger">
                    <TrashIcon className="size-3.5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {action === "group" && <GroupDialog assets={checked} groups={groups} onSave={moveGroup} onClose={() => setAction(null)} />}
      {action === "compare" && <CompareDialog assets={checked} details={mediaDetails} onClose={() => setAction(null)} />}
      {action === "export" && <ExportAssetsDialog assets={checked} onClose={() => setAction(null)} />}
      {preview && <PreviewDialog asset={preview} onClose={() => setPreview(null)} />}
      <AssetEditDialog asset={editing} onClose={() => setEditing(null)} onSubmit={saveEdit} />
      <Dialog
        open={deleting !== null}
        title="删除素材"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>取消</Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>删除素材</Button>
          </>
        }
      >
        <p className="break-all text-sm leading-relaxed text-fg-muted">
          将永久删除「{deleting?.name}」及其项目文件。若时间线或画布正在使用此素材，请先解除引用。
        </p>
      </Dialog>
    </div>
  );
}
