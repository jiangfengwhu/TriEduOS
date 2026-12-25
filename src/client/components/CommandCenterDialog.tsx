import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  ClipboardCheck,
  CornerDownLeft,
  FileText,
  Globe,
  GraduationCap,
  Keyboard,
  KeyRound,
  Library,
  Loader2,
  Megaphone,
  MessageSquarePlus,
  Moon,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { WorkspaceRole } from "../../shared/types";
import { useOptionalGlobalAgentActions } from "../agent/GlobalAgentProvider";
import { useI18n } from "../i18n/context";
import {
  searchGlobalEntities,
  type GlobalSearchEntityType,
  type GlobalSearchGroup,
  type GlobalSearchItem,
} from "../lib/search-api";
import { isAbortError } from "../lib/useAsyncResource";
import { useTheme } from "../theme/context";
import { Badge } from "./ui/Badge";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "./ui/Command";

export interface CommandCenterNavItem {
  id: string;
  label: string;
  icon: ReactNode;
  badgeCount?: number;
}

export interface CommandCenterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: WorkspaceRole;
  activeTab: string;
  navItems: CommandCenterNavItem[];
  onChangeTab: (tab: string) => void;
  onSelectSearchResult?: (item: GlobalSearchItem) => void;
  onOpenAIModal: () => void;
  onOpenChangePassword?: () => void;
  onOpenShortcutHelp?: () => void;
}

export const SEARCH_DEBOUNCE_MS = 250;

function renderEntityIcon(entityType: GlobalSearchEntityType): ReactNode {
  switch (entityType) {
    case "class":
      return <Users className="h-3.5 w-3.5" />;
    case "assignment":
      return <ClipboardCheck className="h-3.5 w-3.5" />;
    case "announcement":
      return <Megaphone className="h-3.5 w-3.5" />;
    case "student":
      return <GraduationCap className="h-3.5 w-3.5" />;
    case "textbook":
      return <Library className="h-3.5 w-3.5" />;
    case "lesson_plan":
      return <FileText className="h-3.5 w-3.5" />;
    case "mistake":
      return <BookOpen className="h-3.5 w-3.5" />;
    case "course":
      return <BookOpen className="h-3.5 w-3.5" />;
  }
}

const ROLE_NAV_BILINGUAL_KEYWORDS: Record<WorkspaceRole, Record<string, string[]>> = {
  teacher: {
    overview: ["overview", "dashboard", "home", "总览", "首页", "仪表盘", "工作台"],
    textbooks: ["textbooks", "curriculum", "books", "教材", "课标", "电子课本"],
    "lesson-prep": ["lesson", "prep", "plan", "备课", "教案", "课件"],
    classes: ["classes", "roster", "students", "timetable", "班级", "花名册", "课表", "排课"],
    grading: ["grading", "assignments", "homework", "scores", "作业", "批改", "阅卷", "成绩"],
    admin: ["admin", "announcements", "attendance", "leave", "班务", "公告", "考勤", "请假"],
    messages: ["messages", "chat", "parents", "私信", "消息", "家校沟通"],
  },
  student: {
    overview: ["overview", "today", "home", "今日", "首页", "总览", "学习台"],
    textbooks: ["textbooks", "curriculum", "books", "教材", "课本"],
    homework: ["homework", "assignments", "tasks", "作业", "提交"],
    mistakes: ["mistakes", "errors", "review", "practice", "错题", "错题本", "练习"],
    "ai-tutor": ["tutor", "socratic", "ai", "study", "学伴", "苏格拉底", "辅导", "答疑"],
    progress: ["progress", "grades", "analytics", "学情", "进步", "成绩", "雷达图"],
  },
  parent: {
    overview: ["overview", "companion", "home", "伴学", "首页", "总览", "学情"],
    textbooks: ["textbooks", "curriculum", "books", "教材", "课本"],
    "weekly-reports": ["weekly", "reports", "summary", "ai", "周报", "学情周报", "报告"],
    attendance: ["attendance", "notices", "leave", "考勤", "通知", "公告", "请假"],
    communication: ["communication", "messages", "teacher", "家校", "沟通", "私信", "联系老师"],
  },
};

export function getRoleNavKeywords(role: WorkspaceRole, navId: string): string[] {
  return ROLE_NAV_BILINGUAL_KEYWORDS[role]?.[navId] ?? [navId];
}

export function CommandCenterDialog({
  open,
  onOpenChange,
  role,
  activeTab,
  navItems,
  onChangeTab,
  onSelectSearchResult,
  onOpenAIModal,
  onOpenChangePassword,
  onOpenShortcutHelp,
}: CommandCenterDialogProps) {
  const { locale, setLocale, t, pick } = useI18n();
  const { theme, setTheme } = useTheme();
  const agentActions = useOptionalGlobalAgentActions();
  const [search, setSearch] = useState("");
  const [searchGroups, setSearchGroups] = useState<GlobalSearchGroup[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [hasCompletedSearch, setHasCompletedSearch] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);

  const trimmedSearch = search.trim();

  // 防抖（250ms）+ AbortController + 序号防竞态调用 GET /api/search
  useEffect(() => {
    if (!open || !trimmedSearch) {
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
      searchSeqRef.current += 1;
      setSearchGroups([]);
      setSearchLoading(false);
      setSearchError(false);
      setHasCompletedSearch(false);
      return;
    }

    setSearchLoading(true);
    setSearchError(false);

    const timer = window.setTimeout(() => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const seq = ++searchSeqRef.current;

      void searchGlobalEntities(trimmedSearch, {
        limit: 5,
        signal: controller.signal,
      })
        .then((res) => {
          if (seq !== searchSeqRef.current || controller.signal.aborted) return;
          setSearchGroups(res.groups ?? []);
          setSearchLoading(false);
          setSearchError(false);
          setHasCompletedSearch(true);
        })
        .catch((err) => {
          if (isAbortError(err) || seq !== searchSeqRef.current) return;
          setSearchGroups([]);
          setSearchLoading(false);
          setSearchError(true);
          setHasCompletedSearch(true);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [open, trimmedSearch, role]);

  // 卸载或关闭时确保取消未完成请求
  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
    };
  }, []);

  function closeAndReset() {
    searchAbortRef.current?.abort();
    setSearch("");
    setSearchGroups([]);
    setSearchLoading(false);
    setSearchError(false);
    setHasCompletedSearch(false);
    onOpenChange(false);
  }

  function handleSelectNav(tabId: string) {
    onChangeTab(tabId);
    closeAndReset();
  }

  function handleSelectEntity(item: GlobalSearchItem) {
    if (onSelectSearchResult) {
      onSelectSearchResult(item);
    } else {
      onChangeTab(item.targetTab);
    }
    closeAndReset();
  }

  function handleOpenAgent() {
    closeAndReset();
    agentActions?.openDrawer();
  }

  function handleNewAgentChat() {
    closeAndReset();
    agentActions?.openDrawer();
    agentActions?.startNewSession();
  }

  function handleAskAgentDirectly(prompt: string) {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    closeAndReset();
    if (agentActions) {
      agentActions.openDrawer({
        prompt: trimmed,
        autoSend: true,
      });
    }
  }

  function handleToggleTheme() {
    setTheme(theme === "dark" ? "light" : "dark");
    closeAndReset();
  }

  function handleToggleLocale() {
    setLocale(locale === "zh-CN" ? "en" : "zh-CN");
    closeAndReset();
  }

  function handleOpenShortcuts() {
    closeAndReset();
    onOpenShortcutHelp?.();
  }

  const totalEntityHits = searchGroups.reduce((sum, g) => sum + g.items.length, 0);

  return (
    <CommandDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          searchAbortRef.current?.abort();
          setSearch("");
          setSearchGroups([]);
          setSearchLoading(false);
          setSearchError(false);
          setHasCompletedSearch(false);
        }
        onOpenChange(nextOpen);
      }}
      ariaLabel={t.commandCenter.triggerLabel}
    >
      <CommandInput
        data-testid="command-center-input"
        value={search}
        onValueChange={setSearch}
        placeholder={t.commandCenter.searchPlaceholder}
      />

      <CommandList data-testid="command-center-list">
        {!searchLoading && totalEntityHits === 0 && (
          <CommandEmpty>{t.commandCenter.emptyResult}</CommandEmpty>
        )}

        {/* 实时跨实体服务端搜索状态与分组结果 */}
        {trimmedSearch.length > 0 && searchLoading && (
          <div
            data-testid="command-search-loading"
            className="flex items-center gap-2 px-3 py-2.5 text-xs text-[var(--ink-muted)]"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--role-soft-ink)]" />
            <span>{t.commandCenter.searchingLabel}</span>
          </div>
        )}

        {trimmedSearch.length > 0 && searchError && !searchLoading && (
          <div
            role="status"
            data-testid="command-search-error"
            className="mx-1 my-1.5 flex items-center gap-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-ink)]"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{t.commandCenter.searchErrorFallback}</span>
          </div>
        )}

        {trimmedSearch.length > 0 &&
          !searchLoading &&
          !searchError &&
          hasCompletedSearch &&
          totalEntityHits === 0 && (
            <div
              data-testid="command-search-empty-entities"
              className="px-3 py-2 text-xs text-[var(--ink-muted)]"
            >
              {t.commandCenter.searchEmptyEntities}
            </div>
          )}

        {trimmedSearch.length > 0 &&
          searchGroups.map((group) => {
            const groupHeading =
              t.commandCenter.entityGroups[group.entityType] ?? group.entityType;
            return (
              <CommandGroup
                key={`search-group-${group.entityType}`}
                heading={groupHeading}
                forceMount
              >
                {group.items.map((item) => {
                  const titleText = pick(item.title, item.titleEn ?? item.title);
                  const subtitleText = item.subtitle
                    ? pick(item.subtitle, item.subtitleEn ?? item.subtitle)
                    : "";
                  return (
                    <CommandItem
                      key={`search-item-${item.entityType}-${item.id}`}
                      value={`${trimmedSearch} ${item.entityType} ${titleText} ${subtitleText} ${item.id}`}
                      forceMount
                      data-testid={`command-entity-${item.entityType}-${item.id}`}
                      onSelect={() => handleSelectEntity(item)}
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                        {renderEntityIcon(item.entityType)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-[var(--ink-primary)]">
                          {titleText}
                        </span>
                        {(subtitleText || item.snippet) && (
                          <span className="block truncate text-[11px] text-[var(--ink-muted)]">
                            {subtitleText}
                            {subtitleText && item.snippet ? " · " : ""}
                            {item.snippet ?? ""}
                          </span>
                        )}
                      </div>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)] opacity-60" />
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            );
          })}

        {trimmedSearch.length > 0 && totalEntityHits > 0 && <CommandSeparator />}

        {/* Group 1: Role-Scoped Module Navigation */}
        <CommandGroup heading={t.commandCenter.groupNavigation}>
          {navItems.map((item) => {
            const isCurrent = activeTab === item.id;
            const keywords = getRoleNavKeywords(role, item.id);
            return (
              <CommandItem
                key={item.id}
                value={`${item.label} ${item.id} ${keywords.join(" ")}`}
                keywords={keywords}
                data-testid={`command-nav-${item.id}`}
                onSelect={() => handleSelectNav(item.id)}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                {typeof item.badgeCount === "number" && item.badgeCount > 0 && (
                  <Badge variant="danger" className="px-1.5 py-0 text-[10px]">
                    {item.badgeCount > 99 ? "99+" : item.badgeCount}
                  </Badge>
                )}
                {isCurrent ? (
                  <Badge variant="role" className="px-1.5 py-0 text-[10px]">
                    {t.commandCenter.currentBadge}
                  </Badge>
                ) : (
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)] opacity-60" />
                )}
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        {/* Group 2: Global AI Assistant & Engine */}
        <CommandGroup heading={t.commandCenter.groupAgent}>
          {agentActions && (
            <CommandItem
              value={`${t.commandCenter.openAgentAction} ai agent assistant 助手 智能体 对话`}
              keywords={["ai", "agent", "assistant", "chat", "助手", "对话", "提问"]}
              data-testid="command-open-agent"
              onSelect={handleOpenAgent}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {t.commandCenter.openAgentAction}
                </span>
                <span className="block truncate text-[11px] text-[var(--ink-muted)]">
                  {t.commandCenter.openAgentWithContextHint}
                </span>
              </div>
              <CommandShortcut>⌘J</CommandShortcut>
            </CommandItem>
          )}

          {agentActions && (
            <CommandItem
              value={`${t.commandCenter.newAgentSessionAction} new chat session 新对话 新建`}
              keywords={["new", "chat", "session", "ai", "新对话", "新建"]}
              data-testid="command-new-agent-chat"
              onSelect={handleNewAgentChat}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
                <MessageSquarePlus className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {t.commandCenter.newAgentSessionAction}
              </span>
            </CommandItem>
          )}

          {agentActions && trimmedSearch.length > 0 && (
            <CommandItem
              value={`${trimmedSearch} ask ai prompt`}
              forceMount
              data-testid="command-ask-agent-direct"
              onSelect={() => handleAskAgentDirectly(trimmedSearch)}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                <CornerDownLeft className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {t.commandCenter.askAgentDirectPrefix}
                <span className="text-[var(--role-soft-ink)]">“{trimmedSearch}”</span>
              </span>
            </CommandItem>
          )}

          <CommandItem
            value={`${t.commandCenter.aiSettingsAction} ai provider model api key 引擎 模型 配置`}
            keywords={["ai", "provider", "model", "settings", "引擎", "模型", "配置"]}
            data-testid="command-ai-settings"
            onSelect={() => {
              closeAndReset();
              onOpenAIModal();
            }}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">
              {t.commandCenter.aiSettingsAction}
            </span>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        {/* Group 3: Appearance & Account Preferences */}
        <CommandGroup heading={t.commandCenter.groupPreferences}>
          {onOpenShortcutHelp && (
            <CommandItem
              value={`${t.commandCenter.openShortcutHelpAction} keyboard shortcuts help ? 快捷键 帮助`}
              keywords={["keyboard", "shortcuts", "help", "?", "快捷键", "帮助"]}
              data-testid="command-shortcut-help"
              onSelect={handleOpenShortcuts}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
                <Keyboard className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {t.commandCenter.openShortcutHelpAction}
              </span>
              <CommandShortcut>?</CommandShortcut>
            </CommandItem>
          )}

          <CommandItem
            value={`${theme === "dark" ? t.commandCenter.toggleThemeLight : t.commandCenter.toggleThemeDark} theme dark light mode 主题 深色 浅色 外观`}
            keywords={["theme", "dark", "light", "appearance", "主题", "深色", "浅色", "外观"]}
            data-testid="command-toggle-theme"
            onSelect={handleToggleTheme}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
              {theme === "dark" ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">
              {theme === "dark"
                ? t.commandCenter.toggleThemeLight
                : t.commandCenter.toggleThemeDark}
            </span>
          </CommandItem>

          <CommandItem
            value={`${locale === "zh-CN" ? t.commandCenter.switchLocaleEn : t.commandCenter.switchLocaleZh} language locale english chinese 语言 中文 英文`}
            keywords={["language", "locale", "english", "chinese", "语言", "中文", "英文"]}
            data-testid="command-toggle-locale"
            onSelect={handleToggleLocale}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
              <Globe className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">
              {locale === "zh-CN"
                ? t.commandCenter.switchLocaleEn
                : t.commandCenter.switchLocaleZh}
            </span>
          </CommandItem>

          {onOpenChangePassword && (
            <CommandItem
              value={`${t.commandCenter.accountSecurityAction} password security profile session 账号 安全 密码`}
              keywords={["account", "security", "password", "profile", "账号", "安全", "密码"]}
              data-testid="command-account-security"
              onSelect={() => {
                closeAndReset();
                onOpenChangePassword();
              }}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
                <KeyRound className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {t.commandCenter.accountSecurityAction}
              </span>
            </CommandItem>
          )}
        </CommandGroup>
      </CommandList>

      {/* Matte Keyboard Shortcut Footer */}
      <div className="flex items-center justify-between border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3.5 py-2 text-[11px] text-[var(--ink-muted)]">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-1 py-0.5 font-mono text-[10px]">
              ↑↓
            </kbd>
            {t.commandCenter.footerNavigateHint}
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-1 py-0.5 font-mono text-[10px]">
              ↵
            </kbd>
            {t.commandCenter.footerRunHint}
          </span>
        </div>
        <span className="inline-flex items-center gap-1">
          <kbd className="rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-1 py-0.5 font-mono text-[10px]">
            ESC
          </kbd>
          {t.commandCenter.footerCloseHint}
        </span>
      </div>
    </CommandDialog>
  );
}
