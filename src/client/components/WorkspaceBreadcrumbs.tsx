import { ChevronRight, Home, X } from "lucide-react";
import type { WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";

export interface WorkspaceBreadcrumbsProps {
  role: WorkspaceRole;
  activeTab: string;
  activeTabLabel: string;
  /** 可选上下文标签（如家长端当前选中的孩子姓名、或搜索深链定位的实体标题） */
  contextLabel?: string | null;
  /** 仅当存在可清除的实体深链上下文时提供清除回调 */
  onClearContext?: () => void;
  onNavigateTab: (tab: string) => void;
}

/**
 * 工作台主内容区顶部常驻面包屑导航：
 * 展示“角色工作台 / 当前激活模块 [/ 当前上下文]”，支持一键返回工作台首页或清除实体焦点。
 */
export function WorkspaceBreadcrumbs({
  role,
  activeTab,
  activeTabLabel,
  contextLabel,
  onClearContext,
  onNavigateTab,
}: WorkspaceBreadcrumbsProps) {
  const { locale, t } = useI18n();
  const isOverview = activeTab === "overview";
  const trimmedContext = contextLabel?.trim() || "";
  const workspaceRootLabel =
    locale === "en"
      ? `${t.roles[role]} ${t.breadcrumbs.homeSuffix}`
      : `${t.roles[role]}${t.breadcrumbs.homeSuffix}`;

  return (
    <nav
      aria-label={t.breadcrumbs.ariaLabel}
      data-testid="workspace-breadcrumbs"
      className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-[var(--ink-muted)]"
    >
      <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
        <li className="inline-flex min-w-0 items-center">
          {isOverview && !trimmedContext ? (
            <span
              aria-current="page"
              className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]"
            >
              <Home className="h-3.5 w-3.5 shrink-0 text-[var(--role-soft-ink)]" aria-hidden="true" />
              <span className="truncate">{workspaceRootLabel}</span>
            </span>
          ) : (
            <button
              type="button"
              data-testid="breadcrumb-home-btn"
              onClick={() => {
                onClearContext?.();
                onNavigateTab("overview");
              }}
              title={t.breadcrumbs.backToOverview}
              className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <Home className="h-3.5 w-3.5 shrink-0 text-[var(--role-soft-ink)]" aria-hidden="true" />
              <span className="truncate">{workspaceRootLabel}</span>
            </button>
          )}
        </li>

        {!isOverview && (
          <>
            <li aria-hidden="true" className="text-[var(--ink-muted)]/60">
              <ChevronRight className="h-3.5 w-3.5" />
            </li>
            <li className="inline-flex min-w-0 items-center">
              {trimmedContext ? (
                <button
                  type="button"
                  data-testid="breadcrumb-tab-btn"
                  onClick={() => onClearContext?.()}
                  className="truncate rounded-lg px-1.5 py-0.5 font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {activeTabLabel}
                </button>
              ) : (
                <span
                  aria-current="page"
                  data-testid="breadcrumb-current-tab"
                  className="truncate font-semibold text-[var(--ink-primary)]"
                >
                  {activeTabLabel}
                </span>
              )}
            </li>
          </>
        )}

        {trimmedContext && (
          <>
            <li aria-hidden="true" className="text-[var(--ink-muted)]/60">
              <ChevronRight className="h-3.5 w-3.5" />
            </li>
            <li className="inline-flex min-w-0 max-w-[260px] items-center gap-1">
              <span
                aria-current="page"
                data-testid="breadcrumb-context-label"
                className="truncate rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 font-medium text-[var(--role-soft-ink)]"
              >
                {trimmedContext}
              </span>
              {onClearContext && (
                <button
                  type="button"
                  data-testid="breadcrumb-clear-context-btn"
                  onClick={onClearContext}
                  aria-label={t.breadcrumbs.clearContext}
                  title={t.breadcrumbs.clearContext}
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </li>
          </>
        )}
      </ol>
    </nav>
  );
}
