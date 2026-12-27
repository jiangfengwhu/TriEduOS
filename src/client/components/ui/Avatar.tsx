import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const avatarVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--ll-border)] bg-[var(--ll-paper-2)] font-semibold shadow-[var(--ll-shadow-hair)] select-none",
  {
    variants: {
      size: {
        xs: "h-6 w-6 text-xs",
        sm: "h-8 w-8 text-xs",
        md: "h-9 w-9 text-xs",
        lg: "h-11 w-11 text-sm",
      },
      tone: {
        neutral: "bg-[var(--ll-paper-2)] text-[var(--ll-ink)]",
        role: "border-[var(--role-primary-hover)] bg-[var(--role-primary)] text-white",
        soft: "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]",
      },
    },
    defaultVariants: {
      size: "sm",
      tone: "neutral",
    },
  },
);

export interface AvatarProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof avatarVariants> {}

export const Avatar = forwardRef<HTMLSpanElement, AvatarProps>(
  ({ className, size, tone, ...props }, ref) => (
    <span ref={ref} className={cn(avatarVariants({ size, tone }), className)} {...props} />
  ),
);
Avatar.displayName = "Avatar";

export const AvatarFallback = forwardRef<HTMLSpanElement, HTMLAttributes<HTMLSpanElement>>(
  ({ className, ...props }, ref) => (
    <span
      ref={ref}
      className={cn(
        "flex h-full w-full items-center justify-center rounded-full leading-none tracking-tight",
        className,
      )}
      {...props}
    />
  ),
);
AvatarFallback.displayName = "AvatarFallback";
