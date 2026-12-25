import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, useState, type HTMLAttributes, type ImgHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const avatarVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] font-semibold select-none",
  {
    variants: {
      size: {
        xs: "h-6 w-6 text-[10px]",
        sm: "h-8 w-8 text-xs",
        md: "h-9 w-9 text-xs",
        lg: "h-11 w-11 text-sm",
      },
      tone: {
        neutral: "bg-[var(--surface-muted)] text-[var(--ink-primary)]",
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

export const AvatarImage = forwardRef<HTMLImageElement, ImgHTMLAttributes<HTMLImageElement>>(
  ({ className, onError, alt = "", ...props }, ref) => {
    const [failed, setFailed] = useState(false);
    if (failed || !props.src) return null;
    return (
      <img
        ref={ref}
        alt={alt}
        onError={(e) => {
          setFailed(true);
          onError?.(e);
        }}
        className={cn("aspect-square h-full w-full object-cover", className)}
        {...props}
      />
    );
  },
);
AvatarImage.displayName = "AvatarImage";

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
