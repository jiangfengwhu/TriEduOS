import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useEffect, useState, type HTMLAttributes, type ReactNode } from "react";
import { Drawer as VaulDrawer } from "vaul";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { cn } from "../../lib/utils";

const SHEET_INK_PARAMS: UiFrameParams = { corner: 4, tone: "pencil", subtle: true };

export type SheetSide = "right" | "left";

export const MOBILE_SHEET_BREAKPOINT_PX = 768;

/**
 * Tracks whether the viewport is below the mobile sheet breakpoint (default 768px).
 * Safe in SSR / Node test environments (returns `false`).
 */
export function useIsMobileViewport(breakpointPx = MOBILE_SHEET_BREAKPOINT_PX): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(`(max-width: ${breakpointPx - 1}px)`).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = `(max-width: ${breakpointPx - 1}px)`;
    const mql = window.matchMedia(query);
    const update = (event?: MediaQueryListEvent) => {
      setIsMobile(typeof event?.matches === "boolean" ? event.matches : mql.matches);
    };
    update();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", update);
      return () => mql.removeEventListener("change", update);
    }
    return undefined;
  }, [breakpointPx]);

  return isMobile;
}

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  side?: SheetSide;
  /** On `<768px` mobile viewports, render as a swipe-to-dismiss Vaul bottom sheet (default `true`). */
  mobileBottomSheet?: boolean;
  labelledBy?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  zIndexClassName?: string;
  maxWidthClassName?: string;
  panelClassName?: string;
  backdropClassName?: string;
  mobilePanelClassName?: string;
  closeOnBackdropClick?: boolean;
  closeOnEscape?: boolean;
  dataTestId?: string;
  "data-testid"?: string;
  children: ReactNode;
}

/**
 * Unified responsive Sheet primitive:
 * - Desktop (`>=768px`): `@radix-ui/react-dialog` side slide-in / slide-out drawer with
 *   WAI-ARIA focus trap, Escape handling, and smooth enter/exit keyframes.
 * - Mobile (`<768px`, when `mobileBottomSheet` is true): `vaul` swipe-to-dismiss bottom drawer
 *   with a top drag handle and `data-vaul-no-drag` content protection so 390px close buttons
 *   never suffer gesture/click interception.
 */
export function Sheet({
  open,
  onClose,
  side = "right",
  mobileBottomSheet = true,
  labelledBy,
  ariaLabel,
  ariaDescribedBy,
  zIndexClassName = "z-50",
  maxWidthClassName = "max-w-lg",
  panelClassName,
  backdropClassName,
  mobilePanelClassName,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  dataTestId: dataTestIdProp,
  "data-testid": dataTestIdAttr,
  children,
}: SheetProps) {
  const dataTestId = dataTestIdProp ?? dataTestIdAttr;
  const isMobile = useIsMobileViewport();
  const useVaulMobile = mobileBottomSheet && isMobile && typeof document !== "undefined";

  const focusRingClass =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset";

  const sideAlignClass = side === "left" ? "justify-start" : "justify-end";
  const sidePositionClass = side === "left" ? "left-0" : "right-0";
  const sideBorderClass =
    side === "left"
      ? "border-r border-[var(--ll-border-strong)]"
      : "border-l border-[var(--ll-border-strong)]";
  const sideMotionClass =
    side === "left"
      ? "k12-drawer-enter-left k12-radix-drawer-left"
      : "k12-drawer-enter-right k12-radix-drawer-right";

  const defaultDesktopPanelClass = cn(
    "ll-paper-slip flex h-full w-full flex-col bg-[var(--ll-paper-elevated)] shadow-[var(--ll-shadow-slip)]",
    sideBorderClass,
    maxWidthClassName,
    focusRingClass,
  );

  const defaultBackdropClass = cn(
    "bg-[rgb(var(--ll-shade)/0.42)] backdrop-blur-xs",
    sideAlignClass,
  );

  // SSR-safe fallback for `renderToStaticMarkup`
  if (typeof document === "undefined") {
    if (!open) return null;
    return (
      <div
        data-testid={dataTestId}
        className={cn(
          "fixed inset-0 flex k12-backdrop-enter",
          zIndexClassName,
          sideAlignClass,
          backdropClassName ?? defaultBackdropClass,
        )}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-describedby={ariaDescribedBy}
      >
        <div
          tabIndex={-1}
          className={cn(sideMotionClass, panelClassName ?? defaultDesktopPanelClass)}
        >
          {children}
        </div>
      </div>
    );
  }

  // Mobile `<768px`: Vaul swipe-to-dismiss bottom drawer
  if (useVaulMobile) {
    return (
      <VaulDrawer.Root
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            onClose();
          }
        }}
        dismissible={closeOnBackdropClick}
        handleOnly
      >
        <VaulDrawer.Portal>
          <VaulDrawer.Overlay
            className={cn(
              "fixed inset-0 k12-backdrop-enter k12-radix-backdrop bg-[rgb(var(--ll-shade)/0.48)] backdrop-blur-xs motion-reduce:animate-none",
              zIndexClassName,
              backdropClassName,
            )}
          />
          <VaulDrawer.Content
            data-testid={dataTestId}
            aria-modal="true"
            aria-labelledby={labelledBy}
            aria-label={labelledBy ? undefined : (ariaLabel ?? "Drawer")}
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
            className={cn(
              "ll-paper-slip fixed inset-x-0 bottom-0 flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[var(--ll-radius-paper)] border-t border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] shadow-[var(--ll-shadow-slip)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]",
              zIndexClassName,
              mobilePanelClassName,
            )}
          >
            {/* Dedicated drag handle zone: keeps header close buttons 100% free of swipe interception */}
            <div className="flex shrink-0 items-center justify-center py-2.5">
              <VaulDrawer.Handle className="h-1.5 w-10 rounded-full bg-[var(--ll-border-strong)]" />
            </div>
            <div
              data-vaul-no-drag=""
              className="flex min-h-0 flex-1 flex-col overflow-hidden pb-[env(safe-area-inset-bottom,0px)]"
            >
              {children}
            </div>
          </VaulDrawer.Content>
        </VaulDrawer.Portal>
      </VaulDrawer.Root>
    );
  }

  // Desktop `>=768px` (or `mobileBottomSheet={false}`): Radix Dialog side drawer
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
        <div
          className={cn(
            "pointer-events-none fixed inset-y-0 flex h-full w-full",
            sidePositionClass,
            sideAlignClass,
            zIndexClassName,
          )}
        >
          <DialogPrimitive.Content
            data-testid={dataTestId}
            role="dialog"
            aria-modal="true"
            aria-labelledby={labelledBy}
            aria-label={labelledBy ? undefined : (ariaLabel ?? "Drawer")}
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
              sideMotionClass,
              panelClassName ?? defaultDesktopPanelClass,
            )}
          >
            <UiInkFrame params={SHEET_INK_PARAMS} kind="sheet-panel" overlay />
            {children}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function SheetHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-between gap-3 border-b border-[var(--ll-border)] px-5 py-4 compact:px-4 compact:py-3 calm:px-6 calm:py-5",
        className,
      )}
      {...props}
    />
  );
}

export function SheetBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "k12-scroll-area ll-scroll-area min-h-0 flex-1 overflow-y-auto px-5 py-4 compact:px-4 compact:py-3 calm:px-6 calm:py-5",
        className,
      )}
      {...props}
    />
  );
}

export function SheetFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--ll-border)] px-5 py-3.5 compact:px-4 compact:py-2.5 calm:px-6 calm:py-4",
        className,
      )}
      {...props}
    />
  );
}
