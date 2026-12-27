import type { ReactNode } from "react";
import { toast } from "sonner";
import { useSandbox } from "../context/SandboxContext";
import { useI18n } from "../i18n/context";
import { cn } from "../lib/utils";

export interface SandboxWriteGuardProps {
  /** Contextual hint displayed in the tooltip and toast when sandbox mode blocks the action. */
  hint?: string;
  /** Horizontal alignment of the floating tooltip relative to the guarded trigger. */
  tooltipAlign?: "left" | "right";
  /** Extra classes applied to the wrapper container (e.g. w-full for full-width submit buttons). */
  className?: string;
  children: ReactNode;
}

/**
 * Wraps high-frequency mutating triggers in read-only sandbox mode with a floating
 * conversion tooltip on hover/focus and a guided toast on click.
 * Passes children through untouched when not in sandbox mode.
 */
export function SandboxWriteGuard({
  hint,
  tooltipAlign = "right",
  className,
  children,
}: SandboxWriteGuardProps) {
  const { isSandbox, onUpgradeToAuth } = useSandbox();
  const { t } = useI18n();

  if (!isSandbox) {
    return <>{children}</>;
  }

  const resolvedHint = hint ?? t.auth.sandboxReadOnlyActionHint;

  function handleGuardedClick() {
    toast.info(resolvedHint, {
      action: {
        label: t.auth.sandboxSignInRegisterCta,
        onClick: onUpgradeToAuth,
      },
    });
  }

  return (
    <div
      data-testid="sandbox-write-guard"
      tabIndex={0}
      onClick={handleGuardedClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleGuardedClick();
        }
      }}
      className={cn(
        "group relative inline-flex cursor-not-allowed rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1",
        className,
      )}
    >
      {children}
      <div
        role="tooltip"
        data-testid="sandbox-write-guard-tooltip"
        className={cn(
          "pointer-events-none absolute top-full z-30 mt-2 w-64 rounded-lg bg-[var(--ink-primary)] px-3 py-2 text-xs leading-relaxed text-[var(--surface-card)] opacity-0 shadow-lg transition duration-150 group-hover:opacity-100 group-focus-within:opacity-100",
          tooltipAlign === "left" ? "left-0" : "right-0",
        )}
      >
        <div
          aria-hidden="true"
          className={cn(
            "absolute -top-1 h-2 w-2 rotate-45 bg-[var(--ink-primary)]",
            tooltipAlign === "left" ? "left-6" : "right-6",
          )}
        />
        {resolvedHint}
      </div>
    </div>
  );
}
