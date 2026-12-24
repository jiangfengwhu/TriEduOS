import { useCallback, useEffect, useState } from "react";
import type {
  ClientAISettings,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { MistakeNotebookPanel } from "../components/student/MistakeNotebookPanel";
import {
  SocraticTutorPanel,
  type TutorLaunchContext,
} from "../components/student/SocraticTutorPanel";
import { StudentAssignmentsPanel } from "../components/student/StudentAssignmentsPanel";
import { StudentOverviewPanel } from "../components/student/StudentOverviewPanel";
import { StudentProgressPanel } from "../components/student/StudentProgressPanel";
import { TextbookLibraryPanel } from "../components/textbooks/TextbookLibraryPanel";
import { useI18n } from "../i18n/context";
import { fetchStudentHub } from "../lib/api";

interface StudentWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  onRefresh: () => Promise<void>;
  onChangeTab?: (tab: string) => void;
}

export function StudentWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  onRefresh,
  onChangeTab,
}: StudentWorkspaceProps) {
  const { t } = useI18n();
  const [hub, setHub] = useState<StudentHubResponse | null>(null);
  const [loadingHub, setLoadingHub] = useState<boolean>(true);
  const [tutorLaunchContext, setTutorLaunchContext] = useState<TutorLaunchContext | null>(null);

  const loadHub = useCallback(async () => {
    setLoadingHub(true);
    try {
      const data = await fetchStudentHub();
      setHub(data);
    } catch {
      // Keep dashboard fallback if hub endpoint fails
    } finally {
      setLoadingHub(false);
    }
  }, []);

  useEffect(() => {
    void loadHub();
  }, [loadHub, dashboard.currentUser.id]);

  async function handleRefreshAll() {
    await Promise.all([onRefresh(), loadHub()]);
  }

  function handleStartTutor(ctx: TutorLaunchContext) {
    setTutorLaunchContext(ctx);
    onChangeTab?.("ai-tutor");
  }

  const assignments = hub?.assignments ?? [];
  const pendingCount = hub
    ? assignments.filter((a) => a.submissionStatus === "pending").length
    : dashboard.stats.secondaryCount;
  const completedCount = hub
    ? assignments.filter((a) => a.submissionStatus !== "pending").length
    : dashboard.stats.quaternaryCount;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="rounded-2xl border border-emerald-100 bg-gradient-to-r from-emerald-600 to-teal-600 p-6 text-white shadow-sm">
        <h1 className="text-2xl font-bold tracking-tight">{t.student.welcomeTitle}</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-emerald-100">{t.student.welcomeSubtitle}</p>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StudentStat label={t.student.statCourses} value={String(dashboard.stats.primaryCount)} />
          <StudentStat label={t.student.statPendingHomework} value={String(pendingCount)} />
          <StudentStat label={t.student.statAvgScore} value={dashboard.stats.tertiaryValue} />
          <StudentStat label={t.student.statCompleted} value={String(completedCount)} />
        </div>
      </section>

      {activeTab === "overview" && (
        <StudentOverviewPanel
          dashboard={dashboard}
          hub={hub}
          loadingHub={loadingHub}
          onRefresh={handleRefreshAll}
          onOpenTab={(tab) => onChangeTab?.(tab)}
          onStartTutor={handleStartTutor}
        />
      )}

      {activeTab === "textbooks" && (
        <TextbookLibraryPanel
          role="student"
          onStartTutor={({ textbook, chapter, knowledgePoint }) =>
            handleStartTutor({
              subject: textbook.subjectZh,
              title: `${textbook.titleZh} · ${chapter.code ? `${chapter.code} ` : ""}${chapter.titleZh}`,
              textbookId: textbook.id,
              chapterId: chapter.id,
              knowledgePoint: knowledgePoint ?? chapter.keyPoints[0] ?? chapter.titleZh,
              initialPrompt: `我想学习《${textbook.titleZh}》中的「${chapter.code ? `${chapter.code} ` : ""}${chapter.titleZh}」，请用苏格拉底启发式提问带我理解这一章的核心知识点。`,
            })
          }
        />
      )}

      {activeTab === "homework" && (
        <StudentAssignmentsPanel
          assignments={assignments}
          loading={loadingHub}
          onRefresh={handleRefreshAll}
          onStartTutor={handleStartTutor}
        />
      )}

      {activeTab === "mistakes" && (
        <MistakeNotebookPanel
          assignments={assignments}
          aiSettings={aiSettings}
          onStartTutor={handleStartTutor}
        />
      )}

      {activeTab === "ai-tutor" && (
        <SocraticTutorPanel
          courses={dashboard.courses}
          assignments={assignments}
          aiSettings={aiSettings}
          launchContext={tutorLaunchContext}
          onConsumeLaunchContext={() => setTutorLaunchContext(null)}
        />
      )}

      {activeTab === "progress" && <StudentProgressPanel />}
    </div>
  );
}

function StudentStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/15 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs text-emerald-100">{label}</p>
      <p className="mt-1 text-2xl font-bold">{value}</p>
    </div>
  );
}
