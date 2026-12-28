import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Keyboard,
  Megaphone,
  MessageSquare,
  MessageSquarePlus,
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
  AI_CUSTOM_PROMPTS_UPDATED_EVENT,
  fetchAIPromptTemplates,
  recordAIPromptTemplateUse,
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
import type { PreferenceCenterSection } from "./UnifiedPreferencesDrawer";

export const GLOBAL_SEARCH_DEBOUNCE_MS = 250;
export const MAX_GLOBAL_SEARCH_QUERY_LENGTH = 100;
export const MAX_EMPTY_STATE_COMMAND_ITEMS = 15;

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

const ROLE_COMMAND_AI_ACTIONS: Record<
  WorkspaceRole,
  Array<{ id: string; label: string; description: string; prompt: string }>
> = {
  teacher: [
    {
      id: "ai-teacher-lesson-goals",
      label: "AI 梳理本节课教学目标与板书",
      description: "唤起右侧全局个人助手，结合当前班级与页签生成教学提纲",
      prompt: "请结合当前授课班级与活页上下文，帮我梳理本节课的 3 个核心教学目标与板书结构。",
    },
    {
      id: "ai-teacher-homework-digest",
      label: "AI 汇总近期作业提交与薄弱点",
      description: "调用教务工具核查未交作业同学与共性错题",
      prompt: "帮我查看当前班级最近的作业提交情况，汇总未交名单并提炼 3 个共性薄弱知识点。",
    },
  ],
  student: [
    {
      id: "ai-student-study-plan",
      label: "AI 规划今晚 45 分钟高效自习",
      description: "结合当前待交作业与错题生成分时段复习清单",
      prompt: "请结合我当前的作业与错题情况，帮我安排今晚 45 分钟的高效自习节奏。",
    },
    {
      id: "ai-student-mistake-tips",
      label: "AI 整理近期错题避坑便签",
      description: "提炼 3 条考前易错点与苏格拉底自查问题",
      prompt: "把我的近期错题整理成 3 条考前避坑便签，并用 2 个自查问题考考我。",
    },
  ],
  parent: [
    {
      id: "ai-parent-weekly-highlights",
      label: "AI 解读孩子本周学习亮点",
      description: "以温暖低焦虑口吻生成居家鼓励建议",
      prompt: "请用温暖鼓励的口吻解读孩子本周的学习亮点，并给出今晚可以聊的两个轻松话题。",
    },
    {
      id: "ai-parent-leave-draft",
      label: "AI 起草礼貌家校沟通/请假留言",
      description: "快速生成简洁得体的班主任沟通便签",
      prompt: "帮我起草一条给班主任的礼貌家校沟通留言，语言温和清晰。",
    },
  ],
};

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
  const isStaff = role === "teacher" || userRole === "admin";
  const canConfigurePersonalModelKey = userRole === "admin" || role === "teacher";
  const [searchQuery, setSearchQuery] = useState("");
  const [isComposing, setIsComposing] = useState(false);
  const [remoteGroups, setRemoteGroups] = useState<GlobalSearchGroup[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [queryTooLong, setQueryTooLong] = useState(false);
  const [recentItems, setRecentItems] = useState<RecentCommandEntry[]>([]);
  const [customTemplates, setCustomTemplates] = useState<AIPromptTemplateItem[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  const refreshCustomTemplates = useCallback(() => {
    if (isSandbox || !isStaff) {
      setCustomTemplates([]);
      return;
    }
    void fetchAIPromptTemplates()
      .then((res) => {
        const sorted = [...(res.items ?? [])].sort((a, b) => {
          if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
          return (b.useCount ?? 0) - (a.useCount ?? 0);
        });
        setCustomTemplates(sorted);
      })
      .catch(() => {
        // 拉取失败时保持静态兜底，不阻断 ⌘K
      });
  }, [isSandbox, isStaff]);

  // 打开面板时刷新「最近访问」与教师/管理员自定义 / 模板；关闭时清理搜索输入
  useEffect(() => {
    if (open) {
      setRecentItems(loadRecentCommandItems(userId, role));
      refreshCustomTemplates();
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

  // 订阅自定义 / 模板变更事件，使助手「指令与模板」子视图的增删改即时同步至 ⌘K
  useEffect(() => {
    if (typeof window === "undefined" || isSandbox || !isStaff) return;
    const handleTemplatesUpdated = () => {
      refreshCustomTemplates();
    };
    window.addEventListener(AI_CUSTOM_PROMPTS_UPDATED_EVENT, handleTemplatesUpdated);
    return () => {
      window.removeEventListener(AI_CUSTOM_PROMPTS_UPDATED_EVENT, handleTemplatesUpdated);
    };
  }, [isSandbox, isStaff, refreshCustomTemplates]);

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
  const trimmedQuery = searchQuery.trim();
  const isEmptySearch = trimmedQuery.length === 0;
  const hasRemoteResults = remoteGroups.length > 0;
  const builtInAiActions = ROLE_COMMAND_AI_ACTIONS[role];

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

  const visibleRecentItems = isEmptySearch ? emptyStatePlan.recentItems : recentItems;
  const visibleCommandGroups = isEmptySearch
    ? emptyStatePlan.commandGroups
    : (commandGroups ?? []).filter((group) => group.items.length > 0);
  const visibleCustomTemplates = isExamLocked
    ? []
    : isEmptySearch
      ? emptyStatePlan.customTemplates
      : isStaff && !isSandbox
        ? customTemplates
        : [];
  const visibleBuiltInAiActions = isExamLocked
    ? []
    : isEmptySearch
      ? builtInAiActions.slice(0, emptyStatePlan.builtInAiCount)
      : builtInAiActions;
  const showAssistantSection =
    !isExamLocked &&
    (isEmptySearch
      ? emptyStatePlan.showAssistantToggle ||
        visibleCustomTemplates.length > 0 ||
        visibleBuiltInAiActions.length > 0
      : true);
  const visibleNavItems = isEmptySearch ? emptyStatePlan.navItems : navItems;
  const visibleCompactPrefs = isEmptySearch
    ? compactPreferenceItems.slice(0, emptyStatePlan.preferenceCount)
    : compactPreferenceItems;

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
      title={copy.title}
      description={copy.description}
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
        data-testid="command-palette-input"
      />
      <CommandList>
        {searching ? (
          <CommandLoading data-testid="command-palette-loading">
            正在检索跨实体内容...
          </CommandLoading>
        ) : null}

        {!searching && !hasRemoteResults ? (
          <CommandEmpty>未找到匹配的活页命令或实体内容。</CommandEmpty>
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
              {(!isEmptySearch || emptyStatePlan.showAssistantToggle) ? (
                <CommandItem
                  data-testid="command-item-toggle-global-assistant"
                  onSelect={() => {
                    onOpenChange(false);
                    onToggleAssistant();
                  }}
                >
                  <Sparkles className="size-4 text-marker" />
                  <div className="min-w-0 flex-1">
                    <span className="block truncate">
                      {assistantOpen ? "收起右侧全局个人助手" : "唤起右侧全局个人助手"}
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
                    void recordAIPromptTemplateUse(tpl.id).catch(() => {});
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

        {/* 纸面与排版偏好：空态折叠密度与语言平铺项，保留通知免打扰与账号安全回调；输入检索词时展示完整项 */}
        {visibleCompactPrefs.length > 0 || !isEmptySearch ? (
          <CommandGroup heading="偏好与安全">
            {onOpenPreferences && (!isEmptySearch || emptyStatePlan.preferenceCount >= 1) ? (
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
            {!isEmptySearch ||
            emptyStatePlan.preferenceCount >= (onOpenPreferences ? 2 : 1) ? (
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
            {onOpenPreferences && (!isEmptySearch || emptyStatePlan.preferenceCount >= 3) ? (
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
            {onOpenPreferences && (!isEmptySearch || emptyStatePlan.preferenceCount >= 4) ? (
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
                {densityOptions.map((opt) => (
                  <CommandItem
                    key={opt.value}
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
                <CommandItem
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
                <CommandItem
                  data-testid="command-palette-locale-en"
                  onSelect={() => {
                    setLocale("en");
                    onOpenChange(false);
                  }}
                >
                  <Globe className="size-4" />
                  <span>界面语言：English（Beta 实验版）</span>
                  {locale === "en" ? <CommandShortcut>当前</CommandShortcut> : null}
                </CommandItem>
                {canConfigurePersonalModelKey ? (
                  <CommandItem
                    data-testid="command-palette-personal-ai-settings"
                    onSelect={() => {
                      onOpenChange(false);
                      onOpenAISettings();
                    }}
                  >
                    <Bot className="size-4" />
                    <span>个人模型密钥与配额</span>
                  </CommandItem>
                ) : null}
              </>
            ) : null}
          </CommandGroup>
        ) : null}

        {/* 帮助中心、快捷键速查与问题反馈 */}
        {onOpenHelpFeedback ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="帮助与反馈">
              <CommandItem
                data-testid="command-palette-open-help-guide"
                value="打开帮助中心 操作指南 FAQ 开班检查清单 新手引导 help guide"
                onSelect={() => {
                  onOpenChange(false);
                  onOpenHelpFeedback("guide");
                }}
              >
                <HelpCircle className="size-4" />
                <span>打开帮助中心与操作指南</span>
                <CommandShortcut>⌘/</CommandShortcut>
              </CommandItem>
              <CommandItem
                data-testid="command-palette-open-shortcuts"
                value="查看键盘快捷键速查 快捷键列表 keyboard shortcuts"
                onSelect={() => {
                  onOpenChange(false);
                  onOpenHelpFeedback("shortcuts");
                }}
              >
                <Keyboard className="size-4" />
                <span>查看键盘快捷键速查</span>
              </CommandItem>
              <CommandItem
                data-testid="command-palette-open-feedback"
                value="提交问题反馈 报错 建议 网络同步 诊断摘要 feedback bug report"
                onSelect={() => {
                  onOpenChange(false);
                  onOpenHelpFeedback("feedback");
                }}
              >
                <MessageSquarePlus className="size-4" />
                <span>提交问题反馈（附脱敏诊断上下文）</span>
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
