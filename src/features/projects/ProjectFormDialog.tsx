import { useEffect, useState } from "react";
import { aspectRatioValue, ASPECT_RATIOS } from "../../shared/bridge/types";
import { AspectRatioIcon } from "../../shared/ui/AspectRatioIcon";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field, FieldLabel } from "../../shared/ui/Field";

interface ProjectFormValues {
  name: string;
  aspectRatio: string;
}

interface ProjectFormDialogProps {
  open: boolean;
  mode: "create" | "edit";
  initial?: ProjectFormValues | null;
  defaultAspectRatio: string;
  onClose: () => void;
  onSubmit: (input: ProjectFormValues) => Promise<boolean>;
}

function previewSize(ratio: string): { width: number; height: number } {
  const value = aspectRatioValue(ratio);
  const maxWidth = 44;
  const maxHeight = 30;
  if (value >= maxWidth / maxHeight) {
    return { width: maxWidth, height: Math.max(5, Math.round(maxWidth / value)) };
  }
  return { width: Math.max(5, Math.round(maxHeight * value)), height: maxHeight };
}

export function ProjectFormDialog({
  open,
  mode,
  initial,
  defaultAspectRatio,
  onClose,
  onSubmit,
}: ProjectFormDialogProps) {
  const [name, setName] = useState("");
  const [aspectRatio, setAspectRatio] = useState(defaultAspectRatio);
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? "");
    setAspectRatio(initial?.aspectRatio ?? defaultAspectRatio);
    setLocalError(null);
    setSubmitting(false);
  }, [open, initial, defaultAspectRatio]);

  const handleSubmit = async () => {
    if (submitting) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setLocalError("请输入项目名称");
      return;
    }
    if (trimmed.length > 80) {
      setLocalError("项目名称不能超过 80 个字符");
      return;
    }

    setSubmitting(true);
    setLocalError(null);
    const ok = await onSubmit({ name: trimmed, aspectRatio });
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={open}
      title={mode === "create" ? "新建项目" : "编辑项目"}
      description={
        mode === "create"
          ? "项目数据与素材默认保存在本机应用数据目录。"
          : "修改项目名称或画幅，不会影响已有素材文件。"
      }
      onClose={() => { if (!submitting) onClose(); }}
      widthClass="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSubmit()}
            disabled={submitting}
          >
            {submitting ? "保存中…" : mode === "create" ? "创建并打开" : "保存"}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <Field label="项目名称" hint={`${name.length}/80`}>
          <input
            autoFocus
            value={name}
            aria-invalid={!!localError}
            onChange={(event) => { setName(event.target.value); setLocalError(null); }}
            maxLength={80}
            placeholder="例如：城市夜景短片"
            className="input text-sm"
          />
        </Field>

        <div className="mt-5">
          <FieldLabel>项目画幅</FieldLabel>
          <div className="mt-2 grid grid-cols-5 gap-2">
            {ASPECT_RATIOS.map((ratio) => {
              const active = ratio === aspectRatio;
              const size = previewSize(ratio);
              return (
                <button
                  key={ratio}
                  type="button"
                  aria-pressed={active}
                  aria-label={`画幅 ${ratio}`}
                  onClick={() => setAspectRatio(ratio)}
                  className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border px-1 py-3 transition-colors ${
                    active
                      ? "border-accent/70 bg-accent/10 text-accent"
                      : "border-line bg-base/60 text-fg-subtle hover:border-line-strong hover:text-fg-muted"
                  }`}
                >
                  <span className="flex h-8 w-full items-center justify-center">
                    <AspectRatioIcon
                      width={size.width}
                      height={size.height}
                      active={active}
                    />
                  </span>
                  <span className="font-mono text-xs">{ratio}</span>
                </button>
              );
            })}
          </div>
        </div>

        {localError ? (
          <p role="alert" className="mt-3 text-xs text-danger">{localError}</p>
        ) : null}
      </form>
    </Dialog>
  );
}
