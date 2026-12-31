import type { ButtonHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

const variantClasses: Record<Variant, string> = {
  primary:
    "bg-accent shadow-xs text-accent-ink hover:bg-accent-hover active:bg-accent-press disabled:bg-elevated disabled:text-fg-subtle",
  secondary:
    "border border-line-strong bg-panel text-fg hover:border-accent/50 hover:bg-base disabled:text-fg-subtle",
  ghost: "text-fg-muted hover:bg-elevated/60 hover:text-fg disabled:text-fg-subtle",
  danger:
    "bg-danger shadow-xs text-danger-ink hover:bg-danger-hover disabled:bg-elevated disabled:text-fg-subtle",
};

const sizeClasses: Record<Size, string> = {
  sm: "h-7.5 gap-1.5 px-3 text-xs",
  md: "h-9 gap-2 px-4 text-[13px]",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-lg font-medium outline-none transition-[background-color,border-color,color,transform,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-base active:scale-[0.98] disabled:cursor-not-allowed disabled:active:scale-100 ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...props}
    />
  );
}
