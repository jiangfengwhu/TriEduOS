import { useCallback, useEffect, useState } from "react";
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
import { I18nProvider, useI18n } from "./i18n/context";
import { loadClientAISettings, saveClientAISettings } from "./lib/ai-settings";
import {
  fetchAIProviders,
  fetchCurrentUser,
  fetchWorkspace,
  loginDemoAccount,
  logoutAccount,
} from "./lib/api";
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
  const [activeTab, setActiveTab] = useState<string>("overview");
  const [selectedChildId, setSelectedChildId] = useState<string | undefined>(undefined);
  const [dashboard, setDashboard] = useState<WorkspaceDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [providersData, setProvidersData] = useState<AIProvidersResponse | null>(null);
  const [aiSettings, setAISettings] = useState<ClientAISettings>(() => loadClientAISettings());
  const [aiModalOpen, setAIModalOpen] = useState(false);

  const role: WorkspaceRole = authUser ? toWorkspaceRole(authUser.role) : "teacher";

  const loadWorkspace = useCallback(
    async (targetRole: WorkspaceRole, studentId?: string) => {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchWorkspace(targetRole, studentId);
        setDashboard(data);
        if (targetRole === "parent" && data.childSummary && !studentId) {
          setSelectedChildId(data.childSummary.studentId);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load workspace");
      } finally {
        setLoading(false);
      }
    },
    [],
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

  // Load workspace whenever authenticated user or selected child changes
  useEffect(() => {
    if (!authUser) {
      setDashboard(null);
      return;
    }
    const targetRole = toWorkspaceRole(authUser.role);
    void loadWorkspace(targetRole, targetRole === "parent" ? selectedChildId : undefined);
  }, [authUser, selectedChildId, loadWorkspace]);

  // Load server-side AI provider health
  useEffect(() => {
    void fetchAIProviders()
      .then((data) => {
        setProvidersData(data);
      })
      .catch(() => {
        // Keep local settings if offline
      });
  }, []);

  function handleSaveAISettings(next: ClientAISettings) {
    setAISettings(next);
    saveClientAISettings(next);
  }

  function handleAuthenticated(user: AuthUser) {
    setAuthUser(user);
    setActiveTab("overview");
    setSelectedChildId(undefined);
    setDashboard(null);
  }

  async function handleSwitchDemoRole(nextRole: WorkspaceRole) {
    try {
      const res = await loginDemoAccount(nextRole);
      handleAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to switch demo account");
    }
  }

  async function handleSignOut() {
    try {
      await logoutAccount();
    } catch {
      // Ignore network errors on logout
    } finally {
      setAuthUser(null);
      setDashboard(null);
      setSelectedChildId(undefined);
      setActiveTab("overview");
    }
  }

  if (authChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        {t.common.loading}
      </div>
    );
  }

  if (!authUser) {
    return (
      <>
        <AuthScreen
          onAuthenticated={handleAuthenticated}
          selectedProvider={aiSettings.activeProvider}
          onOpenAIModal={() => setAIModalOpen(true)}
        />
        <AIProviderModal
          open={aiModalOpen}
          onClose={() => setAIModalOpen(false)}
          providersData={providersData}
          aiSettings={aiSettings}
          onSaveSettings={handleSaveAISettings}
        />
      </>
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
    >
      {loading && !dashboard ? (
        <div className="flex min-h-[320px] items-center justify-center rounded-2xl border border-slate-200 bg-white text-sm text-slate-500">
          {t.common.loading}
        </div>
      ) : error && !dashboard ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 rounded-2xl border border-rose-200 bg-rose-50/50 p-6 text-center">
          <p className="text-sm text-rose-700">{error}</p>
          <button
            type="button"
            onClick={() => void loadWorkspace(role, selectedChildId)}
            className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white"
          >
            {t.common.retry}
          </button>
        </div>
      ) : dashboard ? (
        <>
          {role === "teacher" && (
            <TeacherWorkspace
              activeTab={activeTab}
              dashboard={dashboard}
              aiSettings={aiSettings}
              onRefresh={() => loadWorkspace("teacher")}
              onChangeTab={setActiveTab}
            />
          )}
          {role === "student" && (
            <StudentWorkspace
              activeTab={activeTab}
              dashboard={dashboard}
              aiSettings={aiSettings}
              onRefresh={() => loadWorkspace("student")}
              onChangeTab={setActiveTab}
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
            />
          )}
        </>
      ) : null}

      <AIProviderModal
        open={aiModalOpen}
        onClose={() => setAIModalOpen(false)}
        providersData={providersData}
        aiSettings={aiSettings}
        onSaveSettings={handleSaveAISettings}
      />
    </AppShell>
  );
}

export function App() {
  return (
    <I18nProvider>
      <TriEduOSAppInner />
    </I18nProvider>
  );
}

export default App;
