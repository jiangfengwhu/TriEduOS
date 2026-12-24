import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AIProvidersResponse,
  AuthUser,
  ClientAISettings,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../shared/types";
import { AIProviderModal } from "./components/AIProviderModal";
import { AppShell } from "./components/AppShell";
import { AuthScreen } from "./components/AuthScreen";
import { ChangePasswordModal } from "./components/ChangePasswordModal";
import { ReAuthModal } from "./components/ReAuthModal";
import { ConfirmProvider } from "./components/ui/ConfirmDialog";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { InlineErrorAlert } from "./components/ui/InlineErrorAlert";
import { WorkspaceSkeleton } from "./components/ui/Skeleton";
import { I18nProvider, useI18n } from "./i18n/context";
import { loadClientAISettings, saveClientAISettings } from "./lib/ai-settings";
import {
  fetchAIProviders,
  fetchCurrentUser,
  fetchNotificationsApi,
  fetchParentUnreadSummary,
  fetchTeacherMessageThreads,
  fetchWorkspace,
  loginDemoAccount,
  logoutAccount,
  setUnauthorizedHandler,
} from "./lib/api";
import { getLocalizedErrorMessage } from "./lib/errors";
import { isAbortError } from "./lib/useAsyncResource";
import { ThemeProvider } from "./theme/context";
import { ParentWorkspace } from "./views/ParentWorkspace";
import { StudentWorkspace } from "./views/StudentWorkspace";
import { TeacherWorkspace } from "./views/TeacherWorkspace";

function toWorkspaceRole(role: AuthUser["role"]): WorkspaceRole {
  if (role === "student" || role === "parent") return role;
  return "teacher";
}

function TriEduOSAppInner() {
  const { t } = useI18n();
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [sessionExpired, setSessionExpired] = useState<boolean>(false);
  const [reauthRequired, setReauthRequired] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<string>("overview");
  const [selectedChildId, setSelectedChildId] = useState<string | undefined>(undefined);
  const [dashboard, setDashboard] = useState<WorkspaceDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [providersData, setProvidersData] = useState<AIProvidersResponse | null>(null);
  const [aiSettings, setAISettings] = useState<ClientAISettings>(() => loadClientAISettings());
  const [aiModalOpen, setAIModalOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [unreadMessageCount, setUnreadMessageCount] = useState<number>(0);
  const [unreadNotificationCount, setUnreadNotificationCount] = useState<number>(0);
  const [unreadByChild, setUnreadByChild] = useState<Record<string, number>>({});
  const [pendingJoinCode, setPendingJoinCode] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get("joinCode")?.trim();
      if (fromUrl) {
        window.sessionStorage.setItem("triedu:pendingJoinCode", fromUrl);
        return fromUrl;
      }
      return window.sessionStorage.getItem("triedu:pendingJoinCode");
    } catch {
      return null;
    }
  });

  const workspaceAbortRef = useRef<AbortController | null>(null);
  const unreadAbortRef = useRef<AbortController | null>(null);
  const workspaceSeqRef = useRef(0);
  const unreadSeqRef = useRef(0);
  const authUserRef = useRef<AuthUser | null>(null);
  authUserRef.current = authUser;

  const role: WorkspaceRole = authUser ? toWorkspaceRole(authUser.role) : "teacher";

  // Sync semantic role theme on document root
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.role = role;
    }
  }, [role]);

  // Global 401 handler -> open in-place ReAuthModal preserving mounted workspace & drafts
  useEffect(() => {
    setUnauthorizedHandler(() => {
      workspaceAbortRef.current?.abort();
      unreadAbortRef.current?.abort();
      if (authUserRef.current) {
        setReauthRequired(true);
      } else {
        setSessionExpired(true);
      }
    });
    return () => {
      setUnauthorizedHandler(null);
    };
  }, []);

  const loadWorkspace = useCallback(
    async (targetRole: WorkspaceRole, studentId?: string) => {
      workspaceAbortRef.current?.abort();
      const controller = new AbortController();
      workspaceAbortRef.current = controller;
      const seq = ++workspaceSeqRef.current;

      setLoading(true);
      setError(null);
      try {
        const data = await fetchWorkspace(targetRole, studentId, controller.signal);
        if (seq !== workspaceSeqRef.current || controller.signal.aborted) return;
        setDashboard(data);
        if (targetRole === "parent" && data.childSummary && !studentId) {
          setSelectedChildId(data.childSummary.studentId);
        }
      } catch (err) {
        if (isAbortError(err) || seq !== workspaceSeqRef.current) return;
        setError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (seq === workspaceSeqRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  // Bootstrap session on initial load
  useEffect(() => {
    void fetchCurrentUser()
      .then((res) => {
        setAuthUser(res.user);
      })
      .catch(() => {
        setAuthUser(null);
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, []);

  // Load workspace whenever authenticated user ID or selected child changes
  const authUserId = authUser?.id ?? null;
  const authUserRole = authUser?.role ?? null;
  useEffect(() => {
    if (!authUserId || !authUserRole) {
      workspaceAbortRef.current?.abort();
      setDashboard(null);
      return;
    }
    const targetRole = toWorkspaceRole(authUserRole);
    void loadWorkspace(targetRole, targetRole === "parent" ? selectedChildId : undefined);
    return () => {
      workspaceAbortRef.current?.abort();
    };
  }, [authUserId, authUserRole, selectedChildId, loadWorkspace]);

  // Load & sync unread notifications (all 3 roles) + home-school message badge (parent & teacher)
  const refreshUnreadCount = useCallback(async (targetRole: WorkspaceRole) => {
    unreadAbortRef.current?.abort();
    const controller = new AbortController();
    unreadAbortRef.current = controller;
    const seq = ++unreadSeqRef.current;

    try {
      const notifPromise = fetchNotificationsApi(
        { unreadOnly: true, limit: 1 },
        controller.signal,
      )
        .then((res) => {
          if (!controller.signal.aborted && seq === unreadSeqRef.current) {
            setUnreadNotificationCount(res.unreadCount);
          }
        })
        .catch(() => {
          // Ignore transient notification polling errors
        });

      if (targetRole === "parent") {
        const [res] = await Promise.all([
          fetchParentUnreadSummary(controller.signal),
          notifPromise,
        ]);
        if (controller.signal.aborted || seq !== unreadSeqRef.current) return;
        setUnreadMessageCount(res.totalUnread);
        setUnreadByChild(res.unreadByChild ?? {});
      } else if (targetRole === "teacher") {
        const [res] = await Promise.all([
          fetchTeacherMessageThreads(undefined, controller.signal),
          notifPromise,
        ]);
        if (controller.signal.aborted || seq !== unreadSeqRef.current) return;
        setUnreadMessageCount(res.totalUnread);
      } else {
        await notifPromise;
        if (controller.signal.aborted || seq !== unreadSeqRef.current) return;
        setUnreadMessageCount(0);
        setUnreadByChild({});
      }
    } catch {
      // Ignore transient unread polling errors
    }
  }, []);

  useEffect(() => {
    if (!authUser || reauthRequired) {
      unreadAbortRef.current?.abort();
      if (!authUser) {
        setUnreadMessageCount(0);
        setUnreadNotificationCount(0);
        setUnreadByChild({});
      }
      return;
    }

    void refreshUnreadCount(role);

    const intervalId = window.setInterval(() => {
      if (document.hidden) return;
      void refreshUnreadCount(role);
    }, 30000);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        void refreshUnreadCount(role);
      }
    };

    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);

    return () => {
      unreadAbortRef.current?.abort();
      window.clearInterval(intervalId);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
    };
  }, [authUser, reauthRequired, role, refreshUnreadCount]);

  // Load server-side AI provider health only when authenticated as teacher
  useEffect(() => {
    if (!authUser || reauthRequired || role !== "teacher") {
      if (!authUser || role !== "teacher") {
        setProvidersData(null);
      }
      return;
    }
    let cancelled = false;
    void fetchAIProviders()
      .then((data) => {
        if (!cancelled) setProvidersData(data);
      })
      .catch(() => {
        // Keep local settings if offline
      });
    return () => {
      cancelled = true;
    };
  }, [authUser, reauthRequired, role]);

  function handleSaveAISettings(next: ClientAISettings) {
    setAISettings(next);
    saveClientAISettings(next);
  }

  function handleAuthenticated(user: AuthUser) {
    setSessionExpired(false);
    setReauthRequired(false);
    setError(null);
    setAuthUser(user);
    setActiveTab("overview");
    setSelectedChildId(undefined);
    setDashboard(null);
  }

  function handleReauthenticated(user: AuthUser) {
    setReauthRequired(false);
    setSessionExpired(false);
    setError(null);
    // Keep same-account workspace mounted without clearing dashboard or activeTab
    if (authUser && user.id === authUser.id) {
      return;
    }
    handleAuthenticated(user);
  }

  async function handleSwitchDemoRole(nextRole: WorkspaceRole) {
    setError(null);
    try {
      const res = await loginDemoAccount(nextRole);
      handleAuthenticated(res.user);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.common.actionFailed));
    }
  }

  async function handleSignOut() {
    workspaceAbortRef.current?.abort();
    unreadAbortRef.current?.abort();
    try {
      await logoutAccount();
    } catch {
      // Ignore network errors on logout
    } finally {
      setAuthUser(null);
      setDashboard(null);
      setProvidersData(null);
      setSelectedChildId(undefined);
      setActiveTab("overview");
      setSessionExpired(false);
      setReauthRequired(false);
      setAIModalOpen(false);
      setChangePasswordOpen(false);
      setUnreadMessageCount(0);
      setUnreadNotificationCount(0);
      setError(null);
    }
  }

  function handleNavigateNotification(
    targetView: string | null,
    childStudentId?: string | null,
  ) {
    if (role === "parent" && childStudentId) {
      setSelectedChildId(childStudentId);
    }
    if (targetView) {
      setActiveTab(targetView);
    }
  }

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[var(--surface-canvas)] p-6">
        <div className="mx-auto max-w-6xl">
          <WorkspaceSkeleton />
        </div>
      </div>
    );
  }

  if (!authUser) {
    return (
      <AuthScreen
        onAuthenticated={handleAuthenticated}
        sessionExpired={sessionExpired}
        onDismissSessionExpired={() => setSessionExpired(false)}
      />
    );
  }

  return (
    <AppShell
      authUser={authUser}
      role={role}
      onSwitchDemoRole={(nextRole) => void handleSwitchDemoRole(nextRole)}
      onSignOut={() => void handleSignOut()}
      activeTab={activeTab}
      onChangeTab={setActiveTab}
      dashboard={dashboard}
      providersData={providersData}
      aiSettings={aiSettings}
      onOpenAIModal={() => setAIModalOpen(true)}
      onOpenChangePassword={() => setChangePasswordOpen(true)}
      unreadMessageCount={unreadMessageCount}
      unreadNotificationCount={unreadNotificationCount}
      onUnreadNotificationCountChange={setUnreadNotificationCount}
      onNavigateNotification={handleNavigateNotification}
    >
      {error && dashboard && (
        <InlineErrorAlert
          message={error}
          retryLabel={t.common.retry}
          onRetry={() => void loadWorkspace(role, selectedChildId)}
          dismissLabel={t.common.dismiss}
          onDismiss={() => setError(null)}
          className="mb-4"
        />
      )}

      {loading && !dashboard ? (
        <WorkspaceSkeleton />
      ) : error && !dashboard ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] p-6 text-center">
          <p className="text-sm text-[var(--tone-danger-ink)]">{error}</p>
          <button
            type="button"
            onClick={() => void loadWorkspace(role, selectedChildId)}
            className="k12-btn-primary rounded-xl px-4 py-2 text-sm font-medium text-white transition"
          >
            {t.common.retry}
          </button>
        </div>
      ) : dashboard ? (
        <ErrorBoundary
          key={`${role}-${activeTab}`}
          onReset={() => void loadWorkspace(role, selectedChildId)}
        >
          {role === "teacher" && (
            <TeacherWorkspace
              activeTab={activeTab}
              dashboard={dashboard}
              aiSettings={aiSettings}
              onRefresh={() => loadWorkspace("teacher")}
              onChangeTab={setActiveTab}
              onUnreadChange={setUnreadMessageCount}
            />
          )}
          {role === "student" && (
            <StudentWorkspace
              activeTab={activeTab}
              dashboard={dashboard}
              aiSettings={aiSettings}
              onRefresh={() => loadWorkspace("student")}
              onChangeTab={setActiveTab}
              pendingJoinCode={pendingJoinCode}
              onConsumeJoinCode={() => {
                setPendingJoinCode(null);
                try {
                  window.sessionStorage.removeItem("triedu:pendingJoinCode");
                  const url = new URL(window.location.href);
                  if (url.searchParams.has("joinCode")) {
                    url.searchParams.delete("joinCode");
                    window.history.replaceState({}, "", url.toString());
                  }
                } catch {
                  // ignore
                }
              }}
            />
          )}
          {role === "parent" && (
            <ParentWorkspace
              activeTab={activeTab}
              dashboard={dashboard}
              aiSettings={aiSettings}
              selectedChildId={selectedChildId}
              onSelectChild={(studentId) => setSelectedChildId(studentId)}
              onRefresh={(studentId) => loadWorkspace("parent", studentId ?? selectedChildId)}
              onChangeTab={setActiveTab}
              onUnreadChange={setUnreadMessageCount}
              unreadByChild={unreadByChild}
              onRefreshUnread={() => void refreshUnreadCount("parent")}
            />
          )}
        </ErrorBoundary>
      ) : null}

      {role === "teacher" && (
        <AIProviderModal
          open={aiModalOpen}
          onClose={() => setAIModalOpen(false)}
          providersData={providersData}
          aiSettings={aiSettings}
          onSaveSettings={handleSaveAISettings}
        />
      )}

      <ChangePasswordModal
        open={changePasswordOpen}
        onClose={() => setChangePasswordOpen(false)}
        authUser={authUser}
        onUserUpdated={(updatedUser) => {
          setAuthUser(updatedUser);
          void loadWorkspace(role, selectedChildId);
        }}
        onSignOut={() => void handleSignOut()}
      />

      <ReAuthModal
        open={reauthRequired}
        authUser={authUser}
        role={role}
        onReauthenticated={handleReauthenticated}
        onSwitchAccount={() => void handleSignOut()}
      />
    </AppShell>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <ConfirmProvider>
          <TriEduOSAppInner />
        </ConfirmProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}

export default App;
