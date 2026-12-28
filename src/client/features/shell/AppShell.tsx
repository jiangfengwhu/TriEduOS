import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  BellRing,
  BookOpen,
  Bot,
  Check,
  ChevronsUpDown,
  Command as CommandIcon,
  Eye,
  Focus,
  Globe,
  GraduationCap,
  HeartHandshake,
  LogOut,
  Moon,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Users,
} from "lucide-react";
import type {
  AuthUser,
  NotificationItem,
  SavedAccountItem,
  WorkspaceRole,
} from "@shared/types";
import {
  OPEN_AI_SETTINGS_EVENT,
  type AISettingsModalTab,
  type GlobalSearchItem,
} from "@/api";
import {
  useI18n,
  useIsSandbox,
  useSandbox,
  useTheme,
  type VisualDensity,
} from "@/core";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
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
  useSidebar,
} from "@/components/ui/sidebar";
import { Stamp } from "@/components/ui/stamp";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  GlobalAssistantProvider,
  useGlobalAssistantActions,
  useGlobalAssistantState,
} from "@/features/agent/GlobalAssistantContext";
import {
  OPEN_SUBJECT_TOOL_WORKBENCH_EVENT,
  type SubjectToolWorkbenchLaunchPayload,
} from "@/features/subject-tools/workbench-bus";

import type { ShellCommandGroup, ShellCommandItem, ShellNavItem } from "./types";

export type { ShellCommandGroup, ShellCommandItem, ShellNavItem };

const PersonalAISettingsDialog = lazy(() =>
  import("./PersonalAISettingsDialog").then((m) => ({ default: m.PersonalAISettingsDialog })),
);
const AccountSecurityDialog = lazy(() =>
  import("./AccountSecurityDialog").then((m) => ({ default: m.AccountSecurityDialog })),
);
const GlobalPersonalAssistant = lazy(() =>
  import("@/features/agent/GlobalPersonalAssistant").then((m) => ({
    default: m.GlobalPersonalAssistant,
  })),
);

const SubjectToolWorkbenchDialog = lazy(() =>
  import("@/features/subject-tools/SubjectToolWorkbenchDialog").then((m) => ({
    default: m.SubjectToolWorkbenchDialog,
  })),
);
const ShellCommandPalette = lazy(() =>
  import("./ShellCommandPalette").then((m) => ({ default: m.ShellCommandPalette })),
);
const NotificationInboxDrawer = lazy(() =>
  import("./NotificationInboxDrawer").then((m) => ({ default: m.NotificationInboxDrawer })),
);
const NotificationPreferencesDialog = lazy(() =>
  import("./NotificationPreferencesDialog").then((m) => ({
    default: m.NotificationPreferencesDialog,
  })),
);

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
  unreadNotifications?: number;
  onUnreadNotificationsChange?: (nextCount: number) => void;
  onNotificationsMutated?: () => void;
  onSelectNotification?: (item: NotificationItem) => void;
  onSelectSearchResult?: (item: GlobalSearchItem) => void;
  children: ReactNode;
}

const ROLE_LABELS: Record<WorkspaceRole, string> = {
  teacher: "教师端",
  student: "学生端",
  parent: "家长端",
};

const ROLE_STAMP_INK: Record<WorkspaceRole, "ink-you" | "green" | "marker"> = {
  teacher: "ink-you",
  student: "green",
  parent: "marker",
};

const DENSITY_OPTIONS: Array<{ value: VisualDensity; label: string; hint: string }> = [
  { value: "calm", label: "舒朗", hint: "留白更多、笔触克制" },
  { value: "default", label: "标准", hint: "标准活页纸墨节奏" },
  { value: "compact", label: "紧凑", hint: "一屏容纳更多教务信息" },
];

export function shouldShowTopbarStaffControls(
  role: WorkspaceRole,
  userRole?: AuthUser["role"] | string | null,
): boolean {
  return role === "teacher" || userRole === "admin";
}

export function isShellNavItemActive(item: ShellNavItem, activeTab: string): boolean {
  if (item.id === activeTab) return true;
  return Array.isArray(item.matchTabs) && item.matchTabs.includes(activeTab);
}

const SECONDARY_TAB_LABELS: Record<string, string> = {
  gradebook: "教务成绩册",
};

const STUDENT_FOCUS_MODE_STORAGE_KEY = "trieduos:student-focus-mode";
const STUDENT_FOCUS_MODE_EVENT = "trieduos:student-focus-mode";

function readStoredStudentFocusMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STUDENT_FOCUS_MODE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function broadcastStudentFocusMode(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STUDENT_FOCUS_MODE_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 忽略隐私模式下 localStorage 写入失败
  }
  try {
    window.dispatchEvent(
      new CustomEvent<{ enabled: boolean }>(STUDENT_FOCUS_MODE_EVENT, {
        detail: { enabled },
      }),
    );
  } catch {
    // 忽略非浏览器环境
  }
}

function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "U";
  return trimmed.slice(0, 2).toUpperCase();
}

function AppShellAssistantTrigger() {
  const { open: assistantOpen, context: assistantContext } = useGlobalAssistantState();
  const { toggleOpen: toggleAssistantOpen } = useGlobalAssistantActions();

  return (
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
  );
}

function AppShellAssistantDrawer({
  role,
  userRole,
  userId,
}: {
  role: WorkspaceRole;
  userRole: AuthUser["role"];
  userId: string;
}) {
  const {
    open: assistantOpen,
    hasOpened: assistantHasOpened,
    pendingPrompt,
    context: assistantContext,
  } = useGlobalAssistantState();
  const { setOpen: setAssistantOpen, consumePendingPrompt } = useGlobalAssistantActions();

  if (!assistantHasOpened) return null;

  return (
    <ErrorBoundary
      scope="global-assistant"
      variant="section"
      resetKeys={[userId, role, assistantOpen]}
      homeLabel="关闭助手"
      onGoHome={() => setAssistantOpen(false)}
    >
      <Suspense fallback={null}>
        <GlobalPersonalAssistant
          open={assistantOpen}
          onClose={() => setAssistantOpen(false)}
          role={role}
          userRole={userRole}
          sectionLabel={assistantContext.sectionLabel}
          activeTab={assistantContext.activeTab}
          contextSummary={assistantContext.contextSummary}
          classId={assistantContext.classId}
          classNameLabel={assistantContext.classNameLabel}
          studentId={assistantContext.studentId}
          studentName={assistantContext.studentName}
          entities={assistantContext.entities}
          userId={userId}
          locale={assistantContext.locale}
          quickPrompts={assistantContext.quickPrompts}
          isExamLocked={assistantContext.isExamLocked}
          pendingPrompt={pendingPrompt}
          onConsumePendingPrompt={consumePendingPrompt}
          onCardAction={assistantContext.onCardAction}
          onActionUpdated={assistantContext.onActionUpdated}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

function AppShellCommandPaletteSlot({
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
  theme,
  onSetTheme,
  density,
  onSetDensity,
  onOpenAISettings,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  userId: string;
  role: WorkspaceRole;
  userRole: AuthUser["role"];
  navItems: ShellNavItem[];
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  commandGroups?: ShellCommandGroup[];
  onSelectSearchResult?: (item: GlobalSearchItem) => void;
  theme: "light" | "dark";
  onSetTheme: (next: "light" | "dark") => void;
  density: VisualDensity;
  onSetDensity: (next: VisualDensity) => void;
  onOpenAISettings: () => void;
}) {
  const { open: assistantOpen } = useGlobalAssistantState();
  const { toggleOpen: toggleAssistantOpen, openWithPrompt } = useGlobalAssistantActions();

  return (
    <ErrorBoundary
      scope="command-palette"
      variant="section"
      resetKeys={[userId, role, open]}
      homeLabel="关闭面板"
      onGoHome={() => onOpenChange(false)}
    >
      <Suspense fallback={null}>
        <ShellCommandPalette
          open={open}
          onOpenChange={onOpenChange}
          role={role}
          userRole={userRole}
          navItems={navItems}
          activeTab={activeTab}
          onSelectTab={onSelectTab}
          commandGroups={commandGroups}
          onSelectSearchResult={onSelectSearchResult}
          assistantOpen={assistantOpen}
          onToggleAssistant={toggleAssistantOpen}
          onOpenAssistantWithPrompt={openWithPrompt}
          theme={theme}
          onSetTheme={onSetTheme}
          density={density}
          onSetDensity={onSetDensity}
          densityOptions={DENSITY_OPTIONS}
          onOpenAISettings={onOpenAISettings}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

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
  unreadNotifications = 0,
  onUnreadNotificationsChange,
  onNotificationsMutated,
  onSelectNotification,
  onSelectSearchResult,
  children,
}: AppShellProps) {
  const { theme, setTheme, density, setDensity } = useTheme();
  const { locale, setLocale } = useI18n();
  const isSandbox = useIsSandbox();
  const { onUpgradeToAuth } = useSandbox();
  const { isMobile, setOpenMobile } = useSidebar();
  const { open: sidebarOpen, setOpen: setSidebarOpen } = useSidebar();
  const { toggleOpen: toggleAssistantOpen } = useGlobalAssistantActions();
  const [studentFocusMode, setStudentFocusMode] = useState<boolean>(() =>
    role === "student" ? readStoredStudentFocusMode() : false,
  );
  const sidebarOpenBeforeFocusRef = useRef<boolean | null>(null);
  const isFocusModeActive = role === "student" && studentFocusMode;
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandHasOpened, setCommandHasOpened] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationsHasOpened, setNotificationsHasOpened] = useState(false);
  const [notificationPrefsOpen, setNotificationPrefsOpen] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiSettingsTab, setAiSettingsTab] = useState<"quota" | "instructions">("quota");
  const [aiSettingsRequestId, setAiSettingsRequestId] = useState(0);
  const [accountSecurityOpen, setAccountSecurityOpen] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);

  const openPersonalAISettings = useCallback((tab: "quota" | "instructions" = "quota") => {
    setAiSettingsTab(tab);
    setAiSettingsRequestId((prev) => prev + 1);
    setAiSettingsOpen(true);
  }, []);

  const showTopbarStaffControls = shouldShowTopbarStaffControls(role, user.role);

  // Sync top utility bar height to CSS variable for desktop GlobalPersonalAssistant sticky offset
  useEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl || typeof document === "undefined") return;

    const updateHeaderHeight = () => {
      const measured = Math.round(headerEl.getBoundingClientRect().height);
      if (measured > 0) {
        document.documentElement.style.setProperty("--app-shell-header-height", `${measured}px`);
      }
    };

    updateHeaderHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => updateHeaderHeight());
    observer.observe(headerEl);
    return () => {
      observer.disconnect();
    };
  }, []);

  // Global ⌘K / Ctrl+K & ⌘J / Ctrl+J shortcuts
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setCommandHasOpened(true);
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
      if (tab === "personal" || tab === "instructions") {
        openPersonalAISettings(tab === "instructions" ? "instructions" : "quota");
      }
    }
    window.addEventListener(OPEN_AI_SETTINGS_EVENT, handleOpenAISettings);
    return () => window.removeEventListener(OPEN_AI_SETTINGS_EVENT, handleOpenAISettings);
  }, [openPersonalAISettings]);

  const handleSelectNavTab = useCallback(
    (tabId: string) => {
      onSelectTab(tabId);
      if (isMobile) {
        setOpenMobile(false);
      }
    },
    [isMobile, onSelectTab, setOpenMobile],
  );

  // 同步学生端全局专注模式状态（跨组件自定义事件与 localStorage）
  useEffect(() => {
    if (role !== "student") {
      setStudentFocusMode(false);
      return;
    }
    setStudentFocusMode(readStoredStudentFocusMode());

    const handleFocusEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: boolean }>).detail;
      if (typeof detail?.enabled === "boolean") {
        setStudentFocusMode(detail.enabled);
      } else {
        setStudentFocusMode(readStoredStudentFocusMode());
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === STUDENT_FOCUS_MODE_STORAGE_KEY) {
        setStudentFocusMode(event.newValue === "1");
      }
    };
    window.addEventListener(STUDENT_FOCUS_MODE_EVENT, handleFocusEvent);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(STUDENT_FOCUS_MODE_EVENT, handleFocusEvent);
      window.removeEventListener("storage", handleStorage);
    };
  }, [role]);

  // 学生端开启专注模式时自动收起侧边目录栏，退出时恢复之前展开状态
  useEffect(() => {
    if (role !== "student") return;
    if (studentFocusMode) {
      if (sidebarOpenBeforeFocusRef.current === null) {
        sidebarOpenBeforeFocusRef.current = sidebarOpen;
      }
      if (!isMobile && sidebarOpen) {
        setSidebarOpen(false);
      }
      if (isMobile) {
        setOpenMobile(false);
      }
    } else if (sidebarOpenBeforeFocusRef.current !== null) {
      const shouldRestore = sidebarOpenBeforeFocusRef.current;
      sidebarOpenBeforeFocusRef.current = null;
      if (!isMobile && shouldRestore) {
        setSidebarOpen(true);
      }
    }
  }, [isMobile, role, setOpenMobile, setSidebarOpen, sidebarOpen, studentFocusMode]);

  const handleExitStudentFocusMode = useCallback(() => {
    setStudentFocusMode(false);
    broadcastStudentFocusMode(false);
  }, []);

  // Ensure mobile navigation drawer closes whenever activeTab changes (e.g., via command palette or notifications)
  useEffect(() => {
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [activeTab, isMobile, setOpenMobile]);

  const primaryNavItems = navItems.filter((item) => item.group !== "admin");
  const adminNavItems = navItems.filter((item) => item.group === "admin");
  const activeNav =
    navItems.find((item) => isShellNavItemActive(item, activeTab)) ?? navItems[0];
  const headerTitle = SECONDARY_TAB_LABELS[activeTab] ?? activeNav?.label ?? ROLE_LABELS[role];

  return (
    <>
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
                    {primaryNavItems.map((item) => (
                      <SidebarMenuItem key={item.id}>
                        <SidebarMenuButton
                          isActive={isShellNavItemActive(item, activeTab)}
                          tooltip={item.label}
                          data-testid={`nav-item-${role}-${item.id}`}
                          data-nav-id={item.id}
                          onClick={() => handleSelectNavTab(item.id)}
                        >
                          {item.icon}
                          <span>{item.label}</span>
                        </SidebarMenuButton>
                        {!isFocusModeActive && item.badge && item.badge > 0 ? (
                          <SidebarMenuBadge>{item.badge}</SidebarMenuBadge>
                        ) : null}
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </nav>
              </SidebarGroupContent>
            </SidebarGroup>

            {adminNavItems.length > 0 ? (
              <>
                <SidebarSeparator />
                <SidebarGroup data-testid="app-shell-admin-nav-group">
                  <SidebarGroupLabel>管理员运维台</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <nav aria-label="管理员运维导航" data-testid="app-shell-admin-nav">
                      <SidebarMenu>
                        {adminNavItems.map((item) => (
                          <SidebarMenuItem key={item.id}>
                            <SidebarMenuButton
                              isActive={isShellNavItemActive(item, activeTab)}
                              tooltip={item.label}
                              data-testid={`nav-item-admin-${item.id}`}
                              data-nav-id={item.id}
                              onClick={() => handleSelectNavTab(item.id)}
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
              </>
            ) : null}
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
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="size-6 rounded p-1 text-ink-muted hover:text-red"
                            aria-label={`移除账号 ${acc.displayName}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveSavedAccount(acc.userId);
                            }}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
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
                  onSelect={() => openPersonalAISettings("quota")}
                >
                  <Bot className="size-4" />
                  <span>
                    {user.role === "student" || user.role === "parent"
                      ? "AI 额度与扩容申请"
                      : "个人 AI 配置与配额"}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="app-shell-account-notification-settings"
                  onSelect={() => setNotificationPrefsOpen(true)}
                >
                  <BellRing className="size-4" />
                  <span>通知与免打扰设置</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="app-shell-account-security"
                  onSelect={() => setAccountSecurityOpen(true)}
                >
                  <ShieldCheck className="size-4" />
                  <span>账号安全与设备</span>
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
              ref={headerRef}
              data-testid="app-shell-header"
              data-role={role}
              data-focus-mode={isFocusModeActive ? "true" : "false"}
              className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-line-soft bg-paper px-4 py-2.5 sm:px-6"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <SidebarTrigger aria-label="展开或收起侧边活页目录" />
                <Separator orientation="vertical" className="h-5" />
                <div className="min-w-0">
                  <h1 className="truncate font-hand text-lg font-bold text-ink">
                    {headerTitle}
                  </h1>
                </div>
                {!isFocusModeActive ? (
                  <Stamp
                    text={ROLE_LABELS[role]}
                    shape="rect"
                    ink={ROLE_STAMP_INK[role]}
                    w={76}
                    h={28}
                    tilt={-2}
                    seed={`header-role-stamp-${role}`}
                    className="hidden sm:inline-block"
                  />
                ) : (
                  <span
                    data-testid="app-shell-focus-indicator"
                    className="inline-flex items-center gap-1.5 rounded-full border border-green/40 bg-green/10 px-2.5 py-0.5 text-xs font-medium text-green"
                  >
                    <span className="size-1.5 rounded-full bg-green" />
                    <span>专注降噪中</span>
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isFocusModeActive ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="app-shell-exit-focus-btn"
                    className="border-green/50 bg-green/10 text-green hover:bg-green/20"
                    onClick={handleExitStudentFocusMode}
                  >
                    <Focus className="size-3.5" />
                    <span>退出专注</span>
                  </Button>
                ) : null}

                {/* ⌘J Global Personal Assistant Trigger (All 3 Roles) */}
                <AppShellAssistantTrigger />

                {/* ⌘K Global Search & Command Trigger (All Roles) */}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="app-shell-command-trigger"
                  onClick={() => {
                    setCommandHasOpened(true);
                    setCommandOpen(true);
                  }}
                  aria-label="打开全局搜索与快捷命令面板（⌘K）"
                >
                  <CommandIcon className="size-3.5" />
                  <span className="hidden sm:inline">全局搜索</span>
                  <kbd className="rounded bg-paper-shade px-1.5 py-0.5 font-mono text-xs text-ink-muted">
                    ⌘K
                  </kbd>
                </Button>

                {/* Unified Notification Inbox Trigger (All Roles) */}
                {!isFocusModeActive ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="relative"
                        data-testid="app-shell-notifications-trigger"
                        aria-expanded={notificationsOpen}
                        aria-label={
                          unreadNotifications > 0
                            ? `打开通知收件箱（${unreadNotifications > 99 ? "99+" : unreadNotifications} 条未读）`
                            : "打开通知收件箱"
                        }
                        onClick={() => {
                          setNotificationsHasOpened(true);
                          setNotificationsOpen(true);
                        }}
                      >
                        <Bell className="size-4" />
                        {unreadNotifications > 0 ? (
                          <span
                            data-testid="app-shell-notifications-badge"
                            className="inline-flex min-w-5 items-center justify-center rounded-full bg-red px-1.5 text-xs font-bold leading-5 text-paper"
                          >
                            {unreadNotifications > 99 ? "99+" : unreadNotifications}
                          </span>
                        ) : null}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {unreadNotifications > 0
                        ? `通知收件箱（${unreadNotifications > 99 ? "99+" : unreadNotifications} 条未读）`
                        : "通知收件箱与免打扰设置"}
                    </TooltipContent>
                  </Tooltip>
                ) : null}

                {/* Topbar Language Switcher (All Roles) */}
                {!isFocusModeActive ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="app-shell-locale-trigger"
                        aria-label={locale === "en" ? "Switch language" : "切换界面语言"}
                      >
                        <Globe className="size-4" />
                        <span className="hidden lg:inline">
                          {locale === "en" ? "EN (Beta)" : "中文"}
                        </span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56">
                      <DropdownMenuLabel className="text-xs text-ink-muted">
                        界面语言 / Language
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        data-testid="app-shell-locale-zh"
                        className="flex items-center justify-between gap-2 whitespace-nowrap"
                        onSelect={() => setLocale("zh-CN")}
                      >
                        <span>简体中文（默认）</span>
                        {locale === "zh-CN" ? <Check className="size-4 text-green" /> : null}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        data-testid="app-shell-locale-en"
                        className="flex items-center justify-between gap-2 whitespace-nowrap"
                        onSelect={() => setLocale("en")}
                      >
                        <span>English（Beta 实验版）</span>
                        {locale === "en" ? <Check className="size-4 text-green" /> : null}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}

                {showTopbarStaffControls ? (
                  <>
                    {/* Topbar Personal AI Settings Trigger (Teacher / Admin only) */}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="app-shell-topbar-ai-settings"
                          onClick={() => openPersonalAISettings("quota")}
                          aria-label="打开个人模型密钥与配额配置"
                        >
                          <Bot className="size-4" />
                          <span className="hidden lg:inline">个人 AI</span>
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>个人模型密钥与配额</TooltipContent>
                    </Tooltip>
                  </>
                ) : null}

                {onRefresh && !isFocusModeActive ? (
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
                  <AlertTitle>30 秒只读体验模式</AlertTitle>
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

              <AppShellAssistantDrawer role={role} userRole={user.role} userId={user.id} />
            </div>
          </Desk>
        </SidebarInset>

        {/* ⌘K Command Palette (lazy-loaded on first open) */}
        {commandHasOpened || commandOpen ? (
          <AppShellCommandPaletteSlot
            open={commandOpen}
            onOpenChange={setCommandOpen}
            userId={user.id}
            role={role}
            userRole={user.role}
            navItems={navItems}
            activeTab={activeTab}
            onSelectTab={onSelectTab}
            commandGroups={commandGroups}
            onSelectSearchResult={onSelectSearchResult}
            theme={theme}
            onSetTheme={setTheme}
            density={density}
            onSetDensity={setDensity}
            onOpenAISettings={() => openPersonalAISettings("quota")}
          />
        ) : null}

        {/* Unified Notification Inbox Drawer (lazy-loaded on first open) */}
        {notificationsHasOpened || notificationsOpen ? (
          <ErrorBoundary
            scope="notification-inbox"
            variant="section"
            resetKeys={[user.id, role, notificationsOpen]}
            homeLabel="关闭通知"
            onGoHome={() => setNotificationsOpen(false)}
          >
            <Suspense fallback={null}>
              <NotificationInboxDrawer
                open={notificationsOpen}
                onOpenChange={setNotificationsOpen}
                role={role}
                unreadCount={unreadNotifications}
                onUnreadCountChange={onUnreadNotificationsChange}
                onNotificationsMutated={onNotificationsMutated}
                onSelectNotification={onSelectNotification}
                onOpenPreferences={() => setNotificationPrefsOpen(true)}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}

        {/* Notification Preferences & Quiet Hours Dialog (lazy-loaded on open) */}
        {notificationPrefsOpen ? (
          <ErrorBoundary
            scope="notification-preferences"
            variant="section"
            resetKeys={[user.id, role, notificationPrefsOpen]}
            homeLabel="关闭设置"
            onGoHome={() => setNotificationPrefsOpen(false)}
          >
            <Suspense fallback={null}>
              <NotificationPreferencesDialog
                open={notificationPrefsOpen}
                onOpenChange={setNotificationPrefsOpen}
                role={role}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}

        {/* Global Personal BYOK AI Settings / Quota Dialog */}
        {aiSettingsOpen ? (
          <ErrorBoundary
            scope="ai-settings"
            variant="section"
            resetKeys={[user.id, user.role, aiSettingsOpen, aiSettingsTab, aiSettingsRequestId]}
            homeLabel="关闭设置"
            onGoHome={() => setAiSettingsOpen(false)}
          >
            <Suspense fallback={null}>
              <PersonalAISettingsDialog
                open={aiSettingsOpen}
                onOpenChange={setAiSettingsOpen}
                userId={user.id}
                userRole={user.role}
                initialTab={aiSettingsTab}
                tabRequestId={aiSettingsRequestId}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}

        {/* Account Security, Active Sessions & Third-Party SSO Dialog */}
        {accountSecurityOpen ? (
          <ErrorBoundary
            scope="account-security"
            variant="section"
            resetKeys={[user.id, user.role, accountSecurityOpen]}
            homeLabel="关闭窗口"
            onGoHome={() => setAccountSecurityOpen(false)}
          >
            <Suspense fallback={null}>
              <AccountSecurityDialog
                open={accountSecurityOpen}
                onOpenChange={setAccountSecurityOpen}
                user={user}
                onLogout={onLogout}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}
    </>
  );
}

function AppShellSubjectToolWorkbenchSlot({
  userId,
  role,
}: {
  userId: string;
  role: WorkspaceRole;
}) {
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [launchSeq, setLaunchSeq] = useState(0);
  const [payload, setPayload] = useState<SubjectToolWorkbenchLaunchPayload | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOpen = (event: Event) => {
      const detail = (event as CustomEvent<SubjectToolWorkbenchLaunchPayload>).detail;
      if (!detail || !detail.toolId) return;
      setPayload(detail);
      setLaunchSeq((seq) => seq + 1);
      setHasOpened(true);
      setOpen(true);
    };
    window.addEventListener(OPEN_SUBJECT_TOOL_WORKBENCH_EVENT, handleOpen);
    return () => {
      window.removeEventListener(OPEN_SUBJECT_TOOL_WORKBENCH_EVENT, handleOpen);
    };
  }, []);

  if (!hasOpened) return null;

  return (
    <ErrorBoundary
      scope="subject-tool-workbench"
      variant="section"
      resetKeys={[userId, role, open, launchSeq, payload?.toolId]}
      homeLabel="关闭教具"
      onGoHome={() => setOpen(false)}
    >
      <Suspense fallback={null}>
        <SubjectToolWorkbenchDialog
          open={open}
          onOpenChange={setOpen}
          payload={payload}
          launchSeq={launchSeq}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

export function AppShell(props: AppShellProps) {
  const { role } = props;
  const activeNav =
    props.navItems.find((item) => isShellNavItemActive(item, props.activeTab)) ?? props.navItems[0];
  const sectionLabel =
    SECONDARY_TAB_LABELS[props.activeTab] ?? activeNav?.label ?? ROLE_LABELS[role];

  return (
    <GlobalAssistantProvider
      role={role}
      activeTab={props.activeTab}
      sectionLabel={sectionLabel}
      userId={props.user.id}
    >
      <TooltipProvider>
        <SidebarProvider data-role={role}>
          <AppShellInner {...props} />
        </SidebarProvider>
      </TooltipProvider>
      <AppShellSubjectToolWorkbenchSlot userId={props.user.id} role={role} />
    </GlobalAssistantProvider>
  );
}
