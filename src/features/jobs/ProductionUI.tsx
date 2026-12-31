import type { ReactNode } from "react";
import { AlertIcon, CheckIcon, XIcon } from "../../shared/ui/icons";

/** 分镜、批次和任务列表共用的空状态和操作反馈。 */
export function ListPlaceholder({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
      <div className="mb-5 flex size-12 items-center justify-center rounded-2xl bg-accent/[0.09] text-accent">
        {icon}
      </div>
      <h3 className="text-[15px] font-semibold text-fg">{title}</h3>
      <p className="mt-1.5 max-w-sm text-[13px] leading-5 text-fg-muted">{description}</p>
      {children ? <div className="mt-5 flex gap-2">{children}</div> : null}
    </div>
  );
}

export function Feedback({
  message,
  onDismiss,
  success = false,
  children,
}: {
  message: string;
  onDismiss?: () => void;
  success?: boolean;
  children?: ReactNode;
}) {
  const Icon = success ? CheckIcon : AlertIcon;
  return (
    <div
      role={success ? "status" : "alert"}
      className={
        "flex items-center gap-2.5 rounded-lg border py-2 pr-2 pl-3 text-[13px] leading-5 " +
        (success
          ? "border-success/20 bg-success/[0.06] text-success"
          : "border-danger/25 bg-danger/[0.06] text-danger")
      }
    >
      <Icon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 wrap-anywhere">{message}</span>
      {children}
      {onDismiss && (
        <button
          type="button"
          aria-label={success ? "关闭提示" : "关闭错误提示"}
          className="icon-button"
          onClick={onDismiss}
        >
          <XIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
}
