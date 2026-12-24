import { UserCheck, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type {
  ClientAISettings,
  ParentChildHubResponse,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { ParentMessagingPanel } from "../components/parent/ParentMessagingPanel";
import { ParentOverviewTimelinePanel } from "../components/parent/ParentOverviewTimelinePanel";
import { ParentTimetableNoticesPanel } from "../components/parent/ParentTimetableNoticesPanel";
import { ParentWeeklyReportPanel } from "../components/parent/ParentWeeklyReportPanel";
import { TextbookLibraryPanel } from "../components/textbooks/TextbookLibraryPanel";
import { useI18n } from "../i18n/context";
import { fetchParentChildHub } from "../lib/api";

interface ParentWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  selectedChildId?: string;
  onSelectChild: (studentId: string) => void;
  onRefresh: (studentId?: string) => Promise<void>;
}

export function ParentWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  selectedChildId,
  onSelectChild,
  onRefresh,
}: ParentWorkspaceProps) {
  const { t, pick } = useI18n();
  const [hub, setHub] = useState<ParentChildHubResponse | null>(null);
  const [loadingHub, setLoadingHub] = useState(false);

  const linkedChildren = dashboard.linkedChildren ?? [];
  const activeChildId = selectedChildId || dashboard.childSummary?.studentId || linkedChildren[0]?.studentId;

  const loadChildHub = useCallback(async (studentId: string) => {
    setLoadingHub(true);
    try {
      const data = await fetchParentChildHub(studentId);
      setHub(data);
    } catch {
      setHub(null);
    } finally {
      setLoadingHub(false);
    }
  }, []);

  useEffect(() => {
    if (!activeChildId) {
      setHub(null);
      return;
    }
    void loadChildHub(activeChildId);
  }, [activeChildId, loadChildHub]);

  async function handleChildLinked(studentId: string) {
    onSelectChild(studentId);
    await onRefresh(studentId);
    await loadChildHub(studentId);
  }

  const avgScoreDisplay = hub
    ? hub.assignmentSummary.averageScore !== null
      ? String(hub.assignmentSummary.averageScore)
      : "—"
    : String(dashboard.stats.primaryCount);
  const completedDisplay = hub
    ? `${hub.assignmentSummary.completed}/${hub.assignmentSummary.total}`
    : String(dashboard.stats.secondaryCount);
  const attendanceDisplay = hub
    ? `${hub.attendanceSummary.rate}%`
    : dashboard.stats.tertiaryValue;
  const masteryDisplay = hub
    ? `${hub.mistakesSummary.masteryRate}%`
    : String(dashboard.stats.quaternaryCount);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="rounded-2xl border border-amber-100 bg-gradient-to-r from-amber-500 to-orange-500 p-6 text-white shadow-sm">
        <h1 className="text-2xl font-bold tracking-tight">{t.parent.welcomeTitle}</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-amber-50">{t.parent.welcomeSubtitle}</p>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <ParentStat label={t.parent.statAvgScore} value={avgScoreDisplay} />
          <ParentStat label={t.parent.statCompletedTasks} value={completedDisplay} />
          <ParentStat label={t.parent.statAttendanceRate} value={attendanceDisplay} />
          <ParentStat label={t.parent.statMistakeMastery} value={masteryDisplay} />
        </div>
      </section>

      {/* Persistent Multi-Child Switcher */}
      {linkedChildren.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-slate-600">
            <Users className="h-4 w-4 text-amber-600" />
            <span>{t.parent.linkedChildrenTitle}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {linkedChildren.map((child) => {
              const isActive = child.studentId === activeChildId;
              return (
                <button
                  key={child.studentId}
                  type="button"
                  onClick={() => onSelectChild(child.studentId)}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                    isActive
                      ? "border-amber-500 bg-amber-50 text-amber-800 ring-2 ring-amber-500/20"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5" />
                  <span>{pick(child.displayName, child.displayNameEn)}</span>
                  <span className="text-[11px] font-normal text-slate-500">
                    ({pick(child.className, child.classNameEn)})
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {activeTab === "overview" && (
        <ParentOverviewTimelinePanel
          hub={hub}
          loading={loadingHub}
          onChildLinked={handleChildLinked}
        />
      )}

      {activeTab === "textbooks" && (
        <TextbookLibraryPanel role="parent" studentId={activeChildId} />
      )}

      {activeTab === "weekly-reports" && (
        <ParentWeeklyReportPanel studentId={activeChildId} aiSettings={aiSettings} />
      )}

      {activeTab === "attendance" && (
        <ParentTimetableNoticesPanel hub={hub} loading={loadingHub} />
      )}

      {activeTab === "communication" && (
        <ParentMessagingPanel
          studentId={activeChildId}
          currentUserId={dashboard.currentUser.id}
        />
      )}
    </div>
  );
}

function ParentStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/15 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs text-amber-50">{label}</p>
      <p className="mt-1 text-2xl font-bold">{value}</p>
    </div>
  );
}
