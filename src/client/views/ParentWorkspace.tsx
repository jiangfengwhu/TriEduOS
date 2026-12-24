import { Plus, UserCheck, Users, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ClientAISettings,
  ParentChildHubResponse,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { ParentLinkChildCard } from "../components/parent/ParentLinkChildCard";
import {
  ParentMessagingPanel,
  type ParentMessagingDraft,
} from "../components/parent/ParentMessagingPanel";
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
  onChangeTab?: (tab: string) => void;
  onUnreadChange?: (count: number) => void;
}

export function ParentWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  selectedChildId,
  onSelectChild,
  onRefresh,
  onChangeTab,
  onUnreadChange,
}: ParentWorkspaceProps) {
  const { t, pick } = useI18n();
  const [hub, setHub] = useState<ParentChildHubResponse | null>(null);
  const [loadingHub, setLoadingHub] = useState(false);
  const [hubError, setHubError] = useState<string | null>(null);
  const [showBindDrawer, setShowBindDrawer] = useState(false);
  const [messagingDraft, setMessagingDraft] = useState<ParentMessagingDraft | null>(null);
  const reqSeqRef = useRef(0);

  const linkedChildren = dashboard.linkedChildren ?? [];
  const activeChildId =
    selectedChildId || dashboard.childSummary?.studentId || linkedChildren[0]?.studentId;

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
    setShowBindDrawer(false);
    onSelectChild(studentId);
    await onRefresh(studentId);
    await loadChildHub(studentId);
  }

  function handleContactTeacher(draft: ParentMessagingDraft) {
    setMessagingDraft(draft);
    onChangeTab?.("communication");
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
    <div className="space-y-5">
      {/* Warm High-Contrast Editorial Hero Banner */}
      {isOverview ? (
        <section className="parent-warm-hero print-hidden rounded-2xl border border-[var(--parent-accent-bg)] p-5 text-white shadow-sm sm:p-6">
          <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
            {t.parent.welcomeTitle}
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[var(--parent-accent-ink)]">{t.parent.welcomeSubtitle}</p>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <ParentStat label={t.parent.statAvgScore} value={avgScoreDisplay} />
            <ParentStat label={t.parent.statCompletedTasks} value={completedDisplay} />
            <ParentStat label={t.parent.statAttendanceRate} value={attendanceDisplay} />
            <ParentStat label={t.parent.statMistakeMastery} value={masteryDisplay} />
          </div>
        </section>
      ) : (
        <section className="parent-warm-hero print-hidden flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--parent-accent-bg)] px-5 py-3.5 text-white shadow-xs">
          <h1 className="text-base font-bold tracking-tight text-white sm:text-lg">
            {t.parent.welcomeTitle}
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium tabular-nums">
            <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-1 text-[var(--parent-accent-ink)]">
              {t.parent.statAvgScore}: <strong className="text-white">{avgScoreDisplay}</strong>
            </span>
            <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-1 text-[var(--parent-accent-ink)]">
              {t.parent.statAttendanceRate}:{" "}
              <strong className="text-white">{attendanceDisplay}</strong>
            </span>
          </div>
        </section>
      )}

      {/* Merged Single-Row Multi-Child Switcher + Bind Drawer Trigger + Attendance Pills */}
      {linkedChildren.length > 0 && (
        <section className="parent-editorial-card print-hidden rounded-2xl p-3.5 sm:px-4 sm:py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-secondary)]">
                <Users className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                <span className="hidden sm:inline">{t.parent.linkedChildrenTitle}</span>
              </span>
              <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
                {linkedChildren.map((child) => {
                  const isActive = child.studentId === activeChildId;
                  return (
                    <button
                      key={child.studentId}
                      type="button"
                      onClick={() => onSelectChild(child.studentId)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        isActive
                          ? "border-[var(--parent-accent-bg)] bg-[var(--parent-accent-bg)] text-white shadow-2xs"
                          : "border-[var(--surface-border)] bg-[var(--parent-soft-pill)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      <span>{pick(child.displayName, child.displayNameEn)}</span>
                      <span
                        className={`text-[11px] font-normal ${
                          isActive ? "text-[var(--parent-accent-ink)]" : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        ({pick(child.className, child.classNameEn)})
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setShowBindDrawer((prev) => !prev)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-dashed border-[var(--role-primary)] bg-[var(--parent-card-sub)] px-2.5 py-1.5 text-xs font-semibold text-[var(--parent-soft-pill-ink)] transition hover:border-[var(--role-primary)] hover:bg-amber-50"
                >
                  {showBindDrawer ? (
                    <>
                      <X className="h-3.5 w-3.5" />
                      <span>{t.parent.closeBindDrawerBtn}</span>
                    </>
                  ) : (
                    <>
                      <Plus className="h-3.5 w-3.5" />
                      <span>{t.parent.bindAnotherChildBtn}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Compact Attendance Summary Pills */}
            {hub && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                <span className="rounded-lg bg-emerald-50 px-2 py-1 font-semibold text-emerald-800">
                  {t.parent.attendanceCountsPresent} {hub.attendanceSummary.present}
                </span>
                <span className="rounded-lg bg-amber-50 px-2 py-1 font-semibold text-amber-800">
                  {t.parent.attendanceCountsLate} {hub.attendanceSummary.late}
                </span>
                <span className="rounded-lg bg-rose-50 px-2 py-1 font-semibold text-rose-700">
                  {t.parent.attendanceCountsAbsent} {hub.attendanceSummary.absent}
                </span>
                <span className="rounded-lg bg-[var(--parent-soft-pill)] px-2 py-1 font-semibold text-[var(--ink-secondary)]">
                  {t.parent.attendanceCountsExcused} {hub.attendanceSummary.excused}
                </span>
              </div>
            )}
          </div>

          {showBindDrawer && (
            <div className="mt-3 border-t border-[var(--surface-border)] pt-3">
              <ParentLinkChildCard
                compact
                onChildLinked={handleChildLinked}
                onClose={() => setShowBindDrawer(false)}
              />
            </div>
          )}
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
          onContactTeacher={handleContactTeacher}
          onOpenWeeklyReports={() => onChangeTab?.("weekly-reports")}
        />
      )}

      {activeTab === "textbooks" && (
        <TextbookLibraryPanel role="parent" studentId={activeChildId} />
      )}

      {activeTab === "weekly-reports" && (
        <ParentWeeklyReportPanel
          studentId={activeChildId}
          aiSettings={aiSettings}
          onChildLinked={handleChildLinked}
        />
      )}

      {activeTab === "attendance" && (
        <ParentTimetableNoticesPanel
          hub={hub}
          loading={loadingHub}
          hubError={hubError}
          hasLinkedChild={Boolean(activeChildId)}
          onRetry={activeChildId ? () => void loadChildHub(activeChildId) : undefined}
          onChildLinked={handleChildLinked}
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
          onChildLinked={handleChildLinked}
          draft={messagingDraft}
          onConsumeDraft={() => setMessagingDraft(null)}
          onUnreadChange={onUnreadChange}
        />
      )}
    </div>
  );
}

function ParentStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-white/15 bg-white/10 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs font-medium text-[var(--parent-accent-ink)]">{label}</p>
      <p className="mt-1 text-2xl font-bold text-white tabular-nums">{value}</p>
    </div>
  );
}
