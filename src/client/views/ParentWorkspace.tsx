import { UserCheck, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { getLocalizedErrorMessage } from "../lib/errors";
import { isAbortError } from "../lib/useAsyncResource";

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
  const [hubError, setHubError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const linkedChildren = dashboard.linkedChildren ?? [];
  const activeChildId = selectedChildId || dashboard.childSummary?.studentId || linkedChildren[0]?.studentId;

  const loadChildHub = useCallback(
    async (studentId: string, signal?: AbortSignal) => {
      const seq = ++reqSeqRef.current;
      setLoadingHub(true);
      setHubError(null);
      try {
        const data = await fetchParentChildHub(studentId, signal);
        if (signal?.aborted || seq !== reqSeqRef.current) return;
        setHub(data);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted || seq !== reqSeqRef.current) return;
        setHubError(getLocalizedErrorMessage(err, t, t.parent.hubLoadError));
      } finally {
        if (!signal?.aborted && seq === reqSeqRef.current) {
          setLoadingHub(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    if (!activeChildId) {
      setHub(null);
      setHubError(null);
      return;
    }
    const controller = new AbortController();
    void loadChildHub(activeChildId, controller.signal);
    return () => controller.abort();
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

  const isOverview = activeTab === "overview";

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      {isOverview ? (
        <section className="rounded-2xl border border-amber-100 bg-gradient-to-r from-amber-500 to-orange-500 p-5 text-white shadow-sm sm:p-6">
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{t.parent.welcomeTitle}</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-amber-50">{t.parent.welcomeSubtitle}</p>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <ParentStat label={t.parent.statAvgScore} value={avgScoreDisplay} />
            <ParentStat label={t.parent.statCompletedTasks} value={completedDisplay} />
            <ParentStat label={t.parent.statAttendanceRate} value={attendanceDisplay} />
            <ParentStat label={t.parent.statMistakeMastery} value={masteryDisplay} />
          </div>
        </section>
      ) : (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-100 bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-3.5 text-white shadow-xs">
          <h1 className="text-base font-bold tracking-tight sm:text-lg">{t.parent.welcomeTitle}</h1>
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium tabular-nums">
            <span className="rounded-full bg-white/15 px-2.5 py-1">
              {t.parent.statAvgScore}: {avgScoreDisplay}
            </span>
            <span className="rounded-full bg-white/15 px-2.5 py-1">
              {t.parent.statAttendanceRate}: {attendanceDisplay}
            </span>
          </div>
        </section>
      )}

      {/* Persistent Multi-Child Switcher */}
      {linkedChildren.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-slate-600">
            <Users className="h-4 w-4 text-amber-600" />
            <span>{t.parent.linkedChildrenTitle}</span>
          </div>
          <div className="flex flex-nowrap gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0">
            {linkedChildren.map((child) => {
              const isActive = child.studentId === activeChildId;
              return (
                <button
                  key={child.studentId}
                  type="button"
                  onClick={() => onSelectChild(child.studentId)}
                  className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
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
          hubError={hubError}
          hasLinkedChild={Boolean(activeChildId)}
          onRetry={activeChildId ? () => void loadChildHub(activeChildId) : undefined}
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
        <ParentTimetableNoticesPanel
          hub={hub}
          loading={loadingHub}
          hubError={hubError}
          hasLinkedChild={Boolean(activeChildId)}
          onRetry={activeChildId ? () => void loadChildHub(activeChildId) : undefined}
          onAnnouncementAcknowledged={(announcementId, acknowledgedAt) => {
            setHub((prev) =>
              prev
                ? {
                    ...prev,
                    announcements: prev.announcements.map((a) =>
                      a.id === announcementId
                        ? { ...a, acknowledgedByMe: true, acknowledgedAt }
                        : a,
                    ),
                  }
                : prev,
            );
          }}
        />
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
      <p className="mt-1 text-2xl font-bold tabular-nums">{value}</p>
    </div>
  );
}
