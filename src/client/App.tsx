import { useCallback, useEffect, useState } from "react";
import type {
  AIProviderId,
  AIProvidersResponse,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../shared/types";
import { AIProviderModal } from "./components/AIProviderModal";
import { AppShell } from "./components/AppShell";
import { I18nProvider, useI18n } from "./i18n/context";
import { fetchAIProviders, fetchWorkspace } from "./lib/api";
import { ParentWorkspace } from "./views/ParentWorkspace";
import { StudentWorkspace } from "./views/StudentWorkspace";
import { TeacherWorkspace } from "./views/TeacherWorkspace";

function TriEduOSAppInner() {
  const { t } = useI18n();
  const [role, setRole] = useState<WorkspaceRole>("teacher");
  const [activeTab, setActiveTab] = useState<string>("overview");
  const [dashboard, setDashboard] = useState<WorkspaceDashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [providersData, setProvidersData] = useState<AIProvidersResponse | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<AIProviderId>("workers-ai");
  const [aiModalOpen, setAIModalOpen] = useState(false);

  const loadWorkspace = useCallback(async (targetRole: WorkspaceRole) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchWorkspace(targetRole);
      setDashboard(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load workspace");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace(role);
  }, [role, loadWorkspace]);

  useEffect(() => {
    void fetchAIProviders()
      .then((data) => {
        setProvidersData(data);
        setSelectedProvider(data.activeProvider);
      })
      .catch(() => {
        // Keep default workers-ai selection if offline
      });
  }, []);

  function handleChangeRole(nextRole: WorkspaceRole) {
    setRole(nextRole);
    setActiveTab("overview");
  }

  return (
    <AppShell
      role={role}
      onChangeRole={handleChangeRole}
      activeTab={activeTab}
      onChangeTab={setActiveTab}
      dashboard={dashboard}
      providersData={providersData}
      selectedProvider={selectedProvider}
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
            onClick={() => void loadWorkspace(role)}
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
              selectedProvider={selectedProvider}
              onRefresh={() => loadWorkspace("teacher")}
            />
          )}
          {role === "student" && (
            <StudentWorkspace
              activeTab={activeTab}
              dashboard={dashboard}
              selectedProvider={selectedProvider}
            />
          )}
          {role === "parent" && (
            <ParentWorkspace
              activeTab={activeTab}
              dashboard={dashboard}
              selectedProvider={selectedProvider}
              onRefresh={() => loadWorkspace("parent")}
            />
          )}
        </>
      ) : null}

      <AIProviderModal
        open={aiModalOpen}
        onClose={() => setAIModalOpen(false)}
        providersData={providersData}
        selectedProvider={selectedProvider}
        onSelectProvider={(provider) => setSelectedProvider(provider)}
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
