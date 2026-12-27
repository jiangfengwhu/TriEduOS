import { AlertTriangle, CheckCircle2, Wifi, WifiOff, X } from "lucide-react";
import { MotionConfig } from "motion/react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type {
  AIProvidersResponse,
  AuthUser,
  ClientAISettings,
  NotificationItem,
  SavedAccountItem,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../shared/types";
import { ConfirmProvider, useConfirm } from "./components/ui/ConfirmDialog";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { InlineErrorAlert } from "./components/ui/InlineErrorAlert";
import { ContentFadeIn, WorkspaceSkeleton } from "./components/ui/Skeleton";
import { SonnerToaster } from "./components/ui/SonnerToaster";
import { SandboxProvider } from "./context/SandboxContext";
import { useNetworkStatus } from "./hooks/useNetworkStatus";
import { I18nProvider, useI18n } from "./i18n/context";
import {
  createDefaultAISettings,
  loadClientAISettings,
  saveClientAISettings,
} from "./lib/ai-settings";
import {
  broadcastAccountSyncEvent,
  subscribeAccountSync,
} from "./lib/account-sync";
import {
  clearSensitiveClientStorage,
  clearSensitiveClientStorageForUser,
} from "./lib/logout-cleanup";
import { cancelPendingChatDraftWrites } from "./lib/chat-draft-storage";
import { clearAllStoredTeacherClassIds } from "./components/teacher/useSelectedClassId";
import {
  ApiError,
  fetchAIProviders,
  fetchBadgeSummary,
  fetchOptionalSession,
  fetchSavedAccounts,
  fetchWorkspace,
  loginDemoAccount,
  logoutAccount,
  logoutAllAccounts,
  removeSavedAccount,
  setUnauthorizedHandler,
  startSandboxTour,
  switchSavedAccount,
} from "./lib/api";
import {
  getLocalizedErrorInfo,
  OPEN_AI_SETTINGS_EVENT,
  type AISettingsModalTab,
  type LocalizedErrorInfo,
} from "./lib/errors";
import { setErrorReporterContext } from "./lib/errorReporter";
import { setActiveFeatureFlagUserId } from "./lib/featureFlags";
import {
  clearInFlightRequests,
  isMessagingTabActiveForRole,
  mergeChildUnreadCounts,
  runInFlightDedup,
  shouldSkipDuplicateChildWorkspaceFetch,
  subscribeWindowResume,
} from "./lib/polling";
import {
  resolveNotificationNavigation,
  type NotificationNavigationTarget,
} from "./lib/notification-router";
import {
  clearPendingCodeFromBrowser,
  PENDING_JOIN_CODE_KEY,
  PENDING_LINK_CODE_KEY,
  readPendingLinkCodeFromStorage,
} from "./lib/invite-codes";
import type { GlobalSearchItem } from "./lib/search-api";
import {
  normalizeTabForRole,
  readCurrentWorkspaceUrl,
  syncWorkspaceUrl,
} from "./lib/url-routing";
import { isAbortError } from "./lib/useAsyncResource";
import {
  clearWorkspacePrefetch,
  invalidateParentChildHubPrefetch,
  invalidateStudentHubPrefetch,
  prefetchParentChildHub,
  prefetchStudentHub,
} from "./lib/workspace-prefetch";
import { InkProvider } from "./lib/ink";
import { ThemeProvider, useTheme } from "./theme/context";

export interface BadgeSummaryPollCallbacks {
  setUnreadNotificationCount: (count: number) => void;
  setUnreadAttendanceCount: (count: number) => void;
  setUnreadMessageCount: (count: number) => void;
  setUnreadByChild: (next: Record<string, number>) => void;
}

export function buildBadgeSummaryDedupKey(
  targetRole: WorkspaceRole,
  skipMessages: boolean,
): string {
  return `badge-summary:${targetRole}:${skipMessages ? "no-msg" : "all"}`;
}

export async function runBadgeSummarySync(params: {
  targetRole: WorkspaceRole;
  skipMessages: boolean;
  signal: AbortSignal;
  isCurrent: () => boolean;
  fetcher?: typeof fetchBadgeSummary;
  callbacks: BadgeSummaryPollCallbacks;
}): Promise<void> {
  const { targetRole, skipMessages, signal, isCurrent, callbacks } = params;
  const fetcher = params.fetcher ?? fetchBadgeSummary;
  const dedupKey = buildBadgeSummaryDedupKey(targetRole, skipMessages);

  const res = await runInFlightDedup(dedupKey, () => fetcher({ skipMessages }, signal));
  if (signal.aborted || !isCurrent()) return;

  callbacks.setUnreadNotificationCount(res.unreadNotifications ?? 0);

  if (targetRole === "parent") {
    callbacks.setUnreadAttendanceCount(res.unreadAnnouncements ?? 0);
    if (!skipMessages) {
      callbacks.setUnreadMessageCount(res.unreadMessages ?? 0);
      callbacks.setUnreadByChild(res.unreadByChild ?? {});
    }
  } else if (targetRole === "teacher") {
    callbacks.setUnreadAttendanceCount(0);
    if (!skipMessages) {
      callbacks.setUnreadMessageCount(res.unreadMessages ?? 0);
    }
  } else {
    callbacks.setUnreadMessageCount(0);
    callbacks.setUnreadAttendanceCount(0);
    callbacks.setUnreadByChild({});
  }
}

export function startBadgeSummaryPolling(params: {
  role: WorkspaceRole;
  skipMessages: boolean;
  refresh: (
    targetRole: WorkspaceRole,
    options?: { skipMessages?: boolean },
  ) => Promise<void> | void;
  abortCurrent: () => void;
  intervalMs?: number;
  resumeDebounceMs?: number;
}): () => void {
  const {
    role,
    skipMessages,
    refresh,
    abortCurrent,
    intervalMs = 30000,
    resumeDebounceMs = 1500,
  } = params;
  const pollOptions = { skipMessages };
  void refresh(role, pollOptions);

  const intervalId = window.setInterval(() => {
    if (document.hidden) return;
    void refresh(role, pollOptions);
  }, intervalMs);

  const unsubscribeResume = subscribeWindowResume(() => {
    void refresh(role, pollOptions);
  }, resumeDebounceMs);

  return () => {
    abortCurrent();
    clearInFlightRequests("badge-summary:");
    window.clearInterval(intervalId);
    unsubscribeResume();
  };
}

const LazyAuthScreen = lazy(() =>
  import("./components/AuthScreen").then((m) => ({ default: m.AuthScreen })),
);

export const loadGlobalAgentProviderChunk = () =>
  import("./agent/GlobalAgentProvider").then((m) => ({ default: m.GlobalAgentProvider }));
export const loadAppShellChunk = () =>
  import("./components/AppShell").then((m) => ({ default: m.AppShell }));
export const loadParentWorkbenchShellChunk = () =>
  import("./components/parent/ParentWorkbenchShell").then((m) => ({
    default: m.ParentWorkbenchShell,
  }));

export function preloadAuthenticatedShellChunks(): Promise<unknown> {
  return Promise.all([loadGlobalAgentProviderChunk(), loadAppShellChunk()]);
}

const LazyGlobalAgentProvider = lazy(loadGlobalAgentProviderChunk);
const LazyAppShell = lazy(loadAppShellChunk);
const LazyParentWorkbenchShell = lazy(loadParentWorkbenchShellChunk);

export const loadTeacherWorkspaceChunk = () =>
  import("./views/TeacherWorkspace").then((m) => ({ default: m.TeacherWorkspace }));
export const loadStudentWorkspaceChunk = () =>
  import("./views/StudentWorkspace").then((m) => ({ default: m.StudentWorkspace }));
export const loadParentWorkspaceChunk = () =>
  import("./views/ParentWorkspace").then((m) => ({ default: m.ParentWorkspace }));

export function preloadWorkspaceChunk(role: WorkspaceRole): Promise<unknown> {
  if (role === "student") return loadStudentWorkspaceChunk();
  if (role === "parent") return loadParentWorkspaceChunk();
  return loadTeacherWorkspaceChunk();
}

const LazyTeacherWorkspace = lazy(loadTeacherWorkspaceChunk);
const LazyStudentWorkspace = lazy(loadStudentWorkspaceChunk);
const LazyParentWorkspace = lazy(loadParentWorkspaceChunk);
const LazyAIProviderModal = lazy(() =>
  import("./components/AIProviderModal").then((m) => ({ default: m.AIProviderModal })),
);
const LazyChangePasswordModal = lazy(() =>
  import("./components/ChangePasswordModal").then((m) => ({ default: m.ChangePasswordModal })),
);
const LazyReAuthModal = lazy(() =>
  import("./components/ReAuthModal").then((m) => ({ default: m.ReAuthModal })),
);
const LazyAddAccountModal = lazy(() =>
  import("./components/AddAccountModal").then((m) => ({ default: m.AddAccountModal })),
);
const LazyParentLinkChildCard = lazy(() =>
  import("./components/parent/ParentLinkChildCard").then((m) => ({
    default: m.ParentLinkChildCard,
  })),
);

function toWorkspaceRole(role: AuthUser["role"]): WorkspaceRole {
  if (role === "student" || role === "parent") return role;
  return "teacher";
}

function TriEduOSAppInner() {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const tRef = useRef(t);
  tRef.current = t;
  const pickRef = useRef(pick);
  pickRef.current = pick;

  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [savedAccounts, setSavedAccounts] = useState<SavedAccountItem[]>([]);
  const [switchingUserId, setSwitchingUserId] = useState<string | null>(null);
  const [addAccountOpen, setAddAccountOpen] = useState<boolean>(false);
  const [reauthTargetAccount, setReauthTargetAccount] = useState<SavedAccountItem | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [sessionExpired, setSessionExpired] = useState<boolean>(false);
  const [reauthRequired, setReauthRequired] = useState<boolean>(false);
  const [sessionRestoredNotice, setSessionRestoredNotice] = useState<boolean>(false);
  const { isOnline, justReconnected } = useNetworkStatus();
  const initialUrlStateRef = useRef(readCurrentWorkspaceUrl());
  const [activeTab, setActiveTab] = useState<string>(
    () => initialUrlStateRef.current.tab || "overview",
  );
  const [selectedChildId, setSelectedChildId] = useState<string | undefined>(
    () => initialUrlStateRef.current.childId,
  );
  const [parentDrawerAction, setParentDrawerAction] = useState<{
    type: "bind" | "manage";
    seq: number;
  } | null>(null);
  const [activeEntityContext, setActiveEntityContext] = useState<{
    entityType?: string;
    entityId?: string;
    classId?: string;
    label?: string;
  } | null>(() => {
    const init = initialUrlStateRef.current;
    if (init.entityId || init.classId) {
      return {
        entityType: init.entityType,
        entityId: init.entityId,
        classId: init.classId,
      };
    }
    return null;
  });
  const skipNextUrlPushRef = useRef<boolean>(true);
  const [dashboard, setDashboard] = useState<WorkspaceDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<LocalizedErrorInfo | null>(null);

  const [providersData, setProvidersData] = useState<AIProvidersResponse | null>(null);
  const [aiSettings, setAISettings] = useState<ClientAISettings>(() => createDefaultAISettings());
  const [aiModalOpen, setAIModalOpen] = useState(false);
  const [aiModalInitialTab, setAIModalInitialTab] = useState<AISettingsModalTab>("school");
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);

  const handleOpenAIModal = useCallback((tab: AISettingsModalTab = "school") => {
    setAIModalInitialTab(tab);
    setAIModalOpen(true);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOpenAISettings = (event: Event) => {
      const customEvent = event as CustomEvent<{ tab?: AISettingsModalTab }>;
      const requestedTab = customEvent.detail?.tab === "personal" ? "personal" : "school";
      handleOpenAIModal(requestedTab);
    };
    window.addEventListener(OPEN_AI_SETTINGS_EVENT, onOpenAISettings);
    return () => window.removeEventListener(OPEN_AI_SETTINGS_EVENT, onOpenAISettings);
  }, [handleOpenAIModal]);
  const [unreadMessageCount, setUnreadMessageCount] = useState<number>(0);
  const [unreadAttendanceCount, setUnreadAttendanceCount] = useState<number>(0);
  const [unreadNotificationCount, setUnreadNotificationCount] = useState<number>(0);
  const [unreadByChild, setUnreadByChild] = useState<Record<string, number>>({});
  const [notificationFocus, setNotificationFocus] = useState<
    (NotificationNavigationTarget & { seq: number }) | null
  >(null);
  const [pendingJoinCode, setPendingJoinCode] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get("joinCode")?.trim();
      if (fromUrl) {
        window.sessionStorage.setItem(PENDING_JOIN_CODE_KEY, fromUrl);
        return fromUrl;
      }
      return window.sessionStorage.getItem(PENDING_JOIN_CODE_KEY);
    } catch {
      return null;
    }
  });
  const [pendingLinkCode, setPendingLinkCode] = useState<string | null>(() =>
    readPendingLinkCodeFromStorage(),
  );

  const clearPendingJoinCode = useCallback(() => {
    setPendingJoinCode(null);
    clearPendingCodeFromBrowser("join");
  }, []);

  const clearPendingLinkCode = useCallback(() => {
    setPendingLinkCode(null);
    clearPendingCodeFromBrowser("link");
  }, []);

  const workspaceAbortRef = useRef<AbortController | null>(null);
  const unreadAbortRef = useRef<AbortController | null>(null);
  const workspaceSeqRef = useRef(0);
  const unreadSeqRef = useRef(0);
  const syncedChildIdRef = useRef<string | null>(null);
  const unreadByChildRef = useRef<Record<string, number>>({});
  unreadByChildRef.current = unreadByChild;
  const authUserRef = useRef<AuthUser | null>(null);
  authUserRef.current = authUser;

  const role: WorkspaceRole = authUser ? toWorkspaceRole(authUser.role) : "teacher";
  const isMessagingTabActive = isMessagingTabActiveForRole(role, activeTab);

  // Sync semantic role theme on document root
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.role = role;
    }
  }, [role]);

  // Sync active user ID to per-user feature flag store
  useEffect(() => {
    setActiveFeatureFlagUserId(authUser?.id ?? null);
  }, [authUser?.id]);

  // Sync non-sensitive observability context (role, activeTab, route, locale — never PII/tokens)
  useEffect(() => {
    setErrorReporterContext({
      role: authUser ? authUser.role : "anonymous",
      activeTab,
      route: typeof window !== "undefined" ? window.location.pathname : "/",
      locale,
      authenticated: Boolean(authUser),
    });
  }, [authUser, activeTab, locale]);

  // 双向同步工作台状态至浏览器 URL（仅在已登录状态下写入，未登录时保留原始深链待登录后恢复）
  useEffect(() => {
    if (!authUser) return;
    const safeTab = normalizeTabForRole(role, activeTab);
    if (safeTab !== activeTab) {
      setActiveTab(safeTab);
      return;
    }
    const mode = skipNextUrlPushRef.current ? "replace" : "push";
    skipNextUrlPushRef.current = false;
    syncWorkspaceUrl(
      {
        role,
        tab: safeTab,
        childId: role === "parent" ? selectedChildId : undefined,
        classId: activeEntityContext?.classId,
        entityType: activeEntityContext?.entityType,
        entityId: activeEntityContext?.entityId,
      },
      mode,
    );
  }, [authUser, role, activeTab, selectedChildId, activeEntityContext]);

  // 监听浏览器前进/后退（popstate），准确还原视图页签、孩子与实体深链上下文
  useEffect(() => {
    if (!authUser || typeof window === "undefined") return;
    function handlePopState() {
      const parsed = readCurrentWorkspaceUrl();
      skipNextUrlPushRef.current = true;
      const nextTab = normalizeTabForRole(role, parsed.tab);
      setActiveTab(nextTab);
      if (role === "parent") {
        setSelectedChildId(parsed.childId);
      }
      if (parsed.entityId || parsed.classId) {
        setActiveEntityContext({
          entityType: parsed.entityType,
          entityId: parsed.entityId,
          classId: parsed.classId,
        });
        if (parsed.entityId) {
          setNotificationFocus({
            tab: nextTab,
            targetEntityId: parsed.entityId,
            childStudentId: role === "parent" ? (parsed.childId ?? null) : null,
            category: null,
            seq: Date.now(),
          });
        }
      } else {
        setActiveEntityContext(null);
      }
    }
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [authUser, role]);

  // Global 401 handler -> open in-place ReAuthModal preserving mounted workspace & drafts
  useEffect(() => {
    setUnauthorizedHandler(() => {
      workspaceAbortRef.current?.abort();
      unreadAbortRef.current?.abort();
      clearInFlightRequests();
      clearWorkspacePrefetch();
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

  const loadWorkspace = useCallback(async (targetRole: WorkspaceRole, studentId?: string) => {
    workspaceAbortRef.current?.abort();
    const controller = new AbortController();
    workspaceAbortRef.current = controller;
    const seq = ++workspaceSeqRef.current;

    void preloadWorkspaceChunk(targetRole);
    const activeUserId = authUserRef.current?.id;
    if (activeUserId) {
      if (targetRole === "student") {
        void prefetchStudentHub(activeUserId).catch(() => {
          // Handled when StudentWorkspace consumes or retries loadHub
        });
      } else if (targetRole === "parent" && studentId) {
        void prefetchParentChildHub(activeUserId, studentId).catch(() => {
          // Handled when ParentWorkspace consumes or retries loadChildHub
        });
      }
    }

    setLoading(true);
    setError(null);
    try {
      const data = await fetchWorkspace(targetRole, studentId, controller.signal);
      if (seq !== workspaceSeqRef.current || controller.signal.aborted) return;
      if (targetRole === "parent") {
        const resolvedChildId =
          studentId ?? data.childSummary?.studentId ?? data.linkedChildren?.[0]?.studentId ?? null;
        if (activeUserId && resolvedChildId && resolvedChildId !== studentId) {
          void prefetchParentChildHub(activeUserId, resolvedChildId).catch(() => {
            // Handled when ParentWorkspace consumes or retries loadChildHub
          });
        }
        syncedChildIdRef.current = resolvedChildId;
        if (data.childSummary && !studentId) {
          setSelectedChildId(data.childSummary.studentId);
        }
      }
      setDashboard(data);
    } catch (err) {
      if (isAbortError(err) || seq !== workspaceSeqRef.current) return;
      setError(getLocalizedErrorInfo(err, tRef.current, tRef.current.common.loadFailed));
    } finally {
      if (seq === workspaceSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  const refreshSavedAccounts = useCallback(async () => {
    try {
      const res = await fetchSavedAccounts();
      setSavedAccounts(res.accounts ?? []);
    } catch {
      // Non-fatal: fallback renders current authUser
    }
  }, []);

  // Bootstrap session on initial load without triggering 401 console errors when unauthenticated
  useEffect(() => {
    void fetchOptionalSession()
      .then((res) => {
        if (res.authenticated && res.user) {
          const targetRole = toWorkspaceRole(res.user.role);
          const parsedUrl = readCurrentWorkspaceUrl();
          const roleMatchesUrl = !parsedUrl.roleHint || parsedUrl.roleHint === targetRole;
          const restoredTab = roleMatchesUrl
            ? normalizeTabForRole(targetRole, parsedUrl.tab)
            : "overview";
          skipNextUrlPushRef.current = true;
          setActiveTab(restoredTab);
          if (targetRole === "parent" && roleMatchesUrl && parsedUrl.childId) {
            setSelectedChildId(parsedUrl.childId);
          } else {
            setSelectedChildId(undefined);
          }
          if (roleMatchesUrl && (parsedUrl.entityId || parsedUrl.classId)) {
            setActiveEntityContext({
              entityType: parsedUrl.entityType,
              entityId: parsedUrl.entityId,
              classId: parsedUrl.classId,
            });
            if (parsedUrl.entityId) {
              setNotificationFocus({
                tab: restoredTab,
                targetEntityId: parsedUrl.entityId,
                childStudentId: targetRole === "parent" ? (parsedUrl.childId ?? null) : null,
                category: null,
                seq: Date.now(),
              });
            }
          } else {
            setActiveEntityContext(null);
          }
          void preloadAuthenticatedShellChunks();
          void preloadWorkspaceChunk(targetRole);
          if (targetRole === "student") {
            void prefetchStudentHub(res.user.id).catch(() => {
              // Handled when StudentWorkspace consumes or retries loadHub
            });
          }
          setAISettings(loadClientAISettings(res.user.id));
          setAuthUser(res.user);
          void refreshSavedAccounts();
        } else {
          setAuthUser(null);
          setSavedAccounts([]);
        }
      })
      .catch(() => {
        setAuthUser(null);
        setSavedAccounts([]);
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, [refreshSavedAccounts]);

  // Load workspace whenever authenticated user ID or selected child changes
  const authUserId = authUser?.id ?? null;
  const authUserRole = authUser?.role ?? null;
  useEffect(() => {
    if (!authUserId || !authUserRole) {
      workspaceAbortRef.current?.abort();
      syncedChildIdRef.current = null;
      setDashboard(null);
      return;
    }
    const targetRole = toWorkspaceRole(authUserRole);
    if (
      shouldSkipDuplicateChildWorkspaceFetch(
        targetRole,
        selectedChildId,
        syncedChildIdRef.current,
      )
    ) {
      return;
    }
    void loadWorkspace(targetRole, targetRole === "parent" ? selectedChildId : undefined);
    return () => {
      workspaceAbortRef.current?.abort();
    };
  }, [authUserId, authUserRole, selectedChildId, loadWorkspace]);

  // Load & sync unread notifications (all roles), parent unacknowledged announcements,
  // and home-school message badge (parent & teacher) via a single lightweight endpoint.
  const refreshUnreadCount = useCallback(
    async (targetRole: WorkspaceRole, options?: { skipMessages?: boolean }) => {
      if (unreadAbortRef.current && !unreadAbortRef.current.signal.aborted) {
        unreadAbortRef.current.abort();
        clearInFlightRequests("badge-summary:");
      }
      const controller = new AbortController();
      unreadAbortRef.current = controller;
      const seq = ++unreadSeqRef.current;
      const skipMessages = options?.skipMessages ?? false;

      try {
        await runBadgeSummarySync({
          targetRole,
          skipMessages,
          signal: controller.signal,
          isCurrent: () => seq === unreadSeqRef.current,
          callbacks: {
            setUnreadNotificationCount,
            setUnreadAttendanceCount,
            setUnreadMessageCount,
            setUnreadByChild: (nextByChild) => {
              unreadByChildRef.current = nextByChild;
              setUnreadByChild(nextByChild);
            },
          },
        });
      } catch {
        // Ignore transient unread polling errors
      } finally {
        if (unreadAbortRef.current === controller) {
          unreadAbortRef.current = null;
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!authUser || reauthRequired) {
      unreadAbortRef.current?.abort();
      clearInFlightRequests();
      if (!authUser) {
        setUnreadMessageCount(0);
        setUnreadAttendanceCount(0);
        setUnreadNotificationCount(0);
        unreadByChildRef.current = {};
        setUnreadByChild({});
      }
      return;
    }

    // Keep notification bell & parent unacknowledged announcement polling active even on
    // messaging tabs; only skip message-thread counting when the messaging panel syncs live.
    return startBadgeSummaryPolling({
      role,
      skipMessages: isMessagingTabActive,
      refresh: refreshUnreadCount,
      abortCurrent: () => {
        unreadAbortRef.current?.abort();
      },
    });
  }, [authUser, reauthRequired, role, isMessagingTabActive, refreshUnreadCount]);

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

  const handleParentChildUnreadChange = useCallback((studentId: string, childUnread: number) => {
    const merged = mergeChildUnreadCounts(unreadByChildRef.current, studentId, childUnread);
    unreadByChildRef.current = merged.unreadByChild;
    setUnreadByChild(merged.unreadByChild);
    setUnreadMessageCount(merged.totalUnread);
  }, []);

  function handleSaveAISettings(next: ClientAISettings) {
    setAISettings(next);
    saveClientAISettings(next, authUser?.id);
  }

  const resetLocalSignOutState = useCallback(
    (options?: {
      preserveInviteCodes?: boolean;
      savedJoinCode?: string | null;
      savedLinkCode?: string | null;
      clearStorage?: boolean;
    }) => {
      workspaceAbortRef.current?.abort();
      unreadAbortRef.current?.abort();
      clearInFlightRequests();
      clearWorkspacePrefetch();
      syncedChildIdRef.current = null;
      if (options?.clearStorage !== false) {
        clearSensitiveClientStorage();
        clearAllStoredTeacherClassIds();
      }
      setAISettings(createDefaultAISettings());
      if (options?.preserveInviteCodes) {
        try {
          if (options.savedJoinCode) {
            window.sessionStorage.setItem(PENDING_JOIN_CODE_KEY, options.savedJoinCode);
          }
          if (options.savedLinkCode) {
            window.sessionStorage.setItem(PENDING_LINK_CODE_KEY, options.savedLinkCode);
          }
        } catch {
          // ignore storage errors
        }
        setPendingJoinCode(options.savedJoinCode ?? null);
        setPendingLinkCode(options.savedLinkCode ?? null);
      } else {
        clearPendingJoinCode();
        clearPendingLinkCode();
      }
      setAuthUser(null);
      setSavedAccounts([]);
      setDashboard(null);
      setProvidersData(null);
      setSelectedChildId(undefined);
      setActiveTab("overview");
      setActiveEntityContext(null);
      setSessionExpired(false);
      setReauthRequired(false);
      setSessionRestoredNotice(false);
      setAIModalOpen(false);
      setChangePasswordOpen(false);
      setAddAccountOpen(false);
      setReauthTargetAccount(null);
      setUnreadMessageCount(0);
      setUnreadAttendanceCount(0);
      setUnreadNotificationCount(0);
      setNotificationFocus(null);
      unreadByChildRef.current = {};
      setUnreadByChild({});
      setError(null);
    },
    [clearPendingJoinCode, clearPendingLinkCode],
  );

  const handleAuthenticated = useCallback(
    (
      user: AuthUser,
      options?: {
        resetUrl?: boolean;
        fromSync?: boolean;
        accounts?: SavedAccountItem[];
        broadcastType?: "ACCOUNT_SWITCHED" | "ACCOUNT_ADDED";
      },
    ) => {
      workspaceAbortRef.current?.abort();
      unreadAbortRef.current?.abort();
      clearInFlightRequests();
      clearWorkspacePrefetch();
      syncedChildIdRef.current = null;
      if (authUserRef.current && authUserRef.current.id !== user.id) {
        clearAllStoredTeacherClassIds();
      }
      const targetRole = toWorkspaceRole(user.role);
      void preloadAuthenticatedShellChunks();
      void preloadWorkspaceChunk(targetRole);
      if (targetRole === "student") {
        void prefetchStudentHub(user.id).catch(() => {
          // Handled when StudentWorkspace consumes or retries loadHub
        });
      }
      setAISettings(loadClientAISettings(user.id));
      setSessionExpired(false);
      setReauthRequired(false);
      setSessionRestoredNotice(false);
      setAIModalOpen(false);
      setChangePasswordOpen(false);
      setAddAccountOpen(false);
      setReauthTargetAccount(null);
      setProvidersData(null);
      setUnreadMessageCount(0);
      setUnreadAttendanceCount(0);
      setUnreadNotificationCount(0);
      unreadByChildRef.current = {};
      setUnreadByChild({});
      setError(null);
      setAuthUser(user);

      if (options?.accounts) {
        setSavedAccounts(options.accounts);
      } else {
        void refreshSavedAccounts();
      }

      if (!options?.fromSync) {
        broadcastAccountSyncEvent({
          type: options?.broadcastType ?? "ACCOUNT_SWITCHED",
          activeUserId: user.id,
        });
      }

      // 登录后恢复未登录拦截前的深链（若角色匹配）；切换账号/演示角色时重置回目标角色默认总览
      const parsedUrl = options?.resetUrl ? {} : readCurrentWorkspaceUrl();
      const roleMatchesUrl =
        !options?.resetUrl && (!parsedUrl.roleHint || parsedUrl.roleHint === targetRole);
      const nextTab = roleMatchesUrl
        ? normalizeTabForRole(targetRole, parsedUrl.tab)
        : "overview";
      skipNextUrlPushRef.current = true;
      setActiveTab(nextTab);
      setSelectedChildId(
        targetRole === "parent" && roleMatchesUrl ? parsedUrl.childId : undefined,
      );
      if (roleMatchesUrl && (parsedUrl.entityId || parsedUrl.classId)) {
        setActiveEntityContext({
          entityType: parsedUrl.entityType,
          entityId: parsedUrl.entityId,
          classId: parsedUrl.classId,
        });
        if (parsedUrl.entityId) {
          setNotificationFocus({
            tab: nextTab,
            targetEntityId: parsedUrl.entityId,
            childStudentId: targetRole === "parent" ? (parsedUrl.childId ?? null) : null,
            category: null,
            seq: Date.now(),
          });
        }
      } else {
        setActiveEntityContext(null);
        setNotificationFocus(null);
      }
      setDashboard(null);
    },
    [refreshSavedAccounts],
  );

  // Cross-tab account synchronization: keep all same-origin tabs aligned on switch/add/remove/logout
  useEffect(() => {
    return subscribeAccountSync((msg) => {
      if (msg.type === "ACCOUNT_REMOVED" && msg.removedUserId) {
        clearSensitiveClientStorageForUser(msg.removedUserId);
      } else if (msg.type === "SIGNED_OUT") {
        cancelPendingChatDraftWrites();
        clearSensitiveClientStorage({ localStorage: null });
      }
      void fetchOptionalSession()
        .then((sessionRes) => {
          if (!sessionRes.authenticated || !sessionRes.user) {
            if (authUserRef.current) {
              resetLocalSignOutState({ clearStorage: false });
              toast.info(tRef.current.auth.signedOutFromOtherTabToast);
            } else {
              setSavedAccounts([]);
            }
            return;
          }
          const serverUser = sessionRes.user;
          if (!authUserRef.current || authUserRef.current.id !== serverUser.id) {
            handleAuthenticated(serverUser, { resetUrl: true, fromSync: true });
            const nextName =
              pickRef.current(serverUser.displayName, serverUser.displayNameEn) ||
              serverUser.email;
            toast.info(
              tRef.current.auth.switchedFromOtherTabToast.replace("{name}", nextName),
            );
            return;
          }
          if (msg.type === "ACCOUNT_REMOVED" || msg.type === "ACCOUNT_ADDED") {
            void refreshSavedAccounts();
          }
        })
        .catch(() => {
          // Ignore transient network errors during background tab sync
        });
    });
  }, [handleAuthenticated, refreshSavedAccounts, resetLocalSignOutState]);

  function handleReauthenticated(user: AuthUser) {
    clearInFlightRequests();
    setReauthRequired(false);
    setSessionExpired(false);
    setError(null);
    void refreshSavedAccounts();
    // Keep same-account workspace mounted without clearing dashboard or activeTab
    if (authUser && user.id === authUser.id) {
      setSessionRestoredNotice(true);
      return;
    }
    setSessionRestoredNotice(false);
    handleAuthenticated(user, { resetUrl: true });
  }

  useEffect(() => {
    if (!sessionRestoredNotice) return;
    const timer = window.setTimeout(() => {
      setSessionRestoredNotice(false);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [sessionRestoredNotice]);

  async function handleSwitchDemoRole(nextRole: WorkspaceRole) {
    setError(null);
    try {
      const res = authUser?.isSandbox
        ? await startSandboxTour(nextRole)
        : await loginDemoAccount(nextRole);
      handleAuthenticated(res.user, { resetUrl: true });
    } catch (err) {
      setError(getLocalizedErrorInfo(err, t, t.common.actionFailed));
    }
  }

  async function handleSwitchSavedAccount(account: SavedAccountItem) {
    if (account.isCurrent || switchingUserId) return;
    if (account.status === "expired") {
      setReauthTargetAccount(account);
      setAddAccountOpen(true);
      return;
    }
    setSwitchingUserId(account.userId);
    setError(null);
    try {
      const res = await switchSavedAccount(account.userId);
      handleAuthenticated(res.user, {
        resetUrl: true,
        accounts: res.accounts,
        broadcastType: "ACCOUNT_SWITCHED",
      });
      const nextName = pick(res.user.displayName, res.user.displayNameEn) || res.user.email;
      toast.success(t.auth.switchedAccountToast.replace("{name}", nextName));
    } catch (err) {
      if (err instanceof ApiError && err.code === "ACCOUNT_SESSION_EXPIRED") {
        void refreshSavedAccounts();
        const details = err.details ?? {};
        setReauthTargetAccount({
          ...account,
          email: typeof details.email === "string" ? details.email : account.email,
          displayName:
            typeof details.displayName === "string"
              ? details.displayName
              : account.displayName,
          displayNameEn:
            typeof details.displayNameEn === "string"
              ? details.displayNameEn
              : account.displayNameEn,
          status: "expired",
        });
        setAddAccountOpen(true);
      } else {
        setError(getLocalizedErrorInfo(err, t, t.common.actionFailed));
      }
    } finally {
      setSwitchingUserId(null);
    }
  }

  async function handleRemoveSavedAccount(account: SavedAccountItem) {
    if (switchingUserId) return;
    setSwitchingUserId(account.userId);
    const departingStudentIds = account.isCurrent
      ? dashboard?.linkedChildren?.map((c) => c.studentId)
      : undefined;
    try {
      const res = await removeSavedAccount(account.userId);
      const removedName = pick(account.displayName, account.displayNameEn) || account.email;
      if (account.isCurrent) {
        if (res.switchedToUser) {
          clearSensitiveClientStorageForUser(account.userId, {
            studentIds: departingStudentIds,
          });
          handleAuthenticated(res.switchedToUser, {
            resetUrl: true,
            fromSync: true,
            accounts: res.accounts,
          });
          broadcastAccountSyncEvent({
            type: "ACCOUNT_REMOVED",
            activeUserId: res.switchedToUser.id,
            removedUserId: account.userId,
          });
        } else {
          resetLocalSignOutState();
          broadcastAccountSyncEvent({ type: "SIGNED_OUT", activeUserId: null });
        }
      } else {
        clearSensitiveClientStorageForUser(account.userId);
        if (res.accounts) {
          setSavedAccounts(res.accounts);
        } else {
          void refreshSavedAccounts();
        }
        broadcastAccountSyncEvent({
          type: "ACCOUNT_REMOVED",
          activeUserId: authUserRef.current?.id ?? null,
          removedUserId: account.userId,
        });
      }
      toast.success(t.auth.removedAccountToast.replace("{name}", removedName));
    } catch (err) {
      setError(getLocalizedErrorInfo(err, t, t.common.actionFailed));
    } finally {
      setSwitchingUserId(null);
    }
  }

  function handleOpenAddAccount() {
    setReauthTargetAccount(null);
    setAddAccountOpen(true);
  }

  function handleAccountAdded(user: AuthUser) {
    handleAuthenticated(user, { resetUrl: true, broadcastType: "ACCOUNT_ADDED" });
    const nextName = pick(user.displayName, user.displayNameEn) || user.email;
    toast.success(t.auth.switchedAccountToast.replace("{name}", nextName));
  }

  async function handleSignOut(options?: { preserveInviteCodes?: boolean }) {
    const preserveInviteCodes = Boolean(options?.preserveInviteCodes);
    const savedJoinCode = preserveInviteCodes ? pendingJoinCode : null;
    const savedLinkCode = preserveInviteCodes ? pendingLinkCode : null;
    const shouldAutoSwitch = !preserveInviteCodes && savedAccounts.length > 1;
    const departingUserId = authUserRef.current?.id;
    const departingStudentIds = dashboard?.linkedChildren?.map((c) => c.studentId);

    workspaceAbortRef.current?.abort();
    unreadAbortRef.current?.abort();
    clearInFlightRequests();
    clearWorkspacePrefetch();
    syncedChildIdRef.current = null;
    try {
      const res = await logoutAccount({ autoSwitch: shouldAutoSwitch });
      if (shouldAutoSwitch && res.nextUser) {
        if (departingUserId) {
          clearSensitiveClientStorageForUser(departingUserId, {
            studentIds: departingStudentIds,
          });
        }
        handleAuthenticated(res.nextUser, {
          resetUrl: true,
          accounts: res.accounts,
          broadcastType: "ACCOUNT_SWITCHED",
        });
        const nextName =
          pick(res.nextUser.displayName, res.nextUser.displayNameEn) || res.nextUser.email;
        toast.success(t.auth.switchedAccountToast.replace("{name}", nextName));
        return;
      }
    } catch {
      // Ignore network errors on logout
    }
    resetLocalSignOutState({
      preserveInviteCodes,
      savedJoinCode,
      savedLinkCode,
      clearStorage: true,
    });
    broadcastAccountSyncEvent({ type: "SIGNED_OUT", activeUserId: null });
  }

  async function handleSignOutAll() {
    const confirmed = await confirm({
      title: t.auth.signOutAllConfirmTitle,
      description: t.auth.signOutAllConfirmDesc,
      confirmLabel: t.auth.signOutAllAccounts,
      cancelLabel: t.auth.addAccountCancel,
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await logoutAllAccounts();
    } catch {
      // Ignore network errors on logout-all
    }
    resetLocalSignOutState({ clearStorage: true });
    broadcastAccountSyncEvent({ type: "SIGNED_OUT", activeUserId: null });
  }

  const handleChangeTab = useCallback((nextTab: string) => {
    const safeTab = normalizeTabForRole(role, nextTab);
    setActiveTab(safeTab);
    setActiveEntityContext(null);
  }, [role]);

  const handleSelectSearchResult = useCallback(
    (item: GlobalSearchItem) => {
      const targetTab = normalizeTabForRole(role, item.targetTab);
      if (role === "parent" && item.childStudentId) {
        setSelectedChildId(item.childStudentId);
      }
      setActiveTab(targetTab);
      const displayTitle =
        locale === "en" && item.titleEn ? item.titleEn : item.title;
      setActiveEntityContext({
        entityType: item.entityType,
        entityId: item.id,
        classId: item.classId,
        label: displayTitle,
      });
      if (item.id) {
        setNotificationFocus({
          tab: targetTab,
          targetEntityId: item.id,
          childStudentId: role === "parent" ? (item.childStudentId ?? null) : null,
          category: null,
          seq: Date.now(),
        });
      }
    },
    [role, locale],
  );

  function handleNavigateNotification(
    targetView: string | null,
    childStudentId?: string | null,
    item?: NotificationItem,
  ) {
    if (targetView === "ai_assistant") return;
    const nav = resolveNotificationNavigation(role, targetView, childStudentId, item, {
      userId: authUser?.id,
    });
    if (role === "parent" && nav.childStudentId) {
      setSelectedChildId(nav.childStudentId);
    }
    setActiveTab(nav.tab);
    if (nav.targetEntityId || nav.classesSubtab) {
      setNotificationFocus({ ...nav, seq: Date.now() });
      setActiveEntityContext(
        nav.targetEntityId
          ? {
              entityType: nav.category ?? undefined,
              entityId: nav.targetEntityId,
            }
          : null,
      );
    } else {
      setActiveEntityContext(null);
    }
  }

  const networkBanner =
    !isOnline || justReconnected ? (
      <div
        role="status"
        aria-live="polite"
        data-testid={isOnline ? "network-reconnected-banner" : "network-offline-banner"}
        className={`flex items-center justify-center gap-2 border-b px-4 py-2 text-xs font-medium ${
          isOnline
            ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
            : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
        }`}
      >
        {isOnline ? (
          <Wifi className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{isOnline ? t.network.reconnectedBanner : t.network.offlineBanner}</span>
      </div>
    ) : null;

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[var(--surface-canvas)]">
        {networkBanner}
        <div className="p-6">
          <div className="mx-auto max-w-6xl">
            <WorkspaceSkeleton />
          </div>
        </div>
      </div>
    );
  }

  if (!authUser) {
    return (
      <ErrorBoundary>
        {networkBanner}
        <Suspense
          fallback={
            <div className="min-h-screen bg-[var(--surface-canvas)] p-6">
              <div className="mx-auto max-w-6xl">
                <WorkspaceSkeleton />
              </div>
            </div>
          }
        >
          <LazyAuthScreen
            onAuthenticated={handleAuthenticated}
            sessionExpired={sessionExpired}
            onDismissSessionExpired={() => setSessionExpired(false)}
            pendingJoinCode={pendingJoinCode}
            pendingLinkCode={pendingLinkCode}
            onClearInviteCode={() => {
              clearPendingJoinCode();
              clearPendingLinkCode();
            }}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const shellSharedProps = {
    authUser,
    role,
    onSwitchDemoRole: (nextRole: WorkspaceRole) => void handleSwitchDemoRole(nextRole),
    onUpgradeFromSandbox: () => void handleSignOut(),
    onSignOut: () => void handleSignOut(),
    onSignOutAll: () => void handleSignOutAll(),
    savedAccounts,
    switchingUserId,
    onSwitchAccount: (acc: SavedAccountItem) => void handleSwitchSavedAccount(acc),
    onAddAccount: handleOpenAddAccount,
    onRemoveAccount: (acc: SavedAccountItem) => void handleRemoveSavedAccount(acc),
    activeTab,
    onChangeTab: handleChangeTab,
    dashboard,
    providersData,
    aiSettings,
    onOpenAIModal: () => handleOpenAIModal("school"),
    onOpenChangePassword: () => setChangePasswordOpen(true),
    unreadMessageCount,
    unreadAttendanceCount,
    unreadNotificationCount,
    onUnreadNotificationCountChange: setUnreadNotificationCount,
    onNavigateNotification: handleNavigateNotification,
    selectedChildId,
    activeEntityLabel: activeEntityContext?.label ?? null,
    onClearEntityFocus: () => {
      setActiveEntityContext(null);
      setNotificationFocus(null);
    },
    onSelectSearchResult: handleSelectSearchResult,
  };

  const workspaceBody = (
    <>
      {((pendingJoinCode && role !== "student") || (pendingLinkCode && role !== "parent")) && (
        <div
          role="alert"
          data-testid="invite-role-mismatch-banner"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3 text-xs text-[var(--tone-warning-ink)]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-0.5">
              <p className="font-semibold">
                {pendingJoinCode && role !== "student"
                  ? t.auth.roleMismatchJoinBanner
                  : t.auth.roleMismatchLinkBanner}
              </p>
              <p className="font-mono text-xs opacity-85">
                {pendingJoinCode && role !== "student" ? pendingJoinCode : pendingLinkCode}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSignOut({ preserveInviteCodes: true })}
              className="rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {t.auth.roleMismatchSwitchAccountBtn}
            </button>
            <button
              type="button"
              onClick={() => {
                if (pendingJoinCode && role !== "student") {
                  clearPendingJoinCode();
                } else {
                  clearPendingLinkCode();
                }
              }}
              className="rounded-lg border border-[var(--tone-warning-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] transition hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {t.auth.roleMismatchDismissBtn}
            </button>
          </div>
        </div>
      )}

      {sessionRestoredNotice && (
        <div
          role="status"
          aria-live="polite"
          data-testid="session-restored-banner"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-4 py-2.5 text-xs font-medium text-[var(--tone-success-ink)]"
        >
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{t.auth.reauthRestoredBanner}</span>
          </span>
          <button
            type="button"
            onClick={() => setSessionRestoredNotice(false)}
            aria-label={t.network.dismissBtn}
            className="rounded-lg p-1 text-current opacity-80 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {error && dashboard && (
        <InlineErrorAlert
          message={error.message}
          requestId={error.requestId}
          errorCode={error.code}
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
          <InlineErrorAlert
            message={error.message}
            requestId={error.requestId}
            errorCode={error.code}
            retryLabel={t.common.retry}
            onRetry={() => void loadWorkspace(role, selectedChildId)}
            className="w-full max-w-xl text-left"
          />
        </div>
      ) : dashboard ? (
        <ErrorBoundary
          key={`${role}-${authUser.id}`}
          resetKeys={[locale, activeTab, role, authUser.id]}
          onReset={() => void loadWorkspace(role, selectedChildId)}
        >
          <Suspense fallback={<WorkspaceSkeleton />}>
            <ContentFadeIn>
            {role === "teacher" && (
              <LazyTeacherWorkspace
                activeTab={activeTab}
                dashboard={dashboard}
                authUserRole={authUser.role}
                aiSettings={aiSettings}
                onSaveAISettings={handleSaveAISettings}
                onOpenAIModal={() => handleOpenAIModal("school")}
                onRefresh={() => loadWorkspace("teacher")}
                onChangeTab={handleChangeTab}
                onUnreadChange={setUnreadMessageCount}
                notificationFocus={notificationFocus}
                onConsumeNotificationFocus={() => setNotificationFocus(null)}
              />
            )}
            {role === "student" && (
              <LazyStudentWorkspace
                activeTab={activeTab}
                dashboard={dashboard}
                aiSettings={aiSettings}
                onRefresh={() => {
                  invalidateStudentHubPrefetch(authUser.id);
                  return loadWorkspace("student");
                }}
                onChangeTab={handleChangeTab}
                pendingJoinCode={pendingJoinCode}
                onConsumeJoinCode={clearPendingJoinCode}
              />
            )}
            {role === "parent" && (
              <div className="space-y-4">
                {pendingLinkCode && (dashboard.linkedChildren?.length ?? 0) > 0 && (
                  <Suspense fallback={null}>
                    <LazyParentLinkChildCard
                      initialLinkCode={pendingLinkCode}
                      onConsumeLinkCode={clearPendingLinkCode}
                      onChildLinked={() => {
                        clearPendingLinkCode();
                        invalidateParentChildHubPrefetch(authUser.id, selectedChildId);
                        void loadWorkspace("parent", selectedChildId);
                      }}
                      compact
                    />
                  </Suspense>
                )}
                <LazyParentWorkspace
                  activeTab={activeTab}
                  dashboard={dashboard}
                  aiSettings={aiSettings}
                  selectedChildId={selectedChildId}
                  onSelectChild={(studentId) => setSelectedChildId(studentId)}
                  onRefresh={(studentId) => {
                    const targetChildId = studentId ?? selectedChildId;
                    invalidateParentChildHubPrefetch(authUser.id, targetChildId);
                    return loadWorkspace("parent", targetChildId);
                  }}
                  onChangeTab={handleChangeTab}
                  onUnreadChange={setUnreadMessageCount}
                  onChildUnreadChange={handleParentChildUnreadChange}
                  unreadByChild={unreadByChild}
                  onRefreshUnread={() => void refreshUnreadCount("parent")}
                  notificationFocus={notificationFocus}
                  onConsumeNotificationFocus={() => setNotificationFocus(null)}
                  externalDrawerAction={parentDrawerAction}
                  onConsumeExternalDrawerAction={() => setParentDrawerAction(null)}
                />
              </div>
            )}
            </ContentFadeIn>
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {aiModalOpen && (
        <ErrorBoundary
          resetKeys={[aiModalOpen, locale]}
          title={locale === "en" ? "AI Settings dialog failed to load" : "AI 模型配置弹窗加载失败"}
          description={
            locale === "en"
              ? "This dialog encountered an error and was safely isolated. Your workspace remains active."
              : "已隔离本次弹窗异常，主工作台不受影响。您可以关闭弹窗后重试。"
          }
          retryLabel={locale === "en" ? "Close Dialog" : "关闭弹窗"}
          onReset={() => setAIModalOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyAIProviderModal
              open={aiModalOpen}
              onClose={() => setAIModalOpen(false)}
              providersData={providersData}
              aiSettings={aiSettings}
              onSaveSettings={handleSaveAISettings}
              initialTab={aiModalInitialTab}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {changePasswordOpen && (
        <ErrorBoundary
          resetKeys={[changePasswordOpen, locale]}
          title={locale === "en" ? "Password dialog failed to load" : "修改密码弹窗加载失败"}
          description={
            locale === "en"
              ? "This dialog encountered an error and was safely isolated. Your workspace remains active."
              : "已隔离本次弹窗异常，主工作台不受影响。您可以关闭弹窗后重试。"
          }
          retryLabel={locale === "en" ? "Close Dialog" : "关闭弹窗"}
          onReset={() => setChangePasswordOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyChangePasswordModal
              open={changePasswordOpen}
              onClose={() => setChangePasswordOpen(false)}
              authUser={authUser}
              onUserUpdated={(updatedUser) => {
                setAuthUser(updatedUser);
                void loadWorkspace(role, selectedChildId);
              }}
              onSignOut={() => void handleSignOut()}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {addAccountOpen && (
        <ErrorBoundary
          resetKeys={[addAccountOpen, reauthTargetAccount?.userId ?? "", locale]}
          title={locale === "en" ? "Add account dialog failed to load" : "添加账号弹窗加载失败"}
          description={
            locale === "en"
              ? "This dialog encountered an error and was safely isolated. Your current account remains active."
              : "已隔离本次弹窗异常，当前账号会话不受影响。"
          }
          retryLabel={locale === "en" ? "Close Dialog" : "关闭弹窗"}
          onReset={() => {
            setAddAccountOpen(false);
            setReauthTargetAccount(null);
          }}
        >
          <Suspense fallback={null}>
            <LazyAddAccountModal
              open={addAccountOpen}
              reauthTarget={reauthTargetAccount}
              onClose={() => {
                setAddAccountOpen(false);
                setReauthTargetAccount(null);
              }}
              onAccountAdded={handleAccountAdded}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {reauthRequired && (
        <ErrorBoundary
          resetKeys={[reauthRequired, locale]}
          title={locale === "en" ? "Re-authentication dialog failed to load" : "重新登录验证弹窗加载失败"}
          description={
            locale === "en"
              ? "Please retry opening the sign-in dialog or refresh the page."
              : "已隔离本次弹窗异常，请点击下方按钮重试或切换账号。"
          }
          retryLabel={locale === "en" ? "Switch Account" : "切换账号"}
          onReset={() => void handleSignOut()}
        >
          <Suspense fallback={null}>
            <LazyReAuthModal
              open={reauthRequired}
              authUser={authUser}
              role={role}
              onReauthenticated={handleReauthenticated}
              onSwitchAccount={() => void handleSignOut()}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  );

  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[var(--surface-canvas)]">
          {networkBanner}
          <div className="p-6">
            <div className="mx-auto max-w-6xl">
              <WorkspaceSkeleton />
            </div>
          </div>
        </div>
      }
    >
      <SandboxProvider
        isSandbox={Boolean(authUser.isSandbox)}
        onUpgradeToAuth={() => void handleSignOut()}
      >
        <LazyGlobalAgentProvider
          authUser={authUser}
          role={role}
          activeTab={activeTab}
          selectedChildId={selectedChildId}
          aiSettings={aiSettings}
          onChangeTab={handleChangeTab}
          onSelectChild={(studentId) => setSelectedChildId(studentId)}
          onOpenAISettings={() => handleOpenAIModal("school")}
        >
          {networkBanner}
          {role === "parent" ? (
            <LazyParentWorkbenchShell
              {...shellSharedProps}
              onSelectChild={(studentId) => setSelectedChildId(studentId)}
              unreadByChild={unreadByChild}
              onRequestBindChild={() => setParentDrawerAction({ type: "bind", seq: Date.now() })}
              onRequestManageChildren={() =>
                setParentDrawerAction({ type: "manage", seq: Date.now() })
              }
            >
              {workspaceBody}
            </LazyParentWorkbenchShell>
          ) : (
            <LazyAppShell {...shellSharedProps}>{workspaceBody}</LazyAppShell>
          )}
        </LazyGlobalAgentProvider>
      </SandboxProvider>
    </Suspense>
  );
}

function TriEduOSInkBridge({ children }: { children: ReactNode }) {
  const { theme, density } = useTheme();
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (e?: MediaQueryListEvent) => {
      setReducedMotion(typeof e?.matches === "boolean" ? e.matches : mql.matches);
    };
    update();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", update);
      return () => mql.removeEventListener("change", update);
    }
    return undefined;
  }, []);

  const inkDensity = density === "calm" || density === "compact" ? density : "comfortable";

  return (
    <InkProvider
      theme={theme}
      density={inkDensity}
      motion={reducedMotion ? "reduced" : "system"}
      defs
      textures
    >
      {children}
    </InkProvider>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ThemeProvider>
        <TriEduOSInkBridge>
          <I18nProvider>
            <ConfirmProvider>
              <TriEduOSAppInner />
              <SonnerToaster />
            </ConfirmProvider>
          </I18nProvider>
        </TriEduOSInkBridge>
      </ThemeProvider>
    </MotionConfig>
  );
}

export default App;
