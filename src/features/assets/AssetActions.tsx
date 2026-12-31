import { useRef, useState } from "react";
import { type Asset } from "../../shared/bridge/assets";
import { isTauriRuntime } from "../../shared/bridge/runtime";
import { transferApi } from "../../shared/bridge/transfer";
import { errorMessage, formatDateTime } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Combobox } from "../../shared/ui/Combobox";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { FolderIcon, PlayIcon } from "../../shared/ui/icons";
import { MediaPreview } from "./MediaPreview";

export function Star({ active }: { active?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true" stroke="currentColor" strokeWidth={1.8}
      strokeLinejoin="round" fill={active ? "currentColor" : "none"}>
      <path d="m12 2.5 3 6.1 6.7 1-4.9 4.7 1.2 6.7-6-3.2L6 21l1.2-6.7-4.9-4.7 6.7-1Z" />
    </svg>
  );
}

export function GroupDialog({ assets, groups, onSave, onClose }: {
  assets: Asset[];
  groups: string[];
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function move(group: string) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await onSave(group);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open title="设置分组" onClose={() => { if (!busy) onClose(); }}
      description={"为选中的 " + assets.length + " 个素材设置分组。输入新名称即可创建分组。"}
      footer={<>
        {assets.some((a) => a.groupName) && <Button size="sm" variant="ghost" className="mr-auto" disabled={busy} onClick={() => void move("")}>移出分组</Button>}
        <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
        <Button type="submit" form="asset-group" variant="primary" disabled={busy || !name.trim() || !assets.length}>确认分组</Button>
      </>}
    >
      <form id="asset-group" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void move(name.trim()); }}>
        <Field label="分组名称" hint="最多 40 个字符">
          <Combobox aria-label="分组名称" value={name} onChange={setName} disabled={busy}
            placeholder="选择已有分组或输入新名称" emptyText="输入名称即可新建分组"
            options={groups.map((value) => ({ label: value, value }))} />
        </Field>
        {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
      </form>
    </Dialog>
  );
}

export function ExportAssetsDialog({ assets, onClose }: { assets: Asset[]; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [path, setPath] = useState("");
  async function save() {
    setBusy(true);
    setError("");
    try {
      const output = await transferApi.exportAssets(assets[0].projectId, assets.map((a) => a.id));
      if (output) setPath(output);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open title="批量导出素材" onClose={() => { if (!busy) onClose(); }}
      description={"将 " + assets.length + " 个素材原件按序号和名称保存到新文件夹，保留原始格式。"}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{path ? "完成" : "取消"}</Button>
        {!path && <Button variant="primary" disabled={!isTauriRuntime || busy || !assets.length} onClick={() => void save()}>
          <FolderIcon className="size-4" />{busy ? "导出中…" : "选择保存位置"}
        </Button>}
      </>}
    >
      {path ? <p role="status" className="break-all text-sm text-success select-text">已导出到 {path}</p> : (
        <ol className="max-h-48 list-decimal space-y-1 overflow-auto rounded-lg bg-base p-3 text-[13px] text-fg-muted">
          {assets.map((a, index) => <li key={a.id} className="truncate" title={a.name}><span className="num mr-2 text-fg-subtle">{String(index + 1).padStart(3, "0")}</span>{a.name}</li>)}
        </ol>
      )}
      {!isTauriRuntime && <p className="mt-3 text-xs text-fg-muted">请在桌面应用中导出素材原件。</p>}
      {error && <p role="alert" className="mt-3 break-all text-xs text-danger">{error}</p>}
    </Dialog>
  );
}

export function CompareDialog({ assets, onClose, details }: {
  assets: Asset[];
  onClose: () => void;
  details: (asset: Asset) => string;
}) {
  const first = useRef<HTMLVideoElement>(null);
  const second = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  async function playBoth() {
    const a = first.current;
    const b = second.current;
    if (!a || !b) return setError("需要两个可播放的视频。文件不可用时只能查看封面。");
    a.currentTime = b.currentTime = 0;
    b.muted = true;
    try {
      await Promise.all([a.play(), b.play()]);
    } catch {
      a.pause();
      b.pause();
      setError("无法同时播放两个视频，请检查文件是否可用。");
    }
  }
  return (
    <Dialog open title="版本对比" onClose={onClose} widthClass="max-w-5xl"
      footer={<>
        {assets.every((asset) => asset.kind === "video") && <>
          <Button size="sm" className="mr-auto" onClick={() => void playBoth()}><PlayIcon className="size-4" />同时从头播放（B 静音）</Button>
          <Button size="sm" onClick={() => { first.current?.pause(); second.current?.pause(); }}>全部暂停</Button>
        </>}
        <Button size="sm" onClick={onClose}>完成</Button>
      </>}
    >
      <div className="grid grid-cols-2 gap-4">
        {assets.map((asset, index) => (
          <section className="min-w-0 space-y-2" key={asset.id} aria-label={index ? "版本 B" : "版本 A"}>
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-accent/10 px-2 py-0.5 text-sm font-semibold text-accent">{index ? "B" : "A"}</span>
              <h3 className="truncate text-sm font-semibold" title={asset.name}>{asset.name}</h3>
            </div>
            <div className="flex h-[min(44vh,380px)] items-center justify-center overflow-hidden rounded-lg bg-[#11131b]">
              <MediaPreview asset={asset} videoRef={index ? second : first} />
            </div>
            <p className="num text-xs text-fg-muted">{details(asset)}{asset.mediaInfo.duration > 0 && " · " + asset.mediaInfo.duration.toFixed(2) + " 秒"}</p>
            <p className="num text-xs text-fg-subtle">{formatDateTime(asset.createdAt)}{asset.groupName && " · " + asset.groupName}</p>
          </section>
        ))}
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
    </Dialog>
  );
}
