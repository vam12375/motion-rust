import type { ReactNode } from "react";

/** 表单字段标签：统一 12px 字号、字重、行高与字间距。 */
export function FieldLabel({
  children,
  hint,
}: {
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <span className="flex items-baseline justify-between gap-2">
      <span className="field-label">{children}</span>
      {hint ? <span className="field-hint">{hint}</span> : null}
    </span>
  );
}

/** 统一表单字段：标签 + 6px 间距的控件区域 + 可选说明。 */
export function Field({
  label,
  hint,
  description,
  className = "",
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  description?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <FieldLabel hint={hint}>{label}</FieldLabel>
      <div className="mt-1.5">{children}</div>
      {description ? <p className="field-hint mt-1.5">{description}</p> : null}
    </label>
  );
}
