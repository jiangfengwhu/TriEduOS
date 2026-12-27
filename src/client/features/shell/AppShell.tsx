import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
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
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
  Users,
} from "lucide-react";
import type { AuthUser, SavedAccountItem, WorkspaceRole } from "@shared/types";
import {
  clearStoredFeatureFlagOverrides,
  FEATURE_FLAG_METADATA,
  getToggleableFeatureFlagKeysForRole,
  setStoredFeatureFlagOverride,
  useFeatureFlags,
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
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
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

const PersonalAISettingsDialog = lazy(() =>
  import("./PersonalAISettingsDialog").then((m) => ({ default: m.PersonalAISettingsDialog })),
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

function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "U";
  return trimmed.slice(0, 2).toUpperCase();
}

export function AppShell({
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
  const [commandOpen, setCommandOpen] = useState(false);
  const [flagsOpen, setFlagsOpen] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);

  const effectiveFlagRole = user.role === "admin" ? "admin" : role;
  const featureFlags = useFeatureFlags(effectiveFlagRole, user.id);
  const toggleableKeys = useMemo(
    () => getToggleableFeatureFlagKeysForRole(effectiveFlagRole),
    [effectiveFlagRole],
  );

  // Global ⌘K / Ctrl+K shortcut
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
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

            <SidebarSeparator />

            <SidebarGroup>
              <SidebarGroupLabel>书桌偏好</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      tooltip="快捷命令面板 (⌘K)"
                      onClick={() => setCommandOpen(true)}
                    >
                      <Search className="size-4" />
                      <span>快捷命令 (⌘K)</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      tooltip="渐进式功能开关"
                      onClick={() => setFlagsOpen(true)}
                    >
                      <SlidersHorizontal className="size-4" />
                      <span>功能开关抽屉</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      tooltip="个人 BYOK AI 配置"
                      onClick={() => setAiSettingsOpen(true)}
                    >
                      <Bot className="size-4" />
                      <span>个人 AI 配置</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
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
                {/* ⌘K Trigger */}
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

                {/* Density Switcher */}
                <div
                  className="hidden items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/60 p-0.5 md:flex"
                  role="group"
                  aria-label="排版密度切换"
                >
                  {DENSITY_OPTIONS.map((opt) => (
                    <Tooltip key={opt.value}>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant={density === opt.value ? "secondary" : "ghost"}
                          className="h-7 px-2.5 text-xs"
                          onClick={() => setDensity(opt.value)}
                        >
                          {opt.label}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{opt.hint}</TooltipContent>
                    </Tooltip>
                  ))}
                </div>

                {/* Feature Flags Drawer Button */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="app-shell-flags-trigger"
                      onClick={() => setFlagsOpen(true)}
                      aria-label="打开渐进式功能开关抽屉"
                    >
                      <SlidersHorizontal className="size-4" />
                      <span className="hidden lg:inline">功能开关</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>渐进式披露高级教学模块</TooltipContent>
                </Tooltip>

                {/* Theme Toggle */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="app-shell-theme-toggle"
                      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                      aria-label={theme === "dark" ? "切换到日间暖纸模式" : "切换到夜间暖炭模式"}
                    >
                      {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
                      <span className="hidden sm:inline">
                        {theme === "dark" ? "暖纸" : "暖炭"}
                      </span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>切换日间暖纸 / 夜间暖炭纸面</TooltipContent>
                </Tooltip>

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

            {/* Main Desk Content */}
            <main
              data-testid="app-shell-main"
              className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8"
            >
              {children}
            </main>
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
              : "快速切换活页栏目、主题纸面、排版密度或打开功能开关"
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
                  setFlagsOpen(true);
                }}
              >
                <SlidersHorizontal className="size-4" />
                <span>打开渐进式功能开关抽屉</span>
              </CommandItem>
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

        {/* Progressive Feature Flags Sheet Drawer */}
        <Sheet open={flagsOpen} onOpenChange={setFlagsOpen}>
          <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
            <SheetHeader>
              <SheetTitle>渐进式功能开关</SheetTitle>
              <SheetDescription>
                默认仅展开高频核心模块，保持书桌舒朗克制；按需开启以下进阶教研或学习工具。
              </SheetDescription>
            </SheetHeader>

            <div className="mt-6 flex flex-col gap-4 px-1">
              {toggleableKeys.length === 0 ? (
                <p className="text-sm text-ink-muted">当前角色暂无可单独切换的进阶开关。</p>
              ) : (
                toggleableKeys.map((key) => {
                  const meta = FEATURE_FLAG_METADATA[key];
                  const enabled = Boolean(featureFlags[key]);
                  return (
                    <div
                      key={key}
                      className="flex items-start justify-between gap-4 border-b border-line-soft pb-3.5"
                    >
                      <div className="space-y-0.5">
                        <p className="font-hand text-sm font-bold text-ink">
                          {meta?.titleZh ?? key}
                        </p>
                        <p className="text-xs leading-relaxed text-ink-muted">
                          {meta?.descriptionZh ?? "按需启用此扩展模块。"}
                        </p>
                      </div>
                      <Switch
                        checked={enabled}
                        aria-label={`切换 ${meta?.titleZh ?? key}`}
                        onCheckedChange={(checked) =>
                          setStoredFeatureFlagOverride(key, checked, user.id)
                        }
                      />
                    </div>
                  );
                })
              )}

              <div className="pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => clearStoredFeatureFlagOverrides(user.id)}
                >
                  恢复默认推荐配置
                </Button>
              </div>
            </div>
          </SheetContent>
        </Sheet>

        {/* Global Personal BYOK AI Settings Dialog */}
        {aiSettingsOpen ? (
          <Suspense fallback={null}>
            <PersonalAISettingsDialog
              open={aiSettingsOpen}
              onOpenChange={setAiSettingsOpen}
              userId={user.id}
            />
          </Suspense>
        ) : null}
      </SidebarProvider>
    </TooltipProvider>
  );
}
