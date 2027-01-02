import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  BookOpen,
  Check,
  ChevronsUpDown,
  Command as CommandIcon,
  Eye,
  Focus,
  GraduationCap,
  HeartHandshake,
  HelpCircle,
  LogOut,
  RefreshCw,
  Settings,
  Sparkles,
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
  OFFLINE_QUEUE_SYNCED_EVENT,
  OPEN_AI_SETTINGS_EVENT,
  setOfflineQueueScope,
  type AISettingsModalTab,
  type GlobalSearchItem,
  type OfflineQueueSyncedDetail,
} from "@/api";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useOfflineQueue } from "@/hooks/useOfflineQueue";
import { toast } from "@/components/ui/sonner";
import {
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
  useGlobalAssistantExamLocked,
  useGlobalAssistantState,
  useGlobalAssistantWorkspaceExpanded,
} from "@/features/agent/GlobalAssistantContext";
import {
  OPEN_FAMILY_AI_PACK_EVENT,
  type OpenFamilyAIPackEventDetail,
} from "@/features/agent/family-ai-pack-events";

import type { ShellCommandGroup, ShellCommandItem, ShellNavItem } from "./types";
import type { HelpFeedbackSubView, HelpFeedbackTab } from "./HelpFeedbackDrawer";
import type { TeacherOnboardingWorkspaceSignals } from "./help-content";
import { OfflineStatusBar } from "./OfflineStatusBar";
import type { PreferenceCenterSection } from "./UnifiedPreferencesDrawer";
import {
  OPEN_AI_AUTOMATION_HUB_EVENT,
  type AIAutomationHubSection,
  type OpenAIAutomationHubOptions,
} from "./ai-automation-hub-events";
import {
  useWorkspaceHasActiveSubView,
  useWorkspaceRouteActionsOptional,
  useWorkspaceUrlSubView,
} from "./WorkspaceRouteContext";

export type { ShellCommandGroup, ShellCommandItem, ShellNavItem };

const AIAutomationHubWorkspace = lazy(() =>
  import("./AIAutomationHubWorkspace").then((m) => ({ default: m.AIAutomationHubWorkspace })),
);

const HelpFeedbackDrawer = lazy(() =>
  import("./HelpFeedbackDrawer").then((m) => ({ default: m.HelpFeedbackDrawer })),
);

const UnifiedPreferencesDrawer = lazy(() =>
  import("./UnifiedPreferencesDrawer").then((m) => ({ default: m.UnifiedPreferencesDrawer })),
);
const GlobalPersonalAssistant = lazy(() =>
  import("@/features/agent/GlobalPersonalAssistant").then((m) => ({
    default: m.GlobalPersonalAssistant,
  })),
);

const ShellCommandPalette = lazy(() =>
  import("./ShellCommandPalette").then((m) => ({ default: m.ShellCommandPalette })),
);
const NotificationInboxDrawer = lazy(() =>
  import("./NotificationInboxDrawer").then((m) => ({ default: m.NotificationInboxDrawer })),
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
  parentUnreadAnnouncements?: number;
  parentUnreadMessages?: number;
  onNavigateParentUnread?: (section: "notices" | "letters") => void;
  onSelectSearchResult?: (
    item: GlobalSearchItem,
    options?: { isExamLocked?: boolean },
  ) => void;
  teacherOnboardingSignals?: TeacherOnboardingWorkspaceSignals | null;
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

export function shouldEnableShellCommandPalette(
  role: WorkspaceRole,
  options?: {
    userRole?: AuthUser["role"] | string | null;
    isFocusModeActive?: boolean;
    isExamLocked?: boolean;
  },
): boolean {
  if (!shouldShowTopbarStaffControls(role, options?.userRole)) {
    return false;
  }
  if (options?.isFocusModeActive || options?.isExamLocked) {
    return false;
  }
  return true;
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
  const {
    open: assistantOpen,
    pendingActionCount,
    context: assistantContext,
  } = useGlobalAssistantState();
  const { toggleOpen: toggleAssistantOpen } = useGlobalAssistantActions();

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={assistantOpen ? "default" : "outline"}
          size="sm"
          disableInk
          className="min-h-9 min-w-9 sm:min-h-0 sm:min-w-0"
          data-testid="app-shell-assistant-trigger"
          aria-expanded={assistantOpen}
          aria-label={
            pendingActionCount > 0
              ? `打开或收起全局个人助手（${pendingActionCount} 条待审批）`
              : "打开或收起全局个人助手"
          }
          onClick={toggleAssistantOpen}
        >
          <Sparkles className="size-3.5" />
          <span className="hidden sm:inline">AI 助手</span>
          {pendingActionCount > 0 ? (
            <span
              data-testid="app-shell-assistant-pending-badge"
              className="inline-flex min-w-5 items-center justify-center rounded-full bg-red px-1.5 text-xs font-bold leading-5 text-paper tabular-nums"
            >
              {pendingActionCount > 99 ? "99+" : pendingActionCount}
            </span>
          ) : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {assistantContext.isExamLocked
          ? "限时测验进行中，AI 助手已锁定"
          : pendingActionCount > 0
            ? `全局个人助手（${pendingActionCount} 条自动化/操作待审批）`
            : "全局个人助手（跨页连续会话）"}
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
          prioritySlashIntents={assistantContext.prioritySlashIntents}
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
  onOpenPreferences,
  onOpenHelpFeedback,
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
  onSelectSearchResult?: (
    item: GlobalSearchItem,
    options?: { isExamLocked?: boolean },
  ) => void;
  theme: "light" | "dark";
  onSetTheme: (next: "light" | "dark") => void;
  density: VisualDensity;
  onSetDensity: (next: VisualDensity) => void;
  onOpenAISettings: () => void;
  onOpenPreferences: (section?: PreferenceCenterSection) => void;
  onOpenHelpFeedback: (tab?: HelpFeedbackTab) => void;
}) {
  const { open: assistantOpen, context: assistantContext } = useGlobalAssistantState();
  const { toggleOpen: toggleAssistantOpen, openWithPrompt } = useGlobalAssistantActions();
  const isExamLocked = Boolean(assistantContext.isExamLocked);
  const handleSelectSearchResultWithLock = useCallback(
    (item: GlobalSearchItem) => {
      onSelectSearchResult?.(item, { isExamLocked });
    },
    [isExamLocked, onSelectSearchResult],
  );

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
          userId={userId}
          role={role}
          userRole={userRole}
          navItems={navItems}
          activeTab={activeTab}
          onSelectTab={onSelectTab}
          commandGroups={commandGroups}
          onSelectSearchResult={onSelectSearchResult ? handleSelectSearchResultWithLock : undefined}
          assistantOpen={assistantOpen}
          isExamLocked={isExamLocked}
          onToggleAssistant={toggleAssistantOpen}
          onOpenAssistantWithPrompt={openWithPrompt}
          theme={theme}
          onSetTheme={onSetTheme}
          density={density}
          onSetDensity={onSetDensity}
          densityOptions={DENSITY_OPTIONS}
          onOpenAISettings={onOpenAISettings}
          onOpenPreferences={onOpenPreferences}
          onOpenHelpFeedback={onOpenHelpFeedback}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

function CommandPaletteController({
  canOpenCommandPalette,
  isFocusModeActive,
  openTriggerRef,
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
  onOpenPreferences,
  onOpenHelpFeedback,
}: {
  canOpenCommandPalette: boolean;
  isFocusModeActive: boolean;
  openTriggerRef: { current: (() => void) | null };
  userId: string;
  role: WorkspaceRole;
  userRole: AuthUser["role"];
  navItems: ShellNavItem[];
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  commandGroups?: ShellCommandGroup[];
  onSelectSearchResult?: (
    item: GlobalSearchItem,
    options?: { isExamLocked?: boolean },
  ) => void;
  theme: "light" | "dark";
  onSetTheme: (next: "light" | "dark") => void;
  density: VisualDensity;
  onSetDensity: (next: VisualDensity) => void;
  onOpenAISettings: () => void;
  onOpenPreferences: (section?: PreferenceCenterSection) => void;
  onOpenHelpFeedback: (tab?: HelpFeedbackTab) => void;
}) {
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandHasOpened, setCommandHasOpened] = useState(false);

  useEffect(() => {
    openTriggerRef.current = () => {
      if (!canOpenCommandPalette) return;
      setCommandHasOpened(true);
      setCommandOpen(true);
    };
    return () => {
      openTriggerRef.current = null;
    };
  }, [canOpenCommandPalette, openTriggerRef]);

  // Global ⌘K / Ctrl+K shortcut isolated from AppShellInner to prevent shell-wide re-renders
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (isFocusModeActive) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        if (!canOpenCommandPalette) return;
        e.preventDefault();
        setCommandHasOpened(true);
        setCommandOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [canOpenCommandPalette, isFocusModeActive]);

  // 学生进入专注降噪模式或限时测验锁定时，立即关闭已打开的命令面板
  useEffect(() => {
    if (!canOpenCommandPalette && commandOpen) {
      setCommandOpen(false);
    }
  }, [canOpenCommandPalette, commandOpen]);

  return (
    <>
      {/* ⌘K Command Palette (lazy-loaded on first open) */}
      {commandHasOpened || commandOpen ? (
        <AppShellCommandPaletteSlot
          open={commandOpen && canOpenCommandPalette}
          onOpenChange={setCommandOpen}
          userId={userId}
          role={role}
          userRole={userRole}
          navItems={navItems}
          activeTab={activeTab}
          onSelectTab={onSelectTab}
          commandGroups={commandGroups}
          onSelectSearchResult={onSelectSearchResult}
          theme={theme}
          onSetTheme={onSetTheme}
          density={density}
          onSetDensity={onSetDensity}
          onOpenAISettings={onOpenAISettings}
          onOpenPreferences={onOpenPreferences}
          onOpenHelpFeedback={onOpenHelpFeedback}
        />
      ) : null}
    </>
  );
}

function AppShellAutomationHubSlot({
  open,
  role,
  userRole,
  isSandbox,
  activeSection,
  onSelectSection,
  onBack,
  prefillTemplateContent,
  onConsumePrefillTemplate,
  overrideStudentId,
  overrideStudentName,
  overrideExamLocked,
  onOpenAccountSettings,
}: {
  open: boolean;
  role: WorkspaceRole;
  userRole: AuthUser["role"];
  isSandbox: boolean;
  activeSection: AIAutomationHubSection;
  onSelectSection: (section: AIAutomationHubSection) => void;
  onBack: () => void;
  prefillTemplateContent: string | null;
  onConsumePrefillTemplate: () => void;
  overrideStudentId: string | null;
  overrideStudentName: string | null;
  overrideExamLocked: boolean | null;
  onOpenAccountSettings: () => void;
}) {
  const { context } = useGlobalAssistantState();
  const { openWithFocusTarget } = useGlobalAssistantActions();

  const handleFocusInAssistant = useCallback(
    (target: { sessionId?: string; runId?: string }) => {
      if (target.sessionId || target.runId) {
        openWithFocusTarget({
          sessionId: target.sessionId,
          runId: target.runId,
        });
      }
    },
    [openWithFocusTarget],
  );

  return (
    <ErrorBoundary
      scope="ai-automation-hub"
      variant="section"
      resetKeys={[open, role, activeSection]}
      homeLabel="返回工作台"
      onGoHome={onBack}
    >
      <Suspense fallback={null}>
        <AIAutomationHubWorkspace
          open={open}
          role={role}
          userRole={userRole}
          isSandbox={isSandbox}
          activeSection={activeSection}
          onSelectSection={onSelectSection}
          onBack={onBack}
          prefillTemplateContent={prefillTemplateContent}
          onConsumePrefillTemplate={onConsumePrefillTemplate}
          classes={context.classes ?? []}
          selectedClassId={context.classId ?? ""}
          onSelectClassId={context.onSelectClassId}
          onRefreshWorkspace={context.onRefreshWorkspace}
          onFocusInAssistant={handleFocusInAssistant}
          studentId={overrideStudentId ?? context.studentId ?? null}
          studentName={overrideStudentName ?? context.studentName ?? null}
          isExamLocked={overrideExamLocked ?? Boolean(context.isExamLocked)}
          onOpenAccountSettings={onOpenAccountSettings}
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
  parentUnreadAnnouncements = 0,
  parentUnreadMessages = 0,
  onNavigateParentUnread,
  onSelectSearchResult,
  teacherOnboardingSignals = null,
  children,
}: AppShellProps) {
  const { theme, setTheme, density, setDensity } = useTheme();
  const isSandbox = useIsSandbox();
  const { onUpgradeToAuth } = useSandbox();
  const { isMobile, setOpenMobile } = useSidebar();
  const { open: sidebarOpen, setOpen: setSidebarOpen } = useSidebar();
  const { setOpen: setAssistantOpen, toggleOpen: toggleAssistantOpen } =
    useGlobalAssistantActions();
  const isAssistantWorkspaceExpanded = useGlobalAssistantWorkspaceExpanded();
  const isExamLocked = useGlobalAssistantExamLocked();
  const [automationHubOpen, setAutomationHubOpen] = useState(false);
  const [automationHubHasOpened, setAutomationHubHasOpened] = useState(false);
  const [automationHubSection, setAutomationHubSection] =
    useState<AIAutomationHubSection>("instructions");
  const [automationHubPrefill, setAutomationHubPrefill] = useState<string | null>(null);
  const [automationHubStudentId, setAutomationHubStudentId] = useState<string | null>(null);
  const [automationHubStudentName, setAutomationHubStudentName] = useState<string | null>(null);
  const [automationHubExamLocked, setAutomationHubExamLocked] = useState<boolean | null>(null);
  const [studentFocusMode, setStudentFocusMode] = useState<boolean>(() =>
    role === "student" ? readStoredStudentFocusMode() : false,
  );
  const sidebarOpenBeforeFocusRef = useRef<boolean | null>(null);
  const isFocusModeActive = role === "student" && studentFocusMode;
  const openCommandPaletteRef = useRef<(() => void) | null>(null);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationsHasOpened, setNotificationsHasOpened] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [preferencesSection, setPreferencesSection] =
    useState<PreferenceCenterSection>("appearance");
  const [preferencesRequestId, setPreferencesRequestId] = useState(0);
  const [familyPackStudentId, setFamilyPackStudentId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpHasOpened, setHelpHasOpened] = useState(false);
  const [helpTab, setHelpTab] = useState<HelpFeedbackTab>("guide");
  const [helpFeedbackSubView, setHelpFeedbackSubView] =
    useState<HelpFeedbackSubView>("submit");
  const [helpHighlightedFeedbackId, setHelpHighlightedFeedbackId] = useState<string | null>(null);
  const [helpRequestId, setHelpRequestId] = useState(0);
  const { isOnline, justReconnected } = useNetworkStatus();
  const { items: offlineQueueItems } = useOfflineQueue();
  const headerRef = useRef<HTMLElement | null>(null);
  const shellScopeRef = useRef<HTMLDivElement | null>(null);
  const lastMeasuredHeaderHeightRef = useRef<number>(53);
  const showTopbarStaffControls = shouldShowTopbarStaffControls(role, user.role);
  const canOpenCommandPalette = shouldEnableShellCommandPalette(role, {
    userRole: user.role,
    isFocusModeActive,
    isExamLocked,
  });
  const canUseParentFamilyPack = role === "parent" && user.role !== "student";

  const openHelpFeedback = useCallback(
    (
      initialTab: HelpFeedbackTab = "guide",
      subView: HelpFeedbackSubView = "submit",
      highlightedId: string | null = null,
    ) => {
      setAssistantOpen(false);
      setPreferencesOpen(false);
      setAutomationHubOpen(false);
      setHelpTab(initialTab);
      setHelpFeedbackSubView(subView);
      setHelpHighlightedFeedbackId(highlightedId);
      setHelpRequestId((prev) => prev + 1);
      setHelpHasOpened(true);
      setHelpOpen(true);
    },
    [setAssistantOpen],
  );

  const handleSelectShellNotification = useCallback(
    (item: NotificationItem) => {
      if ((item.targetView ?? "").trim().toLowerCase() === "feedback") {
        openHelpFeedback("feedback", "mine", item.targetEntityId ?? null);
        return;
      }
      onSelectNotification?.(item);
    },
    [onSelectNotification, openHelpFeedback],
  );

  // 按当前登录账号与学校隔离绑定离线队列作用域（沙盒模式禁用离线写队列）
  useEffect(() => {
    if (isSandbox || !user.id) {
      void setOfflineQueueScope(null);
      return;
    }
    void setOfflineQueueScope({
      userId: user.id,
      schoolId: user.schoolId || "default",
    });
  }, [isSandbox, user.id, user.schoolId]);

  // 离线队列重放成功后提示用户并刷新当前工作台
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleSynced = (event: Event) => {
      const detail = (event as CustomEvent<OfflineQueueSyncedDetail>).detail;
      if (detail?.label) {
        toast.success(`离线操作已自动同步：${detail.label}`);
      }
      onRefresh?.();
    };
    window.addEventListener(OFFLINE_QUEUE_SYNCED_EVENT, handleSynced);
    return () => {
      window.removeEventListener(OFFLINE_QUEUE_SYNCED_EVENT, handleSynced);
    };
  }, [onRefresh]);

  const openPreferencesCenter = useCallback(
    (
      section: PreferenceCenterSection = "appearance",
      options?: { studentId?: string | null },
    ) => {
      setAssistantOpen(false);
      setHelpOpen(false);
      setAutomationHubOpen(false);
      if (section === "family-ai") {
        setFamilyPackStudentId(options?.studentId ?? null);
      } else {
        setFamilyPackStudentId(null);
      }
      setPreferencesSection(section);
      setPreferencesRequestId((prev) => prev + 1);
      setPreferencesOpen(true);
    },
    [setAssistantOpen],
  );

  // Sync top utility bar height to scoped shell CSS variable for desktop GlobalPersonalAssistant sticky offset
  useEffect(() => {
    const headerEl = headerRef.current;
    const scopeEl = shellScopeRef.current;
    if (!headerEl || !scopeEl) return;

    const applyMeasuredHeight = (rawHeight: number) => {
      const measured = Math.round(rawHeight);
      if (measured > 0 && measured !== lastMeasuredHeaderHeightRef.current) {
        lastMeasuredHeaderHeightRef.current = measured;
        scopeEl.style.setProperty("--app-shell-header-height", `${measured}px`);
        scopeEl.style.setProperty("--app-shell-top-offset", `${measured}px`);
      }
    };

    const updateHeaderHeight = () => {
      applyMeasuredHeight(headerEl.getBoundingClientRect().height);
    };

    updateHeaderHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const borderHeight = entry?.borderBoxSize?.[0]?.blockSize;
      if (typeof borderHeight === "number" && borderHeight > 0) {
        applyMeasuredHeight(borderHeight);
      } else {
        updateHeaderHeight();
      }
    });
    observer.observe(headerEl);
    return () => {
      observer.disconnect();
    };
  }, []);

  // Global ⌘J / Ctrl+J & ⌘/ / Ctrl+/ shortcuts (⌘K is isolated in CommandPaletteController)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (isFocusModeActive) return;
      const key = e.key.toLowerCase();
      if (key === "/" || key === "?") {
        if (!showTopbarStaffControls) return;
        e.preventDefault();
        openHelpFeedback("guide");
      } else if (key === "j") {
        e.preventDefault();
        toggleAssistantOpen();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isFocusModeActive, openHelpFeedback, showTopbarStaffControls, toggleAssistantOpen]);

  const handleOpenCommandPalette = useCallback(() => {
    openCommandPaletteRef.current?.();
  }, []);

  const handleOpenAISettingsFromCommand = useCallback(() => {
    openPreferencesCenter("ai");
  }, [openPreferencesCenter]);

  const handleOpenPreferencesFromCommand = useCallback(
    (section?: PreferenceCenterSection) => {
      openPreferencesCenter(section ?? "appearance");
    },
    [openPreferencesCenter],
  );

  const handleOpenHelpFeedbackFromCommand = useCallback(
    (tab?: HelpFeedbackTab) => {
      openHelpFeedback(tab ?? "guide");
    },
    [openHelpFeedback],
  );

  const openAutomationHub = useCallback(
    (options?: OpenAIAutomationHubOptions) => {
      setAssistantOpen(false);
      setPreferencesOpen(false);
      setHelpOpen(false);
      const defaultSection: AIAutomationHubSection =
        role === "parent"
          ? "parent-companion"
          : role === "student"
            ? "student-rhythm"
            : "instructions";
      setAutomationHubSection(options?.section ?? defaultSection);
      if (options?.prefillTemplateContent?.trim()) {
        setAutomationHubPrefill(options.prefillTemplateContent.trim());
      } else {
        setAutomationHubPrefill(null);
      }
      setAutomationHubStudentId(options?.studentId ?? null);
      setAutomationHubStudentName(options?.studentName ?? null);
      setAutomationHubExamLocked(
        typeof options?.isExamLocked === "boolean" ? options.isExamLocked : null,
      );
      setAutomationHubHasOpened(true);
      setAutomationHubOpen(true);
    },
    [role, setAssistantOpen],
  );

  // 角色或账号切换时关闭 AI 自动化与指令中心，防止跨角色状态串用
  useEffect(() => {
    setAutomationHubOpen(false);
    setAutomationHubPrefill(null);
  }, [role, user.id]);

  // Global OPEN_AI_AUTOMATION_HUB_EVENT listener
  useEffect(() => {
    if (typeof window === "undefined") return;
    function handleOpenAutomationHub(event: Event) {
      const detail = (event as CustomEvent<OpenAIAutomationHubOptions>).detail;
      setAssistantOpen(false);
      openAutomationHub(detail);
    }
    window.addEventListener(OPEN_AI_AUTOMATION_HUB_EVENT, handleOpenAutomationHub);
    return () => {
      window.removeEventListener(OPEN_AI_AUTOMATION_HUB_EVENT, handleOpenAutomationHub);
    };
  }, [openAutomationHub, setAssistantOpen]);

  // Global OPEN_AI_SETTINGS_EVENT listener (trieduos:open-ai-settings)
  useEffect(() => {
    function handleOpenAISettings(event: Event) {
      const customEvent = event as CustomEvent<{ tab?: AISettingsModalTab }>;
      const tab = customEvent.detail?.tab ?? "personal";
      setAssistantOpen(false);
      if (tab === "instructions" && (role === "teacher" || user.role === "admin")) {
        openAutomationHub({ section: "instructions" });
        return;
      }
      if (tab === "personal" || tab === "instructions") {
        openPreferencesCenter("ai");
      }
    }
    window.addEventListener(OPEN_AI_SETTINGS_EVENT, handleOpenAISettings);
    return () => window.removeEventListener(OPEN_AI_SETTINGS_EVENT, handleOpenAISettings);
  }, [openAutomationHub, openPreferencesCenter, role, setAssistantOpen, user.role]);

  // Global OPEN_FAMILY_AI_PACK_EVENT listener (parent role only)
  useEffect(() => {
    if (!canUseParentFamilyPack) return;
    function handleOpenFamilyPack(event: Event) {
      const detail = (event as CustomEvent<OpenFamilyAIPackEventDetail>).detail;
      setAssistantOpen(false);
      openPreferencesCenter("family-ai", { studentId: detail?.studentId ?? null });
    }
    window.addEventListener(OPEN_FAMILY_AI_PACK_EVENT, handleOpenFamilyPack);
    return () => window.removeEventListener(OPEN_FAMILY_AI_PACK_EVENT, handleOpenFamilyPack);
  }, [canUseParentFamilyPack, openPreferencesCenter, setAssistantOpen]);

  const routeActions = useWorkspaceRouteActionsOptional();
  const hasActiveSubView = useWorkspaceHasActiveSubView();
  const setSubViewHostEl = routeActions?.setSubViewHostEl;

  // 页面刷新或浏览器前进/后退时，自动恢复 AppShell 级二级工作区（帮助中心 / 偏好设置 / AI 自动化中心）
  const urlSubView = useWorkspaceUrlSubView();
  useEffect(() => {
    if (!urlSubView) return;
    if (urlSubView.subview === "help-feedback") {
      const nextTab: HelpFeedbackTab =
        urlSubView.subtab === "feedback" || urlSubView.subtab === "shortcuts"
          ? urlSubView.subtab
          : "guide";
      setAssistantOpen(false);
      setPreferencesOpen(false);
      setAutomationHubOpen(false);
      setHelpTab(nextTab);
      setHelpHasOpened(true);
      setHelpOpen(true);
    } else if (urlSubView.subview === "preferences") {
      const allowedSections: PreferenceCenterSection[] = [
        "appearance",
        "notifications",
        "security",
        "ai",
        "family-ai",
      ];
      const nextSection = allowedSections.includes(urlSubView.subtab as PreferenceCenterSection)
        ? (urlSubView.subtab as PreferenceCenterSection)
        : "appearance";
      setAssistantOpen(false);
      setHelpOpen(false);
      setAutomationHubOpen(false);
      setPreferencesSection(nextSection);
      setPreferencesOpen(true);
    } else if (urlSubView.subview === "ai-automation-hub") {
      const defaultSection: AIAutomationHubSection =
        role === "parent"
          ? "parent-companion"
          : role === "student"
            ? "student-rhythm"
            : "instructions";
      const nextSection: AIAutomationHubSection =
        urlSubView.subtab === "automation" ||
        urlSubView.subtab === "instructions" ||
        urlSubView.subtab === "parent-companion" ||
        urlSubView.subtab === "student-rhythm"
          ? urlSubView.subtab
          : defaultSection;
      setAssistantOpen(false);
      setPreferencesOpen(false);
      setHelpOpen(false);
      setAutomationHubSection(nextSection);
      setAutomationHubHasOpened(true);
      setAutomationHubOpen(true);
    }
  }, [role, setAssistantOpen, urlSubView]);

  const handleSelectNavTab = useCallback(
    (tabId: string) => {
      const commitSwitch = () => {
        setAssistantOpen(false);
        setAutomationHubOpen(false);
        setHelpOpen(false);
        setPreferencesOpen(false);
        onSelectTab(tabId);
        if (isMobile) {
          setOpenMobile(false);
        }
      };
      if (routeActions) {
        routeActions.requestLeaveAllSubViews(commitSwitch);
        return;
      }
      commitSwitch();
    },
    [isMobile, onSelectTab, routeActions, setAssistantOpen, setOpenMobile],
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
  const parentMobileBottomNavItems =
    role === "parent"
      ? primaryNavItems
          .filter((item) =>
            item.id === "overview" ||
            item.id === "weekly-report" ||
            item.id === "timetable" ||
            item.id === "messages",
          )
          .slice(0, 4)
      : [];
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
                          tooltip={item.statusTag ? `${item.label}（${item.statusTag}）` : item.label}
                          data-testid={`nav-item-${role}-${item.id}`}
                          data-nav-id={item.id}
                          data-nav-status={item.statusTone ?? "full"}
                          onClick={() => handleSelectNavTab(item.id)}
                        >
                          {item.icon}
                          <span className="truncate">{item.label}</span>
                          {item.statusTag ? (
                            <span
                              data-testid={`nav-status-${role}-${item.id}`}
                              className={
                                item.statusTone === "restricted"
                                  ? "ml-auto shrink-0 rounded-sm border border-line-soft bg-paper-shade px-1.5 py-0.5 text-xs font-medium text-ink-muted group-data-[collapsible=icon]:hidden"
                                  : "ml-auto shrink-0 rounded-sm border border-line-soft bg-paper px-1.5 py-0.5 text-xs font-medium text-ink-you group-data-[collapsible=icon]:hidden"
                              }
                            >
                              {item.statusTag}
                            </span>
                          ) : null}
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
                            disableInk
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
                <DropdownMenuItem
                  data-testid="app-shell-open-preferences"
                  onSelect={() => openPreferencesCenter("appearance")}
                >
                  <Settings className="size-4" />
                  <div className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-ink">偏好设置</span>
                    <span className="block truncate text-xs text-ink-muted">
                      {canUseParentFamilyPack
                        ? "外观、通知、安全、AI 额度与家庭包"
                        : "外观、语言、通知、安全与 AI 配额"}
                    </span>
                  </div>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid="app-shell-account-help"
                  onSelect={() => openHelpFeedback("guide")}
                >
                  <HelpCircle className="size-4" />
                  <span>帮助与反馈</span>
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
            <div ref={shellScopeRef} data-app-shell-scope="" className="flex min-h-svh w-full flex-col">
            {/* Top Utility Bar */}
            <header
              ref={headerRef}
              data-testid="app-shell-header"
              data-role={role}
              data-focus-mode={isFocusModeActive ? "true" : "false"}
              className={`sticky top-0 z-20 flex items-center justify-between gap-1.5 border-b border-line-soft bg-paper px-3 py-2 sm:flex-wrap sm:gap-3 sm:px-6 sm:py-2.5 ${
                isFocusModeActive ? "flex-wrap" : "flex-nowrap"
              }`}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-initial sm:gap-2.5">
                <SidebarTrigger aria-label="展开或收起侧边活页目录" className="shrink-0" />
                <Separator orientation="vertical" disableInk className="hidden h-5 sm:block" />
                <div className="min-w-0">
                  <h1 className="truncate font-hand text-base font-bold text-ink sm:text-lg">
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
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-green/40 bg-green/10 px-2.5 py-0.5 text-xs font-medium text-green"
                  >
                    <span className="size-1.5 rounded-full bg-green" />
                    <span>专注降噪中</span>
                  </span>
                )}
              </div>

              <div className="flex shrink-0 flex-nowrap items-center gap-1 sm:flex-wrap sm:gap-2">
                {isFocusModeActive ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disableInk
                    data-testid="app-shell-exit-focus-btn"
                    className="border-green/50 bg-green/10 text-green hover:bg-green/20"
                    onClick={handleExitStudentFocusMode}
                  >
                    <Focus className="size-3.5" />
                    <span>退出专注</span>
                  </Button>
                ) : null}

                {/* ⌘J Global Personal Assistant Trigger (Hidden in Student Focus Mode) */}
                {!isFocusModeActive ? <AppShellAssistantTrigger /> : null}

                {/* ⌘K Global Search & Command Trigger (Teacher / Admin Only; Hidden in Focus Mode / Exam Lock) */}
                {canOpenCommandPalette ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disableInk
                    className="min-h-9 min-w-9 sm:min-h-0 sm:min-w-0"
                    data-testid="app-shell-command-trigger"
                    onClick={handleOpenCommandPalette}
                    aria-label="打开全局搜索与快捷命令面板"
                  >
                    <CommandIcon className="size-3.5" />
                    <span className="hidden sm:inline">全局搜索</span>
                  </Button>
                ) : null}

                {/* Unified Notification Inbox Trigger (All Roles) */}
                {!isFocusModeActive ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disableInk
                        className="relative min-h-9 min-w-9 sm:min-h-0 sm:min-w-0"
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
                            className="inline-flex min-w-5 items-center justify-center rounded-full bg-red px-1.5 text-xs font-bold leading-5 text-paper max-sm:absolute max-sm:-top-1 max-sm:-right-1 max-sm:min-w-4 max-sm:px-1 max-sm:leading-4"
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

                {/* Unified Help & Feedback Drawer Trigger (Teacher / Admin Only) */}
                {showTopbarStaffControls && !isFocusModeActive ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disableInk
                        className="min-h-9 min-w-9 sm:min-h-0 sm:min-w-0"
                        data-testid="app-shell-help-trigger"
                        aria-expanded={helpOpen}
                        aria-label="打开帮助中心、快捷键速查与问题反馈"
                        onClick={() => openHelpFeedback("guide")}
                      >
                        <HelpCircle className="size-4" />
                        <span className="hidden md:inline">帮助</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>帮助中心、快捷键与问题反馈（⌘/）</TooltipContent>
                  </Tooltip>
                ) : null}

                {onRefresh && !isFocusModeActive ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disableInk
                        className="min-h-9 min-w-9 sm:min-h-0 sm:min-w-0"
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

            {/* Global Offline Status Bar & Pending Sync Queue Drawer */}
            <OfflineStatusBar
              role={role}
              isOnline={isOnline}
              justReconnected={justReconnected}
            />

            {/* Main Desk Content + Right-Docked Global Personal Assistant */}
            <div className="relative flex min-w-0 flex-1 items-start">
              <main
                data-testid="app-shell-main"
                inert={isAssistantWorkspaceExpanded}
                aria-hidden={isAssistantWorkspaceExpanded || undefined}
                className={
                  role === "parent"
                    ? "mx-auto flex min-w-0 w-full max-w-7xl flex-1 flex-col gap-6 overflow-x-clip px-4 pt-6 pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] sm:px-6 sm:pt-8 md:pb-8"
                    : "mx-auto flex min-w-0 w-full max-w-7xl flex-1 flex-col gap-6 overflow-x-clip px-4 py-6 sm:px-6 sm:py-8"
                }
              >
                {/* Read-Only Sandbox Banner (inside main column so right-docked assistant stays flush with viewport) */}
                {isSandbox ? (
                  <Alert data-testid="app-shell-sandbox-banner">
                    <Eye className="size-4" />
                    <AlertTitle>30 秒只读体验模式</AlertTitle>
                    <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-3">
                      <span>
                        您正在安全浏览真实演示数据结构，写操作与正式 AI 配额已锁定。
                      </span>
                      <div className="grid w-full grid-cols-2 gap-2.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-2">
                        {onSwitchSandboxRole ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              disableInk
                              variant={role === "teacher" ? "default" : "outline"}
                              onClick={() => onSwitchSandboxRole("teacher")}
                            >
                              <GraduationCap className="size-3.5" />
                              <span>看教师端</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disableInk
                              variant={role === "student" ? "default" : "outline"}
                              onClick={() => onSwitchSandboxRole("student")}
                            >
                              <BookOpen className="size-3.5" />
                              <span>看学生端</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disableInk
                              variant={role === "parent" ? "default" : "outline"}
                              onClick={() => onSwitchSandboxRole("parent")}
                            >
                              <HeartHandshake className="size-3.5" />
                              <span>看家长端</span>
                            </Button>
                          </>
                        ) : null}
                        <Button type="button" size="sm" disableInk onClick={onUpgradeToAuth}>
                          登录正式账号
                        </Button>
                      </div>
                    </AlertDescription>
                  </Alert>
                ) : null}

                {/* 主工作区二级视图统一 Portal 宿主容器 */}
                <div
                  ref={setSubViewHostEl ?? undefined}
                  data-testid="app-shell-subview-host"
                  className={hasActiveSubView ? "flex w-full min-w-0 flex-col gap-5" : "hidden"}
                />

                <div className={hasActiveSubView ? "hidden" : "contents"}>{children}</div>
              </main>

              <AppShellAssistantDrawer role={role} userRole={user.role} userId={user.id} />
            </div>

            {/* 家长端移动端专属固定 4 宫格底部导航栏（仅 role === "parent" 且 < md 视口渲染） */}
            {role === "parent" && parentMobileBottomNavItems.length > 0 ? (
              <nav
                aria-label="家长端移动底部导航"
                data-testid="parent-mobile-bottom-nav"
                data-role="parent"
                className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper shadow-sm md:hidden print:hidden"
                style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
              >
                <div className="mx-auto grid max-w-lg grid-cols-4">
                  {parentMobileBottomNavItems.map((item) => {
                    const active = isShellNavItemActive(item, activeTab);
                    const badgeCount = item.badge && item.badge > 0 ? item.badge : 0;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`parent-mobile-nav-${item.id}`}
                        data-active={active ? "true" : "false"}
                        aria-current={active ? "page" : undefined}
                        onClick={() => handleSelectNavTab(item.id)}
                        className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 py-2 text-xs transition-[color,background-color,transform] active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          active
                            ? "bg-paper-shade/60 font-hand font-bold text-ink"
                            : "text-ink-muted hover:text-ink"
                        }`}
                      >
                        <span className="relative inline-flex items-center justify-center">
                          {item.icon}
                          {badgeCount > 0 ? (
                            <span
                              data-testid={`parent-mobile-nav-badge-${item.id}`}
                              className="ll-num absolute -top-1.5 -right-2.5 flex min-w-4 items-center justify-center rounded-full bg-red px-1 text-xs leading-4 font-bold text-paper tabular-nums"
                            >
                              {badgeCount > 99 ? "99+" : badgeCount}
                            </span>
                          ) : null}
                        </span>
                        <span className="max-w-full truncate text-xs leading-tight">
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </nav>
            ) : null}
            </div>
          </Desk>
        </SidebarInset>

        <CommandPaletteController
          canOpenCommandPalette={canOpenCommandPalette}
          isFocusModeActive={isFocusModeActive}
          openTriggerRef={openCommandPaletteRef}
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
          onOpenAISettings={handleOpenAISettingsFromCommand}
          onOpenPreferences={handleOpenPreferencesFromCommand}
          onOpenHelpFeedback={handleOpenHelpFeedbackFromCommand}
        />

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
                unreadAnnouncements={parentUnreadAnnouncements}
                unreadMessages={parentUnreadMessages}
                onNavigateParentUnread={onNavigateParentUnread}
                onUnreadCountChange={onUnreadNotificationsChange}
                onNotificationsMutated={onNotificationsMutated}
                onSelectNotification={handleSelectShellNotification}
                onOpenPreferences={() => {
                  setNotificationsOpen(false);
                  openPreferencesCenter("notifications");
                }}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}

        {/* Unified AI Automation & Instructions Hub (WorkspacePageView Portal, lazy-loaded on first open) */}
        {automationHubHasOpened || automationHubOpen ? (
          <AppShellAutomationHubSlot
            open={automationHubOpen}
            role={role}
            userRole={user.role}
            isSandbox={isSandbox}
            activeSection={automationHubSection}
            onSelectSection={setAutomationHubSection}
            onBack={() => setAutomationHubOpen(false)}
            prefillTemplateContent={automationHubPrefill}
            onConsumePrefillTemplate={() => setAutomationHubPrefill(null)}
            overrideStudentId={automationHubStudentId}
            overrideStudentName={automationHubStudentName}
            overrideExamLocked={automationHubExamLocked}
            onOpenAccountSettings={() => {
              setAutomationHubOpen(false);
              openPreferencesCenter("security");
            }}
          />
        ) : null}

        {/* Unified Preferences Center Drawer (Appearance, Notifications, Security, AI Quota & Parent Family Pack) */}
        {preferencesOpen ? (
          <ErrorBoundary
            scope="unified-preferences"
            variant="section"
            resetKeys={[
              user.id,
              role,
              preferencesOpen,
              preferencesSection,
              preferencesRequestId,
              familyPackStudentId,
            ]}
            homeLabel="关闭设置"
            onGoHome={() => setPreferencesOpen(false)}
          >
            <Suspense fallback={null}>
              <UnifiedPreferencesDrawer
                open={preferencesOpen}
                onOpenChange={setPreferencesOpen}
                initialSection={preferencesSection}
                sectionRequestId={preferencesRequestId}
                role={role}
                user={user}
                canUseParentFamilyPack={canUseParentFamilyPack}
                familyPackStudentId={familyPackStudentId}
                onLogout={onLogout}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}

        {/* Unified Help Center & Feedback Drawer (lazy-loaded on first open) */}
        {helpHasOpened || helpOpen ? (
          <ErrorBoundary
            scope="help-feedback"
            variant="section"
            resetKeys={[user.id, role, helpOpen, helpTab, helpRequestId]}
            homeLabel="关闭帮助"
            onGoHome={() => setHelpOpen(false)}
          >
            <Suspense fallback={null}>
              <HelpFeedbackDrawer
                open={helpOpen}
                onOpenChange={setHelpOpen}
                initialTab={helpTab}
                initialFeedbackSubView={helpFeedbackSubView}
                highlightedFeedbackId={helpHighlightedFeedbackId}
                tabRequestId={helpRequestId}
                role={role}
                user={user}
                activeTab={activeTab}
                onSelectTab={onSelectTab}
                isSandbox={isSandbox}
                onUpgradeToAuth={onUpgradeToAuth}
                isOnline={isOnline}
                offlineQueueCount={offlineQueueItems.length}
                teacherOnboardingSignals={teacherOnboardingSignals}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}
    </>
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
    </GlobalAssistantProvider>
  );
}
