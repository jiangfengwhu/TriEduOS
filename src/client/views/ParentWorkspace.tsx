import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Plus,
  Settings2,
  Trash2,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentFocusedEntity,
  ClientAISettings,
  ParentChildAssignmentItem,
  ParentChildHubResponse,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { useOptionalGlobalAgentActions } from "../agent/GlobalAgentProvider";
import { useAgentContextBridge } from "../agent/useAgentContextBridge";
import { ParentLinkChildCard } from "../components/parent/ParentLinkChildCard";
import type { ParentMessagingDraft } from "../components/parent/ParentMessagingPanel";
import { ParentOverviewTimelinePanel } from "../components/parent/ParentOverviewTimelinePanel";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { CardListSkeleton, ContentFadeIn } from "../components/ui/Skeleton";

const ParentMessagingPanel = lazy(() =>
  import("../components/parent/ParentMessagingPanel").then((m) => ({
    default: m.ParentMessagingPanel,
  })),
);
const ParentTimetableNoticesPanel = lazy(() =>
  import("../components/parent/ParentTimetableNoticesPanel").then((m) => ({
    default: m.ParentTimetableNoticesPanel,
  })),
);
const ParentWeeklyReportPanel = lazy(() =>
  import("../components/parent/ParentWeeklyReportPanel").then((m) => ({
    default: m.ParentWeeklyReportPanel,
  })),
);
const TextbookLibraryPanel = lazy(() =>
  import("../components/textbooks/TextbookLibraryPanel").then((m) => ({
    default: m.TextbookLibraryPanel,
  })),
);
import { useI18n } from "../i18n/context";
import {
  unlinkParentChildApi,
  updateParentChildRelationshipApi,
} from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { safeScrollIntoView } from "../lib/motion";
import type { NotificationNavigationTarget } from "../lib/notification-router";
import { buildHomeworkTutoringContext } from "../lib/parent-hub";
import { isAbortError } from "../lib/useAsyncResource";
import { consumeOrFetchParentChildHub } from "../lib/workspace-prefetch";

interface ParentWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  selectedChildId?: string;
  onSelectChild: (studentId: string | undefined) => void;
  onRefresh: (studentId?: string) => Promise<void>;
  onChangeTab?: (tab: string) => void;
  onUnreadChange?: (count: number) => void;
  onChildUnreadChange?: (studentId: string, count: number) => void;
  unreadByChild?: Record<string, number>;
  onRefreshUnread?: () => void;
  notificationFocus?: (NotificationNavigationTarget & { seq: number }) | null;
  onConsumeNotificationFocus?: () => void;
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
  onChildUnreadChange,
  unreadByChild,
  onRefreshUnread,
  notificationFocus,
  onConsumeNotificationFocus,
}: ParentWorkspaceProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const agent = useOptionalGlobalAgentActions();
  const [hub, setHub] = useState<ParentChildHubResponse | null>(null);
  const [loadingHub, setLoadingHub] = useState(false);
  const [hubError, setHubError] = useState<string | null>(null);
  const [showBindDrawer, setShowBindDrawer] = useState(false);
  const [showManageDrawer, setShowManageDrawer] = useState(false);
  const [mobileKpiExpanded, setMobileKpiExpanded] = useState(false);
  const [relDrafts, setRelDrafts] = useState<Record<string, "mother" | "father" | "guardian">>({});
  const [manageBusyId, setManageBusyId] = useState<string | null>(null);
  const [manageNotice, setManageNotice] = useState<string | null>(null);
  const [manageError, setManageError] = useState<string | null>(null);
  const [messagingDraft, setMessagingDraft] = useState<ParentMessagingDraft | null>(null);
  const [aiAdvisorInitialPrompt, setAiAdvisorInitialPrompt] = useState<string | null>(null);
  const [autoOpenLeaveModal, setAutoOpenLeaveModal] = useState(false);
  const reqSeqRef = useRef(0);

  const linkedChildren = useMemo(() => dashboard.linkedChildren ?? [], [dashboard.linkedChildren]);
  const activeChildId =
    selectedChildId || dashboard.childSummary?.studentId || linkedChildren[0]?.studentId;

  const loadChildHub = useCallback(
    async (studentId: string, signal?: AbortSignal, forceRefresh = false) => {
      const seq = ++reqSeqRef.current;
      setLoadingHub(true);
      setHubError(null);
      try {
        const data = await consumeOrFetchParentChildHub(
          dashboard.currentUser.id,
          studentId,
          signal,
          { forceRefresh },
        );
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
    [dashboard.currentUser.id, t],
  );

  useEffect(() => {
    // Immediately clear previous child's hub snapshot so stale sibling data never flashes
    setHub(null);
    setHubError(null);
    if (!activeChildId) {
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
    await loadChildHub(studentId, undefined, true);
  }

  async function handleSaveRelationship(studentId: string) {
    const child = linkedChildren.find((c) => c.studentId === studentId);
    const nextRel = relDrafts[studentId] ?? child?.relationship ?? "guardian";
    setManageBusyId(studentId);
    setManageError(null);
    setManageNotice(null);
    try {
      await updateParentChildRelationshipApi(studentId, nextRel);
      setManageNotice(t.loop9.relationshipSaved);
      await onRefresh(activeChildId);
    } catch (err) {
      setManageError(getLocalizedErrorMessage(err, t));
    } finally {
      setManageBusyId(null);
    }
  }

  async function handleUnlinkChild(studentId: string, childName: string) {
    const ok = await confirm({
      title: t.loop9.unlinkConfirmTitle,
      description: `${childName} — ${t.loop9.unlinkConfirmDesc}`,
      confirmLabel: t.loop9.unlinkChildBtn,
      variant: "danger",
    });
    if (!ok) return;

    setManageBusyId(studentId);
    setManageError(null);
    setManageNotice(null);
    try {
      await unlinkParentChildApi(studentId);
      setManageNotice(t.loop9.unlinkSuccess);
      const remaining = linkedChildren.filter((c) => c.studentId !== studentId);
      const nextChildId =
        activeChildId === studentId ? remaining[0]?.studentId : activeChildId;
      onSelectChild(nextChildId);
      if (remaining.length === 0) {
        setShowManageDrawer(false);
        setHub(null);
      }
      await onRefresh(nextChildId);
      onRefreshUnread?.();
    } catch (err) {
      setManageError(getLocalizedErrorMessage(err, t));
    } finally {
      setManageBusyId(null);
    }
  }

  function handleContactTeacher(draft: ParentMessagingDraft) {
    setMessagingDraft(draft);
    onChangeTab?.("communication");
  }

  const handleAnnouncementAcknowledged = useCallback(
    (announcementId: string, acknowledgedAt: string) => {
      setHub((prev) =>
        prev
          ? {
              ...prev,
              announcements: prev.announcements.map((a) =>
                a.id === announcementId
                  ? { ...a, acknowledgedByMe: true, acknowledgedAt }
                  : a,
              ),
              timeline: prev.timeline.map((ev) =>
                ev.announcementId === announcementId
                  ? { ...ev, acknowledgedByMe: true, acknowledgedAt }
                  : ev,
              ),
            }
          : prev,
      );
    },
    [],
  );

  const weakKnowledgePoints = useMemo(() => {
    if (!hub) return [];
    const seen = new Set<string>();
    const points: { subject: string; knowledgePoint: string }[] = [];
    for (const subj of hub.mistakesSummary.bySubject) {
      for (const item of subj.weakItems ?? []) {
        const kp = item.knowledgePoint?.trim();
        if (!kp || seen.has(kp)) continue;
        seen.add(kp);
        points.push({ subject: subj.subject, knowledgePoint: kp });
        if (points.length >= 6) return points;
      }
    }
    return points;
  }, [hub]);

  const activeChildObj = useMemo(
    () => linkedChildren.find((c) => c.studentId === activeChildId),
    [linkedChildren, activeChildId],
  );

  const parentAgentContext = useMemo(() => {
    const entities: AgentFocusedEntity[] = [];
    if (hub) {
      const hasAttendanceAnomaly =
        hub.attendanceSummary.absent > 0 || hub.attendanceSummary.late > 0;
      if (activeTab === "attendance" || hasAttendanceAnomaly) {
        entities.push({
          type: "attendance",
          id: `attendance:${activeChildId ?? "none"}`,
          label: `${t.parent.statAttendanceRate} ${hub.attendanceSummary.rate}%`,
          sublabel: `${t.parent.attendanceCountsAbsent} ${hub.attendanceSummary.absent}`,
        });
      }

      const actionableAssignments = (hub.assignments ?? [])
        .filter((a) => {
          const st = (a.submissionStatus ?? "").toLowerCase();
          return st === "pending" || st === "overdue" || st === "returned";
        })
        .slice(0, 4);
      for (const asg of actionableAssignments) {
        entities.push({
          type: "assignment",
          id: asg.id,
          label: pick(asg.titleZh, asg.titleEn),
          sublabel: asg.submissionStatus,
        });
      }
    }
    for (const wp of weakKnowledgePoints) {
      entities.push({
        type: "mistake",
        id: `weak:${wp.subject}:${wp.knowledgePoint}`,
        label: wp.knowledgePoint,
        sublabel: wp.subject,
      });
    }
    return {
      studentId: activeChildId,
      studentName: activeChildObj
        ? pick(activeChildObj.displayName, activeChildObj.displayNameEn)
        : undefined,
      entities,
    };
  }, [
    activeChildId,
    activeChildObj,
    activeTab,
    hub,
    pick,
    t.parent.attendanceCountsAbsent,
    t.parent.statAttendanceRate,
    weakKnowledgePoints,
  ]);

  const handleParentWorkspaceAction = useCallback(
    (action: import("../lib/agent-store").AgentWorkspaceAction): boolean | void => {
      if (action.childStudentId && action.childStudentId !== activeChildId) {
        onSelectChild?.(action.childStudentId);
      }
      const formKey = action.targetFormKey?.trim();
      const targetTab = action.targetTab?.trim();

      if (action.type === "prefillForm") {
        if (formKey === "leave_request") {
          onChangeTab?.("attendance");
          setAutoOpenLeaveModal(true);
        } else if (formKey === "home_school_message") {
          onChangeTab?.("communication");
        } else if (targetTab) {
          onChangeTab?.(targetTab === "messages" ? "communication" : targetTab);
        }
        // Return false so the target child form panel receives and confirms delivery
        return false;
      }

      if (action.type === "navigate") {
        if (targetTab === "messages") {
          onChangeTab?.("communication");
          return true;
        }
        if (targetTab) {
          onChangeTab?.(targetTab);
          return true;
        }
      }
      return false;
    },
    [activeChildId, onChangeTab, onSelectChild],
  );

  useAgentContextBridge("parent-workspace", parentAgentContext, {
    onWorkspaceAction: handleParentWorkspaceAction,
  });

  const avgScoreDisplay = hub
    ? hub.assignmentSummary.averageScore !== null
      ? `${hub.assignmentSummary.averageScore}%`
      : "—"
    : dashboard.stats.primaryCount > 0
      ? `${dashboard.stats.primaryCount}%`
      : "—";
  const completedDisplay = hub
    ? `${hub.assignmentSummary.completed}/${hub.assignmentSummary.total}`
    : String(dashboard.stats.secondaryCount);
  const attendanceDisplay = hub
    ? `${hub.attendanceSummary.rate}%`
    : dashboard.stats.tertiaryValue;
  const masteryDisplay = hub
    ? `${hub.mistakesSummary.masteryRate}%`
    : String(dashboard.stats.quaternaryCount);

  const activeChildName = hub
    ? pick(hub.child.displayName, hub.child.displayNameEn)
    : activeChildObj
      ? pick(activeChildObj.displayName, activeChildObj.displayNameEn)
      : null;
  const activeChildClass = hub
    ? pick(hub.child.className, hub.child.classNameEn)
    : activeChildObj
      ? pick(activeChildObj.className, activeChildObj.classNameEn)
      : null;

  const attendanceMicroCopy = useMemo(() => {
    if (!hub) return t.parent.statDrillDownHint;
    const absences = hub.attendanceSummary.absenceCount ?? hub.attendanceSummary.absent;
    const excusedDays = hub.attendanceSummary.excusedDays ?? hub.attendanceSummary.excused;
    if (absences > 0) {
      return t.parent.statAttendanceAbsenceHint.replace("{count}", String(absences));
    }
    if (excusedDays > 0) {
      return t.parent.statAttendanceExcusedHint.replace("{count}", String(excusedDays));
    }
    return t.parent.statAttendanceZeroAbsenceHint;
  }, [hub, t.parent]);

  const tasksMicroCopy = useMemo(() => {
    if (!hub) return t.parent.statDrillDownHint;
    const returnedCnt =
      hub.assignmentSummary.returned ??
      hub.assignments.filter((a) => a.submissionStatus === "returned").length;
    if (returnedCnt > 0) {
      return t.parent.statTasksReturnedHint.replace("{count}", String(returnedCnt));
    }
    if (hub.assignmentSummary.pending > 0) {
      return t.parent.statTasksPendingHint.replace("{count}", String(hub.assignmentSummary.pending));
    }
    return t.parent.statTasksAllDoneHint;
  }, [hub, t.parent]);

  const mistakesMicroCopy = useMemo(() => {
    if (!hub) return t.parent.statDrillDownHint;
    if (hub.mistakesSummary.total === 0) {
      return t.parent.statMistakesEmptyHint;
    }
    const inProgress = hub.mistakesSummary.reviewing + hub.mistakesSummary.unmastered;
    if (inProgress === 0) {
      return t.parent.statMistakesAllMasteredHint;
    }
    return t.parent.statMistakesReviewingHint.replace("{count}", String(inProgress));
  }, [hub, t.parent]);

  const scrollToOverviewSection = useCallback(
    (sectionId: string) => {
      if (activeTab !== "overview") {
        onChangeTab?.("overview");
        window.setTimeout(() => {
          safeScrollIntoView(document.getElementById(sectionId), {
            behavior: "smooth",
            block: "start",
          });
        }, 120);
        return;
      }
      safeScrollIntoView(document.getElementById(sectionId), {
        behavior: "smooth",
        block: "start",
      });
    },
    [activeTab, onChangeTab],
  );

  const handleQuickLeave = useCallback(() => {
    setAutoOpenLeaveModal(true);
    onChangeTab?.("attendance");
  }, [onChangeTab]);

  const handleAskAiForAssignment = useCallback(
    (asg: ParentChildAssignmentItem) => {
      const childName = activeChildName ?? "";
      const { prompt, entity } = buildHomeworkTutoringContext(asg, childName, locale);
      if (agent) {
        agent.openDrawer({
          prompt,
          autoSend: false,
          transientEntity: entity,
        });
        return;
      }
      setAiAdvisorInitialPrompt(prompt);
      onChangeTab?.("weekly-reports");
    },
    [activeChildName, agent, locale, onChangeTab],
  );

  const isOverview = activeTab === "overview";
  const subTabTitle: Record<string, string> = {
    textbooks: t.nav.parent.textbooks,
    "weekly-reports": t.nav.parent.weeklyReports,
    attendance: t.nav.parent.attendanceNotices,
    communication: t.nav.parent.communication,
  };
  const subpageTitle = subTabTitle[activeTab] ?? t.parent.welcomeTitle;

  const childDrawers = (
    <>
      {showBindDrawer && (
        <div className="mt-3 border-t border-[var(--surface-border)] pt-3">
          <ParentLinkChildCard
            compact
            onChildLinked={handleChildLinked}
            onClose={() => setShowBindDrawer(false)}
          />
        </div>
      )}

      {showManageDrawer && (
        <div
          data-testid="manage-children-drawer"
          className="mt-3 space-y-2.5 border-t border-[var(--surface-border)] pt-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-[var(--ink-primary)]">
              {t.loop9.manageChildrenTitle}
            </h3>
            {manageNotice && (
              <span className="text-xs font-medium text-[var(--tone-success-ink)]">
                {manageNotice}
              </span>
            )}
          </div>
          {manageError && (
            <p className="rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-1.5 text-xs text-[var(--tone-danger-ink)]">
              {manageError}
            </p>
          )}
          <div className="space-y-2">
            {linkedChildren.map((child) => {
              const childName = pick(child.displayName, child.displayNameEn);
              const relValue = relDrafts[child.studentId] ?? child.relationship;
              const busy = manageBusyId === child.studentId;
              return (
                <div
                  key={child.studentId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--ink-primary)]">{childName}</p>
                    <p className="text-[11px] text-[var(--ink-muted)]">
                      {pick(child.className, child.classNameEn)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-[11px] font-medium text-[var(--ink-secondary)]">
                      {t.loop9.relationshipLabel}
                    </label>
                    <select
                      value={relValue}
                      disabled={busy}
                      onChange={(e) =>
                        setRelDrafts((prev) => ({
                          ...prev,
                          [child.studentId]: e.target.value as "mother" | "father" | "guardian",
                        }))
                      }
                      className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                    >
                      <option value="mother">{t.parent.relMother}</option>
                      <option value="father">{t.parent.relFather}</option>
                      <option value="guardian">{t.parent.relGuardian}</option>
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveRelationship(child.studentId)}
                      className="rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                    >
                      {t.loop9.saveRelationshipBtn}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUnlinkChild(child.studentId, childName)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2.5 py-1 text-xs font-semibold text-[var(--tone-danger-ink)] transition hover:opacity-90 disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{t.loop9.unlinkChildBtn}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );

  return (
    <div className="space-y-3.5 sm:space-y-5">
      {/* Warm High-Contrast Editorial Hero Banner (Overview only) vs Single-Row Neutral Context Bar (Sub-pages) */}
      {isOverview ? (
        <>
          <section className="parent-warm-hero print-hidden rounded-2xl border border-[var(--parent-accent-bg)] p-4 text-white shadow-sm sm:p-5 md:p-6">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-lg font-bold tracking-tight text-white sm:text-xl md:text-2xl">
                    {t.parent.welcomeTitle}
                  </h1>
                  {activeChildName && (
                    <span
                      data-testid="parent-hero-child-badge"
                      className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-full border border-white/25 bg-slate-950/25 px-2.5 py-0.5 text-xs font-semibold text-white backdrop-blur-xs"
                    >
                      <UserCheck className="h-3.5 w-3.5 shrink-0 text-amber-200" />
                      <span className="whitespace-nowrap">{t.parent.heroChildBadgePrefix}</span>
                      <span className="whitespace-nowrap">{activeChildName}</span>
                      {activeChildClass && (
                        <span className="whitespace-nowrap text-[11px] font-normal text-[var(--parent-accent-ink)]">
                          · {activeChildClass}
                        </span>
                      )}
                    </span>
                  )}
                </div>
                <p className="mt-1 hidden max-w-2xl text-xs text-[var(--parent-accent-ink)] sm:block sm:text-sm">
                  {t.parent.welcomeSubtitle}
                </p>
              </div>
              <button
                type="button"
                data-testid="parent-mobile-kpi-toggle"
                aria-expanded={mobileKpiExpanded}
                onClick={() => setMobileKpiExpanded((prev) => !prev)}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap text-white transition hover:bg-white/20 md:hidden"
              >
                <span>
                  {mobileKpiExpanded
                    ? locale === "en"
                      ? "Collapse"
                      : "收起指标"
                    : locale === "en"
                      ? "Details"
                      : "展开全部"}
                </span>
                {mobileKpiExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {/* Compact KPI Summary Bar on Mobile (< md) when collapsed — wraps cleanly without right-edge clipping */}
            {!mobileKpiExpanded && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] font-medium tabular-nums md:hidden">
                <span className="shrink-0 whitespace-nowrap rounded-full border border-white/15 bg-slate-950/25 px-2.5 py-1 text-[var(--parent-accent-ink)]">
                  {t.parent.statAttendanceRate}:{" "}
                  <strong className="text-white">{attendanceDisplay}</strong>
                </span>
                <span className="shrink-0 whitespace-nowrap rounded-full border border-white/15 bg-slate-950/25 px-2.5 py-1 text-[var(--parent-accent-ink)]">
                  {t.parent.statCompletedTasks}:{" "}
                  <strong className="text-white">{completedDisplay}</strong>
                </span>
                <span className="shrink-0 whitespace-nowrap rounded-full border border-white/15 bg-slate-950/25 px-2.5 py-1 text-[var(--parent-accent-ink)]">
                  {t.parent.statAvgScore}: <strong className="text-white">{avgScoreDisplay}</strong>
                </span>
              </div>
            )}

            {/* Full 4-Card KPI Grid (Always visible on md+, toggleable on mobile) */}
            <div
              className={`mt-3 grid-cols-2 gap-2 sm:mt-4 sm:grid-cols-4 sm:gap-3 md:mt-5 md:grid ${
                mobileKpiExpanded ? "grid" : "hidden"
              }`}
            >
              <ParentStat
                label={t.parent.statAttendanceRate}
                value={attendanceDisplay}
                hint={attendanceMicroCopy}
                onClick={() => onChangeTab?.("attendance")}
                testId="parent-stat-attendance"
              />
              <ParentStat
                label={t.parent.statCompletedTasks}
                value={completedDisplay}
                hint={tasksMicroCopy}
                onClick={() => scrollToOverviewSection("parent-assignments-section")}
                testId="parent-stat-tasks"
              />
              <ParentStat
                label={t.parent.statMistakeMastery}
                value={masteryDisplay}
                hint={mistakesMicroCopy}
                onClick={() => scrollToOverviewSection("parent-mistakes-section")}
                testId="parent-stat-mistakes"
              />
              <ParentStat
                label={t.parent.statAvgScore}
                value={avgScoreDisplay}
                hint={t.parent.statNormalizedScoreHint}
                onClick={() => scrollToOverviewSection("parent-assignments-section")}
                testId="parent-stat-score"
              />
            </div>
          </section>

          {/* Merged Single-Row Multi-Child Switcher + Bind Drawer Trigger + Attendance Pills (Overview) */}
          {linkedChildren.length > 0 && (
            <section className="parent-editorial-card print-hidden rounded-2xl p-3 sm:px-4 sm:py-3">
              <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-[var(--ink-secondary)]">
                      <Users className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                      <span className="hidden sm:inline">{t.parent.linkedChildrenTitle}</span>
                    </span>
                    {linkedChildren.map((child) => {
                      const isActive = child.studentId === activeChildId;
                      const childUnread = unreadByChild?.[child.studentId] ?? 0;
                      return (
                        <button
                          key={child.studentId}
                          type="button"
                          onClick={() => onSelectChild(child.studentId)}
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                            isActive
                              ? "border-[var(--parent-accent-bg)] bg-[var(--parent-accent-bg)] text-white shadow-2xs"
                              : "border-[var(--surface-border)] bg-[var(--parent-soft-pill)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                          }`}
                        >
                          <UserCheck className="h-3.5 w-3.5 shrink-0" />
                          <span>{pick(child.displayName, child.displayNameEn)}</span>
                          <span
                            className={`text-[11px] font-normal ${
                              isActive
                                ? "text-[var(--parent-accent-ink)]"
                                : "text-[var(--ink-secondary)]"
                            }`}
                          >
                            ({pick(child.className, child.classNameEn)})
                          </span>
                          {childUnread > 0 && (
                            <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-700 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                              {childUnread}
                            </span>
                          )}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => {
                        setShowBindDrawer((prev) => !prev);
                        setShowManageDrawer(false);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-dashed border-[var(--role-primary)] bg-[var(--parent-card-sub)] px-2.5 py-1.5 text-xs font-semibold text-[var(--parent-soft-pill-ink)] transition hover:border-[var(--role-primary)] hover:bg-[var(--role-soft)]"
                    >
                      {showBindDrawer ? (
                        <>
                          <X className="h-3.5 w-3.5 shrink-0" />
                          <span>{t.parent.closeBindDrawerBtn}</span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-3.5 w-3.5 shrink-0" />
                          <span>{t.parent.bindAnotherChildBtn}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="manage-children-button"
                      onClick={() => {
                        setShowManageDrawer((prev) => !prev);
                        setShowBindDrawer(false);
                        setManageError(null);
                        setManageNotice(null);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
                    >
                      <Settings2 className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {showManageDrawer ? t.ai.close : t.loop9.manageChildrenBtn}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Compact Attendance Summary Pills */}
                {hub && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                    <span className="rounded-lg border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-1 font-semibold text-[var(--tone-success-ink)]">
                      {t.parent.attendanceCountsPresent} {hub.attendanceSummary.present}
                    </span>
                    <span className="rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-1 font-semibold text-[var(--tone-warning-ink)]">
                      {t.parent.attendanceCountsLate} {hub.attendanceSummary.late}
                    </span>
                    <span className="rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-1 font-semibold text-[var(--tone-danger-ink)]">
                      {t.parent.attendanceCountsAbsent} {hub.attendanceSummary.absent}
                    </span>
                    <span className="rounded-lg border border-[var(--surface-border)] bg-[var(--parent-soft-pill)] px-2 py-1 font-semibold text-[var(--ink-secondary)]">
                      {t.parent.attendanceCountsExcused} {hub.attendanceSummary.excused}
                    </span>
                  </div>
                )}
              </div>

              {childDrawers}
            </section>
          )}
        </>
      ) : (
        <section
          data-testid="parent-subpage-header"
          className="print-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 shadow-2xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                <Users className="h-4 w-4" />
              </span>
              <h1 className="truncate text-sm font-bold tracking-tight text-[var(--ink-primary)] sm:text-base">
                {subpageTitle}
              </h1>

              {linkedChildren.length > 1 ? (
                <>
                  <div className="hidden h-4 w-px bg-[var(--surface-border)] sm:block" />
                  <div className="flex flex-wrap items-center gap-1.5">
                    {linkedChildren.map((child) => {
                      const isActive = child.studentId === activeChildId;
                      const childUnread = unreadByChild?.[child.studentId] ?? 0;
                      return (
                        <button
                          key={child.studentId}
                          type="button"
                          data-testid={isActive ? "parent-hero-child-badge" : undefined}
                          onClick={() => onSelectChild(child.studentId)}
                          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold transition ${
                            isActive
                              ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                              : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          <UserCheck className="h-3 w-3 shrink-0" />
                          <span>{pick(child.displayName, child.displayNameEn)}</span>
                          {childUnread > 0 && (
                            <span className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-rose-700 px-1 py-0.2 text-[10px] font-bold text-white tabular-nums">
                              {childUnread}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                activeChildName && (
                  <span
                    data-testid="parent-hero-child-badge"
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]"
                  >
                    <UserCheck className="h-3 w-3 shrink-0" />
                    <span>{activeChildName}</span>
                    {activeChildClass && (
                      <span className="hidden text-[11px] font-normal text-[var(--ink-secondary)] sm:inline">
                        · {activeChildClass}
                      </span>
                    )}
                  </span>
                )
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium tabular-nums">
              <span className="hidden whitespace-nowrap rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[var(--role-soft-ink)] md:inline-flex">
                {t.parent.statAttendanceRate}:{" "}
                <strong className="ml-1 font-semibold">{attendanceDisplay}</strong>
              </span>
              <span className="hidden whitespace-nowrap rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-0.5 text-[var(--ink-secondary)] md:inline-flex">
                {t.parent.statAvgScore}:{" "}
                <strong className="ml-1 font-semibold text-[var(--ink-primary)]">
                  {avgScoreDisplay}
                </strong>
              </span>

              {linkedChildren.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setShowBindDrawer((prev) => !prev);
                      setShowManageDrawer(false);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-dashed border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90"
                  >
                    {showBindDrawer ? (
                      <>
                        <X className="h-3.5 w-3.5 shrink-0" />
                        <span>{t.parent.closeBindDrawerBtn}</span>
                      </>
                    ) : (
                      <>
                        <Plus className="h-3.5 w-3.5 shrink-0" />
                        <span className="hidden sm:inline">{t.parent.bindAnotherChildBtn}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    data-testid="manage-children-button"
                    onClick={() => {
                      setShowManageDrawer((prev) => !prev);
                      setShowBindDrawer(false);
                      setManageError(null);
                      setManageNotice(null);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <Settings2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="hidden sm:inline">
                      {showManageDrawer ? t.ai.close : t.loop9.manageChildrenBtn}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>

          {linkedChildren.length > 0 && childDrawers}
        </section>
      )}

      <ErrorBoundary
        key={activeTab}
        onReset={() => {
          void onRefresh(activeChildId);
          if (activeChildId) {
            void loadChildHub(activeChildId);
          }
        }}
      >
      <div className="k12-tab-enter">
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
          onQuickLeave={handleQuickLeave}
          onAskAiForAssignment={handleAskAiForAssignment}
          onAnnouncementAcknowledged={handleAnnouncementAcknowledged}
        />
      )}

      {activeTab === "textbooks" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <TextbookLibraryPanel
            role="parent"
            currentUserId={dashboard.currentUser.id}
            studentId={activeChildId}
            weakKnowledgePoints={weakKnowledgePoints.map((wp) => wp.knowledgePoint)}
            onParentAskAI={({ textbook, chapter, prompt }) => {
              if (agent) {
                const tbTitle = pick(textbook.titleZh, textbook.titleEn);
                const chTitle = pick(chapter.titleZh, chapter.titleEn);
                agent.openDrawer({
                  prompt,
                  autoSend: false,
                  transientEntity: {
                    type: "chapter",
                    id: chapter.id,
                    label: `${tbTitle} · ${chTitle}`,
                    sublabel: pick(textbook.subjectZh, textbook.subjectEn),
                  },
                });
                return;
              }
              setAiAdvisorInitialPrompt(prompt);
              onChangeTab?.("weekly-reports");
            }}
            onParentContactTeacher={({ textbook, chapter, subjectHint, subjectHintEn }) => {
              const tbTitle = pick(textbook.titleZh, textbook.titleEn);
              const chTitle = pick(chapter.titleZh, chapter.titleEn);
              const childName = hub
                ? pick(hub.child.displayName, hub.child.displayNameEn)
                : "";
              handleContactTeacher({
                subjectHint,
                subjectHintEn,
                subject:
                  locale === "en"
                    ? `Question about ${tbTitle} - ${chTitle}`
                    : `关于《${tbTitle}》${chTitle}的家庭辅导咨询`,
                body:
                  locale === "en"
                    ? `Hello teacher, I am reviewing "${tbTitle} - ${chTitle}" with ${childName || "my child"}. Could you advise on key points to focus on at home?`
                    : `老师您好，我正在辅导${childName || "孩子"}预习/复习《${tbTitle}》的「${chTitle}」，请问在家练习时应重点关注哪些知识点？`,
              });
            }}
          />
          </ContentFadeIn>
        </Suspense>
      )}

      {activeTab === "weekly-reports" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <ParentWeeklyReportPanel
              studentId={activeChildId}
              aiSettings={aiSettings}
              onChildLinked={handleChildLinked}
              initialPrompt={aiAdvisorInitialPrompt}
              onConsumeInitialPrompt={() => setAiAdvisorInitialPrompt(null)}
            />
          </ContentFadeIn>
        </Suspense>
      )}

      {activeTab === "attendance" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <ParentTimetableNoticesPanel
              hub={hub}
              currentUserId={dashboard.currentUser.id}
              loading={loadingHub}
              hubError={hubError}
              hasLinkedChild={Boolean(activeChildId)}
              autoOpenLeaveModal={autoOpenLeaveModal}
              onConsumeAutoOpenLeaveModal={() => setAutoOpenLeaveModal(false)}
              onRetry={activeChildId ? () => void loadChildHub(activeChildId) : undefined}
              onChildLinked={handleChildLinked}
              onAnnouncementAcknowledged={(announcementId, acknowledgedAt) => {
                handleAnnouncementAcknowledged(announcementId, acknowledgedAt);
                onRefreshUnread?.();
              }}
              focusEntityId={
                notificationFocus?.tab === "attendance" ? notificationFocus.targetEntityId : null
              }
              onConsumeFocusEntity={onConsumeNotificationFocus}
            />
          </ContentFadeIn>
        </Suspense>
      )}

      {activeTab === "communication" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <ParentMessagingPanel
              studentId={activeChildId}
              currentUserId={dashboard.currentUser.id}
              aiSettings={aiSettings}
              onChildLinked={handleChildLinked}
              draft={messagingDraft}
              onConsumeDraft={() => setMessagingDraft(null)}
              onUnreadChange={onUnreadChange}
              onChildUnreadChange={onChildUnreadChange}
              onRefreshUnread={onRefreshUnread}
            />
          </ContentFadeIn>
        </Suspense>
      )}
      </div>
      </ErrorBoundary>
    </div>
  );
}

function ParentStat({
  label,
  value,
  hint,
  onClick,
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  onClick?: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="group flex flex-col justify-between rounded-xl border border-white/15 bg-white/10 px-3 py-2.5 text-left backdrop-blur-xs transition hover:border-white/30 hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:outline-none sm:px-4 sm:py-3"
    >
      <div className="flex items-center justify-between gap-1">
        <p className="text-[11px] font-medium text-[var(--parent-accent-ink)] sm:text-xs">{label}</p>
        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-white/60 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-white" />
      </div>
      <p className="mt-1 text-xl font-bold text-white tabular-nums sm:text-2xl">{value}</p>
      {hint && (
        <p className="mt-1 line-clamp-1 text-[10px] leading-tight text-[var(--parent-accent-ink)]/90 sm:text-[11px]">
          {hint}
        </p>
      )}
    </button>
  );
}
