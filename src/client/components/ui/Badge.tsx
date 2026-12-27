import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap tabular-nums transition-colors",
  {
    variants: {
      variant: {
        default: "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]",
        role: "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]",
        info: "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
        success:
          "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
        warning:
          "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
        danger:
          "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
        neutral:
          "border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]",
        stamp:
          "ll-stamp border-[var(--ll-stamp-red)] bg-[var(--ll-stamp-red-bg)] text-[var(--ll-stamp-red)]",
        obsidian: "auth-obsidian-badge",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
