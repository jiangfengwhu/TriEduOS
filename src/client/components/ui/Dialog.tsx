import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ComponentRef,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const DIALOG_INK_PARAMS: UiFrameParams = { corner: 12, tone: "pencil", subtle: true };

export type DialogVariant = "modal" | "drawer" | "lightbox";

export const DialogRoot = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogPortal = DialogPrimitive.Portal;
export const DialogClose = DialogPrimitive.Close;

export const DialogOverlay = forwardRef<
  ComponentRef<typeof DialogPrimitive.Overlay>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "k12-radix-backdrop fixed inset-0 z-50 bg-[rgb(var(--ll-shade)/0.42)] backdrop-blur-xs motion-reduce:animate-none",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

export const DialogContent = forwardRef<
  ComponentRef<typeof DialogPrimitive.Content>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, children, ...props }, ref) => (
  <DialogPrimitive.Content
    ref={ref}
    className={cn(
      "k12-elevated-surface ll-paper-slip k12-radix-modal fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--ll-radius-paper)] border border-[var(--ll-border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--ll-paper-elevated)] motion-reduce:animate-none",
      className,
    )}
    {...props}
  >
    <UiInkFrame params={DIALOG_INK_PARAMS} kind="dialog" overlay />
    {children}
  </DialogPrimitive.Content>
));
DialogContent.displayName = DialogPrimitive.Content.displayName;

export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex flex-col gap-1 border-b border-[var(--ll-border)] px-5 py-4 compact:px-4 compact:py-3 calm:px-6 calm:py-5",
        className,
      )}
      {...props}
    />
  );
}

export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-end gap-2 border-t border-[var(--ll-border)] px-5 py-3.5 compact:px-4 compact:py-2.5 calm:px-6 calm:py-4",
        className,
      )}
      {...props}
    />
  );
}

export const DialogTitle = forwardRef<
  ComponentRef<typeof DialogPrimitive.Title>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-base font-bold text-[var(--ink-primary)]", className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

export const DialogDescription = forwardRef<
  ComponentRef<typeof DialogPrimitive.Description>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-xs text-[var(--ink-secondary)]", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  labelledBy?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  role?: "dialog" | "alertdialog";
  variant?: DialogVariant;
  zIndexClassName?: string;
  maxWidthClassName?: string;
  panelClassName?: string;
  backdropClassName?: string;
  closeOnBackdropClick?: boolean;
  closeOnEscape?: boolean;
  dataTestId?: string;
  children: ReactNode;
}

/**
 * Unified matte Dialog built on `@radix-ui/react-dialog`.
 * - Smooth enter & exit transitions driven by Radix Presence + `data-[state=open|closed]`
 *   (no `!open` hard-cut unmount in browser).
 * - Native WAI-ARIA `aria-modal`, focus trap, Escape handling, and focus restoration.
 * - SSR-safe fallback so `renderToStaticMarkup` renders open dialogs predictably.
 */
export function Dialog({
  open,
  onClose,
  labelledBy,
  ariaLabel,
  ariaDescribedBy,
  role = "dialog",
  variant = "modal",
  zIndexClassName = "z-50",
  maxWidthClassName = "max-w-lg",
  panelClassName,
  backdropClassName,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  dataTestId,
  children,
}: DialogProps) {
  const defaultBackdropClass =
    variant === "drawer"
      ? "flex justify-end bg-[rgb(var(--ll-shade)/0.42)] backdrop-blur-xs"
      : variant === "lightbox"
        ? "flex items-center justify-center bg-[rgb(var(--ll-shade)/0.76)] p-4 backdrop-blur-sm"
        : "flex items-center justify-center bg-[rgb(var(--ll-shade)/0.42)] p-4 backdrop-blur-xs";

  const panelMotionClass =
    variant === "drawer"
      ? "k12-drawer-enter-right k12-radix-drawer-right"
      : "k12-modal-enter k12-radix-modal";

  const focusRingClass =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-elevated)]";

  const defaultPanelClass =
    variant === "drawer"
      ? `flex h-full w-full ${maxWidthClassName} flex-col border-l border-[var(--ll-border)] bg-[var(--surface-elevated)] shadow-[var(--ll-shadow-slip)] ${focusRingClass}`
      : variant === "lightbox"
        ? `relative flex max-h-[92vh] w-full ${maxWidthClassName} flex-col items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)]`
        : `k12-elevated-surface ll-paper-slip flex max-h-[90vh] w-full ${maxWidthClassName} flex-col overflow-hidden rounded-[var(--ll-radius-paper)] ${focusRingClass}`;

  const positionWrapperClass =
    variant === "drawer"
      ? "fixed inset-y-0 right-0 flex h-full w-full justify-end pointer-events-none"
      : "fixed inset-0 flex items-center justify-center p-4 pointer-events-none";

  // SSR-safe render when `document` is unavailable (e.g. `renderToStaticMarkup` in tests)
  if (typeof document === "undefined") {
    if (!open) return null;
    return (
      <div
        data-testid={dataTestId}
        className={cn(
          "fixed inset-0 k12-backdrop-enter",
          zIndexClassName,
          backdropClassName ?? defaultBackdropClass,
        )}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-describedby={ariaDescribedBy}
      >
        <div
          tabIndex={-1}
          className={cn(panelMotionClass, panelClassName ?? defaultPanelClass)}
        >
          {children}
        </div>
      </div>
    );
  }

  return (
    <DialogPrimitive.Root
      open={open}
      modal
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            "fixed inset-0 k12-backdrop-enter k12-radix-backdrop motion-reduce:animate-none",
            zIndexClassName,
            backdropClassName ?? defaultBackdropClass,
          )}
        />
        <div className={cn(positionWrapperClass, zIndexClassName)}>
          <DialogPrimitive.Content
            data-testid={dataTestId}
            role={role}
            aria-modal="true"
            aria-labelledby={labelledBy}
            aria-label={labelledBy ? undefined : (ariaLabel ?? "Dialog")}
            aria-describedby={ariaDescribedBy}
            onEscapeKeyDown={(event) => {
              if (!closeOnEscape) {
                event.preventDefault();
              }
            }}
            onPointerDownOutside={(event) => {
              if (!closeOnBackdropClick) {
                event.preventDefault();
              }
            }}
            onInteractOutside={(event) => {
              if (!closeOnBackdropClick) {
                event.preventDefault();
              }
            }}
            className={cn(
              "pointer-events-auto relative motion-reduce:animate-none",
              panelMotionClass,
              panelClassName ?? defaultPanelClass,
            )}
          >
            {variant === "modal" && (
              <UiInkFrame params={DIALOG_INK_PARAMS} kind="dialog" overlay />
            )}
            {children}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
