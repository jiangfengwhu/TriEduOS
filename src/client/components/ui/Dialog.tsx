import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type DialogVariant = "modal" | "drawer" | "lightbox";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  labelledBy?: string;
  ariaLabel?: string;
  role?: "dialog" | "alertdialog";
  variant?: DialogVariant;
  zIndexClassName?: string;
  maxWidthClassName?: string;
  panelClassName?: string;
  backdropClassName?: string;
  closeOnBackdropClick?: boolean;
  closeOnEscape?: boolean;
  children: ReactNode;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

// Module-level open dialog stack & body scroll-lock ref count
const openDialogStack: string[] = [];
let bodyLockCount = 0;
let savedBodyOverflow = "";

function lockBodyScroll() {
  if (typeof document === "undefined") return;
  if (bodyLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  bodyLockCount += 1;
}

function unlockBodyScroll() {
  if (typeof document === "undefined") return;
  bodyLockCount = Math.max(0, bodyLockCount - 1);
  if (bodyLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
  }
}

export function Dialog({
  open,
  onClose,
  labelledBy,
  ariaLabel,
  role = "dialog",
  variant = "modal",
  zIndexClassName = "z-50",
  maxWidthClassName = "max-w-lg",
  panelClassName,
  backdropClassName,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  children,
}: DialogProps) {
  const dialogId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Keep latest callbacks in refs so polling re-renders never re-run the focus effect
  const onCloseRef = useRef(onClose);
  const closeOnEscapeRef = useRef(closeOnEscape);
  onCloseRef.current = onClose;
  closeOnEscapeRef.current = closeOnEscape;

  useEffect(() => {
    if (!open) return;

    openDialogStack.push(dialogId);
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    lockBodyScroll();

    // Move focus into dialog on open
    const focusTimer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      if (panel.contains(document.activeElement)) return;
      const focusables = panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        panel.focus();
      }
    }, 0);

    function handleKeyDown(event: KeyboardEvent) {
      // Only top-most dialog in the stack responds to Escape & Tab
      if (openDialogStack[openDialogStack.length - 1] !== dialogId) return;

      if (event.key === "Escape" && closeOnEscapeRef.current) {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key === "Tab" && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey) {
          if (
            document.activeElement === first ||
            !panelRef.current.contains(document.activeElement)
          ) {
            event.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !panelRef.current.contains(document.activeElement)
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      const idx = openDialogStack.lastIndexOf(dialogId);
      if (idx !== -1) openDialogStack.splice(idx, 1);
      unlockBodyScroll();
      if (previousFocusRef.current && document.contains(previousFocusRef.current)) {
        previousFocusRef.current.focus();
      }
    };
  }, [open, dialogId]);

  if (!open) return null;

  const defaultBackdropClass =
    variant === "drawer"
      ? "flex justify-end bg-slate-950/55 backdrop-blur-xs"
      : variant === "lightbox"
        ? "flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm"
        : "flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs";

  const panelMotionClass =
    variant === "drawer" ? "k12-drawer-enter-right" : "k12-modal-enter";

  const focusRingClass =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-card)]";

  const defaultPanelClass =
    variant === "drawer"
      ? `flex h-full w-full ${maxWidthClassName} flex-col border-l border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xl ${focusRingClass}`
      : variant === "lightbox"
        ? `relative flex max-h-[92vh] w-full ${maxWidthClassName} flex-col items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)]`
        : `flex max-h-[90vh] w-full ${maxWidthClassName} flex-col rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xl ${focusRingClass}`;

  const dialogNode = (
    <div
      className={`fixed inset-0 ${zIndexClassName} k12-backdrop-enter ${backdropClassName ?? defaultBackdropClass}`}
      role={role}
      aria-modal="true"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : ariaLabel}
      onMouseDown={(e) => {
        if (closeOnBackdropClick && e.target === e.currentTarget) {
          onCloseRef.current();
        }
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className={`${panelMotionClass} ${panelClassName ?? defaultPanelClass}`}
      >
        {children}
      </div>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(dialogNode, document.body);
  }
  return dialogNode;
}
