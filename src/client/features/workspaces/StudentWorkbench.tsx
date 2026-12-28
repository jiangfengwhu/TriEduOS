import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Bell, Focus, Heart, Lock, MessageSquare, Plus, Settings2 } from "lucide-react";
import type {
  NotificationItem,
  StudentAssignmentDetail,
  StudentEncouragementsResponse,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";
import {
  fetchNotificationsApi,
  fetchStudentEncouragements,
  fetchStudentHub,
  markNotificationReadApi,
  openAISettingsModal,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { useRegisterAssistantContext } from "@/features/agent/GlobalAssistantContext";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import { StudentOverviewView } from "@/features/student/StudentOverviewView";
import {
  collectActiveTimedQuizzes,
  deriveClockOffsetFromAssignments,
} from "@/lib/timed-quiz-guard";
import {
  handleStudentAgentCardAction,
  JoinClassDialog,
  readStudentFocusMode,
  shouldRefreshOnStudentActionUpdate,
  STUDENT_FOCUS_MODE_EVENT,
  STUDENT_FOCUS_MODE_STORAGE_KEY,
  writeStudentFocusMode,
  type StudentNotificationFocus,
  type StudentTabId,
  type TutorLaunchContext,
} from "@/features/student/shared";

const StudentAssignmentsView = lazy(() =>
  import("@/features/student/StudentAssignmentsView").then((m) => ({
    default: m.StudentAssignmentsView,
  })),
);
const StudentMistakesView = lazy(() =>
  import("@/features/student/StudentMistakesView").then((m) => ({
    default: m.StudentMistakesView,
  })),
);
const StudentScheduleNoticesView = lazy(() =>
  import("@/features/student/StudentScheduleNoticesView").then((m) => ({
    default: m.StudentScheduleNoticesView,
  })),
);
const StudentTextbooksView = lazy(() =>
  import("@/features/student/StudentTextbooksView").then((m) => ({
    default: m.StudentTextbooksView,
  })),
);
const StudentTutorView = lazy(() =>
  import("@/features/student/StudentTutorView").then((m) => ({
    default: m.StudentTutorView,
  })),
);

const TAB_LABELS: Record<string, string> = {
  overview: "学习书桌",
  assignments: "活页作业",
  mistakes: "错题与学情",
  tutor: "苏格拉底助教",
  textbooks: "教材阅读台",
  schedule: "课表与公告",
};

function StudentViewFallback() {
  return (
    <Paper stock="paper" seed="student-tab-loading" className="w-full space-y-4 p-6">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </Paper>
  );
}

export interface StudentNotificationRouteAction {
  targetTab: "assignments" | "schedule";
  assignmentId: string | null;
  shouldFocusEncouragement: boolean;
  badgeLabel: string;
  actionLabel: string;
}

export function filterStudentStripNotifications(
  notifications: NotificationItem[],
): NotificationItem[] {
  return notifications.filter((n) => {
    if (n.isRead) return false;
    if (n.category === "message") {
      return n.targetView === "overview" || n.targetView === "schedule";
    }
    if (n.category === "assignment") {
      return n.targetView === "assignments" || n.targetView === "schedule";
    }
    if (n.category === "announcement") {
      return n.targetView === "schedule" || n.targetView === "overview";
    }
    return false;
  });
}

export function resolveStudentNotificationAction(
  notif: Pick<NotificationItem, "category" | "targetView" | "targetEntityId">,
): StudentNotificationRouteAction {
  if (
    notif.targetView === "assignments" ||
    (notif.category === "assignment" && notif.targetView !== "schedule")
  ) {
    return {
      targetTab: "assignments",
      assignmentId: notif.targetEntityId ?? null,
      shouldFocusEncouragement: false,
      badgeLabel: "作业回复提醒",
      actionLabel: "查看作业详情",
    };
  }
  if (notif.category === "assignment") {
    return {
      targetTab: "schedule",
      assignmentId: null,
      shouldFocusEncouragement: false,
      badgeLabel: "班级答疑提醒",
      actionLabel: "查看班级答疑",
    };
  }
  if (notif.category === "announcement") {
    return {
      targetTab: "schedule",
      assignmentId: null,
      shouldFocusEncouragement: false,
      badgeLabel: "公告回复提醒",
      actionLabel: "查看公告与课表",
    };
  }
  return {
    targetTab: "schedule",
    assignmentId: null,
    shouldFocusEncouragement: true,
    badgeLabel: "新鼓励提醒",
    actionLabel: "定位查看鼓励",
  };
}

export interface StudentWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onRefreshWorkspace?: () => void;
  notificationFocus?: StudentNotificationFocus | null;
  onClearNotificationFocus?: () => void;
  notificationSyncNonce?: number;
  onNotificationRead?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
}

function fallbackAssignmentsFromWorkspace(
  workspace: WorkspaceDashboardResponse | null,
): StudentAssignmentDetail[] {
  const list = workspace?.assignments ?? [];
  return list.map((asg) => ({
    ...asg,
    classId: asg.classId ?? workspace?.currentUser.classId ?? "",
    className: workspace?.currentUser.className ?? "我的班级",
    classNameEn: workspace?.currentUser.classNameEn ?? "My Class",
    assignmentType: asg.assignmentType === "quiz" ? "quiz" : "homework",
    questions: asg.questions ?? [],
    rubric: asg.rubric ?? [],
    submissionId: null,
    submissionContent: "",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionStatus: "pending",
    score: null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: null,
    gradedAt: null,
    isOverdue: false,
  }));
}

export function StudentWorkbench({
  workspace,
  activeTab,
  onSelectTab,
  onRefreshWorkspace,
  notificationFocus,
  onClearNotificationFocus,
  notificationSyncNonce = 0,
  onNotificationRead,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: StudentWorkbenchProps) {
  const [hub, setHub] = useState<StudentHubResponse | null>(null);
  const [encouragements, setEncouragements] = useState<StudentEncouragementsResponse | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState<NotificationItem[]>([]);
  const [localNotificationFocus, setLocalNotificationFocus] =
    useState<StudentNotificationFocus | null>(null);
  const [pendingAssignmentId, setPendingAssignmentId] = useState<string | null>(null);
  const [pendingMistakeMode, setPendingMistakeMode] = useState<
    "catalog" | "review" | "knowledge" | undefined
  >(undefined);
  const [tutorLaunchCtx, setTutorLaunchCtx] = useState<TutorLaunchContext | null>(null);
  const [activeTutorSessionId, setActiveTutorSessionId] = useState<string | null>(null);
  const [viewExamLocked, setViewExamLocked] = useState(false);
  const [examLockTickMs, setExamLockTickMs] = useState<number>(() => Date.now());
  const [joinClassOpen, setJoinClassOpen] = useState(false);
  const [focusMode, setFocusMode] = useState<boolean>(() => readStudentFocusMode());

  const handleSetFocusMode = useCallback((next: boolean) => {
    setFocusMode(next);
    writeStudentFocusMode(next);
  }, []);

  const handleToggleFocusMode = useCallback(() => {
    setFocusMode((prev) => {
      const next = !prev;
      writeStudentFocusMode(next);
      return next;
    });
  }, []);

  // 与 AppShell 双向同步专注模式状态（含顶栏「退出专注」按钮与跨标签页存储事件）
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleFocusEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: boolean }>).detail;
      if (typeof detail?.enabled === "boolean") {
        setFocusMode(detail.enabled);
      } else {
        setFocusMode(readStudentFocusMode());
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === STUDENT_FOCUS_MODE_STORAGE_KEY) {
        setFocusMode(event.newValue === "1");
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.altKey && event.shiftKey && event.key.toLowerCase() === "f")) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || target?.isContentEditable) return;
      event.preventDefault();
      handleToggleFocusMode();
    };
    window.addEventListener(STUDENT_FOCUS_MODE_EVENT, handleFocusEvent);
    window.addEventListener("storage", handleStorage);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener(STUDENT_FOCUS_MODE_EVENT, handleFocusEvent);
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleToggleFocusMode]);

  // 兼容路由回退：历史状态传入 knowledge-graph 自动落入 mistakes 的「知识掌握」子页签
  useEffect(() => {
    if (activeTab === "knowledge-graph") {
      setPendingMistakeMode("knowledge");
      onSelectTab("mistakes");
    }
  }, [activeTab, onSelectTab]);

  const loadStudentData = useCallback(async () => {
    const [hubRes, encRes, notifRes] = await Promise.allSettled([
      fetchStudentHub(),
      fetchStudentEncouragements(),
      fetchNotificationsApi({ unreadOnly: true, limit: 8 }),
    ]);
    if (hubRes.status === "fulfilled") {
      setHub(hubRes.value);
    }
    if (encRes.status === "fulfilled") {
      setEncouragements(encRes.value);
    }
    if (notifRes.status === "fulfilled") {
      setUnreadNotifications(notifRes.value.notifications ?? []);
    }
  }, []);

  useEffect(() => {
    void loadStudentData();
  }, [loadStudentData]);

  // 订阅 Agent 域级刷新事件：作业/公告/考勤/表扬/通知域写操作完成后静默同步学生工作台数据
  useAgentWorkspaceRefresh(
    ["assignments", "announcements", "attendance", "behavior", "notifications"],
    () => {
      void loadStudentData();
    },
  );

  // 接收来自 Agent 卡片/引用的实体聚焦信号，自动下发到对应子页签状态
  useEffect(() => {
    if (!pendingEntityFocus) return;
    if (pendingEntityFocus.tab === "assignments") {
      const targetId = pendingEntityFocus.assignmentId || pendingEntityFocus.entityId;
      if (targetId) {
        setPendingAssignmentId(targetId);
      }
    } else if (pendingEntityFocus.tab === "mistakes") {
      const sub = pendingEntityFocus.subtab;
      if (sub === "catalog" || sub === "review" || sub === "knowledge") {
        setPendingMistakeMode(sub);
      }
    }
  }, [pendingEntityFocus]);

  // 顶栏统一通知抽屉执行单条已读或全部已读后，同步刷新局部未读提示条，避免展示过期未读项
  useEffect(() => {
    if (notificationSyncNonce <= 0) return;
    let cancelled = false;
    void fetchNotificationsApi({ unreadOnly: true, limit: 8 })
      .then((res) => {
        if (!cancelled) {
          setUnreadNotifications(res.notifications ?? []);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [notificationSyncNonce]);

  const effectiveAssignments = useMemo(() => {
    if (hub?.assignments && hub.assignments.length > 0) return hub.assignments;
    return fallbackAssignmentsFromWorkspace(workspace);
  }, [hub?.assignments, workspace]);

  // 工作台级活跃限时测验锁真源：在拉取到最新作业列表时校准服务端时钟偏移，
  // 并在倒计时进行期间每秒重算，确保跨页签保持锁定、交卷或倒计时归零后自动解锁。
  const { clockOffsetMs, assignmentsSyncedAtMs } = useMemo(() => {
    const syncedAt = Date.now();
    return {
      clockOffsetMs: deriveClockOffsetFromAssignments(effectiveAssignments, syncedAt) ?? 0,
      assignmentsSyncedAtMs: syncedAt,
    };
  }, [effectiveAssignments]);

  const effectiveExamNowMs = Math.max(examLockTickMs, assignmentsSyncedAtMs);

  const hasActiveTimedQuiz = useMemo(
    () =>
      collectActiveTimedQuizzes({
        assignments: effectiveAssignments,
        startedAtMap: {},
        deadlineAtMap: {},
        clockOffsetMs,
        localNowMs: effectiveExamNowMs,
      }).some((entry) => entry.remainingSec > 0),
    [clockOffsetMs, effectiveAssignments, effectiveExamNowMs],
  );

  useEffect(() => {
    if (!hasActiveTimedQuiz) return;
    const timer = window.setInterval(() => {
      setExamLockTickMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [hasActiveTimedQuiz]);

  const effectiveAnnouncements = useMemo(() => {
    if (hub?.announcements && hub.announcements.length > 0) return hub.announcements;
    return workspace?.announcements ?? [];
  }, [hub?.announcements, workspace?.announcements]);

  const normalizedTab = activeTab === "knowledge-graph" ? "mistakes" : activeTab;
  const activeTabLabel = TAB_LABELS[normalizedTab] ?? "学习书桌";
  const examLocked = hasActiveTimedQuiz || (normalizedTab === "assignments" && viewExamLocked);

  const handleNavigateTab = useCallback(
    (tab: StudentTabId) => {
      if (tab === "knowledge-graph") {
        setPendingMistakeMode("knowledge");
        onSelectTab("mistakes");
        return;
      }
      onSelectTab(tab);
    },
    [onSelectTab],
  );

  const handleOpenAssignment = useCallback(
    (assignmentId: string) => {
      setPendingAssignmentId(assignmentId);
      onSelectTab("assignments");
    },
    [onSelectTab],
  );

  const handleOpenMistakeReview = useCallback(() => {
    setPendingMistakeMode("review");
    onSelectTab("mistakes");
  }, [onSelectTab]);

  const handleOpenKnowledgeMastery = useCallback(() => {
    setPendingMistakeMode("knowledge");
    onSelectTab("mistakes");
  }, [onSelectTab]);

  const handleLaunchTutor = useCallback(
    (ctx?: TutorLaunchContext) => {
      if (examLocked) return;
      if (ctx) {
        setTutorLaunchCtx({
          ...ctx,
          sourceTab: ctx.sourceTab ?? normalizedTab,
          sourceLabel: ctx.sourceLabel ?? activeTabLabel,
        });
      }
      onSelectTab("tutor");
    },
    [activeTabLabel, examLocked, normalizedTab, onSelectTab],
  );

  const handleRefreshAll = useCallback(() => {
    void loadStudentData();
    onRefreshWorkspace?.();
  }, [loadStudentData, onRefreshWorkspace]);

  const actionableNotifications = useMemo(
    () => filterStudentStripNotifications(unreadNotifications),
    [unreadNotifications],
  );
  const topNotification = actionableNotifications[0] ?? null;
  const topNotificationAction = useMemo(
    () => (topNotification ? resolveStudentNotificationAction(topNotification) : null),
    [topNotification],
  );

  const effectiveNotificationFocus = localNotificationFocus ?? notificationFocus ?? null;

  // 点击作业类通知（如教师回复私密评论/公开答疑）时自动定位打开对应作业详情与评论区
  useEffect(() => {
    if (
      effectiveNotificationFocus?.category === "assignment" &&
      effectiveNotificationFocus.targetEntityId
    ) {
      setPendingAssignmentId(effectiveNotificationFocus.targetEntityId);
      if (normalizedTab !== "assignments") {
        onSelectTab("assignments");
      }
      setLocalNotificationFocus(null);
      onClearNotificationFocus?.();
    }
  }, [effectiveNotificationFocus, normalizedTab, onClearNotificationFocus, onSelectTab]);

  const handleOpenEncouragementNotification = useCallback(
    (notif: NotificationItem) => {
      setUnreadNotifications((prev) => prev.filter((item) => item.id !== notif.id));
      onNotificationRead?.();
      void markNotificationReadApi(notif.id).catch(() => {});
      const route = resolveStudentNotificationAction(notif);
      if (route.targetTab === "assignments") {
        if (route.assignmentId) {
          setPendingAssignmentId(route.assignmentId);
        }
        setLocalNotificationFocus(null);
        onSelectTab("assignments");
        return;
      }
      if (route.shouldFocusEncouragement) {
        void fetchStudentEncouragements()
          .then((res) => setEncouragements(res))
          .catch(() => {});
        setLocalNotificationFocus({
          targetEntityId: notif.targetEntityId ?? null,
          category: notif.category,
          nonce: Date.now(),
        });
      } else {
        setLocalNotificationFocus(null);
      }
      onSelectTab(route.targetTab);
    },
    [onNotificationRead, onSelectTab],
  );

  const handleClearFocus = useCallback(() => {
    setLocalNotificationFocus(null);
    onClearNotificationFocus?.();
  }, [onClearNotificationFocus]);

  const currentUserId = workspace?.currentUser?.id ?? null;
  const currentStudentName = workspace?.currentUser?.displayName ?? null;
  const currentClassId = workspace?.currentUser?.classId ?? null;
  const currentClassName = workspace?.currentUser?.className ?? undefined;
  const className =
    hub?.enrolledClasses?.[0]?.className ?? workspace?.currentUser.className ?? "我的学习班级";

  const studentAssistantContext = useMemo(
    () => ({
      studentId: currentUserId,
      studentName: currentStudentName,
      classId: currentClassId,
      classNameLabel: currentClassName,
      entities: effectiveAssignments.slice(0, 2).map((a) => ({
        type: "assignment" as const,
        id: a.id,
        label: a.titleZh,
        sublabel: a.className,
      })),
      contextSummary: `${currentClassName ?? "我的班级"} · 当前共 ${effectiveAssignments.length} 份作业`,
      isExamLocked: examLocked,
      onCardAction: (
        card: Parameters<typeof handleStudentAgentCardAction>[0],
        action: Parameters<typeof handleStudentAgentCardAction>[1],
      ) => handleStudentAgentCardAction(card, action, handleNavigateTab, handleOpenAssignment),
      onActionUpdated: (action: Parameters<typeof shouldRefreshOnStudentActionUpdate>[0]) => {
        if (shouldRefreshOnStudentActionUpdate(action)) {
          handleRefreshAll();
        }
      },
    }),
    [
      currentClassId,
      currentClassName,
      currentStudentName,
      currentUserId,
      effectiveAssignments,
      examLocked,
      handleNavigateTab,
      handleOpenAssignment,
      handleRefreshAll,
    ],
  );
  useRegisterAssistantContext(studentAssistantContext, "workbench");

  return (
    <div
      className="flex w-full flex-col gap-5"
      data-testid="student-workbench"
      data-active-tab={normalizedTab}
      data-focus-mode={focusMode ? "true" : "false"}
      data-student-workbench="looseleaf-m3"
    >
      {/* 学生端统一固定快捷操作栏：单一入口承载专注模式开关、加入班级与个人 AI 配置 */}
      <Paper
        stock="slip"
        seed="student-workbench-utility-bar"
        data-testid="student-workbench-utility-bar"
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <Badge variant="outline">{className}</Badge>
          <span
            data-testid="student-focus-status-pill"
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${
              focusMode
                ? "border-green bg-green/15 text-green"
                : "border-green/35 bg-green/5 text-green"
            }`}
          >
            <span className="size-1.5 rounded-full bg-green" />
            <span>{focusMode ? "沉浸专注中" : "沉浸降噪可用"}</span>
          </span>
          <span>当前：{activeTabLabel}</span>
          {examLocked ? (
            <Badge variant="destructive" data-testid="student-exam-lock-badge" className="gap-1">
              <Lock className="size-3" />
              <span>测验防作弊锁已开启</span>
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={focusMode ? "default" : "outline"}
            data-testid="student-workbench-focus-toggle-btn"
            aria-pressed={focusMode}
            title="一键切换沉浸专注模式（快捷键 Alt+Shift+F）"
            className={
              focusMode
                ? "bg-green text-paper hover:bg-green/90"
                : "border-green/60 bg-green/5 text-green hover:bg-green/15"
            }
            onClick={handleToggleFocusMode}
          >
            <Focus className="size-3.5" />
            <span>{focusMode ? "退出专注" : "专注模式"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="student-workbench-join-class-btn"
            className={focusMode ? "opacity-70 hover:opacity-100" : undefined}
            onClick={() => setJoinClassOpen(true)}
          >
            <Plus className="size-4" />
            <span>加入班级</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="student-workbench-ai-settings-btn"
            className={focusMode ? "opacity-70 hover:opacity-100" : undefined}
            onClick={() => openAISettingsModal("personal")}
          >
            <Settings2 className="size-4" />
            <span>个人 AI 配置</span>
          </Button>
        </div>
      </Paper>

      {topNotification && topNotificationAction && !focusMode ? (
        <Paper
          stock="slip"
          seed="student-encouragement-notif-strip"
          data-testid="student-notification-strip"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Bell className="size-4 shrink-0 text-marker" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary" className="gap-1">
                  {topNotificationAction.shouldFocusEncouragement ? (
                    <Heart className="size-3 text-red" />
                  ) : (
                    <MessageSquare className="size-3 text-ink-you" />
                  )}
                  <span>{topNotificationAction.badgeLabel}</span>
                </Badge>
                <span className="truncate text-sm font-bold text-ink">
                  {topNotification.title}
                </span>
              </div>
              <p className="truncate text-xs text-ink-muted">
                {topNotification.body}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="student-notification-jump-btn"
            onClick={() => handleOpenEncouragementNotification(topNotification)}
          >
            {topNotificationAction.actionLabel}
          </Button>
        </Paper>
      ) : null}

      <Suspense fallback={<StudentViewFallback />}>
        <Reveal key={normalizedTab} effect="soak" threshold={0.01}>
          {normalizedTab === "assignments" ? (
            <StudentAssignmentsView
              assignments={effectiveAssignments}
              userId={currentUserId}
              studentId={currentUserId}
              studentName={currentStudentName}
              initialAssignmentId={pendingAssignmentId}
              onClearInitialAssignment={() => setPendingAssignmentId(null)}
              pendingEntityFocus={pendingEntityFocus}
              onClearEntityFocus={onClearEntityFocus}
              onRefreshHub={handleRefreshAll}
              onNavigateTab={handleNavigateTab}
              onNavigateMistakes={() => onSelectTab("mistakes")}
              onLaunchTutor={handleLaunchTutor}
              onExamLockChange={setViewExamLocked}
            />
          ) : normalizedTab === "mistakes" ? (
            <StudentMistakesView
              userId={currentUserId}
              studentId={currentUserId}
              studentName={currentStudentName}
              isExamLocked={examLocked}
              initialMode={pendingMistakeMode}
              onClearInitialMode={() => setPendingMistakeMode(undefined)}
              pendingAgentPrefill={pendingAgentPrefill}
              onClearPendingPrefill={onClearPendingPrefill}
              pendingEntityFocus={pendingEntityFocus}
              onClearEntityFocus={onClearEntityFocus}
              onLaunchTutor={handleLaunchTutor}
              onNavigateTab={handleNavigateTab}
              onRefreshHub={handleRefreshAll}
            />
          ) : normalizedTab === "tutor" ? (
            <StudentTutorView
              variant="page"
              activeTab={normalizedTab}
              activeTabLabel={activeTabLabel}
              examLocked={examLocked}
              launchContext={tutorLaunchCtx}
              onClearLaunchContext={() => setTutorLaunchCtx(null)}
              activeSessionId={activeTutorSessionId}
              onActiveSessionChange={setActiveTutorSessionId}
            />
          ) : normalizedTab === "textbooks" ? (
            <StudentTextbooksView
              onLaunchTutor={handleLaunchTutor}
              pendingEntityFocus={pendingEntityFocus}
              onClearEntityFocus={onClearEntityFocus}
            />
          ) : normalizedTab === "schedule" ? (
            <StudentScheduleNoticesView
              timetable={hub?.timetable ?? []}
              announcements={effectiveAnnouncements}
              encouragements={encouragements}
              classId={currentClassId ?? hub?.enrolledClasses?.[0]?.id ?? null}
              notificationFocus={effectiveNotificationFocus}
              onClearNotificationFocus={handleClearFocus}
              pendingEntityFocus={pendingEntityFocus}
              onClearEntityFocus={onClearEntityFocus}
              onRefreshHub={handleRefreshAll}
            />
          ) : (
            <StudentOverviewView
              workspace={workspace}
              hub={hub}
              encouragements={encouragements}
              focusMode={focusMode}
              onEnterFocusMode={() => handleSetFocusMode(true)}
              onNavigateTab={handleNavigateTab}
              onOpenAssignment={handleOpenAssignment}
              onOpenMistakeReview={handleOpenMistakeReview}
              onOpenKnowledgeMastery={handleOpenKnowledgeMastery}
              onLaunchTutor={handleLaunchTutor}
            />
          )}
        </Reveal>
      </Suspense>

      {/* 全局加入班级邀请码弹窗 */}
      <JoinClassDialog
        open={joinClassOpen}
        onOpenChange={setJoinClassOpen}
        onJoined={handleRefreshAll}
      />
    </div>
  );
}
