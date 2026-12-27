import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const BUTTON_INK_PARAMS: UiFrameParams = { corner: 8, tone: "pencil", subtle: true };
const BUTTON_PRIMARY_INK_PARAMS: UiFrameParams = { corner: 8, tone: "ink", subtle: true };

export const buttonVariants = cva(
  "ll-pressable relative inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[var(--ll-radius-control)] text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)] disabled:pointer-events-none disabled:opacity-55 [&_svg]:pointer-events-none [&_svg]:shrink-0 cursor-pointer",
  {
    variants: {
      variant: {
        default: "k12-btn-primary text-white shadow-[var(--ll-shadow-card)]",
        secondary:
          "border border-[var(--ll-border)] bg-[var(--ll-paper-2)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] hover:border-[var(--ll-border-strong)]",
        outline:
          "border border-[var(--ll-border)] bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-[var(--ll-shadow-card)] hover:bg-[var(--surface-hover)] hover:border-[var(--ll-border-strong)]",
        ghost:
          "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]",
        soft:
          "border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)] hover:brightness-95",
        destructive:
          "border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] hover:brightness-95",
        link: "text-[var(--role-soft-ink)] underline-offset-4 hover:underline",
      },
      size: {
        xs: "h-7 rounded-[var(--ll-radius-control)] px-2.5 text-xs",
        sm: "h-8 rounded-[var(--ll-radius-control)] px-3 text-xs",
        default: "h-[var(--ll-control-h)] px-4 py-2 text-sm",
        lg: "h-10.5 px-5 text-sm font-semibold",
        icon: "h-9 w-9 p-0",
        "icon-sm": "h-7 w-7 rounded-[var(--ll-radius-control)] p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
  inked?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      loading = false,
      inked,
      disabled,
      children,
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot : "button";
    const showInk =
      !asChild &&
      (inked ?? (variant === "outline" || variant === "secondary" || variant === "default" || variant === undefined));

    return (
      <Comp
        ref={ref}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      >
        {asChild ? (
          children
        ) : (
          <>
            {showInk && (
              <UiInkFrame params={variant === "default" || variant === undefined ? BUTTON_PRIMARY_INK_PARAMS : BUTTON_INK_PARAMS}
                kind="button"
                overlay
              />
            )}
            {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {children}
          </>
        )}
      </Comp>
    );
  },
);

Button.displayName = "Button";
