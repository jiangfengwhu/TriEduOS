import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  BookOpen,
  CalendarDays,
  ClipboardCheck,
  FileSpreadsheet,
  GitBranch,
  HeartHandshake,
  LayoutGrid,
  Mail,
  MessageSquare,
  NotebookPen,
  Settings2,
  Sparkles,
  Users,
} from "lucide-react";
import type {
  AuthUser,
  SavedAccountItem,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "@shared/types";
import {
  fetchBadgeSummary,
  fetchOptionalSession,
  fetchSavedAccounts,
  fetchWorkspace,
  logoutAccount,
  logoutAllAccounts,
  removeSavedAccount,
  setUnauthorizedHandler,
  startSandboxTour,
  switchSavedAccount,
} from "@/api";
import {
  broadcastAccountSyncEvent,
  clearSensitiveClientStorage,
  I18nProvider,
  SandboxProvider,
  setActiveFeatureFlagUserId,
  subscribeAccountSync,
  ThemeProvider,
  useI18n,
  useTheme,
} from "@/core";
import { InkProvider } from "@/lib/ink/react";
import { setErrorReporterContext } from "@/lib/errorReporter";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Desk } from "@/components/ui/desk";
import { Paper } from "@/components/ui/paper";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster, toast } from "@/components/ui/sonner";
import { AppShell, type ShellCommandGroup, type ShellNavItem } from "@/features/shell/AppShell";
import {
  AGENT_WORKSPACE_ACTION_EVENT,
  type AgentWorkspaceActionEventDetail,
} from "@/features/agent/InlineContextualAgentBar";

const AuthScreen = lazy(() =>
  import("@/features/auth/AuthScreen").then((m) => ({ default: m.AuthScreen })),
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

function buildNavItems(role: WorkspaceRole, unreadMessages: number): ShellNavItem[] {
  if (role === "student") {
    return [
      { id: "overview", label: "学习书桌", icon: <LayoutGrid className="size-4" /> },
      { id: "assignments", label: "活页作业", icon: <NotebookPen className="size-4" /> },
      { id: "mistakes", label: "错题活页本", icon: <BookMarked className="size-4" /> },
      { id: "knowledge-graph", label: "知识图谱", icon: <GitBranch className="size-4" /> },
      { id: "tutor", label: "苏格拉底助教", icon: <Sparkles className="size-4" /> },
      { id: "textbooks", label: "教材阅读台", icon: <BookOpen className="size-4" /> },
      { id: "schedule", label: "课表与公告", icon: <CalendarDays className="size-4" /> },
    ];
  }
  if (role === "parent") {
    return [
      { id: "overview", label: "伴学手账", icon: <HeartHandshake className="size-4" /> },
      { id: "weekly-report", label: "成长周报", icon: <FileSpreadsheet className="size-4" /> },
      { id: "timetable", label: "课表与通知", icon: <CalendarDays className="size-4" /> },
      {
        id: "messages",
        label: "家校信箱",
        icon: <Mail className="size-4" />,
        badge: unreadMessages > 0 ? unreadMessages : undefined,
      },
    ];
  }
  return [
    { id: "overview", label: "教学书桌", icon: <LayoutGrid className="size-4" /> },
    { id: "classes", label: "班级花名册", icon: <Users className="size-4" /> },
    { id: "lesson-prep", label: "活页备课", icon: <NotebookPen className="size-4" /> },
    { id: "assignments", label: "作业与批改", icon: <ClipboardCheck className="size-4" /> },
    { id: "gradebook", label: "教务成绩册", icon: <FileSpreadsheet className="size-4" /> },
    { id: "timetable", label: "课表与考勤", icon: <CalendarDays className="size-4" /> },
    { id: "toolkit", label: "课堂工具箱", icon: <Sparkles className="size-4" /> },
    {
      id: "messages",
      label: "家校书信",
      icon: <MessageSquare className="size-4" />,
      badge: unreadMessages > 0 ? unreadMessages : undefined,
    },
    { id: "system", label: "回收站与AI设置", icon: <Settings2 className="size-4" /> },
  ];
}

function AppContent() {
  const { density } = useTheme();
  const { locale } = useI18n();
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [savedAccounts, setSavedAccounts] = useState<SavedAccountItem[]>([]);
  const [workspace, setWorkspace] = useState<WorkspaceDashboardResponse | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [teacherCommandGroups, setTeacherCommandGroups] = useState<ShellCommandGroup[]>([]);
  const [notificationFocus, setNotificationFocus] = useState<{
    targetEntityId: string | null;
    category?: string | null;
    nonce: number;
  } | null>(null);
  const mountedRef = useRef(true);

  const role: WorkspaceRole = user ? toWorkspaceRole(user.role) : "teacher";
  const isSandbox = Boolean(user?.isSandbox);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const route =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    setErrorReporterContext({
      role: user ? role : "anonymous",
      route,
      activeTab,
      locale,
      authenticated: Boolean(user),
    });
  }, [user, role, activeTab, locale]);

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
      }
    } finally {
      if (mountedRef.current) {
        setLoadingWorkspace(false);
      }
    }
  }, []);

  // Bootstrap session on mount
  useEffect(() => {
    let active = true;
    setUnauthorizedHandler(() => {
      if (!active) return;
      setUser(null);
      setWorkspace(null);
      setAuthNotice("登录状态已过期，请重新登录。");
    });

    (async () => {
      try {
        const session = await fetchOptionalSession();
        if (!active) return;
        if (session?.authenticated && session.user) {
          setUser(session.user);
          setActiveFeatureFlagUserId(session.user.id);
          void refreshSavedAccounts();
          void refreshWorkspace(toWorkspaceRole(session.user.role));
        } else {
          setUser(null);
          setActiveFeatureFlagUserId(null);
        }
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setBooting(false);
      }
    })();

    const unsubscribeSync = subscribeAccountSync(() => {
      void fetchOptionalSession().then((s) => {
        if (!active) return;
        if (s?.authenticated && s.user) {
          setUser(s.user);
          setActiveFeatureFlagUserId(s.user.id);
          void refreshSavedAccounts();
          void refreshWorkspace(toWorkspaceRole(s.user.role));
        } else {
          setUser(null);
          setWorkspace(null);
          setActiveFeatureFlagUserId(null);
        }
      });
    });

    return () => {
      active = false;
      setUnauthorizedHandler(null);
      unsubscribeSync();
    };
  }, [refreshSavedAccounts, refreshWorkspace]);

  const handleAuthenticated = useCallback(
    (nextUser: AuthUser) => {
      setUser(nextUser);
      setAuthNotice(null);
      setActiveTab("overview");
      setActiveFeatureFlagUserId(nextUser.id);
      broadcastAccountSyncEvent({ type: "ACCOUNT_SWITCHED", activeUserId: nextUser.id });
      void refreshSavedAccounts();
      void refreshWorkspace(toWorkspaceRole(nextUser.role));
      toast.success(`欢迎回到书桌，${nextUser.displayName}`);
    },
    [refreshSavedAccounts, refreshWorkspace],
  );

  const handleSwitchAccount = useCallback(
    async (userId: string) => {
      try {
        const res = await switchSavedAccount(userId);
        handleAuthenticated(res.user);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "切换账号失败");
      }
    },
    [handleAuthenticated],
  );

  const handleRemoveSavedAccount = useCallback(
    async (userId: string) => {
      try {
        await removeSavedAccount(userId);
        void refreshSavedAccounts();
        toast.success("已从本机移除该账号记录");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "移除账号失败");
      }
    },
    [refreshSavedAccounts],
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
    try {
      await logoutAccount();
    } catch {
      // proceed with client cleanup even if network fails
    }
    clearSensitiveClientStorage();
    setUser(null);
    setWorkspace(null);
    setActiveFeatureFlagUserId(null);
    broadcastAccountSyncEvent({ type: "SIGNED_OUT", activeUserId: null });
    toast.success("已安全退出当前账号");
  }, []);

  const handleLogoutAll = useCallback(async () => {
    try {
      await logoutAllAccounts();
    } catch {
      // proceed with client cleanup
    }
    clearSensitiveClientStorage();
    setSavedAccounts([]);
    setUser(null);
    setWorkspace(null);
    setActiveFeatureFlagUserId(null);
    broadcastAccountSyncEvent({ type: "SIGNED_OUT", activeUserId: null });
    toast.success("已退出全部已保存账号");
  }, []);

  const navItems = useMemo(() => buildNavItems(role, unreadMessages), [role, unreadMessages]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleWorkspaceAction = (evt: Event) => {
      const detail = (evt as CustomEvent<AgentWorkspaceActionEventDetail>).detail;
      if (!detail || !detail.payload) return;
      const rawTab = typeof detail.payload.tab === "string" ? detail.payload.tab.trim() : "";
      if (!rawTab) return;

      const normalizedTab =
        role === "teacher" && rawTab === "grading"
          ? "assignments"
          : role === "student" && rawTab === "timetable"
            ? "schedule"
            : rawTab;

      const matched = navItems.find((item) => item.id === normalizedTab);
      if (matched) {
        setActiveTab(matched.id);
        const entityId =
          typeof detail.payload.entityId === "string" && detail.payload.entityId.trim()
            ? detail.payload.entityId.trim()
            : null;
        if (role === "student" && matched.id === "overview" && entityId) {
          setNotificationFocus({
            targetEntityId: entityId,
            category: "message",
            nonce: Date.now(),
          });
        }
        const entityLabel =
          typeof detail.payload.entityLabel === "string" && detail.payload.entityLabel.trim()
            ? `（${detail.payload.entityLabel.trim()}）`
            : "";
        toast.info(`已切换至「${matched.label}」${entityLabel}`);
      }
    };

    window.addEventListener(AGENT_WORKSPACE_ACTION_EVENT, handleWorkspaceAction);
    return () => {
      window.removeEventListener(AGENT_WORKSPACE_ACTION_EVENT, handleWorkspaceAction);
    };
  }, [navItems, role]);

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

  return (
    <InkProvider defs textures density={density === "default" ? "comfortable" : density}>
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
              <AuthScreen onAuthenticated={handleAuthenticated} initialNotice={authNotice} />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <AppShell
            user={user}
            role={role}
            schoolName={workspace?.school.name ?? "三元示范学校"}
            navItems={navItems}
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            savedAccounts={savedAccounts}
            onSwitchAccount={handleSwitchAccountSync}
            onRemoveSavedAccount={handleRemoveSavedAccountSync}
            onSwitchSandboxRole={isSandbox ? handleSwitchSandboxRoleSync : undefined}
            onLogout={handleLogoutSync}
            onLogoutAll={handleLogoutAllSync}
            onRefresh={handleRefreshCurrentWorkspace}
            isRefreshing={loadingWorkspace}
            commandGroups={role === "teacher" ? teacherCommandGroups : undefined}
          >
            <Suspense fallback={<WorkbenchFallback />}>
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
                    workspace={workspace}
                    activeTab={activeTab}
                    onSelectTab={setActiveTab}
                    onRefreshWorkspace={handleRefreshCurrentWorkspace}
                    notificationFocus={notificationFocus}
                    onClearNotificationFocus={handleClearNotificationFocus}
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
                    workspace={workspace}
                    activeTab={activeTab}
                    onSelectTab={setActiveTab}
                    onRefreshWorkspace={handleRefreshCurrentWorkspace}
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
                    workspace={workspace}
                    activeTab={activeTab}
                    onSelectTab={setActiveTab}
                    onRefreshWorkspace={handleRefreshCurrentWorkspace}
                    onCommandGroupsChange={setTeacherCommandGroups}
                  />
                </ErrorBoundary>
              )}
            </Suspense>
          </AppShell>
        )}
        <Toaster position="bottom-right" />
      </SandboxProvider>
    </InkProvider>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <ErrorBoundary scope="app-root" variant="page">
          <AppContent />
        </ErrorBoundary>
      </I18nProvider>
    </ThemeProvider>
  );
}

export default App;
