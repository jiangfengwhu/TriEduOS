import { X } from "lucide-react";
import { useEffect, useId, useState, type HTMLAttributes, type ReactNode } from "react";
import { Drawer as VaulDrawer } from "vaul";
import { cn } from "../../lib/utils";
import { Dialog } from "./Dialog";

export type SheetSide = "right" | "left" | "bottom";

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: SheetSide;
  title?: string;
  description?: string;
  ariaLabel?: string;
  maxWidthClassName?: string;
  className?: string;
  showCloseButton?: boolean;
  closeLabel?: string;
  children: ReactNode;
}

/**
 * Architectural matte Sheet supporting desktop side slide-overs (`left` / `right`)
 * and mobile bottom drawers powered by `vaul` (`side="bottom"`).
 */
export function Sheet({
  open,
  onOpenChange,
  side = "right",
  title,
  description,
  ariaLabel,
  maxWidthClassName = "max-w-md",
  className,
  showCloseButton = true,
  closeLabel = "Close",
  children,
}: SheetProps) {
  const titleId = useId();

  if (side === "bottom") {
    return (
      <VaulDrawer.Root open={open} onOpenChange={onOpenChange}>
        <VaulDrawer.Portal>
          <VaulDrawer.Overlay className="k12-backdrop-enter fixed inset-0 z-50 bg-black/45 backdrop-blur-xs" />
          <VaulDrawer.Content
            aria-label={title ? undefined : ariaLabel}
            className={cn(
              "fixed inset-x-0 bottom-0 z-50 mt-24 flex max-h-[88vh] flex-col rounded-t-2xl border-t border-[var(--surface-border)] bg-[var(--surface-elevated)] text-[var(--ink-primary)] shadow-[var(--shadow-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset",
              className,
            )}
          >
            <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-[var(--surface-border)]" />
            {(title || description || showCloseButton) && (
              <div className="flex items-start justify-between gap-3 border-b border-[var(--surface-border)] px-5 py-3.5">
                <div className="min-w-0">
                  {title && (
                    <VaulDrawer.Title className="truncate text-sm font-semibold text-[var(--ink-primary)]">
                      {title}
                    </VaulDrawer.Title>
                  )}
                  {description && (
                    <VaulDrawer.Description className="mt-0.5 text-xs text-[var(--ink-muted)]">
                      {description}
                    </VaulDrawer.Description>
                  )}
                </div>
                {showCloseButton && (
                  <button
                    type="button"
                    onClick={() => onOpenChange(false)}
                    aria-label={closeLabel}
                    className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
          </VaulDrawer.Content>
        </VaulDrawer.Portal>
      </VaulDrawer.Root>
    );
  }

  const isLeft = side === "left";
  return (
    <Dialog
      open={open}
      onClose={() => onOpenChange(false)}
      variant="drawer"
      labelledBy={title ? titleId : undefined}
      ariaLabel={title ? undefined : ariaLabel}
      maxWidthClassName={maxWidthClassName}
      backdropClassName={cn(
        "flex bg-black/45 backdrop-blur-xs",
        isLeft ? "justify-start" : "justify-end",
      )}
      panelClassName={cn(
        "flex h-full w-full flex-col bg-[var(--surface-elevated)] text-[var(--ink-primary)] shadow-[var(--shadow-elevated)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]",
        isLeft
          ? "k12-drawer-enter-left border-r border-[var(--surface-border)]"
          : "k12-drawer-enter-right border-l border-[var(--surface-border)]",
        maxWidthClassName,
        className,
      )}
    >
      {(title || description || showCloseButton) && (
        <div className="flex items-start justify-between gap-3 border-b border-[var(--surface-border)] px-5 py-4">
          <div className="min-w-0">
            {title && (
              <h2 id={titleId} className="truncate text-sm font-semibold text-[var(--ink-primary)]">
                {title}
              </h2>
            )}
            {description && (
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{description}</p>
            )}
          </div>
          {showCloseButton && (
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label={closeLabel}
              className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </Dialog>
  );
}

/**
 * ResponsiveSheet automatically renders a `vaul` bottom drawer on mobile viewports (<768px)
 * and a side slide-over sheet on desktop viewports (>=768px).
 */
export function ResponsiveSheet({
  desktopSide = "right",
  ...props
}: Omit<SheetProps, "side"> & { desktopSide?: "left" | "right" }) {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia("(max-width: 767px)");
    const onChange = () => setIsMobile(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return <Sheet side={isMobile ? "bottom" : desktopSide} {...props} />;
}

export function SheetHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex flex-col space-y-1 border-b border-[var(--surface-border)] px-5 py-4",
        className,
      )}
      {...props}
    />
  );
}

export function SheetTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2
      className={cn("text-sm font-semibold tracking-tight text-[var(--ink-primary)]", className)}
      {...props}
    />
  );
}

export function SheetDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-xs text-[var(--ink-muted)]", className)} {...props} />;
}

export function SheetBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex-1 overflow-y-auto p-5", className)} {...props} />;
}

export function SheetFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex items-center justify-end gap-2 border-t border-[var(--surface-border)] px-5 py-3.5",
        className,
      )}
      {...props}
    />
  );
}
