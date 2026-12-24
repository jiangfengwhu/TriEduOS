import { Loader2, ShieldAlert, Sparkles } from "lucide-react";
import type { RefObject } from "react";
import { useGlobalAgent } from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";

interface GlobalAgentFloatingTriggerProps {
  buttonRef?: RefObject<HTMLButtonElement | null>;
}

export function GlobalAgentFloatingTrigger({ buttonRef }: GlobalAgentFloatingTriggerProps) {
  const { t } = useI18n();
  const { drawerOpen, toggleDrawer, runningCount, pendingActionCount, role } = useGlobalAgent();

  const accentClass =
    role === "teacher"
      ? "bg-indigo-600 hover:bg-indigo-700 shadow-indigo-500/25"
      : role === "student"
        ? "bg-emerald-600 hover:bg-emerald-700 shadow-emerald-500/25"
        : "bg-[var(--role-primary)] hover:opacity-95 shadow-amber-700/25";

  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="global-agent-trigger"
      onClick={toggleDrawer}
      aria-expanded={drawerOpen}
      aria-controls="global-agent-drawer"
      aria-label={`${t.agent.floatingBtnLabel} (${t.agent.shortcutHint})`}
      title={`${t.agent.drawerTitle} (${t.agent.shortcutHint})`}
      className={`print-hidden fixed right-4 bottom-5 z-40 inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-xs font-semibold text-white shadow-xl transition hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 sm:right-6 sm:bottom-6 sm:text-sm ${accentClass}`}
    >
      {runningCount > 0 ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <Sparkles className="h-4 w-4" />
      )}
      <span>{t.agent.floatingBtnLabel}</span>

      <kbd className="hidden rounded-md bg-white/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white/90 sm:inline-block">
        ⌘K
      </kbd>

      {runningCount > 0 && (
        <span
          data-testid="global-agent-running-badge"
          className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-bold text-white tabular-nums"
        >
          {t.agent.runningBadge} {runningCount}
        </span>
      )}

      {pendingActionCount > 0 && (
        <span
          data-testid="global-agent-pending-badge"
          className="inline-flex items-center gap-1 rounded-full bg-amber-300 px-2 py-0.5 text-[10px] font-bold text-slate-950 shadow-xs tabular-nums"
        >
          <ShieldAlert className="h-3 w-3" />
          {pendingActionCount}
        </span>
      )}
    </button>
  );
}
