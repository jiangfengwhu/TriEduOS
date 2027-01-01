import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BellRing,
  BookMarked,
  BookOpen,
  Bot,
  ClipboardCheck,
  Clock,
  Eye,
  FileText,
  Globe,
  GraduationCap,
  HelpCircle,
  Megaphone,
  MessageSquare,
  Moon,
  Pin,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  UserRound,
  Users,
} from "lucide-react";
import type { AuthUser, WorkspaceRole } from "@shared/types";
import {
  searchGlobalEntities,
  type AIPromptTemplateItem,
  type GlobalSearchEntityType,
  type GlobalSearchGroup,
  type GlobalSearchItem,
} from "@/api";
import { useI18n, useIsSandbox, type VisualDensity } from "@/core";
import {
  loadRecentCommandItems,
  recordRecentCommandItem,
  type RecentCommandEntry,
} from "@/lib/command-recent";
import {
  selectCommandPalettePrompts,
  usePromptRegistry,
} from "@/lib/prompt-registry";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandLoading,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import type { ShellCommandGroup, ShellNavItem } from "./types";
import type { HelpFeedbackTab } from "./HelpFeedbackDrawer";
import { canRoleConfigurePersonalByok } from "./personal-byok-access";
import type { PreferenceCenterSection } from "./UnifiedPreferencesDrawer";

export const GLOBAL_SEARCH_DEBOUNCE_MS = 250;
export const MAX_GLOBAL_SEARCH_QUERY_LENGTH = 100;
export const MAX_EMPTY_STATE_COMMAND_ITEMS = 15;
export const MAX_SEARCH_RECENT_ITEMS = 4;
export const MAX_SEARCH_GROUP_ITEMS = 6;
export const MAX_SEARCH_CUSTOM_TEMPLATES = 5;
export const MAX_SEARCH_BUILTIN_AI_ITEMS = 4;
export const MAX_SEARCH_NAV_ITEMS = 6;
export const MAX_SEARCH_PREFERENCE_ITEMS = 6;

export interface EmptyStateCommandPlanInput {
  recentItems: readonly RecentCommandEntry[];
  commandGroups: readonly ShellCommandGroup[];
  navItems: readonly ShellNavItem[];
  customTemplates: readonly AIPromptTemplateItem[];
  builtInAiCount: number;
  isExamLocked: boolean;
  preferenceCount: number;
  maxTotal?: number;
}

export interface EmptyStateCommandPlan {
  recentItems: RecentCommandEntry[];
  commandGroups: ShellCommandGroup[];
  showAssistantToggle: boolean;
  customTemplates: AIPromptTemplateItem[];
  builtInAiCount: number;
  navItems: ShellNavItem[];
  preferenceCount: number;
  totalCount: number;
}

/**
 * 为空搜索态（刚打开 ⌘K 且未输入关键词）严格分配不超过 15 条的可见命令预算：
 * 1. 优先展示当前角色的高价值工作台命令（最多 5 条）
 * 2. 其次展示用户+角色隔离的「最近访问」（最多 3 条）
 * 3. 接着展示精简 AI 入口（考试锁定时归零；否则最多 3 条：唤起助手 + 置顶自定义模板或内置推荐）
 * 4. 保留精简偏好与安全回调（最多 4 条，折叠平铺密度/语言选项）
 * 5. 若工作台尚未注入角色命令且仍有预算，兜底展示最多 3 条导航项
 */
export function planEmptyStateCommandSections(
  input: EmptyStateCommandPlanInput,
): EmptyStateCommandPlan {
  const maxTotal = Math.max(1, input.maxTotal ?? MAX_EMPTY_STATE_COMMAND_ITEMS);
  let remaining = maxTotal;

  // 1. 角色语义动作（最多 5 条）
  const roleBudget = Math.min(5, remaining);
  let roleUsed = 0;
  const cappedCommandGroups: ShellCommandGroup[] = [];
  for (const group of input.commandGroups) {
    if (roleUsed >= roleBudget) break;
    if (group.items.length === 0) continue;
    const take = Math.min(group.items.length, roleBudget - roleUsed);
    if (take > 0) {
      cappedCommandGroups.push({
        ...group,
        items: group.items.slice(0, take),
      });
      roleUsed += take;
    }
  }
  remaining -= roleUsed;

  // 2. 最近访问（最多 3 条）
  const recentTake = Math.min(3, input.recentItems.length, remaining);
  const cappedRecent = input.recentItems.slice(0, recentTake);
  remaining -= recentTake;

  // 3. 精简 AI 入口（考试锁定时自动屏蔽）
  let showAssistantToggle = false;
  let cappedCustomTemplates: AIPromptTemplateItem[] = [];
  let cappedBuiltInAiCount = 0;
  if (!input.isExamLocked && remaining > 0) {
    showAssistantToggle = true;
    remaining -= 1;
    if (input.customTemplates.length > 0 && remaining > 0) {
      const tplTake = Math.min(2, input.customTemplates.length, remaining);
      cappedCustomTemplates = input.customTemplates.slice(0, tplTake);
      remaining -= tplTake;
    } else if (input.builtInAiCount > 0 && remaining > 0) {
      cappedBuiltInAiCount = Math.min(1, input.builtInAiCount, remaining);
      remaining -= cappedBuiltInAiCount;
    }
  }

  // 4. 偏好设置与安全回调（最多 4 条，折叠平铺密度/语言）
  const prefTake = Math.min(4, Math.max(0, input.preferenceCount), remaining);
  remaining -= prefTake;

  // 5. 若角色动作为空，兜底展示少量活页导航
  const navTake =
    roleUsed === 0 && remaining > 0 ? Math.min(3, input.navItems.length, remaining) : 0;
  const cappedNav = input.navItems.slice(0, navTake);
  remaining -= navTake;

  return {
    recentItems: cappedRecent,
    commandGroups: cappedCommandGroups,
    showAssistantToggle,
    customTemplates: cappedCustomTemplates,
    builtInAiCount: cappedBuiltInAiCount,
    navItems: cappedNav,
    preferenceCount: prefTake,
    totalCount: maxTotal - remaining,
  };
}

export function scoreLocalCommandMatch(haystack: string, normalizedQuery: string): number {
  if (!normalizedQuery) return 2;
  const text = haystack.toLowerCase();
  if (text.includes(normalizedQuery)) return 2;
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((token) => text.includes(token))) {
    return 2;
  }
  // 仅在单个词元内部做顺序模糊匹配，避免英文关键词（如 "phet"）跨多个无关英文词误命中（如 "help ... shortcuts ... feedback ... report"）
  const words = text.split(/\s+/).filter(Boolean);
  for (const word of words) {
    if (word.length < normalizedQuery.length) continue;
    let qIdx = 0;
    for (let i = 0; i < word.length && qIdx < normalizedQuery.length; i += 1) {
      if (word[i] === normalizedQuery[qIdx]) {
        qIdx += 1;
      }
    }
    if (qIdx === normalizedQuery.length) return 1;
  }
  return 0;
}

function filterAndCapLocalItems<T>(
  items: readonly T[],
  getSearchText: (item: T) => string,
  normalizedQuery: string,
  limit: number,
): T[] {
  if (limit <= 0 || items.length === 0) return [];
  const exactMatches: T[] = [];
  const fuzzyMatches: T[] = [];
  for (const item of items) {
    const score = scoreLocalCommandMatch(getSearchText(item), normalizedQuery);
    if (score === 2) {
      exactMatches.push(item);
      if (exactMatches.length >= limit) return exactMatches;
    } else if (score === 1 && fuzzyMatches.length < limit) {
      fuzzyMatches.push(item);
    }
  }
  if (exactMatches.length + fuzzyMatches.length <= limit) {
    return [...exactMatches, ...fuzzyMatches];
  }
  return [...exactMatches, ...fuzzyMatches.slice(0, limit - exactMatches.length)];
}

export interface SearchStateCommandPlanInput<TBuiltIn extends { label: string; description: string }> {
  query: string;
  recentItems: readonly RecentCommandEntry[];
  commandGroups: readonly ShellCommandGroup[];
  navItems: readonly ShellNavItem[];
  customTemplates: readonly AIPromptTemplateItem[];
  builtInAiActions: readonly TBuiltIn[];
  isExamLocked: boolean;
  assistantOpen: boolean;
  limits?: {
    recent?: number;
    groupItems?: number;
    customTemplates?: number;
    builtInAi?: number;
    navItems?: number;
  };
}

export interface SearchStateCommandPlan<TBuiltIn extends { label: string; description: string }> {
  recentItems: RecentCommandEntry[];
  commandGroups: ShellCommandGroup[];
  showAssistantToggle: boolean;
  customTemplates: AIPromptTemplateItem[];
  builtInAiActions: TBuiltIn[];
  navItems: ShellNavItem[];
  totalCount: number;
}

/**
 * 为非空搜索态按延迟检索词预过滤并对各分组施加合理上限截断，
 * 避免首字符输入瞬间挂载 35–50+ 完整命令节点造成主线程长任务。
 */
export function planSearchStateCommandSections<TBuiltIn extends { label: string; description: string }>(
  input: SearchStateCommandPlanInput<TBuiltIn>,
): SearchStateCommandPlan<TBuiltIn> {
  const normalizedQuery = input.query.trim().toLowerCase();
  const recentLimit = input.limits?.recent ?? MAX_SEARCH_RECENT_ITEMS;
  const groupItemLimit = input.limits?.groupItems ?? MAX_SEARCH_GROUP_ITEMS;
  const customTemplateLimit = input.limits?.customTemplates ?? MAX_SEARCH_CUSTOM_TEMPLATES;
  const builtInAiLimit = input.limits?.builtInAi ?? MAX_SEARCH_BUILTIN_AI_ITEMS;
  const navLimit = input.limits?.navItems ?? MAX_SEARCH_NAV_ITEMS;

  const recentItems = filterAndCapLocalItems(
    input.recentItems,
    (entry) => [entry.label, entry.description, "最近访问 recent"].filter(Boolean).join(" "),
    normalizedQuery,
    recentLimit,
  );

  const commandGroups: ShellCommandGroup[] = [];
  for (const group of input.commandGroups) {
    if (group.items.length === 0) continue;
    const matched = filterAndCapLocalItems(
      group.items,
      (item) =>
        [item.label, item.description, item.shortcut, ...(item.keywords ?? [])]
          .filter(Boolean)
          .join(" "),
      normalizedQuery,
      groupItemLimit,
    );
    if (matched.length > 0) {
      commandGroups.push({
        ...group,
        items: matched,
      });
    }
  }

  const showAssistantToggle =
    !input.isExamLocked &&
    scoreLocalCommandMatch(
      `${input.assistantOpen ? "收起全局个人助手" : "唤起全局个人助手"} 自动感知当前页签与选中对象 AI 助手`,
      normalizedQuery,
    ) > 0;

  const customTemplates = input.isExamLocked
    ? []
    : filterAndCapLocalItems(
        input.customTemplates,
        (tpl) =>
          `/${tpl.command} ${tpl.title} ${tpl.description ?? ""} ${(tpl.keywords ?? []).join(" ")} ${tpl.content} 自定义模板`,
        normalizedQuery,
        customTemplateLimit,
      );

  const builtInAiActions = input.isExamLocked
    ? []
    : filterAndCapLocalItems(
        input.builtInAiActions,
        (aiAct) => `${aiAct.label} ${aiAct.description} AI 助手`,
        normalizedQuery,
        builtInAiLimit,
      );

  const navItems = filterAndCapLocalItems(
    input.navItems,
    (item) => [item.label, ...(item.keywords ?? []), "活页导航"].filter(Boolean).join(" "),
    normalizedQuery,
    navLimit,
  );

  const groupItemTotal = commandGroups.reduce((sum, g) => sum + g.items.length, 0);
  const totalCount =
    recentItems.length +
    groupItemTotal +
    (showAssistantToggle ? 1 : 0) +
    customTemplates.length +
    builtInAiActions.length +
    navItems.length;

  return {
    recentItems,
    commandGroups,
    showAssistantToggle,
    customTemplates,
    builtInAiActions,
    navItems,
    totalCount,
  };
}

export const SEARCH_ENTITY_META: Record<
  GlobalSearchEntityType,
  { heading: string; badge: string }
> = {
  class: { heading: "班级", badge: "班级" },
  assignment: { heading: "作业与测验", badge: "作业" },
  announcement: { heading: "公告与通知", badge: "公告" },
  student: { heading: "学生档案", badge: "学生" },
  textbook: { heading: "教材与课件", badge: "教材" },
  lesson_plan: { heading: "教案与备课", badge: "教案" },
  mistake: { heading: "错题记录", badge: "错题" },
  course: { heading: "课程目录", badge: "课程" },
  class_qa: { heading: "班级答疑精华", badge: "答疑" },
};

export function getCommandPaletteEmptyText(locale: string): string {
  return locale === "en" ? "No results" : "未找到匹配的本地命令或记录";
}

export function getCommandPaletteCopy(role: WorkspaceRole): {
  title: string;
  description: string;
  placeholder: string;
} {
  switch (role) {
    case "student":
      return {
        title: "全局搜索与快捷命令",
        description: "搜索作业、错题、公告、教材、课程，或快速切换活页栏目与排版偏好",
        placeholder: "搜索作业、错题、公告、教材、课程或快捷命令...",
      };
    case "parent":
      return {
        title: "全局搜索与快捷命令",
        description: "搜索孩子、作业、公告、教材，或快速切换伴学栏目与排版偏好",
        placeholder: "搜索孩子、作业、公告、教材或快捷命令...",
      };
    case "teacher":
    default:
      return {
        title: "全局搜索与快捷命令",
        description: "搜索班级、学生、作业、公告、教材、教案、高频教务动作或排版偏好",
        placeholder: "搜索班级、学生、作业、公告、教材、教案或快捷命令...",
      };
  }
}

function renderSearchEntityIcon(entityType: GlobalSearchEntityType) {
  switch (entityType) {
    case "class":
      return <Users className="size-4 shrink-0 text-ink-you" aria-hidden="true" />;
    case "assignment":
      return <ClipboardCheck className="size-4 shrink-0 text-marker" aria-hidden="true" />;
    case "announcement":
      return <Megaphone className="size-4 shrink-0 text-marker" aria-hidden="true" />;
    case "student":
      return <UserRound className="size-4 shrink-0 text-green" aria-hidden="true" />;
    case "textbook":
      return <BookOpen className="size-4 shrink-0 text-ink-you" aria-hidden="true" />;
    case "lesson_plan":
      return <FileText className="size-4 shrink-0 text-ink-you" aria-hidden="true" />;
    case "mistake":
      return <BookMarked className="size-4 shrink-0 text-red" aria-hidden="true" />;
    case "course":
      return <GraduationCap className="size-4 shrink-0 text-green" aria-hidden="true" />;
    case "class_qa":
      return <MessageSquare className="size-4 shrink-0 text-ink-you" aria-hidden="true" />;
  }
}

export interface ShellCommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId?: string;
  role: WorkspaceRole;
  userRole?: AuthUser["role"];
  navItems: ShellNavItem[];
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  commandGroups?: ShellCommandGroup[];
  onSelectSearchResult?: (item: GlobalSearchItem) => void;
  assistantOpen: boolean;
  isExamLocked?: boolean;
  onToggleAssistant: () => void;
  onOpenAssistantWithPrompt: (prompt: string, opts?: { autoSend?: boolean }) => void;
  theme: "light" | "dark";
  onSetTheme: (theme: "light" | "dark") => void;
  density: VisualDensity;
  onSetDensity: (density: VisualDensity) => void;
  densityOptions: ReadonlyArray<{ value: VisualDensity; label: string; hint: string }>;
  onOpenAISettings: () => void;
  onOpenPreferences?: (section?: PreferenceCenterSection) => void;
  onOpenHelpFeedback?: (tab?: HelpFeedbackTab) => void;
}

export function ShellCommandPalette({
  open,
  onOpenChange,
  userId,
  role,
  userRole,
  navItems,
  activeTab,
  onSelectTab,
  commandGroups,
  onSelectSearchResult,
  assistantOpen,
  isExamLocked = false,
  onToggleAssistant,
  onOpenAssistantWithPrompt,
  theme,
  onSetTheme,
  density,
  onSetDensity,
  densityOptions,
  onOpenAISettings,
  onOpenPreferences,
  onOpenHelpFeedback,
}: ShellCommandPaletteProps) {
  const { locale, setLocale } = useI18n();
  const isSandbox = useIsSandbox();
  const canConfigurePersonalModelKey = canRoleConfigurePersonalByok(userRole);
  const [searchQuery, setSearchQuery] = useState("");
  const [isComposing, setIsComposing] = useState(false);
  const [remoteGroups, setRemoteGroups] = useState<GlobalSearchGroup[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [queryTooLong, setQueryTooLong] = useState(false);
  const [recentItems, setRecentItems] = useState<RecentCommandEntry[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  const {
    customTemplates: rawCustomTemplates,
    refresh: refreshCustomTemplates,
    recordUse: recordPromptTemplateUse,
  } = usePromptRegistry({
    role,
    userRole,
    isSandbox,
    isExamLocked,
    enabled: open,
  });

  // 打开面板时刷新「最近访问」与统一提示词注册层；关闭时清理搜索输入
  useEffect(() => {
    if (open) {
      setRecentItems(loadRecentCommandItems(userId, role));
      void refreshCustomTemplates();
      return;
    }
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setSearchQuery("");
    setIsComposing(false);
    setRemoteGroups([]);
    setSearching(false);
    setSearchError(null);
    setQueryTooLong(false);
  }, [open, refreshCustomTemplates, role, userId]);

  // 250ms 防抖 + AbortController 取消旧请求 + IME 组合态守卫 + 沙盒只读降级
  useEffect(() => {
    if (!open) return;
    if (isComposing) return;

    const trimmed = searchQuery.trim();
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    if (!trimmed) {
      setRemoteGroups([]);
      setSearching(false);
      setSearchError(null);
      setQueryTooLong(false);
      return;
    }

    if (trimmed.length > MAX_GLOBAL_SEARCH_QUERY_LENGTH) {
      setRemoteGroups([]);
      setSearching(false);
      setSearchError(null);
      setQueryTooLong(true);
      return;
    }

    setQueryTooLong(false);

    if (isSandbox) {
      setRemoteGroups([]);
      setSearching(false);
      setSearchError(null);
      return;
    }

    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setSearching(true);
      setSearchError(null);

      void searchGlobalEntities(trimmed, { limit: 5, signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          setRemoteGroups((res.groups ?? []).filter((g) => (g.items?.length ?? 0) > 0));
          setSearchError(null);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setRemoteGroups([]);
          setSearchError("跨实体搜索暂时不可用，您仍可继续使用下方本地快捷命令。");
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setSearching(false);
          }
        });
    }, GLOBAL_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      abortControllerRef.current?.abort();
    };
  }, [open, searchQuery, isComposing, isSandbox]);

  const copy = getCommandPaletteCopy(role);
  const isStaff = role === "teacher" || userRole === "admin";
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const trimmedQuery = searchQuery.trim();
  const deferredTrimmedQuery = deferredSearchQuery.trim();
  const isEmptySearch = deferredTrimmedQuery.length === 0;
  const hasRemoteResults = remoteGroups.length > 0;
  const { customTemplates, builtInAiActions } = useMemo(
    () =>
      selectCommandPalettePrompts({
        role,
        userRole,
        customTemplates: rawCustomTemplates,
      }),
    [rawCustomTemplates, role, userRole],
  );

  const compactPreferenceItems = useMemo(() => {
    const items: Array<{
      id: string;
      testId?: string;
      value: string;
      label: string;
      icon: "settings" | "theme" | "notifications" | "security";
      onSelect: () => void;
    }> = [];

    if (onOpenPreferences) {
      items.push({
        id: "pref-center",
        testId: "command-palette-open-preferences",
        value: "打开偏好设置中心 外观 排版密度 语言 通知 安全 settings preferences",
        label: "打开偏好设置中心（外观、密度与语言）",
        icon: "settings",
        onSelect: () => {
          onOpenChange(false);
          onOpenPreferences("appearance");
        },
      });
    }
    items.push({
      id: "pref-theme",
      value: `切换${theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式 主题 theme dark light`,
      label: `切换为${theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式`,
      icon: "theme",
      onSelect: () => {
        onSetTheme(theme === "dark" ? "light" : "dark");
        onOpenChange(false);
      },
    });
    if (onOpenPreferences) {
      items.push({
        id: "pref-notifications",
        testId: "command-palette-notification-preferences",
        value: "通知与免打扰设置 提醒 静默时段 notifications quiet hours",
        label: "通知与免打扰设置",
        icon: "notifications",
        onSelect: () => {
          onOpenChange(false);
          onOpenPreferences("notifications");
        },
      });
      items.push({
        id: "pref-security",
        testId: "command-palette-account-security",
        value: "账号安全与登录设备 修改密码 第三方绑定 设备下线 security password devices",
        label: "账号安全与登录设备",
        icon: "security",
        onSelect: () => {
          onOpenChange(false);
          onOpenPreferences("security");
        },
      });
    }
    return items;
  }, [onOpenChange, onOpenPreferences, onSetTheme, theme]);

  const emptyStatePlan = useMemo(
    () =>
      planEmptyStateCommandSections({
        recentItems,
        commandGroups: commandGroups ?? [],
        navItems,
        customTemplates: isStaff && !isSandbox ? customTemplates : [],
        builtInAiCount: builtInAiActions.length,
        isExamLocked,
        preferenceCount: compactPreferenceItems.length,
      }),
    [
      builtInAiActions.length,
      commandGroups,
      compactPreferenceItems.length,
      customTemplates,
      isExamLocked,
      isSandbox,
      isStaff,
      navItems,
      recentItems,
    ],
  );

  const searchStatePlan = useMemo(
    () =>
      isEmptySearch
        ? null
        : planSearchStateCommandSections({
            query: deferredTrimmedQuery,
            recentItems,
            commandGroups: commandGroups ?? [],
            navItems,
            customTemplates: isStaff && !isSandbox ? customTemplates : [],
            builtInAiActions,
            isExamLocked,
            assistantOpen,
          }),
    [
      assistantOpen,
      builtInAiActions,
      commandGroups,
      customTemplates,
      deferredTrimmedQuery,
      isEmptySearch,
      isExamLocked,
      isSandbox,
      isStaff,
      navItems,
      recentItems,
    ],
  );

  const visibleRecentItems = isEmptySearch
    ? emptyStatePlan.recentItems
    : (searchStatePlan?.recentItems ?? []);
  const visibleCommandGroups = isEmptySearch
    ? emptyStatePlan.commandGroups
    : (searchStatePlan?.commandGroups ?? []);
  const visibleCustomTemplates = isExamLocked
    ? []
    : isEmptySearch
      ? emptyStatePlan.customTemplates
      : (searchStatePlan?.customTemplates ?? []);
  const visibleBuiltInAiActions = isExamLocked
    ? []
    : isEmptySearch
      ? builtInAiActions.slice(0, emptyStatePlan.builtInAiCount)
      : (searchStatePlan?.builtInAiActions ?? []);
  const showAssistantToggle = isExamLocked
    ? false
    : isEmptySearch
      ? emptyStatePlan.showAssistantToggle
      : Boolean(searchStatePlan?.showAssistantToggle);
  const showAssistantSection =
    !isExamLocked &&
    (showAssistantToggle ||
      visibleCustomTemplates.length > 0 ||
      visibleBuiltInAiActions.length > 0);
  const visibleNavItems = isEmptySearch
    ? emptyStatePlan.navItems
    : (searchStatePlan?.navItems ?? []);
  const visiblePreferenceKeys = useMemo(() => {
    if (isEmptySearch) return null;
    const normalized = deferredTrimmedQuery.toLowerCase();
    const candidates: Array<{ key: string; searchText: string }> = [];
    if (onOpenPreferences) {
      candidates.push({
        key: "pref-center",
        searchText: "打开偏好设置中心 外观 排版密度 语言 通知 安全 settings preferences",
      });
    }
    candidates.push({
      key: "pref-theme",
      searchText: `切换${theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式 主题 theme dark light`,
    });
    if (onOpenPreferences) {
      candidates.push({
        key: "pref-notifications",
        searchText: "通知与免打扰设置 提醒 静默时段 notifications quiet hours",
      });
      candidates.push({
        key: "pref-security",
        searchText: "账号安全与登录设备 修改密码 第三方绑定 设备下线 security password devices",
      });
    }
    for (const opt of densityOptions) {
      candidates.push({
        key: `density-${opt.value}`,
        searchText: `排版密度：${opt.label}（${opt.hint}） ${opt.value} density`,
      });
    }
    candidates.push({
      key: "locale-zh",
      searchText: "界面语言：简体中文（默认） zh-CN chinese language",
    });
    candidates.push({
      key: "locale-en",
      searchText: "界面语言：English en english language",
    });
    if (isStaff) {
      candidates.push({
        key: "personal-ai-settings",
        searchText: canConfigurePersonalModelKey
          ? "个人模型密钥与配额 AI 模型 settings"
          : "学校 AI 配额与扩容申请 AI 配额 settings",
      });
    }
    const matched = filterAndCapLocalItems(
      candidates,
      (item) => item.searchText,
      normalized,
      MAX_SEARCH_PREFERENCE_ITEMS,
    );
    return new Set(matched.map((item) => item.key));
  }, [
    canConfigurePersonalModelKey,
    deferredTrimmedQuery,
    densityOptions,
    isEmptySearch,
    isStaff,
    onOpenPreferences,
    theme,
  ]);
  const visibleCompactPrefs = isEmptySearch
    ? compactPreferenceItems.slice(0, emptyStatePlan.preferenceCount)
    : compactPreferenceItems.filter((item) => visiblePreferenceKeys?.has(item.id));
  const showPreferenceSection = isEmptySearch
    ? visibleCompactPrefs.length > 0
    : (visiblePreferenceKeys?.size ?? 0) > 0;
  const showHelpFeedbackSection = Boolean(
    onOpenHelpFeedback &&
      (isEmptySearch ||
        scoreLocalCommandMatch(
          "打开帮助中心与问题反馈 操作指南 FAQ 快捷键 反馈 报错 诊断 新手引导 help guide shortcuts feedback bug report",
          deferredTrimmedQuery.toLowerCase(),
        ) > 0),
  );

  const handleSelectRemoteItem = useCallback(
    (item: GlobalSearchItem) => {
      const updated = recordRecentCommandItem(userId, role, {
        id: `search:${item.entityType}:${item.id}`,
        label: item.title,
        description: item.subtitle || SEARCH_ENTITY_META[item.entityType]?.badge,
        targetTab: item.targetTab || "overview",
        entityType: item.entityType,
        entityId: item.id,
        classId: item.classId,
        childStudentId: item.childStudentId,
      });
      setRecentItems(updated);
      onOpenChange(false);
      if (onSelectSearchResult) {
        onSelectSearchResult(item);
      } else {
        onSelectTab(item.targetTab);
      }
    },
    [onOpenChange, onSelectSearchResult, onSelectTab, role, userId],
  );

  const handleSelectRecentEntry = useCallback(
    (entry: RecentCommandEntry) => {
      const updated = recordRecentCommandItem(userId, role, entry);
      setRecentItems(updated);
      onOpenChange(false);
      if (entry.entityType && entry.entityId && onSelectSearchResult) {
        onSelectSearchResult({
          id: entry.entityId,
          entityType: entry.entityType as GlobalSearchEntityType,
          title: entry.label,
          subtitle: entry.description,
          targetTab: entry.targetTab,
          classId: entry.classId,
          childStudentId: entry.childStudentId,
        });
        return;
      }
      onSelectTab(entry.targetTab);
    },
    [onOpenChange, onSelectSearchResult, onSelectTab, role, userId],
  );

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      showCloseButton
      stock="paper"
      edge="cut"
      tilt={false}
      title={copy.title}
      description={copy.description}
      commandProps={{ shouldFilter: false }}
    >
      <CommandInput
        value={searchQuery}
        onValueChange={setSearchQuery}
        onCompositionStart={() => setIsComposing(true)}
        onCompositionEnd={(e) => {
          setIsComposing(false);
          setSearchQuery(e.currentTarget.value);
        }}
        placeholder={copy.placeholder}
        resultsLabel={(count) =>
          count === 0
            ? getCommandPaletteEmptyText(locale)
            : locale === "en"
              ? count === 1
                ? "1 result"
                : `${count} results`
              : `找到 ${count} 条匹配结果`
        }
        data-testid="command-palette-input"
      />
      <CommandList>
        {searching ? (
          <CommandLoading data-testid="command-palette-loading">
            {locale === "en" ? "Searching across workspace..." : "正在检索跨实体内容..."}
          </CommandLoading>
        ) : null}

        {!searching && !hasRemoteResults ? (
          <CommandEmpty data-testid="command-palette-empty">
            {getCommandPaletteEmptyText(locale)}
          </CommandEmpty>
        ) : null}

        {queryTooLong ? (
          <div
            role="alert"
            data-testid="command-palette-query-too-long"
            className="mx-2 my-1.5 flex items-center gap-2 rounded-md border border-line-soft bg-paper-shade px-3 py-2 text-xs text-red"
          >
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>搜索关键词最多支持 {MAX_GLOBAL_SEARCH_QUERY_LENGTH} 个字符，请精简后再试。</span>
          </div>
        ) : null}

        {searchError ? (
          <div
            role="status"
            data-testid="command-palette-search-error"
            className="mx-2 my-1.5 flex items-center gap-2 rounded-md border border-line-soft bg-paper-shade px-3 py-2 text-xs text-ink-muted"
          >
            <AlertCircle className="size-3.5 shrink-0 text-marker" aria-hidden="true" />
            <span>{searchError}</span>
          </div>
        ) : null}

        {/* 有输入时动态提供“将当前输入发送给全局个人助手”（学生考试锁定时屏蔽） */}
        {trimmedQuery && !isExamLocked ? (
          <div data-testid="command-group-dynamic-ai">
            <CommandGroup heading="直接询问 AI 助手" forceMount>
              <CommandItem
                forceMount
                value={`发送给全局个人助手 ${trimmedQuery}`}
                data-testid="command-item-custom-ai-prompt"
                onSelect={() => {
                  onOpenChange(false);
                  onOpenAssistantWithPrompt(trimmedQuery, { autoSend: true });
                }}
              >
                <Send className="size-4 shrink-0 text-marker" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-bold text-ink">
                    将「{trimmedQuery}」发送给全局个人助手
                  </span>
                  <span className="block truncate text-xs text-ink-muted">
                    自动附带当前页签上下文并立即发起对话
                  </span>
                </div>
                <CommandShortcut>AI</CommandShortcut>
              </CommandItem>
            </CommandGroup>
            <CommandSeparator />
          </div>
        ) : null}

        {/* 服务端跨实体异步搜索分组结果 */}
        {hasRemoteResults
          ? remoteGroups.map((group) => {
              const meta = SEARCH_ENTITY_META[group.entityType] ?? {
                heading: group.entityType,
                badge: group.entityType,
              };
              return (
                <div
                  key={`remote-${group.entityType}`}
                  data-testid={`command-remote-group-${group.entityType}`}
                >
                  <CommandGroup heading={`全局搜索 · ${meta.heading}`} forceMount>
                    {group.items.map((item) => (
                      <CommandItem
                        key={`${group.entityType}-${item.id}`}
                        forceMount
                        value={[
                          trimmedQuery,
                          item.title,
                          item.subtitle,
                          item.snippet,
                          meta.heading,
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        data-testid={`command-remote-item-${group.entityType}-${item.id}`}
                        onSelect={() => handleSelectRemoteItem(item)}
                      >
                        {renderSearchEntityIcon(item.entityType)}
                        <div className="min-w-0 flex-1">
                          <span className="block truncate font-bold text-ink">{item.title}</span>
                          {item.subtitle ? (
                            <span className="block truncate text-xs text-ink-muted">
                              {item.subtitle}
                            </span>
                          ) : null}
                          {item.snippet ? (
                            <span className="block truncate text-xs text-ink-muted">
                              {item.snippet}
                            </span>
                          ) : null}
                        </div>
                        <CommandShortcut>{meta.badge}</CommandShortcut>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                  <CommandSeparator />
                </div>
              );
            })
          : null}

        {/* 当前用户+角色隔离的最近访问 */}
        {visibleRecentItems.length > 0 ? (
          <div data-testid="command-group-recent">
            <CommandGroup heading="最近访问">
              {visibleRecentItems.map((entry) => (
                <CommandItem
                  key={entry.id}
                  value={[entry.label, entry.description, "最近访问 recent"]
                    .filter(Boolean)
                    .join(" ")}
                  data-testid={`command-item-recent-${entry.id}`}
                  onSelect={() => handleSelectRecentEntry(entry)}
                >
                  <Clock className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <span className="block truncate">{entry.label}</span>
                    {entry.description ? (
                      <span className="block truncate text-xs text-ink-muted">
                        {entry.description}
                      </span>
                    ) : null}
                  </div>
                  <CommandShortcut>最近</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </div>
        ) : null}

        {/* 当前角色语义快捷命令 */}
        {visibleCommandGroups.length > 0
          ? visibleCommandGroups.map((group) => (
              <div key={group.id} data-testid={`command-group-${group.id}`}>
                <CommandGroup heading={group.heading}>
                  {group.items.map((item) => (
                    <CommandItem
                      key={item.id}
                      value={[item.label, item.description, ...(item.keywords ?? [])]
                        .filter(Boolean)
                        .join(" ")}
                      data-testid={`command-item-${item.id}`}
                      onSelect={() => {
                        onOpenChange(false);
                        item.onSelect();
                      }}
                    >
                      {item.icon}
                      <div className="min-w-0 flex-1">
                        <span className="block truncate">{item.label}</span>
                        {item.description ? (
                          <span className="block truncate text-xs text-ink-muted">
                            {item.description}
                          </span>
                        ) : null}
                      </div>
                      {item.shortcut ? <CommandShortcut>{item.shortcut}</CommandShortcut> : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
                <CommandSeparator />
              </div>
            ))
          : null}

        {/* 全局个人助手与同步的自定义 / 模板（学生考试锁定时自动隐藏） */}
        {showAssistantSection ? (
          <>
            <CommandGroup heading="全局个人助手">
              {showAssistantToggle ? (
                <CommandItem
                  value={`${assistantOpen ? "收起全局个人助手" : "唤起全局个人助手"} 自动感知当前页签与选中对象 AI 助手`}
                  data-testid="command-item-toggle-global-assistant"
                  onSelect={() => {
                    onOpenChange(false);
                    onToggleAssistant();
                  }}
                >
                  <Sparkles className="size-4 text-marker" />
                  <div className="min-w-0 flex-1">
                    <span className="block truncate">
                      {assistantOpen ? "收起全局个人助手" : "唤起全局个人助手"}
                    </span>
                    <span className="block truncate text-xs text-ink-muted">
                      自动感知当前页签与选中对象，跨页切换不中断对话
                    </span>
                  </div>
                  <CommandShortcut>AI</CommandShortcut>
                </CommandItem>
              ) : null}

              {visibleCustomTemplates.map((tpl) => (
                <CommandItem
                  key={`tpl-${tpl.id}`}
                  value={`/${tpl.command} ${tpl.title} ${tpl.description ?? ""} ${(tpl.keywords ?? []).join(" ")} ${tpl.content} 自定义模板`}
                  data-testid={`command-item-custom-template-${tpl.id}`}
                  onSelect={() => {
                    onOpenChange(false);
                    recordPromptTemplateUse(tpl.id);
                    onOpenAssistantWithPrompt(tpl.content, { autoSend: false });
                  }}
                >
                  {tpl.isPinned ? (
                    <Pin className="size-4 shrink-0 text-marker" aria-hidden="true" />
                  ) : (
                    <Sparkles className="size-4 shrink-0 text-ink-you" aria-hidden="true" />
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="block truncate">
                      /{tpl.command} · {tpl.title}
                    </span>
                    <span className="block truncate text-xs text-ink-muted">
                      {tpl.description || tpl.content}
                    </span>
                  </div>
                  <CommandShortcut>模板</CommandShortcut>
                </CommandItem>
              ))}

              {visibleBuiltInAiActions.map((aiAct) => (
                <CommandItem
                  key={aiAct.id}
                  value={`${aiAct.label} ${aiAct.description} AI 助手`}
                  data-testid={`command-item-${aiAct.id}`}
                  onSelect={() => {
                    onOpenChange(false);
                    onOpenAssistantWithPrompt(aiAct.prompt, { autoSend: false });
                  }}
                >
                  <Sparkles className="size-4 text-marker" />
                  <div className="min-w-0 flex-1">
                    <span className="block truncate">{aiAct.label}</span>
                    <span className="block truncate text-xs text-ink-muted">
                      {aiAct.description}
                    </span>
                  </div>
                  <CommandShortcut>AI</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        ) : null}

        {/* 活页导航：空态仅在无角色命令时兜底展示；输入检索词时全量展示 */}
        {visibleNavItems.length > 0 ? (
          <>
            <CommandGroup heading="活页导航">
              {visibleNavItems.map((item) => (
                <CommandItem
                  key={item.id}
                  value={[item.label, ...(item.keywords ?? []), "活页导航"].filter(Boolean).join(" ")}
                  data-testid={`command-item-nav-${item.id}`}
                  onSelect={() => {
                    const updated = recordRecentCommandItem(userId, role, {
                      id: `tab:${item.id}`,
                      label: item.label,
                      description: "活页栏目",
                      targetTab: item.id,
                    });
                    setRecentItems(updated);
                    onSelectTab(item.id);
                    onOpenChange(false);
                  }}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {activeTab === item.id ? <CommandShortcut>当前</CommandShortcut> : null}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        ) : null}

        {/* 纸面与排版偏好：空态折叠密度与语言平铺项，保留通知免打扰与账号安全回调；输入检索词时按上限截断展示匹配项 */}
        {showPreferenceSection ? (
          <CommandGroup heading="偏好与安全">
            {onOpenPreferences &&
            (isEmptySearch
              ? emptyStatePlan.preferenceCount >= 1
              : visiblePreferenceKeys?.has("pref-center")) ? (
              <CommandItem
                data-testid="command-palette-open-preferences"
                value="打开偏好设置中心 外观 排版密度 语言 通知 安全 settings preferences"
                onSelect={() => {
                  onOpenChange(false);
                  onOpenPreferences("appearance");
                }}
              >
                <Settings className="size-4" />
                <span>打开偏好设置中心（外观、密度与语言）</span>
              </CommandItem>
            ) : null}
            {(isEmptySearch
              ? emptyStatePlan.preferenceCount >= (onOpenPreferences ? 2 : 1)
              : visiblePreferenceKeys?.has("pref-theme")) ? (
              <CommandItem
                value={`切换${theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式 主题 theme dark light`}
                onSelect={() => {
                  onSetTheme(theme === "dark" ? "light" : "dark");
                  onOpenChange(false);
                }}
              >
                {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
                <span>切换为{theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式</span>
              </CommandItem>
            ) : null}
            {onOpenPreferences &&
            (isEmptySearch
              ? emptyStatePlan.preferenceCount >= 3
              : visiblePreferenceKeys?.has("pref-notifications")) ? (
              <CommandItem
                data-testid="command-palette-notification-preferences"
                value="通知与免打扰设置 提醒 静默时段 notifications quiet hours"
                onSelect={() => {
                  onOpenChange(false);
                  onOpenPreferences("notifications");
                }}
              >
                <BellRing className="size-4" />
                <span>通知与免打扰设置</span>
              </CommandItem>
            ) : null}
            {onOpenPreferences &&
            (isEmptySearch
              ? emptyStatePlan.preferenceCount >= 4
              : visiblePreferenceKeys?.has("pref-security")) ? (
              <CommandItem
                data-testid="command-palette-account-security"
                value="账号安全与登录设备 修改密码 第三方绑定 设备下线 security password devices"
                onSelect={() => {
                  onOpenChange(false);
                  onOpenPreferences("security");
                }}
              >
                <ShieldCheck className="size-4" />
                <span>账号安全与登录设备</span>
              </CommandItem>
            ) : null}

            {!isEmptySearch ? (
              <>
                {densityOptions
                  .filter((opt) => visiblePreferenceKeys?.has(`density-${opt.value}`))
                  .map((opt) => (
                    <CommandItem
                      key={opt.value}
                      value={`排版密度：${opt.label}（${opt.hint}） ${opt.value} density`}
                      onSelect={() => {
                        onSetDensity(opt.value);
                        onOpenChange(false);
                      }}
                    >
                      <SlidersHorizontal className="size-4" />
                      <span>
                        排版密度：{opt.label}（{opt.hint}）
                      </span>
                      {density === opt.value ? <CommandShortcut>当前</CommandShortcut> : null}
                    </CommandItem>
                  ))}
                {visiblePreferenceKeys?.has("locale-zh") ? (
                  <CommandItem
                    value="界面语言：简体中文（默认） zh-CN chinese language"
                    data-testid="command-palette-locale-zh"
                    onSelect={() => {
                      setLocale("zh-CN");
                      onOpenChange(false);
                    }}
                  >
                    <Globe className="size-4" />
                    <span>界面语言：简体中文（默认）</span>
                    {locale === "zh-CN" ? <CommandShortcut>当前</CommandShortcut> : null}
                  </CommandItem>
                ) : null}
                {visiblePreferenceKeys?.has("locale-en") ? (
                  <CommandItem
                    value="界面语言：English en english language"
                    data-testid="command-palette-locale-en"
                    onSelect={() => {
                      setLocale("en");
                      onOpenChange(false);
                    }}
                  >
                    <Globe className="size-4" />
                    <span>{locale === "en" ? "Language: English" : "界面语言：English"}</span>
                    {locale === "en" ? (
                      <CommandShortcut>{locale === "en" ? "Active" : "当前"}</CommandShortcut>
                    ) : null}
                  </CommandItem>
                ) : null}
                {isStaff && visiblePreferenceKeys?.has("personal-ai-settings") ? (
                  <CommandItem
                    value={
                      canConfigurePersonalModelKey
                        ? "个人模型密钥与配额 AI 模型 settings"
                        : "学校 AI 配额与扩容申请 AI 配额 settings"
                    }
                    data-testid="command-palette-personal-ai-settings"
                    onSelect={() => {
                      onOpenChange(false);
                      onOpenAISettings();
                    }}
                  >
                    <Bot className="size-4" />
                    <span>
                      {canConfigurePersonalModelKey
                        ? "个人模型密钥与配额"
                        : "学校 AI 配额与扩容申请"}
                    </span>
                  </CommandItem>
                ) : null}
              </>
            ) : null}
          </CommandGroup>
        ) : null}

        {/* 帮助中心与问题反馈 */}
        {showHelpFeedbackSection && onOpenHelpFeedback ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="帮助与反馈">
              <CommandItem
                data-testid="command-palette-open-help-feedback"
                value="打开帮助中心与问题反馈 操作指南 FAQ 快捷键 反馈 报错 诊断 新手引导 help guide shortcuts feedback bug report"
                onSelect={() => {
                  onOpenChange(false);
                  onOpenHelpFeedback("guide");
                }}
              >
                <HelpCircle className="size-4" />
                <span>打开帮助中心与问题反馈</span>
                <CommandShortcut>⌘/</CommandShortcut>
              </CommandItem>
            </CommandGroup>
          </>
        ) : null}

        {isSandbox && trimmedQuery ? (
          <div
            data-testid="command-palette-sandbox-hint"
            className="mx-2 mt-2 mb-1 flex items-center gap-2 rounded-md border border-line-soft bg-paper-shade px-3 py-2 text-xs text-ink-muted"
          >
            <Eye className="size-3.5 shrink-0 text-marker" aria-hidden="true" />
            <span>
              当前为 30 秒只读沙盒模式，已为您过滤本地命令；登录正式账号后可解锁全量跨实体搜索。
            </span>
          </div>
        ) : null}
      </CommandList>
    </CommandDialog>
  );
}
