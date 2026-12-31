import { useEffect, useState } from "react";
import type { Project } from "../../shared/bridge/types";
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
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (project) setSubmitting(false);
  }, [project]);

  const handleConfirm = async () => {
    if (!project) return;
    setSubmitting(true);
    const ok = await onConfirm(project.id);
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={project !== null}
      title="删除项目"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button
            variant="danger"
            onClick={() => void handleConfirm()}
            disabled={submitting}
          >
            {submitting ? "删除中…" : "删除项目"}
          </Button>
        </>
      }
    >
      <p className="text-sm leading-relaxed text-fg-muted">
        将删除项目
        <span className="mx-1 font-medium text-fg">「{project?.name}」</span>
        及其本地素材目录，此操作无法撤销。
      </p>
    </Dialog>
  );
}
