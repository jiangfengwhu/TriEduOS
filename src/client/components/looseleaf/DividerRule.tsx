import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";

export interface DividerRuleProps extends HTMLAttributes<HTMLDivElement> {
  label?: ReactNode;
  dashed?: boolean;
}

export function DividerRule({ label, dashed = false, className, style, ...rest }: DividerRuleProps) {
  const ruleStyle = dashed ? { borderTopStyle: "dashed" as const } : undefined;
  if (!label) {
    return (
      <div
        role="separator"
        style={{ ...ruleStyle, ...style }}
        className={cn(
          "w-full border-t",
          dashed ? "border-[var(--ll-border-strong)]" : "border-[var(--ll-border)]",
          className,
        )}
        {...rest}
      />
    );
  }
  return (
    <div
      role="separator"
      style={style}
      className={cn("flex items-center gap-3 text-xs font-medium text-[var(--ll-ink-muted)]", className)}
      {...rest}
    >
      <span
        aria-hidden="true"
        style={ruleStyle}
        className={cn(
          "h-px flex-1 border-t",
          dashed ? "border-[var(--ll-border-strong)]" : "border-[var(--ll-border)]",
        )}
      />
      <span className="shrink-0">{label}</span>
      <span
        aria-hidden="true"
        style={ruleStyle}
        className={cn(
          "h-px flex-1 border-t",
          dashed ? "border-[var(--ll-border-strong)]" : "border-[var(--ll-border)]",
        )}
      />
    </div>
  );
}
