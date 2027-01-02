import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  BookOpen,
  CalendarDays,
  ClipboardCheck,
  FileSpreadsheet,
  HeartHandshake,
  LayoutGrid,
  Mail,
  MessageSquare,
  NotebookPen,
  ShieldAlert,
  Users,
} from "lucide-react";
import type {
  AuthUser,
  NotificationItem,
  SavedAccountItem,
  SchoolClassSummary,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "@shared/types";
import { getTeacherTabAccessForClassRole } from "@/lib/class-role-capabilities";
import {
  clearAllOfflineQueues,
  clearOfflineQueueForUser,
  fetchBadgeSummary,
  fetchOptionalSession,
  fetchPreviewPolicy,
  fetchSavedAccounts,
  fetchWorkspace,
  formatOAuthErrorMessage,
  getOAuthProviderDisplayName,
  getOfflineQueueItemsForUser,
  isBackgroundPollingPaused,
  logoutAccount,
  logoutAllAccounts,
  offlineWriteQueue,
  removeSavedAccount,
  resolveSessionReauth,
  setSessionRecoveryCoordinator,
  startSandboxTour,
  switchSavedAccount,
  type GlobalSearchItem,
  type OfflineQueueItem,
} from "@/api";
import {
  broadcastAccountSyncEvent,
  clearSensitiveClientStorage,
  clearSensitiveClientStorageForUser,
  I18nProvider,
  SandboxProvider,
  setActiveFeatureFlagUserId,
  subscribeAccountSync,
  ThemeProvider,
  useI18n,
  useTheme,
} from "@/core";
import { InkProvider } from "@/lib/ink/react";
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";
import { setErrorReporterContext } from "@/lib/errorReporter";
import { setTrustedPreviewDomains } from "@/features/shared/web-preview-security";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Desk } from "@/components/ui/desk";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster, toast } from "@/components/ui/sonner";
import type { ShellCommandGroup, ShellNavItem } from "@/features/shell/types";
import {
  isTabReachableForRole,
  normalizeTabAliasForRole,
  resolveNotificationNavigation,
  WORKSPACE_TAB_IDS_BY_ROLE,
} from "@/lib/notification-router";
import {
  buildWorkspaceHashUrl,
  normalizeTabForRole,
  parseWorkspaceUrl,
} from "@/lib/url-routing";
import { WorkspaceRouteProvider } from "@/features/shell/WorkspaceRouteContext";
import type { TeacherOnboardingWorkspaceSignals } from "@/features/shell/help-content";
import {
  clearPendingCodeFromBrowser,
  readPendingJoinCodeFromStorage,
} from "@/lib/invite-codes";
import { extractPublicShareToken } from "@/lib/wechat-share";
import {
  AGENT_WORKSPACE_ACTION_EVENT,
  openGlobalAssistant,
  type AgentWorkspaceActionEventDetail,
} from "@/features/agent/GlobalAssistantContext";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";

const AppShell = lazy(() =>
  import("@/features/shell/AppShell").then((m) => ({ default: m.AppShell })),
);
const AuthScreen = lazy(() =>
  import("@/features/auth/AuthScreen").then((m) => ({ default: m.AuthScreen })),
);
const ReauthModal = lazy(() =>
  import("@/features/auth/ReauthModal").then((m) => ({ default: m.ReauthModal })),
);
const AccountSwitchOfflineGuardDialog = lazy(() =>
  import("@/features/auth/AccountSwitchOfflineGuardDialog").then((m) => ({
    default: m.AccountSwitchOfflineGuardDialog,
  })),
);
const TeacherWorkbench = lazy(() =>
  import("@/features/workspaces/TeacherWorkbench").then((m) => ({ default: m.TeacherWorkbench })),
);
const StudentWorkbench = lazy(() =>
  import("@/features/workspaces/StudentWorkbench").then((m) => ({ default: m.StudentWorkbench })),
);
const ParentWorkbench = lazy(() =>
  import("@/features/workspaces/ParentWorkbench").then((m) => ({ default: m.ParentWorkbench })),
);
const PublicSharePage = lazy(() =>
  import("@/features/share/PublicSharePage").then((m) => ({ default: m.PublicSharePage })),
);
const PlatformObservabilityPage = lazy(() =>
  import("@/features/ops/PlatformObservabilityPage").then((m) => ({
    default: m.PlatformObservabilityPage,
  })),
);

export function isPlatformObservabilityPath(pathname: string): boolean {
  const normalized = (pathname || "").trim().replace(/\/+$/, "").toLowerCase();
  return normalized === "/ops/observability";
}

function ShellFallback() {
  return (
    <Desk as="main" seed="shell-boot-desk" className="flex min-h-svh items-center justify-center p-6">
      <Paper stock="paper" seed="shell-boot-paper" className="w-full max-w-md space-y-4 p-6">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </Paper>
    </Desk>
  );
}

function WorkbenchFallback() {
  return (
    <Paper stock="paper" seed="workbench-loading" className="w-full space-y-4 p-6">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </Paper>
  );
}

function toWorkspaceRole(role: AuthUser["role"]): WorkspaceRole {
  if (role === "student" || role === "parent") return role;
  return "teacher";
}

type RoleNavItem<R extends WorkspaceRole> = ShellNavItem & {
  id: (typeof WORKSPACE_TAB_IDS_BY_ROLE)[R][number];
};

export interface BuildNavItemsOptions {
  unreadAnnouncements?: number;
  activeClassRole?: SchoolClassSummary["myRole"] | null;
}

export function buildNavItems(
  role: WorkspaceRole,
  unreadMessages: number,
  userRole?: AuthUser["role"],
  options?: BuildNavItemsOptions,
): ShellNavItem[] {
  if (role === "student") {
    return [
      {
        id: "overview",
        label: "学习书桌",
        keywords: ["overview", "home", "desk", "首页", "总览", "学习书桌"],
        icon: <LayoutGrid className="size-4" />,
      },
      {
        id: "assignments",
        label: "活页作业",
        keywords: ["assignment", "homework", "exam", "作业", "测验", "考试", "练习"],
        icon: <NotebookPen className="size-4" />,
      },
      {
        id: "mistakes",
        label: "错题与学情",
        keywords: ["mistake", "wrong", "review", "analytics", "错题", "错题本", "复习", "学情", "薄弱"],
        icon: <BookMarked className="size-4" />,
      },
      {
        id: "textbooks",
        label: "教材阅读台",
        keywords: ["textbook", "ebook", "book", "pdf", "教材", "电子书", "课本", "阅读"],
        icon: <BookOpen className="size-4" />,
      },
      {
        id: "schedule",
        label: "课表与公告",
        keywords: ["schedule", "timetable", "calendar", "announcement", "notice", "课表", "日程", "课程表", "公告", "通知"],
        icon: <CalendarDays className="size-4" />,
      },
    ];
  }
  if (role === "parent") {
    const unreadAnnouncements = options?.unreadAnnouncements ?? 0;
    const totalParentMailboxUnread = unreadAnnouncements + unreadMessages;
    const parentItems: RoleNavItem<"parent">[] = [
      {
        id: "overview",
        label: "伴学手账",
        keywords: ["overview", "companion", "mistake", "textbook", "伴学", "手账", "总览", "错题", "错题本", "复习", "作业"],
        icon: <HeartHandshake className="size-4" />,
      },
      {
        id: "weekly-report",
        label: "成长周报",
        keywords: ["weekly", "report", "growth", "周报", "成长", "学情", "成绩", "复习"],
        icon: <FileSpreadsheet className="size-4" />,
      },
      {
        id: "timetable",
        label: "课表与通知",
        keywords: ["timetable", "schedule", "leave", "attendance", "课表", "日程", "通知", "请假", "考勤"],
        icon: <CalendarDays className="size-4" />,
      },
      {
        id: "messages",
        label: "家校信箱",
        keywords: ["message", "letter", "conference", "notice", "家校", "信箱", "消息", "书信", "家长会", "预约", "沟通", "公告"],
        icon: <Mail className="size-4" />,
        badge: totalParentMailboxUnread > 0 ? totalParentMailboxUnread : undefined,
      },
    ];
    return parentItems;
  }
  const activeClassRole = options?.activeClassRole ?? null;
  const applyTeacherAccess = (item: RoleNavItem<"teacher">): RoleNavItem<"teacher"> => {
    const access = getTeacherTabAccessForClassRole(activeClassRole, item.id);
    if (!access.statusTag) return item;
    return {
      ...item,
      statusTag: access.statusTag,
      statusTone: access.statusTone,
    };
  };
  const teacherItems: RoleNavItem<"teacher">[] = [
    applyTeacherAccess({
      id: "overview",
      label: "教学书桌",
      keywords: ["overview", "home", "desk", "教学", "书桌", "总览", "首页"],
      icon: <LayoutGrid className="size-4" />,
    }),
    applyTeacherAccess({
      id: "classes",
      label: "班级花名册",
      keywords: ["class", "roster", "student", "group", "班级", "花名册", "学生", "档案", "名单", "分层"],
      icon: <Users className="size-4" />,
    }),
    applyTeacherAccess({
      id: "lesson-prep",
      label: "活页备课",
      keywords: ["lesson", "prep", "plan", "textbook", "备课", "教案", "教材", "电子书", "课本"],
      icon: <NotebookPen className="size-4" />,
    }),
    applyTeacherAccess({
      id: "assignments",
      label: "作业与成绩",
      keywords: ["assignment", "homework", "grade", "gradebook", "score", "作业", "成绩", "成绩册", "分数", "批改", "红笔"],
      icon: <ClipboardCheck className="size-4" />,
      matchTabs: ["assignments", "gradebook"],
    }),
    applyTeacherAccess({
      id: "timetable",
      label: "课表与考勤",
      keywords: ["timetable", "schedule", "attendance", "leave", "roll call", "课表", "日程", "考勤", "点名", "请假", "调代课"],
      icon: <CalendarDays className="size-4" />,
    }),
    applyTeacherAccess({
      id: "messages",
      label: "家校书信",
      keywords: ["message", "announcement", "conference", "parent", "家校", "书信", "消息", "私信", "公告", "家长会", "沟通"],
      icon: <MessageSquare className="size-4" />,
      badge: unreadMessages > 0 ? unreadMessages : undefined,
    }),
  ];
  if (userRole === "admin") {
    teacherItems.push({
      id: "system",
      label: "校级运维与AI治理",
      icon: <ShieldAlert className="size-4" />,
      group: "admin",
    });
  }
  return teacherItems;
}

export interface LegacyTeacherTabResolution {
  tab: string;
  openToolkitSheet?: boolean;
  notice?: string;
}

/**
 * 兼容旧书签与深链接（toolkit / system / grading 等）：
 * - toolkit 平滑回退至当前页或教学书桌，并自动打开全局课堂工具抽屉；
 * - 非管理员访问 system 时平滑回退至教学书桌并提示个人 AI 与模块内回收站入口；
 * - 管理员访问 system 正常放行至独立管理员运维台。
 */
export function resolveTeacherTabWithFallback(
  rawTab: string,
  userRole: AuthUser["role"] | undefined,
  fallbackTab = "overview",
): LegacyTeacherTabResolution {
  const trimmed = rawTab.trim();
  if (!trimmed) return { tab: "overview" };
  const lower = trimmed.toLowerCase();
  if (lower === "toolkit") {
    const safeFallback =
      fallbackTab && fallbackTab !== "toolkit" && fallbackTab !== "system"
        ? fallbackTab
        : "overview";
    return {
      tab: safeFallback,
      openToolkitSheet: true,
      notice: "课堂工具箱已升级为顶部常驻抽屉，已为您自动打开。",
    };
  }
  const canonical = normalizeTabAliasForRole("teacher", lower);
  if (canonical === "system" && userRole !== "admin") {
    return {
      tab: "overview",
      notice:
        "AI 配额设置请前往左下角账号菜单「偏好设置 -> AI 配额」，回收站已收纳至教案、作业与家校书信模块内。",
    };
  }
  return { tab: normalizeTabForRole("teacher", canonical, { userRole }) };
}

/**
 * 计算 popstate/hashchange 触发页签变更时的 URL 同步模式：
 * 仅当目标页签与当前 activeTab 不同时才跳过下一次 activeTab effect 的 pushState，
 * 避免 nextTab === activeTab 时 "skip" 标志滞留导致后续主动切页地址栏失步。
 */
export function resolvePopStateUrlSyncMode(
  nextTab: string,
  currentActiveTab: string,
): "skip" | "push" {
  return nextTab !== currentActiveTab ? "skip" : "push";
}

function AppContent() {
  const { density } = useTheme();
  const { locale } = useI18n();
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [demoLoginEnabled, setDemoLoginEnabled] = useState(false);
  const [sandboxTourEnabled, setSandboxTourEnabled] = useState<boolean | undefined>(undefined);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [savedAccounts, setSavedAccounts] = useState<SavedAccountItem[]>([]);
  const [workspace, setWorkspace] = useState<WorkspaceDashboardResponse | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");
  const [toolkitTriggerNonce, setToolkitTriggerNonce] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [unreadAnnouncements, setUnreadAnnouncements] = useState(0);
  const [notificationSyncNonce, setNotificationSyncNonce] = useState(0);
  const [workbenchCommandGroups, setWorkbenchCommandGroups] = useState<ShellCommandGroup[]>([]);
  const [activeTeacherClassRole, setActiveTeacherClassRole] = useState<
    SchoolClassSummary["myRole"] | null
  >(null);
  const [notificationFocus, setNotificationFocus] = useState<{
    targetEntityId: string | null;
    category?: string | null;
    section?: "notices" | "letters" | "conference" | null;
    childStudentId?: string | null;
    nonce: number;
  } | null>(null);
  const [parentFocusedChild, setParentFocusedChild] = useState<{
    studentId: string;
    nonce: number;
  } | null>(null);
  const [pendingAgentPrefill, setPendingAgentPrefill] = useState<PendingAgentPrefill | null>(null);
  const [pendingEntityFocus, setPendingEntityFocus] = useState<PendingEntityFocus | null>(null);
  const [reauthRequired, setReauthRequired] = useState(false);
  const [reauthMounted, setReauthMounted] = useState(false);
  const [nonStudentJoinNotice, setNonStudentJoinNotice] = useState<string | null>(null);
  const [pendingAccountSwitch, setPendingAccountSwitch] = useState<{
    targetUserId: string;
    targetDisplayName: string;
    departingUserId: string;
    departingDisplayName: string;
    items: OfflineQueueItem[];
    busyAction: "sync" | "discard" | null;
    errorMessage: string | null;
  } | null>(null);
  const retainedAccountSwitch = useRetainedOverlayData(pendingAccountSwitch);
  const accountSwitchMounted = useLazyOverlayMount(Boolean(pendingAccountSwitch));
  useEffect(() => {
    if (reauthRequired) {
      setReauthMounted(true);
    }
  }, [reauthRequired]);
  const agentBridgeNonceRef = useRef(0);
  const mountedRef = useRef(true);
  const activeUserIdRef = useRef<string | null>(null);
  const reauthRequiredRef = useRef(false);
  const initialDeepLinkHandledRef = useRef(false);

  const resetSessionContext = useCallback(() => {
    setNotificationFocus(null);
    setParentFocusedChild(null);
    setPendingAgentPrefill(null);
    setPendingEntityFocus(null);
    setPendingAccountSwitch(null);
    setActiveTeacherClassRole(null);
    setWorkbenchCommandGroups([]);
    setToolkitTriggerNonce(0);
    initialDeepLinkHandledRef.current = false;
  }, []);

  const role: WorkspaceRole = user ? toWorkspaceRole(user.role) : "teacher";
  const isSandbox = Boolean(user?.isSandbox);

  useEffect(() => {
    setPendingAgentPrefill(null);
    setPendingEntityFocus(null);
    setWorkbenchCommandGroups([]);
  }, [role, user?.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const boundProvider = params.get("oauth_bound");
    if (!boundProvider) return;
    params.delete("oauth_bound");
    const nextSearch = params.toString();
    const cleaned = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", cleaned);
    toast.success(`已成功绑定 ${getOAuthProviderDisplayName(boundProvider)} 账号`);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !user) return;
    const params = new URLSearchParams(window.location.search);
    const oauthError = params.get("oauth_error");
    if (!oauthError) return;
    const oauthProvider = params.get("oauth_provider");
    params.delete("oauth_error");
    params.delete("oauth_provider");
    const nextSearch = params.toString();
    const cleaned = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", cleaned);
    toast.error(formatOAuthErrorMessage(oauthError, oauthProvider));
  }, [user]);

  useEffect(() => {
    const route =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    setErrorReporterContext({
      role: user ? user.role : "anonymous",
      route,
      activeTab: user ? activeTab : "",
      locale,
      authenticated: Boolean(user),
    });
  }, [user, activeTab, locale]);

  const refreshSavedAccounts = useCallback(async () => {
    try {
      const res = await fetchSavedAccounts();
      if (mountedRef.current) {
        setSavedAccounts(res.accounts ?? []);
      }
    } catch {
      // ignore if vault endpoint is unavailable
    }
  }, []);

  const refreshWorkspace = useCallback(async (targetRole: WorkspaceRole) => {
    setLoadingWorkspace(true);
    try {
      const [ws, badges] = await Promise.allSettled([
        fetchWorkspace(targetRole),
        fetchBadgeSummary({ skipMessages: false }),
      ]);
      if (!mountedRef.current) return;
      if (ws.status === "fulfilled") {
        setWorkspace(ws.value);
      }
      if (badges.status === "fulfilled") {
        setUnreadMessages(badges.value.unreadMessages ?? 0);
        setUnreadNotifications(badges.value.unreadNotifications ?? 0);
        setUnreadAnnouncements(badges.value.unreadAnnouncements ?? 0);
      }
    } finally {
      if (mountedRef.current) {
        setLoadingWorkspace(false);
      }
    }
  }, []);

  const refreshBadgeCounts = useCallback(async () => {
    if (reauthRequiredRef.current || isBackgroundPollingPaused()) {
      return;
    }
    try {
      const badges = await fetchBadgeSummary({ skipMessages: false });
      if (!mountedRef.current) return;
      setUnreadMessages(badges.unreadMessages ?? 0);
      setUnreadNotifications(badges.unreadNotifications ?? 0);
      setUnreadAnnouncements(badges.unreadAnnouncements ?? 0);
    } catch {
      // ignore transient badge refresh errors
    }
  }, []);

  // Bootstrap session on mount
  useEffect(() => {
    let active = true;
    setSessionRecoveryCoordinator({
      onSilentRefreshSuccess: (refreshedUser) => {
        if (!active || !refreshedUser) return;
        if (activeUserIdRef.current && refreshedUser.id === activeUserIdRef.current) {
          setUser(refreshedUser);
        }
      },
      onReauthRequired: () => {
        if (!active) return;
        if (activeUserIdRef.current) {
          // Keep AppShell, active workbench DOM, activeTab, and unsaved drafts mounted in place.
          reauthRequiredRef.current = true;
          setReauthRequired(true);
          return;
        }
        clearSensitiveClientStorage();
        activeUserIdRef.current = null;
        resetSessionContext();
        setUser(null);
        setWorkspace(null);
        setActiveTab("overview");
        setUnreadMessages(0);
        setUnreadNotifications(0);
        setUnreadAnnouncements(0);
        setActiveFeatureFlagUserId(null);
        setAuthNotice("登录状态已过期，请重新登录。");
      },
    });

    (async () => {
      try {
        const session = await fetchOptionalSession();
        if (!active) return;
        setDemoLoginEnabled(session?.capabilities?.demoLoginEnabled === true);
        if (typeof session?.capabilities?.sandboxTourEnabled === "boolean") {
          setSandboxTourEnabled(session.capabilities.sandboxTourEnabled);
        }
        if (session?.authenticated && session.user) {
          activeUserIdRef.current = session.user.id;
          setUser(session.user);
          setActiveFeatureFlagUserId(session.user.id);
          void fetchPreviewPolicy()
            .then((policy) => {
              if (active && policy) {
                setTrustedPreviewDomains(policy);
              }
            })
            .catch(() => {
              // 回退至内置默认受信任会议与支付域名白名单
            });
          void refreshSavedAccounts();
          void refreshWorkspace(toWorkspaceRole(session.user.role));
        } else {
          activeUserIdRef.current = null;
          setUser(null);
          setActiveFeatureFlagUserId(null);
        }
      } catch {
        if (active) {
          activeUserIdRef.current = null;
          setUser(null);
        }
      } finally {
        if (active) setBooting(false);
      }
    })();

    const unsubscribeSync = subscribeAccountSync((message) => {
      if (message.type === "ACCOUNT_REMOVED" && message.removedUserId) {
        clearSensitiveClientStorageForUser(message.removedUserId);
        void clearOfflineQueueForUser(message.removedUserId).catch(() => {
          // 忽略受限模式下的 IndexedDB 清理异常
        });
      } else if (message.type === "SIGNED_OUT") {
        clearSensitiveClientStorage();
        if (message.removedUserId) {
          void clearOfflineQueueForUser(message.removedUserId).catch(() => {
            // 忽略受限模式下的 IndexedDB 清理异常
          });
        } else {
          void clearAllOfflineQueues().catch(() => {
            // 忽略受限模式下的 IndexedDB 清理异常
          });
        }
      }

      void fetchOptionalSession()
        .then((s) => {
          if (!active) return;
          if (s?.authenticated && s.user) {
            const userChanged = activeUserIdRef.current !== s.user.id;
            activeUserIdRef.current = s.user.id;
            if (userChanged) {
              resetSessionContext();
              setWorkspace(null);
              setUnreadMessages(0);
              setUnreadNotifications(0);
              setUnreadAnnouncements(0);
              setActiveTab("overview");
            }
            setUser(s.user);
            setActiveFeatureFlagUserId(s.user.id);
            void refreshSavedAccounts();
            void refreshWorkspace(toWorkspaceRole(s.user.role));
          } else {
            const previousUserId = activeUserIdRef.current;
            clearSensitiveClientStorage();
            if (previousUserId) {
              void clearOfflineQueueForUser(previousUserId).catch(() => {
                // 忽略受限模式下的 IndexedDB 清理异常
              });
            }
            activeUserIdRef.current = null;
            resetSessionContext();
            setUser(null);
            setWorkspace(null);
            setActiveTab("overview");
            setUnreadMessages(0);
            setUnreadNotifications(0);
            setUnreadAnnouncements(0);
            setActiveFeatureFlagUserId(null);
          }
        })
        .catch(() => {
          // ignore transient sync session check failures
        });
    });

    return () => {
      active = false;
      setSessionRecoveryCoordinator(null);
      resolveSessionReauth("aborted");
      unsubscribeSync();
    };
  }, [refreshSavedAccounts, refreshWorkspace, resetSessionContext]);

  const handleAuthenticated = useCallback(
    (nextUser: AuthUser) => {
      activeUserIdRef.current = nextUser.id;
      resetSessionContext();
      setWorkspace(null);
      setUnreadMessages(0);
      setUnreadNotifications(0);
      setUnreadAnnouncements(0);
      setUser(nextUser);
      setAuthNotice(null);
      setActiveTab("overview");
      setActiveFeatureFlagUserId(nextUser.id);
      broadcastAccountSyncEvent({ type: "ACCOUNT_SWITCHED", activeUserId: nextUser.id });
      void refreshSavedAccounts();
      void refreshWorkspace(toWorkspaceRole(nextUser.role));
      toast.success(`欢迎回到书桌，${nextUser.displayName}`);
    },
    [refreshSavedAccounts, refreshWorkspace, resetSessionContext],
  );

  const handleSwitchAccount = useCallback(
    async (userId: string) => {
      const departingUserId = activeUserIdRef.current;
      if (departingUserId && departingUserId !== userId) {
        try {
          const pendingItems = await getOfflineQueueItemsForUser(departingUserId);
          if (pendingItems.length > 0) {
            const targetAccount = savedAccounts.find((acc) => acc.userId === userId);
            setPendingAccountSwitch({
              targetUserId: userId,
              targetDisplayName: targetAccount?.displayName || "目标账号",
              departingUserId,
              departingDisplayName: user?.displayName || "当前账号",
              items: pendingItems,
              busyAction: null,
              errorMessage: null,
            });
            return;
          }
        } catch {
          // 受限模式下忽略离线队列读取异常，继续正常切号流程
        }
      }
      try {
        const res = await switchSavedAccount(userId);
        handleAuthenticated(res.user);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "切换账号失败");
      }
    },
    [handleAuthenticated, savedAccounts, user?.displayName],
  );

  const handleConfirmSwitchSyncAndProceed = useCallback(async () => {
    if (!pendingAccountSwitch || pendingAccountSwitch.busyAction) return;
    const { targetUserId, departingUserId } = pendingAccountSwitch;
    setPendingAccountSwitch((prev) =>
      prev ? { ...prev, busyAction: "sync", errorMessage: null } : null,
    );
    try {
      await offlineWriteQueue.replayQueue();
      const remaining = await getOfflineQueueItemsForUser(departingUserId);
      if (remaining.length > 0) {
        setPendingAccountSwitch((prev) =>
          prev
            ? {
                ...prev,
                items: remaining,
                busyAction: null,
                errorMessage: `仍有 ${remaining.length} 条离线记录未完成同步，请检查网络或处理冲突后重试，或选择「安全清除并切换」。`,
              }
            : null,
        );
        return;
      }
      const res = await switchSavedAccount(targetUserId);
      setPendingAccountSwitch(null);
      handleAuthenticated(res.user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "同步或切换账号失败";
      setPendingAccountSwitch((prev) =>
        prev ? { ...prev, busyAction: null, errorMessage: msg } : null,
      );
    }
  }, [handleAuthenticated, pendingAccountSwitch]);

  const handleConfirmSwitchDiscardAndProceed = useCallback(async () => {
    if (!pendingAccountSwitch || pendingAccountSwitch.busyAction) return;
    const { targetUserId, departingUserId } = pendingAccountSwitch;
    setPendingAccountSwitch((prev) =>
      prev ? { ...prev, busyAction: "discard", errorMessage: null } : null,
    );
    try {
      await clearOfflineQueueForUser(departingUserId);
      const res = await switchSavedAccount(targetUserId);
      setPendingAccountSwitch(null);
      toast.success("已安全清除离场账号的离线待同步记录");
      handleAuthenticated(res.user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "清除记录或切换账号失败";
      setPendingAccountSwitch((prev) =>
        prev ? { ...prev, busyAction: null, errorMessage: msg } : null,
      );
    }
  }, [handleAuthenticated, pendingAccountSwitch]);

  const handleCancelPendingAccountSwitch = useCallback(() => {
    setPendingAccountSwitch((prev) => (prev?.busyAction ? prev : null));
  }, []);

  const handleRemoveSavedAccount = useCallback(
    async (userId: string) => {
      try {
        const res = await removeSavedAccount(userId);
        clearSensitiveClientStorageForUser(userId);
        void clearOfflineQueueForUser(userId).catch(() => {
          // 忽略受限模式下的 IndexedDB 清理异常
        });
        if (res?.switchedToUser) {
          const nextUser = res.switchedToUser;
          activeUserIdRef.current = nextUser.id;
          resetSessionContext();
          setWorkspace(null);
          setUnreadMessages(0);
          setUnreadNotifications(0);
          setUnreadAnnouncements(0);
          setUser(nextUser);
          setAuthNotice(null);
          setActiveTab("overview");
          setActiveFeatureFlagUserId(nextUser.id);
          broadcastAccountSyncEvent({
            type: "ACCOUNT_REMOVED",
            activeUserId: nextUser.id,
            removedUserId: userId,
          });
          void refreshSavedAccounts();
          void refreshWorkspace(toWorkspaceRole(nextUser.role));
          toast.success(`已从本机移除该账号并切换至 ${nextUser.displayName}`);
        } else if (activeUserIdRef.current === userId) {
          activeUserIdRef.current = null;
          resetSessionContext();
          setUser(null);
          setWorkspace(null);
          setActiveTab("overview");
          setUnreadMessages(0);
          setUnreadNotifications(0);
          setUnreadAnnouncements(0);
          setActiveFeatureFlagUserId(null);
          broadcastAccountSyncEvent({
            type: "ACCOUNT_REMOVED",
            activeUserId: null,
            removedUserId: userId,
          });
          void refreshSavedAccounts();
          toast.success("已从本机移除该账号记录");
        } else {
          broadcastAccountSyncEvent({
            type: "ACCOUNT_REMOVED",
            activeUserId: activeUserIdRef.current,
            removedUserId: userId,
          });
          void refreshSavedAccounts();
          toast.success("已从本机移除该账号记录");
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "移除账号失败");
      }
    },
    [refreshSavedAccounts, refreshWorkspace, resetSessionContext],
  );

  const handleSwitchSandboxRole = useCallback(
    async (targetRole: WorkspaceRole) => {
      try {
        const res = await startSandboxTour(targetRole);
        handleAuthenticated(res.user);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "切换沙盒角色失败");
      }
    },
    [handleAuthenticated],
  );

  const handleLogout = useCallback(async () => {
    const departingUserId = activeUserIdRef.current;
    reauthRequiredRef.current = false;
    setReauthRequired(false);
    resolveSessionReauth("aborted");
    try {
      await logoutAccount();
    } catch {
      // proceed with client cleanup even if network fails
    }
    clearSensitiveClientStorage();
    if (departingUserId) {
      void clearOfflineQueueForUser(departingUserId).catch(() => {
        // 忽略受限模式下的 IndexedDB 清理异常
      });
    } else {
      void clearAllOfflineQueues().catch(() => {
        // 忽略受限模式下的 IndexedDB 清理异常
      });
    }
    activeUserIdRef.current = null;
    resetSessionContext();
    setUser(null);
    setWorkspace(null);
    setActiveTab("overview");
    setUnreadMessages(0);
    setUnreadNotifications(0);
    setUnreadAnnouncements(0);
    setActiveFeatureFlagUserId(null);
    broadcastAccountSyncEvent({
      type: "SIGNED_OUT",
      activeUserId: null,
      removedUserId: departingUserId ?? undefined,
    });
    toast.success("已安全退出当前账号");
  }, [resetSessionContext]);

  const handleLogoutAll = useCallback(async () => {
    reauthRequiredRef.current = false;
    setReauthRequired(false);
    resolveSessionReauth("aborted");
    try {
      await logoutAllAccounts();
    } catch {
      // proceed with client cleanup
    }
    clearSensitiveClientStorage();
    void clearAllOfflineQueues();
    activeUserIdRef.current = null;
    resetSessionContext();
    setSavedAccounts([]);
    setUser(null);
    setWorkspace(null);
    setActiveTab("overview");
    setUnreadMessages(0);
    setUnreadNotifications(0);
    setUnreadAnnouncements(0);
    setActiveFeatureFlagUserId(null);
    broadcastAccountSyncEvent({ type: "SIGNED_OUT", activeUserId: null });
    toast.success("已退出全部已保存账号");
  }, [resetSessionContext]);

  const handleInPlaceReauthenticated = useCallback(
    (nextUser: AuthUser) => {
      const isSameAccount = Boolean(
        activeUserIdRef.current && nextUser.id === activeUserIdRef.current,
      );
      reauthRequiredRef.current = false;
      setReauthRequired(false);

      if (isSameAccount) {
        // Same user verified: preserve AppShell, activeTab, and unsaved form DOM,
        // replay suspended interactive requests and paused_auth offline queue items.
        setUser(nextUser);
        setAuthNotice(null);
        resolveSessionReauth("recovered");
        void offlineWriteQueue.resumePausedAuthAndReplay();
        void refreshSavedAccounts();
        void refreshBadgeCounts();
        toast.success("身份已重新验证，正在继续刚才的操作");
        return;
      }

      // Different account signed in during re-auth: abort pending requests from the
      // previous user, purge sensitive client storage, and reset to the new account's overview.
      const previousUserId = activeUserIdRef.current;
      resolveSessionReauth("aborted");
      clearSensitiveClientStorage();
      if (previousUserId) {
        void clearOfflineQueueForUser(previousUserId).catch(() => {
          // 忽略受限模式下的 IndexedDB 清理异常
        });
      }
      handleAuthenticated(nextUser);
    },
    [handleAuthenticated, refreshBadgeCounts, refreshSavedAccounts],
  );

  const handleReauthSignOut = useCallback(() => {
    reauthRequiredRef.current = false;
    setReauthRequired(false);
    resolveSessionReauth("aborted");
    void handleLogout();
  }, [handleLogout]);

  const handleSelectTab = useCallback(
    (nextTab: string) => {
      if (role === "teacher") {
        const resolved = resolveTeacherTabWithFallback(nextTab, user?.role, activeTab);
        setActiveTab(resolved.tab);
        if (resolved.openToolkitSheet) {
          setToolkitTriggerNonce((n) => n + 1);
        }
        if (resolved.notice) {
          toast.info(resolved.notice);
        }
        return;
      }
      setActiveTab(nextTab);
    },
    [activeTab, role, user?.role],
  );

  // 标记下一次 activeTab 变更来源于浏览器 popstate/hashchange 或初始化替换，避免重复 pushState
  const urlSyncModeRef = useRef<"push" | "replace" | "skip">("replace");

  const replaceWorkspaceHashUrl = useCallback(
    (targetRole: WorkspaceRole, targetTab: string) => {
      if (typeof window === "undefined") return;
      const cleanUrl = buildWorkspaceHashUrl(
        { role: targetRole, tab: targetTab },
        window.location.pathname,
        window.location.search,
      );
      const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (currentFull === cleanUrl) return;
      try {
        window.history.replaceState(null, "", cleanUrl);
      } catch {
        // ignore
      }
    },
    [],
  );

  useEffect(() => {
    if (!user || typeof window === "undefined") {
      setNonStudentJoinNotice(null);
      return;
    }
    const userWorkspaceRole = toWorkspaceRole(user.role);
    if (userWorkspaceRole === "student") {
      setNonStudentJoinNotice(null);
      return;
    }
    const pendingJoinCode = readPendingJoinCodeFromStorage();
    if (!pendingJoinCode) return;
    clearPendingCodeFromBrowser("join");
    setNonStudentJoinNotice(
      `检测到班级邀请链接（邀请码：${pendingJoinCode}），该链接仅限学生账号入班。如需加入班级，请切换或登录学生账号后重新打开。`,
    );
  }, [user]);

  // Sync URL bookmarks / deep links across all three roles on initial login
  useEffect(() => {
    if (!user || initialDeepLinkHandledRef.current || typeof window === "undefined") return;
    initialDeepLinkHandledRef.current = true;
    urlSyncModeRef.current = "replace";
    const parsed = parseWorkspaceUrl(
      window.location.pathname,
      window.location.search,
      window.location.hash,
    );
    const userWorkspaceRole = toWorkspaceRole(user.role);

    // 跨角色深链或无法识别的角色前缀守卫：立即 replaceState 规范化至当前角色默认页签并提示
    if ((parsed.roleHint && parsed.roleHint !== userWorkspaceRole) || parsed.invalidRoleSegment) {
      setActiveTab("overview");
      replaceWorkspaceHashUrl(userWorkspaceRole, "overview");
      toast.info(
        parsed.invalidRoleSegment
          ? "深链页签不可访问或已失效，已为您返回当前工作台首页。"
          : "深链与当前登录身份不匹配，已为您返回当前工作台首页。",
      );
      return;
    }

    if (userWorkspaceRole === "parent") {
      const isLegacyTextbooksUrl = parsed.tab?.trim().toLowerCase() === "textbooks";
      if (parsed.childId) {
        setParentFocusedChild({ studentId: parsed.childId, nonce: Date.now() });
      }
      const targetEntityId = parsed.reportId ?? parsed.entityId ?? null;
      if (targetEntityId || isLegacyTextbooksUrl) {
        setNotificationFocus({
          targetEntityId,
          category:
            parsed.entityType ??
            (isLegacyTextbooksUrl ? "textbook" : parsed.reportId ? "weekly-report" : null),
          childStudentId: parsed.childId ?? null,
          nonce: Date.now(),
        });
      }
      if (parsed.tab) {
        const normalized = normalizeTabForRole("parent", parsed.tab, {
          userId: user.id,
          userRole: user.role,
        });
        const aliased = normalizeTabAliasForRole("parent", parsed.tab);
        const isInvalid = normalized === "overview" && aliased !== "overview" && !isLegacyTextbooksUrl;
        if (isInvalid) {
          toast.info("深链页签不可访问或已失效，已为您返回伴学手账。");
        }
        setActiveTab(normalized);
        if (
          isInvalid ||
          parsed.pathEntityId ||
          parsed.tab.trim().toLowerCase() !== normalized.toLowerCase()
        ) {
          replaceWorkspaceHashUrl("parent", normalized);
        }
      }
      return;
    }
    if (!parsed.tab) return;
    if (userWorkspaceRole === "teacher") {
      const resolved = resolveTeacherTabWithFallback(parsed.tab, user.role, "overview");
      const aliased = normalizeTabAliasForRole("teacher", parsed.tab);
      const isInvalid =
        resolved.tab === "overview" &&
        aliased !== "overview" &&
        !resolved.notice &&
        !resolved.openToolkitSheet;
      if (isInvalid) {
        toast.info("深链页签不可访问或已失效，已为您返回教学书桌。");
      }
      setActiveTab(resolved.tab);
      if (
        isInvalid ||
        parsed.pathEntityId ||
        parsed.tab.trim().toLowerCase() !== resolved.tab.toLowerCase()
      ) {
        replaceWorkspaceHashUrl("teacher", resolved.tab);
      }
      if (resolved.openToolkitSheet) {
        setToolkitTriggerNonce((n) => n + 1);
      }
      if (resolved.notice) {
        toast.info(resolved.notice);
      }
      return;
    }
    const normalizedDeepLinkTab = parsed.tab.trim().toLowerCase();
    const resolvedStudentTab = normalizeTabForRole(userWorkspaceRole, parsed.tab, {
      userId: user.id,
      userRole: user.role,
    });
    const aliasedStudent = normalizeTabAliasForRole("student", parsed.tab);
    const isTutorAlias =
      normalizedDeepLinkTab === "tutor" || normalizedDeepLinkTab === "ai-tutor";
    const isInvalidStudentTab =
      resolvedStudentTab === "overview" && aliasedStudent !== "overview" && !isTutorAlias;
    if (isInvalidStudentTab) {
      toast.info("深链页签不可访问或已失效，已为您返回学习书桌。");
    }
    setActiveTab(resolvedStudentTab);

    if (
      userWorkspaceRole === "student" &&
      resolvedStudentTab === "assignments" &&
      (parsed.pathEntityId || parsed.entityId)
    ) {
      const targetAssignmentId = parsed.pathEntityId || parsed.entityId;
      setPendingEntityFocus({
        nonce: Date.now(),
        role: "student",
        tab: "assignments",
        assignmentId: targetAssignmentId,
        entityType: "assignment",
        entityId: targetAssignmentId,
      });
    } else if (
      isInvalidStudentTab ||
      parsed.pathEntityId ||
      normalizedDeepLinkTab !== resolvedStudentTab.toLowerCase()
    ) {
      replaceWorkspaceHashUrl(userWorkspaceRole, resolvedStudentTab);
    }

    if (userWorkspaceRole === "student" && isTutorAlias) {
      openGlobalAssistant({ mode: "socratic" });
    }
  }, [replaceWorkspaceHashUrl, user]);

  // 双向同步当前登录用户与 activeTab 至浏览器 URL Hash（保留公开分享与运维 pathname）
  const lastSyncedUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!user) {
      if (lastSyncedUserIdRef.current) {
        lastSyncedUserIdRef.current = null;
        if (window.location.hash.startsWith("#/")) {
          try {
            window.history.replaceState(
              null,
              "",
              `${window.location.pathname}${window.location.search}`,
            );
          } catch {
            // ignore
          }
        }
      }
      return;
    }

    const userChanged = lastSyncedUserIdRef.current !== null && lastSyncedUserIdRef.current !== user.id;
    lastSyncedUserIdRef.current = user.id;

    const syncMode = urlSyncModeRef.current;
    urlSyncModeRef.current = "push";
    if (syncMode === "skip") return;

    const currentParsed = parseWorkspaceUrl(
      window.location.pathname,
      window.location.search,
      window.location.hash,
    );
    const sameRoleAndTab =
      !userChanged &&
      currentParsed.roleHint === role &&
      normalizeTabForRole(role, currentParsed.tab, { userId: user.id, userRole: user.role }) ===
        activeTab;

    // 同一角色与页签下若已有 subview 或学生作业实体深链，不要覆盖参数（后者由 StudentAssignmentsView 校验后决定保留或回退）
    if (
      sameRoleAndTab &&
      (currentParsed.subview ||
        (role === "student" && activeTab === "assignments" && currentParsed.pathEntityId))
    ) {
      return;
    }

    const targetUrl = buildWorkspaceHashUrl(
      { role, tab: activeTab },
      window.location.pathname,
      window.location.search,
    );
    const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentFull === targetUrl) return;

    try {
      if (syncMode === "replace" || userChanged || !window.location.hash) {
        window.history.replaceState(null, "", targetUrl);
      } else {
        window.history.pushState(null, "", targetUrl);
      }
    } catch {
      // ignore
    }
  }, [activeTab, role, user]);

  const handleUrlPopStateTabChange = useCallback(
    (rawTab: string, parsed: ReturnType<typeof parseWorkspaceUrl>) => {
      if (!user) return;
      if ((parsed.roleHint && parsed.roleHint !== role) || parsed.invalidRoleSegment) {
        const nextTab = "overview";
        urlSyncModeRef.current = resolvePopStateUrlSyncMode(nextTab, activeTab);
        setActiveTab(nextTab);
        replaceWorkspaceHashUrl(role, nextTab);
        toast.info(
          parsed.invalidRoleSegment
            ? "深链页签不可访问或已失效，已为您返回当前工作台首页。"
            : "深链与当前登录身份不匹配，已为您返回当前工作台首页。",
        );
        return;
      }
      if (role === "teacher") {
        const resolved = resolveTeacherTabWithFallback(rawTab, user.role, "overview");
        const aliased = normalizeTabAliasForRole("teacher", rawTab);
        const isInvalid =
          resolved.tab === "overview" &&
          aliased !== "overview" &&
          !resolved.notice &&
          !resolved.openToolkitSheet;
        urlSyncModeRef.current = resolvePopStateUrlSyncMode(resolved.tab, activeTab);
        setActiveTab(resolved.tab);
        if (
          isInvalid ||
          parsed.pathEntityId ||
          rawTab.trim().toLowerCase() !== resolved.tab.toLowerCase()
        ) {
          replaceWorkspaceHashUrl("teacher", resolved.tab);
        }
        if (resolved.openToolkitSheet) {
          setToolkitTriggerNonce((n) => n + 1);
        }
        if (resolved.notice) {
          toast.info(resolved.notice);
        } else if (isInvalid) {
          toast.info("深链页签不可访问或已失效，已为您返回教学书桌。");
        }
        return;
      }
      const normalizedRaw = rawTab.trim().toLowerCase();
      const nextTab = normalizeTabForRole(role, rawTab, {
        userId: user.id,
        userRole: user.role,
      });
      const aliased = normalizeTabAliasForRole(role, rawTab);
      const isStudentTutorAlias =
        role === "student" && (normalizedRaw === "tutor" || normalizedRaw === "ai-tutor");
      const isParentLegacyTextbooks = role === "parent" && normalizedRaw === "textbooks";
      const isInvalid =
        nextTab === "overview" &&
        aliased !== "overview" &&
        !isStudentTutorAlias &&
        !isParentLegacyTextbooks;

      urlSyncModeRef.current = resolvePopStateUrlSyncMode(nextTab, activeTab);
      setActiveTab(nextTab);

      if (role === "parent") {
        if (parsed.childId) {
          setParentFocusedChild({ studentId: parsed.childId, nonce: Date.now() });
        }
        const targetEntityId = parsed.reportId ?? parsed.entityId ?? null;
        if (targetEntityId || isParentLegacyTextbooks) {
          setNotificationFocus({
            targetEntityId,
            category:
              parsed.entityType ??
              (isParentLegacyTextbooks ? "textbook" : parsed.reportId ? "weekly-report" : null),
            childStudentId: parsed.childId ?? null,
            nonce: Date.now(),
          });
        }
      }

      if (
        role === "student" &&
        nextTab === "assignments" &&
        (parsed.pathEntityId || parsed.entityId)
      ) {
        const targetAssignmentId = parsed.pathEntityId || parsed.entityId;
        setPendingEntityFocus({
          nonce: Date.now(),
          role: "student",
          tab: "assignments",
          assignmentId: targetAssignmentId,
          entityType: "assignment",
          entityId: targetAssignmentId,
        });
        return;
      }

      if (isInvalid || parsed.pathEntityId || normalizedRaw !== nextTab.toLowerCase()) {
        replaceWorkspaceHashUrl(role, nextTab);
      }

      if (isStudentTutorAlias) {
        openGlobalAssistant({ mode: "socratic" });
      } else if (isInvalid) {
        toast.info(
          role === "parent"
            ? "深链页签不可访问或已失效，已为您返回伴学手账。"
            : "深链页签不可访问或已失效，已为您返回学习书桌。",
        );
      }
    },
    [activeTab, replaceWorkspaceHashUrl, role, user],
  );

  const handleInvalidSubView = useCallback(() => {
    toast.info("当前账号无权访问该子视图或链接已失效，已为您返回工作台。");
  }, []);

  const navItems = useMemo(
    () =>
      buildNavItems(role, unreadMessages, user?.role, {
        unreadAnnouncements,
        activeClassRole: role === "teacher" ? activeTeacherClassRole : null,
      }),
    [
      activeTeacherClassRole,
      role,
      unreadAnnouncements,
      unreadMessages,
      user?.role,
    ],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const nextNonce = () => {
      agentBridgeNonceRef.current += 1;
      return Date.now() * 1000 + (agentBridgeNonceRef.current % 1000);
    };
    const readStr = (obj: Record<string, unknown> | null | undefined, key: string): string | undefined => {
      if (!obj) return undefined;
      const val = obj[key];
      return typeof val === "string" && val.trim() ? val.trim() : undefined;
    };
    const readPositiveInt = (
      obj: Record<string, unknown> | null | undefined,
      key: string,
    ): number | undefined => {
      if (!obj) return undefined;
      const raw = obj[key];
      const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
      return Number.isFinite(num) && num > 0 ? Math.floor(num) : undefined;
    };

    const handleWorkspaceAction = (evt: Event) => {
      const detail = (evt as CustomEvent<AgentWorkspaceActionEventDetail>).detail;
      if (!detail || !detail.payload) return;
      if (detail.role && detail.role !== role) return;

      const payload = detail.payload;
      const draftParams =
        payload.draftParams &&
        typeof payload.draftParams === "object" &&
        !Array.isArray(payload.draftParams)
          ? (payload.draftParams as Record<string, unknown>)
          : payload.draftValues &&
              typeof payload.draftValues === "object" &&
              !Array.isArray(payload.draftValues)
            ? (payload.draftValues as Record<string, unknown>)
            : {};

      const formKey = readStr(payload, "formKey") ?? readStr(payload, "targetFormKey") ?? "";
      const toolName = readStr(payload, "toolName");
      const isPrefill = detail.kind === "prefill_form" || Boolean(formKey);
      const rawTab = readStr(payload, "tab") ?? "";
      if (!rawTab && !formKey) return;

      const subtab = readStr(payload, "subtab") ?? readStr(draftParams, "subtab");
      const classId = readStr(payload, "classId") ?? readStr(draftParams, "classId");
      const studentId = readStr(payload, "studentId") ?? readStr(draftParams, "studentId");
      const childStudentId =
        readStr(payload, "childStudentId") ??
        readStr(draftParams, "childStudentId") ??
        (role === "parent" ? studentId : undefined);
      const assignmentId = readStr(payload, "assignmentId") ?? readStr(draftParams, "assignmentId");
      const mistakeId = readStr(payload, "mistakeId") ?? readStr(draftParams, "mistakeId");
      const practiceId = readStr(payload, "practiceId") ?? readStr(draftParams, "practiceId");
      const documentId = readStr(payload, "documentId") ?? readStr(draftParams, "documentId");
      const sessionId = readStr(payload, "sessionId") ?? readStr(draftParams, "sessionId");
      const rawTabLower = rawTab.toLowerCase();
      const textbookId =
        readStr(payload, "textbookId") ??
        readStr(draftParams, "textbookId") ??
        (documentId && (rawTabLower === "textbooks" || rawTabLower === "lesson-prep")
          ? documentId
          : undefined);
      const chapterId = readStr(payload, "chapterId") ?? readStr(draftParams, "chapterId");
      const pageNumber =
        readPositiveInt(payload, "pageNumber") ?? readPositiveInt(draftParams, "pageNumber");
      const entityType =
        readStr(payload, "entityType") ??
        (mistakeId
          ? "mistake"
          : practiceId
            ? "practice"
            : documentId
              ? "document"
              : undefined);
      const entityId = readStr(payload, "entityId") ?? mistakeId ?? practiceId ?? documentId;
      const entityLabel = readStr(payload, "entityLabel");
      const entityLabelSuffix = entityLabel ? `（${entityLabel}）` : "";
      const prefillDisplayLabel =
        (typeof detail.label === "string" && detail.label.trim()) || entityLabel || "表单";

      const hasEntityFocus = Boolean(
        subtab ||
          classId ||
          studentId ||
          childStudentId ||
          assignmentId ||
          mistakeId ||
          practiceId ||
          documentId ||
          textbookId ||
          chapterId ||
          pageNumber ||
          entityType ||
          entityId,
      );

      const commitPrefillAndFocus = (targetTab: string) => {
        const nonce = nextNonce();
        if (isPrefill && formKey) {
          setPendingAgentPrefill({
            nonce,
            role,
            formKey,
            toolName,
            tab: targetTab,
            draftParams,
            entityLabel,
            actionId: detail.actionId,
          });
        }
        if (hasEntityFocus) {
          setPendingEntityFocus({
            nonce,
            role,
            tab: targetTab,
            subtab,
            classId,
            studentId,
            childStudentId,
            assignmentId,
            mistakeId,
            practiceId,
            documentId,
            textbookId,
            chapterId,
            pageNumber,
            entityType,
            entityId,
            entityLabel,
          });
        }
      };

      if (role === "teacher") {
        const teacherTabHint =
          formKey === "gradebook_weights"
            ? "gradebook"
            : formKey === "lesson_plan"
              ? "lesson-prep"
              : formKey === "assignment" ||
                  formKey === "question_bank_collect" ||
                  formKey === "comment_template"
                ? "assignments"
                : formKey === "announcement" || formKey === "home_school_message"
                  ? "messages"
                  : formKey === "attendance" || formKey === "leave_review"
                    ? "timetable"
                    : rawTab === "classes" && (subtab === "timetable" || subtab === "attendance")
                      ? "timetable"
                      : rawTab;
        const resolved = resolveTeacherTabWithFallback(teacherTabHint, user?.role, activeTab);
        if (resolved.openToolkitSheet) {
          setActiveTab(resolved.tab);
          setToolkitTriggerNonce((n) => n + 1);
          commitPrefillAndFocus(resolved.tab);
          if (resolved.notice) toast.info(resolved.notice);
          return;
        }
        if (resolved.tab === "gradebook") {
          setActiveTab("gradebook");
          commitPrefillAndFocus("gradebook");
          toast.info(
            isPrefill
              ? `已载入「${prefillDisplayLabel}」草稿`
              : `已切换至「教务成绩册」${entityLabelSuffix}`,
          );
          return;
        }
        const matched = navItems.find((item) => item.id === resolved.tab);
        if (matched) {
          setActiveTab(matched.id);
          commitPrefillAndFocus(matched.id);
          toast.info(
            isPrefill
              ? `已载入「${prefillDisplayLabel}」草稿`
              : (resolved.notice ?? `已切换至「${matched.label}」${entityLabelSuffix}`),
          );
        }
        return;
      }

      if (role === "parent") {
        const parentTabHint =
          formKey === "leave_request" || formKey === "announcement_ack"
            ? "timetable"
            : formKey === "home_school_message"
              ? "messages"
              : rawTab;
        const isLegacyTextbooksTarget =
          (parentTabHint ?? "").trim().toLowerCase() === "textbooks" ||
          Boolean(textbookId) ||
          entityType === "textbook" ||
          entityType === "chapter" ||
          entityType === "courseware";
        const aliasedTab = normalizeTabAliasForRole("parent", parentTabHint);
        const canonicalTab = normalizeTabForRole("parent", aliasedTab, {
          userId: user?.id,
          userRole: user?.role,
        });

        if (childStudentId) {
          setParentFocusedChild({ studentId: childStudentId, nonce: nextNonce() });
        }
        const focusEntityId = textbookId || assignmentId || entityId || null;
        if (focusEntityId || isLegacyTextbooksTarget) {
          setNotificationFocus({
            targetEntityId: focusEntityId,
            category: entityType ?? (isLegacyTextbooksTarget ? "textbook" : null),
            nonce: nextNonce(),
          });
        }
        setActiveTab(canonicalTab);
        commitPrefillAndFocus(canonicalTab);
        const matched = navItems.find((item) => item.id === canonicalTab);
        if (isLegacyTextbooksTarget) {
          toast.info(`已为您打开只读课本参考${entityLabelSuffix}`);
        } else if (isPrefill) {
          toast.info(`已载入「${prefillDisplayLabel}」草稿`);
        } else {
          toast.info(`已切换至「${matched?.label ?? "伴学手账"}」${entityLabelSuffix}`);
        }
        return;
      }

      const studentTabHint =
        formKey === "student_mistake" ? "mistakes" : rawTab;
      const studentTabHintLower = studentTabHint.trim().toLowerCase();
      if (
        role === "student" &&
        (studentTabHintLower === "tutor" || studentTabHintLower === "ai-tutor")
      ) {
        if (!navItems.some((item) => item.id === activeTab)) {
          setActiveTab("overview");
        }
        const prompt = readStr(payload, "prompt");
        const subject = readStr(payload, "subject");
        const knowledgePoint = readStr(payload, "knowledgePoint");
        openGlobalAssistant({
          mode: "socratic",
          sessionId,
          tutorContext:
            subject || knowledgePoint
              ? {
                  subject,
                  knowledgePoint,
                  prompt,
                }
              : undefined,
          prompt,
          autoSend: false,
        });
        toast.info("已为您打开「苏格拉底导学工作区」");
        return;
      }
      const normalizedTab =
        role === "student"
          ? normalizeTabAliasForRole("student", studentTabHint)
          : studentTabHint;

      const matched = navItems.find((item) => item.id === normalizedTab);
      if (matched) {
        setActiveTab(matched.id);
        commitPrefillAndFocus(matched.id);
        if (
          role === "student" &&
          (matched.id === "overview" || matched.id === "schedule") &&
          entityId
        ) {
          setNotificationFocus({
            targetEntityId: entityId,
            category: entityType ?? "message",
            nonce: nextNonce(),
          });
        }
        toast.info(
          isPrefill
            ? `已载入「${prefillDisplayLabel}」草稿`
            : `已切换至「${matched.label}」${entityLabelSuffix}`,
        );
      }
    };

    window.addEventListener(AGENT_WORKSPACE_ACTION_EVENT, handleWorkspaceAction);
    return () => {
      window.removeEventListener(AGENT_WORKSPACE_ACTION_EVENT, handleWorkspaceAction);
    };
  }, [activeTab, navItems, role, user?.id, user?.role]);

  useAgentWorkspaceRefresh(
    ["notifications", "announcements", "messages"],
    () => {
      if (!user || reauthRequiredRef.current || isBackgroundPollingPaused()) return;
      void refreshBadgeCounts();
      setNotificationSyncNonce((n) => n + 1);
    },
    { enabled: Boolean(user) && !reauthRequired },
  );

  const handleUpgradeToAuth = useCallback(() => {
    void handleLogout();
  }, [handleLogout]);

  const handleSwitchAccountSync = useCallback(
    (id: string) => {
      void handleSwitchAccount(id);
    },
    [handleSwitchAccount],
  );

  const handleRemoveSavedAccountSync = useCallback(
    (id: string) => {
      void handleRemoveSavedAccount(id);
    },
    [handleRemoveSavedAccount],
  );

  const handleSwitchSandboxRoleSync = useCallback(
    (r: WorkspaceRole) => {
      void handleSwitchSandboxRole(r);
    },
    [handleSwitchSandboxRole],
  );

  const handleLogoutSync = useCallback(() => {
    void handleLogout();
  }, [handleLogout]);

  const handleLogoutAllSync = useCallback(() => {
    void handleLogoutAll();
  }, [handleLogoutAll]);

  const handleRefreshCurrentWorkspace = useCallback(() => {
    void refreshWorkspace(role);
  }, [refreshWorkspace, role]);

  const handleGoHome = useCallback(() => {
    setActiveTab("overview");
  }, []);

  const handleClearNotificationFocus = useCallback(() => {
    setNotificationFocus(null);
  }, []);

  const handleClearPendingAgentPrefill = useCallback((nonce?: number) => {
    setPendingAgentPrefill((prev) => {
      if (!prev) return null;
      if (typeof nonce === "number" && prev.nonce !== nonce) return prev;
      return null;
    });
  }, []);

  const handleClearPendingEntityFocus = useCallback((nonce?: number) => {
    setPendingEntityFocus((prev) => {
      if (!prev) return null;
      if (typeof nonce === "number" && prev.nonce !== nonce) return prev;
      return null;
    });
  }, []);

  const handleNotificationsMutated = useCallback(() => {
    setNotificationSyncNonce((n) => n + 1);
  }, []);

  const handleStudentStripNotificationRead = useCallback(() => {
    setUnreadNotifications((prev) => Math.max(0, prev - 1));
  }, []);

  const handleSelectNotification = useCallback(
    (item: NotificationItem) => {
      const rawView = (item.targetView ?? "").trim().toLowerCase();
      if (role === "teacher") {
        let targetTab = "overview";
        if (rawView === "grading" || rawView === "assignments") {
          targetTab = "assignments";
        } else if (rawView === "gradebook") {
          targetTab = "gradebook";
        } else if (
          rawView === "attendance" ||
          rawView === "classes:attendance" ||
          rawView === "classes:timetable" ||
          rawView === "timetable"
        ) {
          targetTab = "timetable";
        } else if (rawView === "communication" || rawView === "messages" || rawView === "admin") {
          targetTab = "messages";
        } else if (rawView === "lesson-prep" || rawView === "textbooks") {
          targetTab = "lesson-prep";
        } else if (rawView === "classes") {
          targetTab = item.category === "attendance" ? "timetable" : "classes";
        } else if (rawView === "system") {
          targetTab = "system";
        } else if (item.category === "assignment" || item.category === "grade") {
          targetTab = "assignments";
        } else if (item.category === "attendance") {
          targetTab = "timetable";
        } else if (item.category === "announcement" || item.category === "message") {
          targetTab = "messages";
        }
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent<AgentWorkspaceActionEventDetail>(AGENT_WORKSPACE_ACTION_EVENT, {
              detail: {
                kind: "notification_jump",
                role: "teacher",
                actionId: `notif-${item.id}`,
                label: item.title,
                payload: {
                  tab: targetTab,
                  assignmentId:
                    item.category === "assignment" && item.targetEntityId
                      ? item.targetEntityId
                      : undefined,
                  entityId: item.targetEntityId ?? undefined,
                  entityLabel: item.title,
                },
              },
            }),
          );
        } else {
          handleSelectTab(targetTab);
        }
        return;
      }

      if (role === "parent") {
        const isLegacyTextbooksNotification = rawView === "textbooks";
        const inferredView =
          rawView ||
          (item.category === "attendance"
            ? "timetable"
            : item.category === "announcement" ||
                item.category === "message" ||
                item.category === "conference"
              ? "messages"
              : "overview");
        const navTarget = resolveNotificationNavigation(
          "parent",
          inferredView,
          item.childStudentId,
          item,
          {
            userId: user?.id,
            userRole: user?.role,
          },
        );
        if (navTarget.childStudentId) {
          setParentFocusedChild({ studentId: navTarget.childStudentId, nonce: Date.now() });
        }
        setNotificationFocus({
          targetEntityId: navTarget.targetEntityId,
          category: navTarget.category ?? (isLegacyTextbooksNotification ? "textbook" : null),
          section: navTarget.section ?? null,
          childStudentId: navTarget.childStudentId ?? null,
          nonce: Date.now(),
        });
        setActiveTab(navTarget.tab);
        return;
      }

      // student
      if (rawView === "tutor" || rawView === "ai-tutor") {
        if (!isTabReachableForRole("student", activeTab)) {
          setActiveTab("overview");
        }
        openGlobalAssistant({ mode: "socratic" });
        return;
      }
      let targetTab = "overview";
      if (rawView === "assignments" || rawView === "homework") {
        targetTab = "assignments";
      } else if (rawView === "mistakes" || rawView === "knowledge-graph" || rawView === "progress") {
        targetTab = "mistakes";
      } else if (rawView === "textbooks") {
        targetTab = "textbooks";
      } else if (rawView === "schedule" || rawView === "timetable" || rawView === "attendance") {
        targetTab = "schedule";
      } else if (item.category === "assignment" || item.category === "grade") {
        targetTab = "assignments";
      } else if (
        item.category === "announcement" ||
        item.category === "attendance" ||
        item.category === "message"
      ) {
        targetTab = "schedule";
      }
      setNotificationFocus({
        targetEntityId: item.targetEntityId ?? null,
        category: item.category,
        nonce: Date.now(),
      });
      setActiveTab(targetTab);
    },
    [activeTab, handleSelectTab, role, user?.id, user?.role],
  );

  const handleNavigateParentUnread = useCallback((section: "notices" | "letters") => {
    setNotificationFocus({
      targetEntityId: null,
      category: section === "notices" ? "announcement" : "message",
      section,
      nonce: Date.now(),
    });
    setActiveTab("messages");
  }, []);

  const handleSelectSearchResult = useCallback(
    (item: GlobalSearchItem, options?: { isExamLocked?: boolean }) => {
      const rawTab = (item.targetTab ?? "").trim().toLowerCase();

      if (role === "teacher") {
        const normalizedTab =
          rawTab === "textbooks"
            ? "lesson-prep"
            : rawTab === "grading"
              ? "assignments"
              : rawTab === "admin" || rawTab === "communication"
                ? "messages"
                : rawTab || "overview";
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent<AgentWorkspaceActionEventDetail>(AGENT_WORKSPACE_ACTION_EVENT, {
              detail: {
                kind: "global_search_jump",
                role: "teacher",
                actionId: `search-${item.entityType}-${item.id}`,
                label: item.title,
                payload: {
                  tab: normalizedTab,
                  classId: item.classId || (item.entityType === "class" ? item.id : undefined),
                  assignmentId: item.entityType === "assignment" ? item.id : undefined,
                  entityId: item.id,
                  entityLabel: item.title,
                },
              },
            }),
          );
        } else {
          handleSelectTab(normalizedTab);
        }
        return;
      }

      if (role === "parent") {
        const inferredRawTab =
          item.entityType === "announcement" && (!rawTab || rawTab === "timetable")
            ? "messages"
            : rawTab || "overview";
        const normalizedTab = normalizeTabForRole("parent", inferredRawTab, {
          userId: user?.id,
          userRole: user?.role,
        });
        const targetChildId =
          item.childStudentId?.trim() || (item.entityType === "student" ? item.id : "");
        if (targetChildId) {
          setParentFocusedChild({ studentId: targetChildId, nonce: Date.now() });
        }
        if (
          item.entityType === "announcement" ||
          item.entityType === "assignment" ||
          item.entityType === "textbook"
        ) {
          setNotificationFocus({
            targetEntityId: item.id,
            category: item.entityType,
            nonce: Date.now(),
          });
        }
        setActiveTab(normalizedTab);
        const matched = navItems.find((nav) => nav.id === normalizedTab);
        toast.info(
          item.entityType === "textbook"
            ? `已为您打开只读课本参考（${item.title}）`
            : `已切换至「${matched?.label ?? "伴学手账"}」（${item.title}）`,
        );
        return;
      }

      // student
      if (rawTab === "tutor" || rawTab === "ai-tutor") {
        if (options?.isExamLocked) {
          toast.info("限时测验进行中，AI 导学已锁定，交卷或倒计时结束后自动恢复。");
          return;
        }
        if (!isTabReachableForRole("student", activeTab)) {
          setActiveTab("overview");
        }
        openGlobalAssistant({
          mode: "socratic",
          tutorContext: item.title
            ? {
                sourceLabel: item.title,
                knowledgePoint: item.title,
              }
            : undefined,
        });
        toast.info(`已为您打开「苏格拉底导学工作区」（${item.title}）`);
        return;
      }
      const normalizedTab =
        rawTab === "homework" || rawTab === "assignments"
          ? "assignments"
          : rawTab === "timetable" || rawTab === "schedule" || item.entityType === "announcement"
            ? "schedule"
            : rawTab === "knowledge-graph" || rawTab === "mistakes"
              ? "mistakes"
              : rawTab === "textbooks"
                ? "textbooks"
                : "overview";
      if (item.entityType === "assignment" || item.entityType === "announcement") {
        setNotificationFocus({
          targetEntityId: item.id,
          category: item.entityType,
          nonce: Date.now(),
        });
      }
      setActiveTab(normalizedTab);
      const matched = navItems.find((nav) => nav.id === normalizedTab);
      toast.info(`已切换至「${matched?.label ?? "学习书桌"}」（${item.title}）`);
    },
    [activeTab, handleSelectTab, navItems, role, user?.id, user?.role],
  );

  const teacherOnboardingSignals = useMemo<TeacherOnboardingWorkspaceSignals | null>(() => {
    if (role !== "teacher" || !workspace) return null;
    const assignments = workspace.assignments ?? [];
    const gradedAssignmentCount = assignments.filter(
      (item) =>
        (item.releasedGradedCount ?? 0) > 0 ||
        (item.draftGradedCount ?? 0) > 0 ||
        Boolean(item.gradesReleasedAt),
    ).length;
    return {
      classCount: workspace.classes?.length ?? 0,
      timetableOrAttendanceCount:
        (workspace.courses?.length ?? 0) + (workspace.attendance?.length ?? 0),
      assignmentCount: assignments.length,
      gradedAssignmentCount,
      announcementOrMessageCount:
        (workspace.announcements?.length ?? 0) + (workspace.messages?.length ?? 0),
    };
  }, [role, workspace]);

  return (
    <InkProvider
      defs
      textures
      density={density === "default" ? "comfortable" : density}
    >
      <SandboxProvider isSandbox={isSandbox} onUpgradeToAuth={handleUpgradeToAuth}>
        {booting ? (
          <Desk as="main" seed="boot-desk" className="flex min-h-svh items-center justify-center p-6">
            <Paper stock="paper" seed="boot-paper" className="w-full max-w-md space-y-4 p-6">
              <Skeleton className="h-7 w-48" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </Paper>
          </Desk>
        ) : !user ? (
          <ErrorBoundary scope="auth" variant="page">
            <Suspense
              fallback={
                <Desk as="main" seed="auth-boot-desk" className="flex min-h-svh items-center justify-center p-6">
                  <Paper stock="paper" seed="auth-boot-paper" className="w-full max-w-md space-y-4 p-6">
                    <Skeleton className="h-7 w-48" />
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-3/4" />
                  </Paper>
                </Desk>
              }
            >
              <AuthScreen
                onAuthenticated={handleAuthenticated}
                initialNotice={authNotice}
                demoLoginEnabled={demoLoginEnabled}
                sandboxTourEnabled={sandboxTourEnabled}
              />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <WorkspaceRouteProvider
            role={role}
            userRole={user.role}
            activeTab={activeTab}
            activeTabLabel={
              activeTab === "gradebook"
                ? "教务成绩册"
                : (navItems.find(
                    (item) =>
                      item.id === activeTab ||
                      (Array.isArray(item.matchTabs) && item.matchTabs.includes(activeTab)),
                  )?.label ?? "工作台")
            }
            onUrlTabChange={handleUrlPopStateTabChange}
            onInvalidSubView={handleInvalidSubView}
          >
            <Suspense fallback={<ShellFallback />}>
              <AppShell
              user={user}
              role={role}
              schoolName={workspace?.school.name ?? "三元示范学校"}
              navItems={navItems}
              activeTab={activeTab}
              onSelectTab={handleSelectTab}
              savedAccounts={savedAccounts}
              onSwitchAccount={handleSwitchAccountSync}
              onRemoveSavedAccount={handleRemoveSavedAccountSync}
              onSwitchSandboxRole={isSandbox ? handleSwitchSandboxRoleSync : undefined}
              onLogout={handleLogoutSync}
              onLogoutAll={handleLogoutAllSync}
              onRefresh={handleRefreshCurrentWorkspace}
              isRefreshing={loadingWorkspace}
              commandGroups={workbenchCommandGroups}
              unreadNotifications={unreadNotifications}
              onUnreadNotificationsChange={setUnreadNotifications}
              onNotificationsMutated={handleNotificationsMutated}
              onSelectNotification={handleSelectNotification}
              parentUnreadAnnouncements={role === "parent" ? unreadAnnouncements : 0}
              parentUnreadMessages={role === "parent" ? unreadMessages : 0}
              onNavigateParentUnread={role === "parent" ? handleNavigateParentUnread : undefined}
              onSelectSearchResult={handleSelectSearchResult}
              teacherOnboardingSignals={teacherOnboardingSignals}
            >
              {nonStudentJoinNotice ? (
                <div
                  role="status"
                  data-testid="non-student-join-link-notice"
                  className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper px-4 py-2.5 text-sm text-ink"
                >
                  <span>{nonStudentJoinNotice}</span>
                  <button
                    type="button"
                    data-testid="dismiss-non-student-join-link-notice"
                    onClick={() => setNonStudentJoinNotice(null)}
                    className="shrink-0 cursor-pointer rounded-sm border border-line-soft px-2.5 py-1 text-xs text-ink-soft hover:bg-paper-shade/60 hover:text-ink"
                  >
                    知道了
                  </button>
                </div>
              ) : null}
              <Suspense fallback={<WorkbenchFallback />}>
                <Reveal key={`${user.id}-${role}`} effect="soak" threshold={0.01} immediate>
                {role === "student" ? (
                  <ErrorBoundary
                    scope="student-workbench"
                    variant="section"
                    title="学生工作台渲染异常"
                    resetKeys={[user.id, role, activeTab]}
                    onReset={handleRefreshCurrentWorkspace}
                    onGoHome={handleGoHome}
                  >
                    <StudentWorkbench
                      key={user.id}
                      workspace={workspace}
                      activeTab={activeTab}
                      onSelectTab={setActiveTab}
                      onRefreshWorkspace={handleRefreshCurrentWorkspace}
                      onCommandGroupsChange={setWorkbenchCommandGroups}
                      notificationFocus={notificationFocus}
                      onClearNotificationFocus={handleClearNotificationFocus}
                      notificationSyncNonce={notificationSyncNonce}
                      onNotificationRead={handleStudentStripNotificationRead}
                      pendingAgentPrefill={
                        pendingAgentPrefill?.role === "student" ? pendingAgentPrefill : null
                      }
                      onClearPendingPrefill={handleClearPendingAgentPrefill}
                      pendingEntityFocus={
                        pendingEntityFocus?.role === "student" ? pendingEntityFocus : null
                      }
                      onClearEntityFocus={handleClearPendingEntityFocus}
                    />
                  </ErrorBoundary>
                ) : role === "parent" ? (
                  <ErrorBoundary
                    scope="parent-workbench"
                    variant="section"
                    title="家长工作台渲染异常"
                    resetKeys={[user.id, role, activeTab]}
                    onReset={handleRefreshCurrentWorkspace}
                    onGoHome={handleGoHome}
                  >
                    <ParentWorkbench
                      key={user.id}
                      workspace={workspace}
                      activeTab={activeTab}
                      onSelectTab={setActiveTab}
                      onRefreshWorkspace={handleRefreshCurrentWorkspace}
                      onCommandGroupsChange={setWorkbenchCommandGroups}
                      focusedChildStudentId={parentFocusedChild}
                      notificationFocus={notificationFocus}
                      onClearNotificationFocus={handleClearNotificationFocus}
                      onRefreshBadges={refreshBadgeCounts}
                      pendingAgentPrefill={
                        pendingAgentPrefill?.role === "parent" ? pendingAgentPrefill : null
                      }
                      onClearPendingPrefill={handleClearPendingAgentPrefill}
                      pendingEntityFocus={
                        pendingEntityFocus?.role === "parent" ? pendingEntityFocus : null
                      }
                      onClearEntityFocus={handleClearPendingEntityFocus}
                    />
                  </ErrorBoundary>
                ) : (
                  <ErrorBoundary
                    scope="teacher-workbench"
                    variant="section"
                    title="教师工作台渲染异常"
                    resetKeys={[user.id, role, activeTab]}
                    onReset={handleRefreshCurrentWorkspace}
                    onGoHome={handleGoHome}
                  >
                    <TeacherWorkbench
                      key={user.id}
                      workspace={workspace}
                      activeTab={activeTab}
                      onSelectTab={handleSelectTab}
                      onRefreshWorkspace={handleRefreshCurrentWorkspace}
                      onCommandGroupsChange={setWorkbenchCommandGroups}
                      onActiveClassRoleChange={setActiveTeacherClassRole}
                      openToolkitNonce={toolkitTriggerNonce}
                      pendingAgentPrefill={
                        pendingAgentPrefill?.role === "teacher" ? pendingAgentPrefill : null
                      }
                      onClearPendingPrefill={handleClearPendingAgentPrefill}
                      pendingEntityFocus={
                        pendingEntityFocus?.role === "teacher" ? pendingEntityFocus : null
                      }
                      onClearEntityFocus={handleClearPendingEntityFocus}
                    />
                  </ErrorBoundary>
                )}
                </Reveal>
              </Suspense>
            </AppShell>
            {reauthMounted || reauthRequired ? (
              <Suspense fallback={null}>
                <ReauthModal
                  open={reauthRequired}
                  currentUser={user}
                  savedAccounts={savedAccounts}
                  onReauthenticated={handleInPlaceReauthenticated}
                  onSignOut={handleReauthSignOut}
                />
              </Suspense>
            ) : null}
            {accountSwitchMounted && retainedAccountSwitch ? (
              <Suspense fallback={null}>
                <AccountSwitchOfflineGuardDialog
                  open={Boolean(pendingAccountSwitch)}
                  departingDisplayName={retainedAccountSwitch.departingDisplayName}
                  targetDisplayName={retainedAccountSwitch.targetDisplayName}
                  items={retainedAccountSwitch.items}
                  busyAction={retainedAccountSwitch.busyAction}
                  errorMessage={retainedAccountSwitch.errorMessage}
                  onSyncAndSwitch={() => void handleConfirmSwitchSyncAndProceed()}
                  onDiscardAndSwitch={() => void handleConfirmSwitchDiscardAndProceed()}
                  onCancel={handleCancelPendingAccountSwitch}
                />
              </Suspense>
            ) : null}
            </Suspense>
          </WorkspaceRouteProvider>
        )}
        <Toaster position="bottom-right" />
      </SandboxProvider>
    </InkProvider>
  );
}

export function App() {
  const [publicShareToken, setPublicShareToken] = useState<string | null>(() =>
    typeof window !== "undefined" ? extractPublicShareToken(window.location.pathname) : null,
  );
  const [platformOpsRoute, setPlatformOpsRoute] = useState<boolean>(() =>
    typeof window !== "undefined" ? isPlatformObservabilityPath(window.location.pathname) : false,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePopState = () => {
      setPublicShareToken(extractPublicShareToken(window.location.pathname));
      setPlatformOpsRoute(isPlatformObservabilityPath(window.location.pathname));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const handleLeavePublicShare = useCallback(() => {
    if (typeof window !== "undefined") {
      window.history.pushState(null, "", "/");
    }
    setPublicShareToken(null);
  }, []);

  const handleLeavePlatformOps = useCallback(() => {
    if (typeof window !== "undefined") {
      window.history.pushState(null, "", "/");
    }
    setPlatformOpsRoute(false);
  }, []);

  return (
    <ThemeProvider>
      <I18nProvider>
        <ErrorBoundary scope="app-root" variant="page">
          {publicShareToken ? (
            <InkProvider defs textures>
              <Suspense fallback={<ShellFallback />}>
                <PublicSharePage
                  token={publicShareToken}
                  onBackToLogin={handleLeavePublicShare}
                />
              </Suspense>
              <Toaster position="bottom-right" />
            </InkProvider>
          ) : platformOpsRoute ? (
            <InkProvider defs textures>
              <Suspense fallback={<ShellFallback />}>
                <PlatformObservabilityPage onBackToWorkspace={handleLeavePlatformOps} />
              </Suspense>
              <Toaster position="bottom-right" />
            </InkProvider>
          ) : (
            <AppContent />
          )}
        </ErrorBoundary>
      </I18nProvider>
    </ThemeProvider>
  );
}
