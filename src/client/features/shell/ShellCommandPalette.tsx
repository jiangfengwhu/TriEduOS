import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  BellRing,
  BookMarked,
  BookOpen,
  Bot,
  ClipboardCheck,
  Eye,
  FileText,
  Globe,
  GraduationCap,
  Megaphone,
  MessageSquare,
  Moon,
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
  type GlobalSearchEntityType,
  type GlobalSearchGroup,
  type GlobalSearchItem,
} from "@/api";
import { useI18n, useIsSandbox, type VisualDensity } from "@/core";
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
import type { PreferenceCenterSection } from "./UnifiedPreferencesDrawer";

export const GLOBAL_SEARCH_DEBOUNCE_MS = 250;
export const MAX_GLOBAL_SEARCH_QUERY_LENGTH = 100;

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
  role: WorkspaceRole;
  userRole?: AuthUser["role"];
  navItems: ShellNavItem[];
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  commandGroups?: ShellCommandGroup[];
  onSelectSearchResult?: (item: GlobalSearchItem) => void;
  assistantOpen: boolean;
  onToggleAssistant: () => void;
  onOpenAssistantWithPrompt: (prompt: string, opts?: { autoSend?: boolean }) => void;
  theme: "light" | "dark";
  onSetTheme: (theme: "light" | "dark") => void;
  density: VisualDensity;
  onSetDensity: (density: VisualDensity) => void;
  densityOptions: ReadonlyArray<{ value: VisualDensity; label: string; hint: string }>;
  onOpenAISettings: () => void;
  onOpenPreferences?: (section?: PreferenceCenterSection) => void;
}

export function ShellCommandPalette({
  open,
  onOpenChange,
  role,
  userRole,
  navItems,
  activeTab,
  onSelectTab,
  commandGroups,
  onSelectSearchResult,
  assistantOpen,
  onToggleAssistant,
  onOpenAssistantWithPrompt,
  theme,
  onSetTheme,
  density,
  onSetDensity,
  densityOptions,
  onOpenAISettings,
  onOpenPreferences,
}: ShellCommandPaletteProps) {
  const { locale, setLocale } = useI18n();
  const isSandbox = useIsSandbox();
  const canConfigurePersonalModelKey = role === "teacher" || userRole === "admin";
  const [searchQuery, setSearchQuery] = useState("");
  const [isComposing, setIsComposing] = useState(false);
  const [remoteGroups, setRemoteGroups] = useState<GlobalSearchGroup[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [queryTooLong, setQueryTooLong] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  // 关闭面板时清理输入与异步搜索状态
  useEffect(() => {
    if (!open) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      setSearchQuery("");
      setIsComposing(false);
      setRemoteGroups([]);
      setSearching(false);
      setSearchError(null);
      setQueryTooLong(false);
    }
  }, [open]);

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
  const hasRemoteResults = remoteGroups.length > 0;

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
                        onSelect={() => {
                          onOpenChange(false);
                          if (onSelectSearchResult) {
                            onSelectSearchResult(item);
                          } else {
                            onSelectTab(item.targetTab);
                          }
                        }}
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

        {commandGroups && commandGroups.length > 0
          ? commandGroups
              .filter((group) => group.items.length > 0)
              .map((group) => (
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
                        {item.shortcut ? (
                          <CommandShortcut>{item.shortcut}</CommandShortcut>
                        ) : null}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                  <CommandSeparator />
                </div>
              ))
          : null}
        <CommandGroup heading="全局个人助手">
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
            <CommandShortcut>⌘J</CommandShortcut>
          </CommandItem>
          {ROLE_COMMAND_AI_ACTIONS[role].map((aiAct) => (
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
        <CommandGroup heading="活页导航">
          {navItems.map((item) => (
            <CommandItem
              key={item.id}
              onSelect={() => {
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
        <CommandGroup heading="纸面与排版偏好">
          {onOpenPreferences ? (
            <CommandItem
              data-testid="command-palette-open-preferences"
              value="打开偏好设置中心 外观 语言 通知 安全 settings preferences"
              onSelect={() => {
                onOpenChange(false);
                onOpenPreferences("appearance");
              }}
            >
              <Settings className="size-4" />
              <span>打开偏好设置中心（外观、语言、通知与安全）</span>
            </CommandItem>
          ) : null}
          <CommandItem
            onSelect={() => {
              onSetTheme(theme === "dark" ? "light" : "dark");
              onOpenChange(false);
            }}
          >
            {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
            <span>切换为{theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式</span>
          </CommandItem>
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
          {onOpenPreferences ? (
            <>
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
            </>
          ) : null}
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
        </CommandGroup>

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
