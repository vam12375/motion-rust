import { useEffect, useState } from "react";
import type { Project } from "../../shared/bridge/types";
import { useRuns } from "../canvas/runWorkflow";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";

interface DeleteProjectDialogProps {
  project: Project | null;
  onClose: () => void;
  onConfirm: (id: string) => Promise<boolean>;
}

export function DeleteProjectDialog({
  project,
  onClose,
  onConfirm,
}: DeleteProjectDialogProps) {
  const running = useRuns((runs) => Object.values(runs).some((run) => run?.active && run.projectId === project?.id));
  const customLocation = project && project.rootDir.split(/[\\/]/).pop() !== project.id;
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (project) setSubmitting(false);
  }, [project]);

  const handleConfirm = async () => {
    if (!project || running) return;
    setSubmitting(true);
    const ok = await onConfirm(project.id);
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={project !== null}
      title="删除项目"
      onClose={() => { if (!submitting) onClose(); }}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button
            variant="danger"
            onClick={() => void handleConfirm()}
            disabled={submitting || running}
          >
            {submitting ? "删除中…" : "删除项目"}
          </Button>
        </>
      }
    >
      <p className="break-all rounded-lg bg-danger/5 px-3 py-2.5 text-sm leading-relaxed text-fg-muted">
        将删除项目
        <span className="mx-1 font-medium text-fg">「{project?.name}」</span>
        {customLocation
          ? "的创作数据，此操作无法撤销。自选位置的项目文件夹及其中的素材和导出文件会保留。"
          : "及其本地素材目录，此操作无法撤销。"}
      </p>
      {running && <p role="alert" className="mt-3 text-xs text-danger">画布工作流正在运行，请等待完成后再删除项目。</p>}
    </Dialog>
  );
}
