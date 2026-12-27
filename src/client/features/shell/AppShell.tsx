import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import {
  BookOpen,
  Bot,
  Check,
  ChevronsUpDown,
  Command as CommandIcon,
  Eye,
  GraduationCap,
  HeartHandshake,
  LogOut,
  Moon,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Users,
} from "lucide-react";
import type { AuthUser, SavedAccountItem, WorkspaceRole } from "@shared/types";
import { OPEN_AI_SETTINGS_EVENT, type AISettingsModalTab } from "@/api";
import {
  useIsSandbox,
  useSandbox,
  useTheme,
  type VisualDensity,
} from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { Desk } from "@/components/ui/desk";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Seal } from "@/components/ui/seal";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Stamp } from "@/components/ui/stamp";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  GlobalAssistantProvider,
  useGlobalAssistant,
} from "@/features/agent/GlobalAssistantContext";

const PersonalAISettingsDialog = lazy(() =>
  import("./PersonalAISettingsDialog").then((m) => ({ default: m.PersonalAISettingsDialog })),
);
const GlobalPersonalAssistant = lazy(() =>
  import("@/features/agent/GlobalPersonalAssistant").then((m) => ({
    default: m.GlobalPersonalAssistant,
  })),
);

export interface ShellNavItem {
  id: string;
  label: string;
  badge?: number;
  icon: ReactNode;
}

export interface ShellCommandItem {
  id: string;
  label: string;
  description?: string;
  keywords?: string[];
  icon?: ReactNode;
  shortcut?: string;
  onSelect: () => void;
}

export interface ShellCommandGroup {
  id: string;
  heading: string;
  items: ShellCommandItem[];
}

export interface AppShellProps {
  user: AuthUser;
  role: WorkspaceRole;
  schoolName: string;
  navItems: ShellNavItem[];
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  savedAccounts: SavedAccountItem[];
  onSwitchAccount: (userId: string) => void;
  onRemoveSavedAccount: (userId: string) => void;
  onSwitchSandboxRole?: (role: WorkspaceRole) => void;
  onLogout: () => void;
  onLogoutAll: () => void;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  commandGroups?: ShellCommandGroup[];
  children: ReactNode;
}

const ROLE_LABELS: Record<WorkspaceRole, string> = {
  teacher: "教师端",
  student: "学生端",
  parent: "家长端",
};

const DENSITY_OPTIONS: Array<{ value: VisualDensity; label: string; hint: string }> = [
  { value: "calm", label: "舒朗", hint: "留白更多、笔触克制" },
  { value: "default", label: "标准", hint: "原版 Looseleaf 纸墨节奏" },
  { value: "compact", label: "紧凑", hint: "一屏容纳更多教务信息" },
];

export function shouldShowTopbarStaffControls(
  role: WorkspaceRole,
  userRole?: AuthUser["role"] | string | null,
): boolean {
  return role === "teacher" || userRole === "admin";
}

function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "U";
  return trimmed.slice(0, 2).toUpperCase();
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

function AppShellInner({
  user,
  role,
  schoolName,
  navItems,
  activeTab,
  onSelectTab,
  savedAccounts,
  onSwitchAccount,
  onRemoveSavedAccount,
  onSwitchSandboxRole,
  onLogout,
  onLogoutAll,
  onRefresh,
  isRefreshing = false,
  commandGroups,
  children,
}: AppShellProps) {
  const { theme, setTheme, density, setDensity } = useTheme();
  const isSandbox = useIsSandbox();
  const { onUpgradeToAuth } = useSandbox();
  const {
    open: assistantOpen,
    hasOpened: assistantHasOpened,
    setOpen: setAssistantOpen,
    toggleOpen: toggleAssistantOpen,
    openWithPrompt,
    pendingPrompt,
    consumePendingPrompt,
    context: assistantContext,
  } = useGlobalAssistant();
  const [commandOpen, setCommandOpen] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);

  const showTopbarStaffControls = shouldShowTopbarStaffControls(role, user.role);

  // Global ⌘K / Ctrl+K & ⌘J / Ctrl+J shortcuts
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setCommandOpen((open) => !open);
      } else if (key === "j") {
        e.preventDefault();
        toggleAssistantOpen();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleAssistantOpen]);

  // Global OPEN_AI_SETTINGS_EVENT listener (trieduos:open-ai-settings)
  useEffect(() => {
    function handleOpenAISettings(event: Event) {
      const customEvent = event as CustomEvent<{ tab?: AISettingsModalTab }>;
      const tab = customEvent.detail?.tab ?? "personal";
      if (tab === "personal") {
        setAiSettingsOpen(true);
      }
    }
    window.addEventListener(OPEN_AI_SETTINGS_EVENT, handleOpenAISettings);
    return () => window.removeEventListener(OPEN_AI_SETTINGS_EVENT, handleOpenAISettings);
  }, []);

  const activeNav = navItems.find((item) => item.id === activeTab) ?? navItems[0];

  return (
    <TooltipProvider>
      <SidebarProvider>
        <Sidebar collapsible="icon" data-testid="app-shell-sidebar">
          <SidebarHeader className="p-3">
            <div className="flex items-center gap-2.5 overflow-hidden">
              <Seal
                variant="scallop"
                text="TriEdu"
                tone="marker"
                size={38}
                seed="shell-brand-seal"
                decorative
                className="shrink-0"
              />
              <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
                <p className="truncate font-hand text-base font-bold text-ink">
                  三元教育活页台
                </p>
                <p className="truncate text-xs text-ink-muted">
                  {schoolName} · {ROLE_LABELS[role]}
                </p>
              </div>
            </div>
          </SidebarHeader>

          <SidebarSeparator />

          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>{ROLE_LABELS[role]}活页目录</SidebarGroupLabel>
              <SidebarGroupContent>
                <nav
                  aria-label={`${ROLE_LABELS[role]}活页导航`}
                  data-testid="app-shell-desktop-nav"
                  data-role={role}
                >
                  <SidebarMenu>
                    {navItems.map((item) => (
                      <SidebarMenuItem key={item.id}>
                        <SidebarMenuButton
                          isActive={activeTab === item.id}
                          tooltip={item.label}
                          data-testid={`nav-item-${role}-${item.id}`}
                          data-nav-id={item.id}
                          onClick={() => onSelectTab(item.id)}
                        >
                          {item.icon}
                          <span>{item.label}</span>
                        </SidebarMenuButton>
                        {item.badge && item.badge > 0 ? (
                          <SidebarMenuBadge>{item.badge}</SidebarMenuBadge>
                        ) : null}
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </nav>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>

          <SidebarFooter className="p-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton
                  size="lg"
                  className="w-full justify-between"
                  data-testid="app-shell-account-menu"
                  aria-label="账号与多账号切换菜单"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Avatar className="size-8 shrink-0">
                      <AvatarFallback>{getInitials(user.displayName)}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1 text-left group-data-[collapsible=icon]:hidden">
                      <p className="truncate text-sm font-bold text-ink">{user.displayName}</p>
                      <p className="truncate text-xs text-ink-muted">
                        {isSandbox ? "30 秒只读沙盒" : user.email || ROLE_LABELS[role]}
                      </p>
                    </div>
                  </div>
                  <ChevronsUpDown className="size-4 shrink-0 text-ink-muted group-data-[collapsible=icon]:hidden" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>

              <DropdownMenuContent side="top" align="start" className="w-64">
                <DropdownMenuLabel className="flex items-center justify-between">
                  <span>已保存账号 ({savedAccounts.length || 1})</span>
                  <Users className="size-3.5 text-ink-muted" />
                </DropdownMenuLabel>
                <DropdownMenuSeparator />

                {savedAccounts.length > 0 ? (
                  savedAccounts.map((acc) => {
                    const isCurrent = acc.userId === user.id;
                    return (
                      <DropdownMenuItem
                        key={acc.userId}
                        className="flex items-center justify-between gap-2"
                        onSelect={() => {
                          if (!isCurrent) onSwitchAccount(acc.userId);
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-bold text-ink">{acc.displayName}</p>
                          <p className="truncate text-xs text-ink-muted">
                            {acc.email || acc.role}
                          </p>
                        </div>
                        {isCurrent ? (
                          <Check className="size-4 shrink-0 text-green" />
                        ) : (
                          <button
                            type="button"
                            className="rounded p-1 text-ink-muted hover:text-red"
                            aria-label={`移除账号 ${acc.displayName}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveSavedAccount(acc.userId);
                            }}
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        )}
                      </DropdownMenuItem>
                    );
                  })
                ) : (
                  <DropdownMenuItem disabled>
                    当前登录：{user.displayName}
                  </DropdownMenuItem>
                )}

                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-ink-muted">
                  纸面与排版偏好
                </DropdownMenuLabel>
                <DropdownMenuItem
                  data-testid="app-shell-theme-toggle"
                  onSelect={() => setTheme(theme === "dark" ? "light" : "dark")}
                >
                  {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
                  <span>切换为{theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式</span>
                </DropdownMenuItem>
                {DENSITY_OPTIONS.map((opt) => (
                  <DropdownMenuItem
                    key={opt.value}
                    data-testid={`app-shell-density-${opt.value}`}
                    className="flex items-center justify-between gap-2"
                    onSelect={() => setDensity(opt.value)}
                  >
                    <div className="flex items-center gap-2">
                      <SlidersHorizontal className="size-3.5 text-ink-muted" />
                      <span>排版密度：{opt.label}</span>
                    </div>
                    {density === opt.value ? <Check className="size-4 text-green" /> : null}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem
                  data-testid="app-shell-account-ai-settings"
                  onSelect={() => setAiSettingsOpen(true)}
                >
                  <Bot className="size-4" />
                  <span>
                    {user.role === "student" || user.role === "parent"
                      ? "AI 额度与扩容申请"
                      : "个人 AI 配置与配额"}
                  </span>
                </DropdownMenuItem>

                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onLogout}>
                  <LogOut className="size-4" />
                  <span>退出当前账号</span>
                </DropdownMenuItem>
                {savedAccounts.length > 1 ? (
                  <DropdownMenuItem onSelect={onLogoutAll} className="text-red">
                    <LogOut className="size-4" />
                    <span>退出全部已保存账号</span>
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarFooter>

          <SidebarRail />
        </Sidebar>

        <SidebarInset className="min-w-0">
          <Desk
            as="div"
            seed={`shell-desk-${role}`}
            className="flex min-h-svh w-full flex-col overflow-x-clip"
          >
            {/* Top Utility Bar */}
            <header
              data-testid="app-shell-header"
              data-role={role}
              className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-line-soft bg-paper px-4 py-2.5 sm:px-6"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <SidebarTrigger aria-label="展开或收起侧边活页目录" />
                <Separator orientation="vertical" className="h-5" />
                <div className="min-w-0">
                  <h1 className="truncate font-hand text-lg font-bold text-ink">
                    {activeNav?.label ?? ROLE_LABELS[role]}
                  </h1>
                </div>
                <Stamp
                  text={role.toUpperCase()}
                  shape="rect"
                  ink="ink-you"
                  w={76}
                  h={28}
                  tilt={-2}
                  seed={`header-role-stamp-${role}`}
                  className="hidden sm:inline-block"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* ⌘J Global Personal Assistant Trigger (All 3 Roles) */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant={assistantOpen ? "default" : "outline"}
                      size="sm"
                      data-testid="app-shell-assistant-trigger"
                      aria-expanded={assistantOpen}
                      aria-label="打开或收起全局个人助手（⌘J）"
                      onClick={toggleAssistantOpen}
                    >
                      <Sparkles className="size-3.5" />
                      <span className="hidden sm:inline">AI 助手</span>
                      <kbd className="hidden rounded bg-paper-shade px-1.5 py-0.5 font-mono text-xs text-ink-muted md:inline">
                        ⌘J
                      </kbd>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {assistantContext.isExamLocked
                      ? "限时测验进行中，AI 助手已锁定"
                      : "全局个人助手（跨页连续会话 · ⌘J）"}
                  </TooltipContent>
                </Tooltip>

                {showTopbarStaffControls ? (
                  <>
                    {/* ⌘K Trigger (Teacher / Admin only) */}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="app-shell-command-trigger"
                      onClick={() => setCommandOpen(true)}
                      aria-label="打开快捷命令面板"
                    >
                      <CommandIcon className="size-3.5" />
                      <span className="hidden sm:inline">快捷命令</span>
                      <kbd className="rounded bg-paper-shade px-1.5 py-0.5 font-mono text-xs text-ink-muted">
                        ⌘K
                      </kbd>
                    </Button>

                    {/* Topbar Personal AI Settings Trigger (Teacher / Admin only) */}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="app-shell-topbar-ai-settings"
                          onClick={() => setAiSettingsOpen(true)}
                          aria-label="打开个人 BYOK AI 配置"
                        >
                          <Bot className="size-4" />
                          <span className="hidden lg:inline">个人 AI</span>
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>个人 BYOK AI 配置与配额</TooltipContent>
                    </Tooltip>
                  </>
                ) : null}

                {onRefresh ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={isRefreshing}
                        onClick={onRefresh}
                        aria-label="刷新工作台数据"
                      >
                        <RefreshCw className={`size-4 ${isRefreshing ? "animate-spin" : ""}`} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>同步最新数据</TooltipContent>
                  </Tooltip>
                ) : null}
              </div>
            </header>

            {/* Read-Only Sandbox Banner */}
            {isSandbox ? (
              <div className="px-4 pt-4 sm:px-6">
                <Alert>
                  <Eye className="size-4" />
                  <AlertTitle>30 秒只读沙盒体验模式（SANDBOX_READ_ONLY）</AlertTitle>
                  <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-3">
                    <span>
                      您正在安全浏览真实演示数据结构，写操作与正式 AI 配额已锁定。
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {onSwitchSandboxRole ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant={role === "teacher" ? "default" : "outline"}
                            onClick={() => onSwitchSandboxRole("teacher")}
                          >
                            <GraduationCap className="size-3.5" />
                            <span>看教师端</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant={role === "student" ? "default" : "outline"}
                            onClick={() => onSwitchSandboxRole("student")}
                          >
                            <BookOpen className="size-3.5" />
                            <span>看学生端</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant={role === "parent" ? "default" : "outline"}
                            onClick={() => onSwitchSandboxRole("parent")}
                          >
                            <HeartHandshake className="size-3.5" />
                            <span>看家长端</span>
                          </Button>
                        </>
                      ) : null}
                      <Button type="button" size="sm" onClick={onUpgradeToAuth}>
                        登录正式账号
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              </div>
            ) : null}

            {/* Main Desk Content + Right-Docked Global Personal Assistant */}
            <div className="flex min-w-0 flex-1 items-start">
              <main
                data-testid="app-shell-main"
                className="mx-auto flex min-w-0 w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8"
              >
                {children}
              </main>

              {assistantHasOpened ? (
                <Suspense fallback={null}>
                  <GlobalPersonalAssistant
                    open={assistantOpen}
                    onClose={() => setAssistantOpen(false)}
                    role={role}
                    sectionLabel={assistantContext.sectionLabel}
                    activeTab={assistantContext.activeTab}
                    contextSummary={assistantContext.contextSummary}
                    classId={assistantContext.classId}
                    classNameLabel={assistantContext.classNameLabel}
                    studentId={assistantContext.studentId}
                    studentName={assistantContext.studentName}
                    entities={assistantContext.entities}
                    userId={user.id}
                    locale={assistantContext.locale}
                    quickPrompts={assistantContext.quickPrompts}
                    isExamLocked={assistantContext.isExamLocked}
                    pendingPrompt={pendingPrompt}
                    onConsumePendingPrompt={consumePendingPrompt}
                    onCardAction={assistantContext.onCardAction}
                    onActionUpdated={assistantContext.onActionUpdated}
                  />
                </Suspense>
              ) : null}
            </div>
          </Desk>
        </SidebarInset>

        {/* ⌘K Command Palette */}
        <CommandDialog
          open={commandOpen}
          onOpenChange={setCommandOpen}
          stock="paper"
          title="快捷命令面板"
          description={
            commandGroups && commandGroups.length > 0
              ? "搜索班级、学生、作业、高频教务动作、活页栏目或排版偏好"
              : "快速切换活页栏目、主题纸面、排版密度或个人 AI 配置"
          }
        >
          <CommandInput
            placeholder={
              commandGroups && commandGroups.length > 0
                ? "输入班级、学生、作业、快捷动作或栏目名..."
                : "输入栏目名、主题、密度或操作..."
            }
          />
          <CommandList>
            <CommandEmpty>未找到匹配的活页命令。</CommandEmpty>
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
                              setCommandOpen(false);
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
                  setCommandOpen(false);
                  toggleAssistantOpen();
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
                    setCommandOpen(false);
                    openWithPrompt(aiAct.prompt, { autoSend: false });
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
                    setCommandOpen(false);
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
              <CommandItem
                onSelect={() => {
                  setTheme(theme === "dark" ? "light" : "dark");
                  setCommandOpen(false);
                }}
              >
                {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
                <span>切换为{theme === "dark" ? "日间暖纸" : "夜间暖炭"}模式</span>
              </CommandItem>
              {DENSITY_OPTIONS.map((opt) => (
                <CommandItem
                  key={opt.value}
                  onSelect={() => {
                    setDensity(opt.value);
                    setCommandOpen(false);
                  }}
                >
                  <SlidersHorizontal className="size-4" />
                  <span>排版密度：{opt.label}（{opt.hint}）</span>
                  {density === opt.value ? <CommandShortcut>当前</CommandShortcut> : null}
                </CommandItem>
              ))}
              <CommandItem
                onSelect={() => {
                  setCommandOpen(false);
                  setAiSettingsOpen(true);
                }}
              >
                <Bot className="size-4" />
                <span>个人 BYOK AI 配置与配额</span>
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </CommandDialog>

        {/* Global Personal BYOK AI Settings / Quota Dialog */}
        {aiSettingsOpen ? (
          <Suspense fallback={null}>
            <PersonalAISettingsDialog
              open={aiSettingsOpen}
              onOpenChange={setAiSettingsOpen}
              userId={user.id}
              userRole={user.role}
            />
          </Suspense>
        ) : null}
      </SidebarProvider>
    </TooltipProvider>
  );
}

export function AppShell(props: AppShellProps) {
  const activeNav = props.navItems.find((item) => item.id === props.activeTab) ?? props.navItems[0];
  const sectionLabel = activeNav?.label ?? ROLE_LABELS[props.role];

  return (
    <GlobalAssistantProvider
      role={props.role}
      activeTab={props.activeTab}
      sectionLabel={sectionLabel}
      userId={props.user.id}
    >
      <AppShellInner {...props} />
    </GlobalAssistantProvider>
  );
}
