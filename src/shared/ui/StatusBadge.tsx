const STATUS_META: Record<string, { label: string; className: string; dot?: boolean }> = {
  draft: { label: "草稿", className: "border-line text-fg-muted bg-base/50" },
  queued: { label: "排队中", className: "border-line-strong text-fg-muted bg-base/50" },
  submitting: {
    label: "提交中",
    className: "border-accent/40 text-accent bg-accent/10",
    dot: true,
  },
  running: {
    label: "生成中",
    className: "border-accent/40 text-accent bg-accent/10",
    dot: true,
  },
  downloading: {
    label: "下载中",
    className: "border-accent/40 text-accent bg-accent/10",
    dot: true,
  },
  succeeded: {
    label: "已完成",
    className: "border-success/40 text-success bg-success/10",
  },
  done: { label: "已完成", className: "border-success/40 text-success bg-success/10" },
  failed: { label: "失败", className: "border-danger/40 text-danger bg-danger/10" },
  cancel_requested: {
    label: "取消中",
    className: "border-line-strong text-fg-muted bg-base/50",
    dot: true,
  },
  canceled: { label: "已取消", className: "border-line text-fg-subtle bg-base/50" },
  unknown: { label: "待确认", className: "border-cool/40 text-cool bg-cool/10" },
};

export function statusLabel(status: string): string {
  return STATUS_META[status]?.label ?? status;
}

export function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status] ?? {
    label: status,
    className: "border-line text-fg-muted bg-base/50",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-4 whitespace-nowrap ${meta.className}`}
    >
      {meta.dot ? (
        <span className="pulse-soft h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      ) : null}
      {meta.label}
    </span>
  );
}
