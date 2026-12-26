import { Loader2, ShieldAlert, Sparkles } from "lucide-react";
import { useGlobalAgentActions, useGlobalAgentShell } from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";

export interface GlobalAgentDockProps {
  /** 移动端是否存在底部导航栏（如家长端底部 TabBar），为悬浮胶囊预留安全间距 */
  hasMobileBottomNav?: boolean;
  /** 当前页面/班级/子女/实体的动态上下文标签 */
  contextLabel?: string | null;
}

/**
 * 底部居中悬浮的轻量 AI 唤起胶囊（AI-Native Command Dock）。
 * 动态感知当前页面/班级/子女/实体上下文，点击或按 ⌘J 立即唤起居中 AI 命令工作区。
 */
export function GlobalAgentDock({
  hasMobileBottomNav = false,
  contextLabel,
}: GlobalAgentDockProps) {
  const { t } = useI18n();
  const {
    role,
    activeTab,
    drawerOpen,
    examLockState,
    runningCount,
    pendingActionCount,
  } = useGlobalAgentShell();
  const { toggleDrawer } = useGlobalAgentActions();

  const isExamAILocked = Boolean(examLockState?.locked);
  const isOnAiTutorPage = role === "student" && activeTab === "ai-tutor";

  // 打开工作区、考试锁定或已在学生专注 AI 导师页时隐藏底部胶囊，避免遮挡输入区
  if (drawerOpen || isExamAILocked || isOnAiTutorPage) {
    return null;
  }

  const primaryContextLabel = contextLabel?.trim() || "";

  const positionClasses = hasMobileBottomNav
    ? "bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] lg:bottom-5"
    : "bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] lg:bottom-5";

  return (
    <div
      className={`print-hidden pointer-events-none fixed inset-x-0 z-30 flex justify-center px-4 ${positionClasses}`}
    >
      <button
        type="button"
        data-testid="global-agent-dock"
        onClick={toggleDrawer}
        aria-label={t.agent.dockAriaLabel}
        title={`${t.agent.drawerTitle} (${t.agent.shortcutHint})`}
        className="pointer-events-auto group flex w-full max-w-[440px] items-center gap-2.5 rounded-full border border-[var(--surface-border-strong)] bg-[var(--surface-elevated)]/95 px-3 py-2 text-left text-xs text-[var(--ink-secondary)] shadow-[var(--shadow-elevated)] backdrop-blur-md transition duration-150 hover:border-[var(--role-border)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-canvas)] motion-reduce:transition-none"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--role-primary)] text-[var(--role-primary-ink)]">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
        </span>

        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]">
          {t.agent.dockPlaceholder}
        </span>

        {primaryContextLabel && (
          <span
            data-testid="global-agent-dock-context"
            className="hidden max-w-[132px] shrink-0 truncate rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)] sm:inline-block"
          >
            {primaryContextLabel}
          </span>
        )}

        {runningCount > 0 && (
          <span
            data-testid="global-agent-dock-running"
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--tone-info-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-info-ink)] tabular-nums"
          >
            <Loader2
              className="h-2.5 w-2.5 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {runningCount}
          </span>
        )}

        {pendingActionCount > 0 && (
          <span
            data-testid="global-agent-dock-pending"
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-warning-ink)] tabular-nums"
          >
            <ShieldAlert className="h-2.5 w-2.5" aria-hidden="true" />
            {pendingActionCount}
          </span>
        )}

        <kbd className="hidden shrink-0 rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[var(--ink-muted)] sm:inline-block">
          ⌘J
        </kbd>
      </button>
    </div>
  );
}
