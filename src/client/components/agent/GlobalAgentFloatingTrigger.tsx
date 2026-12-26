import { Loader2, ShieldAlert, Sparkles } from "lucide-react";
import type { RefObject } from "react";
import { useGlobalAgentActions, useGlobalAgentShell } from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";

interface GlobalAgentFloatingTriggerProps {
  buttonRef?: RefObject<HTMLButtonElement | null>;
  isOnAiTutorPage?: boolean;
}

export function GlobalAgentFloatingTrigger({
  buttonRef,
  isOnAiTutorPage = false,
}: GlobalAgentFloatingTriggerProps) {
  const { locale, t } = useI18n();
  const { toggleDrawer } = useGlobalAgentActions();
  const { drawerOpen, runningCount, pendingActionCount } = useGlobalAgentShell();

  const accentClass = isOnAiTutorPage
    ? "border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)] hover:bg-[var(--surface-hover)]"
    : "bg-[var(--role-primary)] text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)] shadow-2xs";

  const tooltipText = isOnAiTutorPage
    ? locale === "en"
      ? `${t.agent.drawerTitle} (${t.agent.shortcutHint}) — Global drawer (separate from Socratic Tutor)`
      : `${t.agent.drawerTitle}（${t.agent.shortcutHint}）— 全局协作抽屉（独立于当前苏格拉底学伴）`
    : `${t.agent.drawerTitle} (${t.agent.shortcutHint})`;

  const totalBadgeCount = runningCount + pendingActionCount;

  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="global-agent-trigger"
      data-ai-tutor-context={isOnAiTutorPage ? "true" : "false"}
      onClick={toggleDrawer}
      aria-expanded={drawerOpen}
      aria-controls="global-agent-drawer"
      aria-label={`${t.agent.floatingBtnLabel} (${t.agent.shortcutHint})`}
      title={tooltipText}
      className={`print-hidden relative inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 sm:h-auto sm:px-3 sm:py-1.5 ${accentClass}`}
    >
      {runningCount > 0 ? (
        <Loader2
          className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      ) : (
        <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span className="hidden sm:inline">{t.agent.floatingBtnLabel}</span>

      <kbd
        className={`hidden rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium md:inline-block ${
          isOnAiTutorPage
            ? "border border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)]"
            : "border border-[var(--role-primary-ink)]/20 bg-black/20 text-[var(--role-primary-ink)]/90"
        }`}
      >
        ⌘J
      </kbd>

      {runningCount > 0 && (
        <span
          data-testid="global-agent-running-badge"
          className={`hidden items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums sm:inline-flex ${
            isOnAiTutorPage
              ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
              : "bg-[var(--role-primary-ink)]/20 text-[var(--role-primary-ink)]"
          }`}
        >
          {t.agent.runningBadge} {runningCount}
        </span>
      )}

      {pendingActionCount > 0 && (
        <span
          data-testid="global-agent-pending-badge"
          className="hidden items-center gap-1 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-warning-ink)] tabular-nums sm:inline-flex"
        >
          <ShieldAlert className="h-3 w-3" />
          {pendingActionCount}
        </span>
      )}

      {totalBadgeCount > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-1 -right-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1 text-[9px] font-bold text-[var(--tone-warning-ink)] tabular-nums sm:hidden"
        >
          {totalBadgeCount > 9 ? "9+" : totalBadgeCount}
        </span>
      )}
    </button>
  );
}
