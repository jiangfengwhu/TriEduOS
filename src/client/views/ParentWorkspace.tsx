import {
  ArrowLeft,
  BookOpen,
  Focus,
  Library,
  Minimize2,
  Plus,
  Settings2,
  Sparkles,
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
  ParentUnifiedFeedResponse,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { useOptionalGlobalAgentActions } from "../agent/GlobalAgentProvider";
import { useAgentContextBridge } from "../agent/useAgentContextBridge";
import { ParentLinkChildCard } from "../components/parent/ParentLinkChildCard";
import type { ParentMessagingDraft } from "../components/parent/ParentMessagingPanel";
import { ParentOverviewTimelinePanel } from "../components/parent/ParentOverviewTimelinePanel";
import { Button } from "../components/ui/Button";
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
import { useWorkspaceFocusMode } from "../hooks/useWorkspaceFocusMode";
import {
  unlinkParentChildApi,
  updateParentChildRelationshipApi,
} from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { setStoredFeatureFlagOverride, useFeatureFlags } from "../lib/featureFlags";
import { safeScrollIntoView } from "../lib/motion";
import type { NotificationNavigationTarget } from "../lib/notification-router";
import { buildHomeworkTutoringContext } from "../lib/parent-hub";
import { isAbortError } from "../lib/useAsyncResource";
import {
  consumeOrFetchParentChildHub,
  fetchOrRefreshParentUnifiedFeed,
  getCachedParentChildHub,
  getCachedParentUnifiedFeed,
  setCachedParentChildHub,
  setCachedParentUnifiedFeed,
} from "../lib/workspace-prefetch";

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
  externalDrawerAction?: { type: "bind" | "manage"; seq: number } | null;
  onConsumeExternalDrawerAction?: () => void;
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
  externalDrawerAction,
  onConsumeExternalDrawerAction,
}: ParentWorkspaceProps) {
  const { locale, t, pick } = useI18n();
  const featureFlags = useFeatureFlags("parent", dashboard.currentUser.id);
  const confirm = useConfirm();
  const agent = useOptionalGlobalAgentActions();
  const linkedChildren = useMemo(() => dashboard.linkedChildren ?? [], [dashboard.linkedChildren]);
  const hasMultipleChildren = linkedChildren.length >= 2;
  const activeChildId =
    (selectedChildId && selectedChildId !== "all" ? selectedChildId : undefined) ||
    dashboard.childSummary?.studentId ||
    linkedChildren[0]?.studentId;
  const [allChildrenMode, setAllChildrenMode] = useState(
    () => hasMultipleChildren && selectedChildId === "all",
  );
  const isAllChildrenView = hasMultipleChildren && (allChildrenMode || selectedChildId === "all");
  const prevSelectedChildIdRef = useRef<string | undefined>(selectedChildId);

  const [hub, setHub] = useState<ParentChildHubResponse | null>(() =>
    activeChildId ? getCachedParentChildHub(dashboard.currentUser.id, activeChildId) : null,
  );
  const [loadingHub, setLoadingHub] = useState(false);
  const [hubError, setHubError] = useState<string | null>(null);
  const [unifiedFeed, setUnifiedFeed] = useState<ParentUnifiedFeedResponse | null>(() =>
    getCachedParentUnifiedFeed(dashboard.currentUser.id),
  );
  const [loadingUnifiedFeed, setLoadingUnifiedFeed] = useState(false);
  const [unifiedFeedError, setUnifiedFeedError] = useState<string | null>(null);
  const [showBindDrawer, setShowBindDrawer] = useState(false);
  const [showManageDrawer, setShowManageDrawer] = useState(false);
  const [relDrafts, setRelDrafts] = useState<Record<string, "mother" | "father" | "guardian">>({});
  const [manageBusyId, setManageBusyId] = useState<string | null>(null);
  const [manageNotice, setManageNotice] = useState<string | null>(null);
  const [manageError, setManageError] = useState<string | null>(null);
  const [messagingDraft, setMessagingDraft] = useState<ParentMessagingDraft | null>(null);
  const [aiAdvisorInitialPrompt, setAiAdvisorInitialPrompt] = useState<string | null>(null);
  const [autoOpenLeaveModal, setAutoOpenLeaveModal] = useState(false);
  const reqSeqRef = useRef(0);
  const feedReqSeqRef = useRef(0);

  // 当外部切换指定子女或子女数少于 2 时，自动退出「全部孩子」聚合模式
  useEffect(() => {
    if (!hasMultipleChildren && allChildrenMode) {
      setAllChildrenMode(false);
    }
    if (prevSelectedChildIdRef.current !== selectedChildId) {
      prevSelectedChildIdRef.current = selectedChildId;
      if (selectedChildId === "all" && hasMultipleChildren) {
        setAllChildrenMode(true);
      } else if (selectedChildId && selectedChildId !== "all") {
        setAllChildrenMode(false);
      }
    }
  }, [selectedChildId, hasMultipleChildren, allChildrenMode]);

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
        setCachedParentChildHub(dashboard.currentUser.id, studentId, data);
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

  const loadUnifiedFeed = useCallback(
    async (signal?: AbortSignal, forceRefresh = false) => {
      const seq = ++feedReqSeqRef.current;
      setLoadingUnifiedFeed(true);
      setUnifiedFeedError(null);
      try {
        const data = await fetchOrRefreshParentUnifiedFeed(
          dashboard.currentUser.id,
          signal,
          { forceRefresh },
        );
        if (signal?.aborted || seq !== feedReqSeqRef.current) return;
        setCachedParentUnifiedFeed(dashboard.currentUser.id, data);
        setUnifiedFeed(data);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted || seq !== feedReqSeqRef.current) return;
        setUnifiedFeedError(getLocalizedErrorMessage(err, t, t.parent.hubLoadError));
      } finally {
        if (!signal?.aborted && seq === feedReqSeqRef.current) {
          setLoadingUnifiedFeed(false);
        }
      }
    },
    [dashboard.currentUser.id, t],
  );

  useEffect(() => {
    // 优先复用对应子女的 Hub 缓存快照并后台静默刷新，避免无条件 setHub(null) 导致整页空白闪烁
    setHubError(null);
    if (!activeChildId) {
      setHub(null);
      return;
    }
    const cached = getCachedParentChildHub(dashboard.currentUser.id, activeChildId);
    if (cached) {
      setHub(cached);
    }
    const controller = new AbortController();
    void loadChildHub(activeChildId, controller.signal);
    return () => controller.abort();
  }, [activeChildId, dashboard.currentUser.id, loadChildHub]);

  useEffect(() => {
    if (!isAllChildrenView || activeTab !== "overview") return;
    setUnifiedFeedError(null);
    const cached = getCachedParentUnifiedFeed(dashboard.currentUser.id);
    if (cached) {
      setUnifiedFeed(cached);
    }
    const controller = new AbortController();
    void loadUnifiedFeed(controller.signal);
    return () => controller.abort();
  }, [isAllChildrenView, activeTab, dashboard.currentUser.id, loadUnifiedFeed]);

  useEffect(() => {
    if (!externalDrawerAction) return;
    if (externalDrawerAction.type === "bind") {
      setShowBindDrawer(true);
      setShowManageDrawer(false);
    } else if (externalDrawerAction.type === "manage") {
      setShowManageDrawer(true);
      setShowBindDrawer(false);
      setManageError(null);
      setManageNotice(null);
    }
    onConsumeExternalDrawerAction?.();
  }, [externalDrawerAction, onConsumeExternalDrawerAction]);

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

  function handleContactTeacher(draft: ParentMessagingDraft & { studentId?: string }) {
    if (draft.studentId && draft.studentId !== activeChildId) {
      setAllChildrenMode(false);
      onSelectChild(draft.studentId);
    } else if (isAllChildrenView) {
      setAllChildrenMode(false);
    }
    setMessagingDraft(draft);
    onChangeTab?.("communication");
  }

  const handleSelectSpecificChild = useCallback(
    (studentId: string) => {
      setAllChildrenMode(false);
      onSelectChild(studentId);
    },
    [onSelectChild],
  );

  const handleSelectAllChildren = useCallback(() => {
    if (!hasMultipleChildren) return;
    setAllChildrenMode(true);
    if (activeTab !== "overview") {
      onChangeTab?.("overview");
    }
  }, [hasMultipleChildren, activeTab, onChangeTab]);

  const handleAnnouncementAcknowledged = useCallback(
    (announcementId: string, acknowledgedAt: string) => {
      setHub((prev) => {
        if (!prev) return prev;
        const next: ParentChildHubResponse = {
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
        };
        setCachedParentChildHub(dashboard.currentUser.id, next.child.studentId, next);
        return next;
      });
      setUnifiedFeed((prev) => {
        if (!prev) return prev;
        const next: ParentUnifiedFeedResponse = {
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
          summary: {
            ...prev.summary,
            unreadAnnouncements: Math.max(0, prev.summary.unreadAnnouncements - 1),
          },
        };
        setCachedParentUnifiedFeed(dashboard.currentUser.id, next);
        return next;
      });
    },
    [dashboard.currentUser.id],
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

  const positiveSummaryCopy = useMemo(() => {
    if (!hub) return t.parent.welcomeSubtitle;
    if (hub.assignmentSummary.pending === 0 && hub.assignmentSummary.total > 0) {
      return locale === "en"
        ? "All recent tasks are on track. Keep up the steady rhythm together."
        : "本周作业节奏稳健，已完成全部近期任务，继续保持温和陪伴。";
    }
    if (hub.attendanceSummary.absent === 0 && hub.attendanceSummary.late === 0) {
      return locale === "en"
        ? "Steady attendance this week. Review key notes at a comfortable pace."
        : "近期出勤平稳，可按孩子节奏轻松跟进本周学习进展。";
    }
    return t.parent.welcomeSubtitle;
  }, [hub, locale, t.parent.welcomeSubtitle]);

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
        agent.triggerInlinePrompt({
          prompt,
          autoSend: false,
          transientEntity: entity,
          targetSlot: "parent-timeline-ai",
        });
        return;
      }
      setAiAdvisorInitialPrompt(prompt);
      onChangeTab?.("weekly-reports");
    },
    [activeChildName, agent, locale, onChangeTab],
  );

  const isOverview = activeTab === "overview";
  const supportsFocusMode = activeTab === "weekly-reports" || activeTab === "textbooks";
  const { focusMode, toggleFocusMode, exitFocusMode } = useWorkspaceFocusMode({
    enabled: supportsFocusMode,
  });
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
                    <p className="text-xs text-[var(--ink-muted)]">
                      {pick(child.className, child.classNameEn)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-xs font-medium text-[var(--ink-secondary)]">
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
                      className="rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:opacity-90 disabled:opacity-50"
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
      {/* Low-Anxiety Matte Growth Journal Header (Overview) vs Single-Row Neutral Context Bar (Sub-pages) */}
      {isOverview ? (
        <section
          data-testid="parent-growth-journal-header"
          className="parent-journal-card print-hidden rounded-2xl p-4 sm:p-5 lg:p-6"
        >
          {/* Top Row: Calm Eyebrow, Personalized Title & Textbooks Quick-Entry Pill */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium tracking-wider text-[var(--ink-muted)]">
                {locale === "en" ? "Companion Journal · Weekly Overview" : "伴学手账 · 本周概览"}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-semibold tracking-tight text-[var(--ink-primary)] sm:text-xl">
                  {isAllChildrenView
                    ? t.parent.allChildrenJournalTitle
                    : activeChildName
                      ? locale === "en"
                        ? `${activeChildName}'s Weekly Growth Journal`
                        : `${activeChildName}的本周成长手账`
                      : t.parent.welcomeTitle}
                </h1>
                {!isAllChildrenView && activeChildName && activeChildClass && (
                  <span
                    data-testid="parent-hero-child-badge"
                    className="hidden items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--role-soft-ink)] sm:inline-flex"
                  >
                    <UserCheck className="h-3 w-3 shrink-0" />
                    <span>{activeChildClass}</span>
                  </span>
                )}
              </div>
              <p className="mt-1 hidden max-w-2xl text-xs leading-relaxed text-[var(--ink-secondary)] sm:block">
                {isAllChildrenView ? t.parent.allChildrenSubtitle : positiveSummaryCopy}
              </p>
            </div>

            {/* Subtle Quick-Entry Pill for Textbooks & Standards (Gated by enableParentTextbooksNav) */}
            {featureFlags.enableParentTextbooksNav && (
              <button
                type="button"
                data-testid="parent-textbooks-quick-entry"
                onClick={() => onChangeTab?.("textbooks")}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                <span>{locale === "en" ? "Textbooks" : "教材标准"}</span>
              </button>
            )}
          </div>

          {/* 多孩家庭顶部快速切换栏：首项提供「全部孩子」聚合入口 */}
          {hasMultipleChildren && (
            <div
              data-testid="parent-overview-child-switcher"
              className="mt-3 flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                data-testid="parent-switch-all-children-btn"
                aria-pressed={isAllChildrenView}
                onClick={handleSelectAllChildren}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  isAllChildrenView
                    ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                    : "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <Users className="h-3.5 w-3.5 shrink-0" />
                <span>{t.parent.allChildrenTab}</span>
                <span className="rounded-full bg-[var(--surface-card)] px-1.5 py-0.2 text-xs font-bold text-[var(--ink-secondary)] tabular-nums">
                  {linkedChildren.length}
                </span>
              </button>
              {linkedChildren.map((child) => {
                const isActive = !isAllChildrenView && child.studentId === activeChildId;
                const childUnread = unreadByChild?.[child.studentId] ?? 0;
                return (
                  <button
                    key={child.studentId}
                    type="button"
                    data-testid={`parent-overview-child-btn-${child.studentId}`}
                    aria-pressed={isActive}
                    onClick={() => handleSelectSpecificChild(child.studentId)}
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                      isActive
                        ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                        : "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <UserCheck className="h-3 w-3 shrink-0" />
                    <span>{pick(child.displayName, child.displayNameEn)}</span>
                    {childUnread > 0 && (
                      <span className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-[var(--badge-unread-bg)] px-1 py-0.2 text-xs font-bold text-[var(--badge-unread-ink)] tabular-nums">
                        {childUnread}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Soft Warm-Mineral Single-Row Progress Summary Strip */}
          <div
            data-testid="parent-progress-summary-strip"
            className="mt-3.5 grid grid-cols-3 divide-x divide-[var(--surface-border)] rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2 py-2.5 sm:mt-4 sm:px-3 sm:py-3"
          >
            <button
              type="button"
              data-testid="parent-summary-attendance"
              onClick={() => onChangeTab?.("attendance")}
              className="rounded-lg px-2 py-0.5 text-left transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:px-3"
            >
              <span className="block truncate text-xs text-[var(--ink-muted)]">
                {locale === "en" ? "Attendance" : "近一周出勤"}
              </span>
              <span className="mt-0.5 block text-[15px] font-semibold text-[var(--ink-primary)] tabular-nums sm:text-base">
                {isAllChildrenView && unifiedFeed
                  ? `${unifiedFeed.summary.attendanceRate}%`
                  : attendanceDisplay}
              </span>
            </button>

            <button
              type="button"
              data-testid="parent-summary-tasks"
              onClick={() => scrollToOverviewSection("parent-assignments-section")}
              className="rounded-lg px-2 py-0.5 text-left transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:px-3"
            >
              <span className="block truncate text-xs text-[var(--ink-muted)]">
                {isAllChildrenView
                  ? locale === "en"
                    ? "Pending Tasks"
                    : "全部待办"
                  : locale === "en"
                    ? "Homework"
                    : "作业完成"}
              </span>
              <span className="mt-0.5 block text-[15px] font-semibold text-[var(--ink-primary)] tabular-nums sm:text-base">
                {isAllChildrenView && unifiedFeed
                  ? String(unifiedFeed.summary.pendingAssignments + unifiedFeed.summary.returnedAssignments)
                  : completedDisplay}
              </span>
            </button>

            <button
              type="button"
              data-testid="parent-summary-score"
              onClick={() => scrollToOverviewSection("parent-assignments-section")}
              className="rounded-lg px-2 py-0.5 text-left transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:px-3"
            >
              <span className="block truncate text-xs text-[var(--ink-muted)]">
                {isAllChildrenView
                  ? locale === "en"
                    ? "Unread Notices"
                    : "未读公告"
                  : locale === "en"
                    ? "Avg Score"
                    : "测验均分"}
              </span>
              <span className="mt-0.5 block text-[15px] font-semibold text-[var(--role-accent-fg)] tabular-nums sm:text-base">
                {isAllChildrenView && unifiedFeed
                  ? String(unifiedFeed.summary.unreadAnnouncements)
                  : avgScoreDisplay}
              </span>
            </button>
          </div>

          {/* Expandable Child Bind / Manage Drawers (Opened on demand from Topbar or Subpage Controls) */}
          {(showBindDrawer || showManageDrawer) && childDrawers}
        </section>
      ) : focusMode && supportsFocusMode ? (
        <div
          data-testid="parent-focus-strip"
          className="print-hidden flex items-center justify-between gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 shadow-2xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Focus className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
            <h1 className="truncate text-sm font-semibold text-[var(--ink-primary)]">
              {subpageTitle}
            </h1>
            {activeChildName && (
              <span
                data-testid="parent-hero-child-badge"
                className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-medium text-[var(--role-soft-ink)]"
              >
                {activeChildName}
              </span>
            )}
          </div>
          <button
            type="button"
            data-testid="parent-focus-exit-btn"
            onClick={exitFocusMode}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            {locale === "en" ? "Exit Focus (Esc)" : "退出专注 (Esc)"}
          </button>
        </div>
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
                    <button
                      type="button"
                      data-testid="parent-subpage-all-children-btn"
                      onClick={handleSelectAllChildren}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      <Users className="h-3 w-3 shrink-0" />
                      <span>{t.parent.allChildrenTab}</span>
                    </button>
                    {linkedChildren.map((child) => {
                      const isActive = child.studentId === activeChildId;
                      const childUnread = unreadByChild?.[child.studentId] ?? 0;
                      return (
                        <button
                          key={child.studentId}
                          type="button"
                          data-testid={isActive ? "parent-hero-child-badge" : undefined}
                          onClick={() => handleSelectSpecificChild(child.studentId)}
                          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                            isActive
                              ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                              : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          <UserCheck className="h-3 w-3 shrink-0" />
                          <span>{pick(child.displayName, child.displayNameEn)}</span>
                          {childUnread > 0 && (
                            <span className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-[var(--badge-unread-bg)] px-1 py-0.2 text-xs font-bold text-[var(--badge-unread-ink)] tabular-nums">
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
                      <span className="hidden text-xs font-normal text-[var(--ink-secondary)] sm:inline">
                        · {activeChildClass}
                      </span>
                    )}
                  </span>
                )
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium tabular-nums">
              {supportsFocusMode && (
                <button
                  type="button"
                  data-testid="parent-focus-mode-toggle"
                  onClick={toggleFocusMode}
                  aria-pressed={focusMode}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Focus className="h-3.5 w-3.5 shrink-0" />
                  <span>{locale === "en" ? "Focus Mode" : "专注阅读"}</span>
                </button>
              )}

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
          isTransitioning={Boolean(
            !isAllChildrenView && hub && activeChildId && hub.child.studentId !== activeChildId && loadingHub,
          )}
          unifiedMode={isAllChildrenView}
          unifiedFeed={unifiedFeed}
          unifiedLoading={loadingUnifiedFeed}
          unifiedError={unifiedFeedError}
          onRetryUnified={() => void loadUnifiedFeed(undefined, true)}
          onSelectChildFromFeed={handleSelectSpecificChild}
          onRetry={activeChildId ? () => void loadChildHub(activeChildId, undefined, true) : undefined}
          onChildLinked={handleChildLinked}
          onContactTeacher={handleContactTeacher}
          onOpenWeeklyReports={() => onChangeTab?.("weekly-reports")}
          onQuickLeave={handleQuickLeave}
          onAskAiForAssignment={handleAskAiForAssignment}
          onAnnouncementAcknowledged={handleAnnouncementAcknowledged}
          focusEntityId={
            notificationFocus?.tab === "overview" ? notificationFocus.targetEntityId : null
          }
          onConsumeFocusEntity={onConsumeNotificationFocus}
        />
      )}

      {activeTab === "textbooks" && !featureFlags.enableParentTextbooksNav && (
        <section
          data-testid="parent-textbooks-disabled-guard"
          aria-labelledby="parent-textbooks-disabled-title"
          className="ll-paper-pad mx-auto my-4 max-w-2xl rounded-[var(--ll-radius-paper)] border border-[var(--ll-border)] p-6 shadow-[var(--ll-shadow-card)] sm:p-8"
        >
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
              <Library className="h-6 w-6" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <h2
                id="parent-textbooks-disabled-title"
                className="text-base font-bold tracking-tight text-[var(--ink-primary)] sm:text-lg"
              >
                {t.workspaceModules.parentTextbooksDisabledTitle}
              </h2>
              <p className="text-xs leading-relaxed text-[var(--ink-secondary)] sm:text-sm">
                {t.workspaceModules.parentTextbooksDisabledDesc}
              </p>
            </div>
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-[var(--ll-border-subtle)] pt-5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="parent-textbooks-fallback-overview-btn"
              onClick={() => onChangeTab?.("overview")}
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.workspaceModules.parentTextbooksBackToOverviewBtn}</span>
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              data-testid="parent-textbooks-enable-module-btn"
              onClick={() => {
                setStoredFeatureFlagOverride(
                  "enableParentTextbooksNav",
                  true,
                  dashboard.currentUser.id,
                );
              }}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.workspaceModules.parentTextbooksEnableModuleBtn}</span>
            </Button>
          </div>
        </section>
      )}

      {activeTab === "textbooks" && featureFlags.enableParentTextbooksNav && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <TextbookLibraryPanel
            role="parent"
            currentUserId={dashboard.currentUser.id}
            studentId={activeChildId}
            weakKnowledgePoints={weakKnowledgePoints.map((wp) => wp.knowledgePoint)}
            onParentAskAI={({ textbook, chapter, prompt }) => {
              setAiAdvisorInitialPrompt(prompt);
              onChangeTab?.("weekly-reports");
              if (agent) {
                const tbTitle = pick(textbook.titleZh, textbook.titleEn);
                const chTitle = pick(chapter.titleZh, chapter.titleEn);
                agent.triggerInlinePrompt({
                  prompt,
                  autoSend: false,
                  targetSlot: "parent-weekly-report-ai",
                  transientEntity: {
                    type: "chapter",
                    id: chapter.id,
                    label: `${tbTitle} · ${chTitle}`,
                    sublabel: pick(textbook.subjectZh, textbook.subjectEn),
                  },
                });
              }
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
