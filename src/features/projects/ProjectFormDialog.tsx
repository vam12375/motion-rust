import { useEffect, useId, useState } from "react";
import { useAppStore } from "../../app/store";
import { api } from "../../shared/bridge/client";
import { aspectRatioValue, ASPECT_RATIOS, type CreateProjectInput, type Project } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { AspectRatioIcon } from "../../shared/ui/AspectRatioIcon";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field, FieldLabel } from "../../shared/ui/Field";
import { FolderIcon } from "../../shared/ui/icons";

interface ProjectFormDialogProps {
  open: boolean;
  mode: "create" | "edit";
  initial?: Project | null;
  defaultAspectRatio: string;
  onClose: () => void;
  onSubmit: (input: CreateProjectInput) => Promise<void>;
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
  const formId = useId();
  const [name, setName] = useState("");
  const [aspectRatio, setAspectRatio] = useState(defaultAspectRatio);
  const defaultDir = useAppStore((state) => state.appInfo?.projectsDir);
  const [parentDir, setParentDir] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const busy = submitting || picking;
  const location = parentDir ?? defaultDir ?? "应用默认目录";

  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? "");
    setAspectRatio(initial?.aspectRatio ?? defaultAspectRatio);
    setParentDir(undefined);
    setFormError(null);
    setNameError(null);
    setSubmitting(false);
  }, [open, initial, defaultAspectRatio]);

  async function pickLocation() {
    if (busy) return;
    setPicking(true);
    setFormError(null);
    try {
      const selected = await api.projects.pickLocation();
      if (selected) setParentDir(selected === defaultDir ? undefined : selected);
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setPicking(false);
    }
  }

  const handleSubmit = async () => {
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError("请输入项目名称");
      return;
    }
    if (parentDir && /[<>:"/\\|?*]|^\.|\.$/.test(trimmed)) {
      setNameError("请使用有效的文件夹名称作为项目名称，或恢复默认位置");
      return;
    }
    if (trimmed.length > 80) {
      setNameError("项目名称不能超过 80 个字符");
      return;
    }

    setSubmitting(true);
    setNameError(null);
    setFormError(null);
    try {
      await onSubmit(mode === "create"
        ? { name: trimmed, aspectRatio: defaultAspectRatio, parentDir }
        : { name: trimmed, aspectRatio });
      onClose();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={mode === "create" ? "新建项目" : "编辑项目"}
      description={
        mode === "create"
          ? "素材和导出文件会保存在项目位置下的独立文件夹中。"
          : "修改名称或画幅不会移动项目文件夹。"
      }
      onClose={() => { if (!busy) onClose(); }}
      widthClass="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={busy}
          >
            {submitting ? "保存中…" : mode === "create" ? "创建并打开" : "保存"}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <Field label="项目名称" hint={`${name.length}/80`}>
          <input
            autoFocus
            value={name}
            aria-invalid={!!nameError}
            onChange={(event) => { setName(event.target.value); setNameError(null); setFormError(null); }}
            maxLength={80}
            placeholder="例如：城市夜景短片"
            className="input text-sm"
          />
        </Field>

        {mode === "create" ? (
          <div className="mt-5">
            <FieldLabel hint={parentDir ? (
              <button type="button" disabled={busy} className="cursor-pointer text-accent hover:underline"
                onClick={() => { setParentDir(undefined); setNameError(null); setFormError(null); }}>
                恢复默认
              </button>
            ) : "默认"}>
              项目位置
            </FieldLabel>
            <div className="mt-1.5 flex items-center gap-2">
              <input readOnly aria-label="项目位置" value={location} title={location}
                className="input min-w-0 flex-1 truncate select-text" />
              <Button onClick={() => void pickLocation()} disabled={submitting} aria-disabled={picking} className="shrink-0">
                <FolderIcon className="size-4" />{picking ? "选择中…" : "选择文件夹"}
              </Button>
            </div>
            {parentDir && <p className="field-hint mt-1.5 break-all">
              {name.trim() ? "将新建文件夹「" + name.trim() + "」" : "将新建与项目同名的文件夹"}
            </p>}
          </div>
        ) : (
          <>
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
            <div className="mt-5">
              <FieldLabel>项目位置</FieldLabel>
              <p className="mt-1.5 text-xs break-all text-fg-muted select-text">{initial?.rootDir}</p>
            </div>
          </>
        )}

        {nameError || formError ? (
          <p role="alert" className="mt-3 text-xs break-all text-danger">{nameError || formError}</p>
        ) : null}
      </form>
    </Dialog>
  );
}
