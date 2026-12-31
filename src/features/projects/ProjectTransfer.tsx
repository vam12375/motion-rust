import { useState } from "react";
import { useAppStore } from "../../app/store";
import { isTauriRuntime } from "../../shared/bridge/runtime";
import { transferApi } from "../../shared/bridge/transfer";
import type { Project } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { CheckIcon, FolderIcon } from "../../shared/ui/icons";

export function ProjectTransfer({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const refresh = useAppStore((state) => state.refreshProjects);
  const open = useAppStore((state) => state.openProject);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [path, setPath] = useState("");
  const [restored, setRestored] = useState<Project | null>(null);
  const done = !!path || !!restored;

  async function transfer() {
    setBusy(true);
    setError("");
    try {
      if (project) {
        const result = await transferApi.backup(project.id);
        if (result) setPath(result);
      } else {
        const result = await transferApi.restore();
        if (result) {
          setRestored(result);
          await refresh();
        }
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open title={project ? "备份项目" : "从备份恢复项目"} onClose={() => { if (!busy) onClose(); }}
      description={project ? "将「" + project.name + "」的创作数据和素材保存到独立文件夹。" : "选择完整的 Motion Rust 备份文件夹。恢复时会创建副本，保留原项目。"}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{done ? "完成" : "取消"}</Button>
        {restored && <Button variant="primary" onClick={() => void open(restored.id)}>打开项目</Button>}
        {!done && <Button variant="primary" disabled={busy || !isTauriRuntime} onClick={() => void transfer()}>
          <FolderIcon className="size-4" />
          {busy ? "处理中…" : project ? "选择保存位置" : "选择备份文件夹"}
        </Button>}
      </>}
    >
      <div className="space-y-3 text-[13px] leading-relaxed text-fg-muted">
        {done ? (
          <div role="status" className="space-y-2 rounded-xl border border-success/20 bg-success/5 p-3">
            <p className="flex items-center gap-2 font-medium text-success"><CheckIcon className="size-4" />{path ? "已完成备份" : "已恢复到项目库"}</p>
            <p className="break-all select-text">{path || restored?.name}</p>
          </div>
        ) : (
          <>
            <p>包含画布与生成历史、分镜、时间线、素材原件和已入库的成片。供应商配置、密钥、任务队列和导出日志留在原设备。</p>
            <p>{project ? "请先等待生成和导出完成。跨设备迁移时，请复制整个备份文件夹。" : "文件夹内应包含 motion-project.json 和媒体文件。导入时会校验素材完整性。"}</p>
            {!isTauriRuntime && <p className="rounded-lg bg-base p-3">请在桌面应用中使用项目备份与恢复。</p>}
            {busy && <p className="text-accent" role="status">正在处理项目文件，请保持应用开启。</p>}
          </>
        )}
        {error && <p role="alert" className="break-all text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}
