import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BookMarked,
  BookOpen,
  CalendarDays,
  Heart,
  Lock,
  MessageSquare,
  NotebookPen,
  Sparkles,
} from "lucide-react";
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
} from "@/api";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { useLazyOverlayMount } from "@/hooks/use-lazy-overlay-mount";
import {
  openGlobalAssistant,
  useRegisterAssistantContext,
} from "@/features/agent/GlobalAssistantContext";
import { openAIAutomationHub } from "@/features/shell/ai-automation-hub-events";
import type { ShellCommandGroup } from "@/features/shell/AppShell";
import { toast } from "@/components/ui/sonner";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import { StudentOverviewView } from "@/features/student/StudentOverviewView";
import {
  clearPendingCodeFromBrowser,
  readPendingJoinCodeFromStorage,
} from "@/lib/invite-codes";
import {
  collectActiveTimedQuizzes,
  deriveClockOffsetFromAssignments,
} from "@/lib/timed-quiz-guard";
import {
  handleStudentAgentCardAction,
  JoinClassDialog,
  readStudentFocusMode,
  STUDENT_FOCUS_MODE_EVENT,
  STUDENT_FOCUS_MODE_STORAGE_KEY,
  writeStudentFocusMode,
  type MistakeNavigationFilter,
  type StudentNotificationFocus,
  type StudentScheduleSection,
  type StudentScheduleSectionFocus,
  type StudentTabId,
  type TextbookFocusTarget,
  type TutorLaunchContext,
} from "@/features/student/shared";
import { shouldRefreshOnAgentActionUpdate } from "@/features/shared/workbench-primitives";
import { buildSubjectToolCommands } from "@/features/subject-tools/command-palette";
import type { BuiltinSubjectToolId } from "@/features/subject-tools/types";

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
const LazySubjectToolWorkspaceModal = lazy(() =>
  import("@/features/subject-tools/SubjectToolWorkspaceModal").then((m) => ({
    default: m.SubjectToolWorkspaceModal,
  })),
);

const TAB_LABELS: Record<string, string> = {
  overview: "学习书桌",
  assignments: "活页作业",
  mistakes: "错题与学情",
  textbooks: "教材阅读台",
  schedule: "课表与公告",
};

const MAX_TIMEOUT_DELAY_MS = 2_147_483_647;

interface TimedQuizLockMonitorProps {
  assignments: StudentAssignmentDetail[];
  clockOffsetMs: number;
  latestDeadlineMs: number | null;
  onDeadlineExpired: (deadlineMs: number) => void;
}

/**
 * 限时测验锁独立叶子监听边界：
 * 仅在叶子内部按最晚截止时刻调度到期检测（含切回前台 visibilitychange 补检），
 * 仅当活跃测验真正到期导致布尔锁状态跳变时回调工作台，消除 1Hz 根状态全树重渲染。
 */
const TimedQuizLockMonitor = memo(function TimedQuizLockMonitor({
  assignments,
  clockOffsetMs,
  latestDeadlineMs,
  onDeadlineExpired,
}: TimedQuizLockMonitorProps) {
  const onDeadlineExpiredRef = useRef(onDeadlineExpired);
  onDeadlineExpiredRef.current = onDeadlineExpired;

  useEffect(() => {
    if (latestDeadlineMs === null) return;

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    };

    const checkAndSchedule = () => {
      if (cancelled) return;
      const nowMs = Date.now();
      const stillActive = collectActiveTimedQuizzes({
        assignments,
        startedAtMap: {},
        deadlineAtMap: {},
        clockOffsetMs,
        localNowMs: nowMs,
      }).some((entry) => entry.remainingSec > 0);

      if (!stillActive) {
        clearTimer();
        onDeadlineExpiredRef.current(latestDeadlineMs);
        return;
      }

      const remainingMs = latestDeadlineMs - (nowMs + clockOffsetMs);
      const delayMs = Math.min(Math.max(remainingMs, 100), MAX_TIMEOUT_DELAY_MS);
      clearTimer();
      timerId = setTimeout(checkAndSchedule, delayMs);
    };

    checkAndSchedule();

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        checkAndSchedule();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      cancelled = true;
      clearTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [assignments, clockOffsetMs, latestDeadlineMs]);

  return null;
});

function StudentViewFallback() {
  return (
    <div
      data-testid="student-view-fallback"
      className="w-full space-y-4 rounded-lg border border-line-soft bg-paper p-6"
    >
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

function StudentOverviewSkeleton() {
  return (
    <div
      data-testid="student-overview-skeleton"
      aria-busy="true"
      aria-label="正在加载学习书桌"
      className="flex flex-col gap-6"
    >
      <div className="space-y-4 rounded-lg border border-line-soft bg-paper p-6 sm:p-7">
        <div className="space-y-2">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-8 w-72 max-w-full" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="flex flex-wrap gap-2 pt-2">
          <Skeleton className="h-8 w-28" />
          <Skeleton className="h-8 w-28" />
          <Skeleton className="h-8 w-24" />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="space-y-3 rounded-lg border border-line-soft bg-paper p-5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-16" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
        <div className="space-y-3 rounded-lg border border-line-soft bg-paper p-5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-16" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
        <div className="space-y-3 rounded-lg border border-line-soft bg-paper p-5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-16" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="space-y-3 rounded-lg border border-line-soft bg-paper p-5">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
        <div className="space-y-3 rounded-lg border border-line-soft bg-paper p-5">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      </div>
    </div>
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
  onCommandGroupsChange?: (groups: ShellCommandGroup[]) => void;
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
  onCommandGroupsChange,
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
  const [hubLoaded, setHubLoaded] = useState(false);
  const [encouragements, setEncouragements] = useState<StudentEncouragementsResponse | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState<NotificationItem[]>([]);
  const [localNotificationFocus, setLocalNotificationFocus] =
    useState<StudentNotificationFocus | null>(null);
  const [pendingAssignmentId, setPendingAssignmentId] = useState<string | null>(null);
  const [pendingMistakeMode, setPendingMistakeMode] = useState<
    "catalog" | "review" | "knowledge" | undefined
  >(undefined);
  const [pendingMistakeFilter, setPendingMistakeFilter] =
    useState<MistakeNavigationFilter | null>(null);
  const [pendingScheduleSection, setPendingScheduleSection] =
    useState<StudentScheduleSectionFocus | null>(null);
  const [localTextbookFocus, setLocalTextbookFocus] = useState<PendingEntityFocus | null>(null);
  const localTextbookFocusNonceRef = useRef(0);
  const [viewExamLocked, setViewExamLocked] = useState(false);
  const [viewExamBannerVisible, setViewExamBannerVisible] = useState(false);
  const [expiredDeadlineMs, setExpiredDeadlineMs] = useState<number | null>(null);
  const [joinClassOpen, setJoinClassOpen] = useState(false);
  const [pendingJoinCode, setPendingJoinCode] = useState<string | null>(() =>
    readPendingJoinCodeFromStorage(),
  );
  const [activeSubjectToolId, setActiveSubjectToolId] = useState<string | null>(null);
  const [activeSubjectToolContext, setActiveSubjectToolContext] = useState<{
    subject?: string;
    title?: string;
  } | null>(null);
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
    setHubLoaded(true);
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

  // 工作台级活跃限时测验锁真源：在拉取到最新作业列表时校准服务端时钟偏移并提取最晚截止时刻，
  // 到期监测下沉至 TimedQuizLockMonitor 叶子边界，仅在布尔锁状态发生真实跳变时更新工作台。
  const { clockOffsetMs, initialHasActiveTimedQuiz, latestActiveDeadlineMs } = useMemo(() => {
    const syncedAt = Date.now();
    const offset = deriveClockOffsetFromAssignments(effectiveAssignments, syncedAt) ?? 0;
    const activeEntries = collectActiveTimedQuizzes({
      assignments: effectiveAssignments,
      startedAtMap: {},
      deadlineAtMap: {},
      clockOffsetMs: offset,
      localNowMs: syncedAt,
    }).filter((entry) => entry.remainingSec > 0);
    const maxDeadlineMs = activeEntries.reduce(
      (max, entry) => Math.max(max, entry.deadlineMs),
      0,
    );
    return {
      clockOffsetMs: offset,
      initialHasActiveTimedQuiz: activeEntries.length > 0,
      latestActiveDeadlineMs: maxDeadlineMs > 0 ? maxDeadlineMs : null,
    };
  }, [effectiveAssignments]);

  const handleTimedQuizDeadlineExpired = useCallback((deadlineMs: number) => {
    setExpiredDeadlineMs((prev) => (prev === deadlineMs ? prev : deadlineMs));
  }, []);

  const hasActiveTimedQuiz =
    initialHasActiveTimedQuiz &&
    latestActiveDeadlineMs !== null &&
    expiredDeadlineMs !== latestActiveDeadlineMs;

  const effectiveAnnouncements = useMemo(() => {
    if (hub?.announcements && hub.announcements.length > 0) return hub.announcements;
    return workspace?.announcements ?? [];
  }, [hub?.announcements, workspace?.announcements]);

  const normalizedTab =
    activeTab === "knowledge-graph"
      ? "mistakes"
      : activeTab === "tutor" || activeTab === "ai-tutor"
        ? "overview"
        : activeTab;
  const activeTabLabel = TAB_LABELS[normalizedTab] ?? "学习书桌";
  const examLocked = hasActiveTimedQuiz || (normalizedTab === "assignments" && viewExamLocked);
  const subjectToolModalOpen = Boolean(activeSubjectToolId && !examLocked && !focusMode);
  const subjectToolModalMounted = useLazyOverlayMount(subjectToolModalOpen);

  // 入班深链自动弹窗：检测到地址栏或 sessionStorage 暂存的 joinCode 时，在非限时测验锁定态自动拉起居中入班弹窗
  useEffect(() => {
    if (!pendingJoinCode || examLocked) return;
    setJoinClassOpen(true);
  }, [pendingJoinCode, examLocked]);

  const handleJoinClassOpenChange = useCallback((nextOpen: boolean) => {
    setJoinClassOpen(nextOpen);
    if (!nextOpen) {
      setPendingJoinCode((prev) => {
        if (prev) {
          clearPendingCodeFromBrowser("join");
        }
        return null;
      });
    }
  }, []);

  const showWorkbenchExamBanner =
    examLocked && !(normalizedTab === "assignments" && viewExamBannerVisible);

  // 限时测验锁定或专注模式生效时立即关闭互动教具工作区，防止借教具绕过锁定或打断专注
  useEffect(() => {
    if (examLocked || focusMode) {
      setActiveSubjectToolId(null);
      setActiveSubjectToolContext(null);
    }
  }, [examLocked, focusMode]);

  const handleOpenSubjectTool = useCallback(
    (
      toolId: BuiltinSubjectToolId,
      context?: { subject?: string; title?: string },
    ) => {
      if (examLocked || focusMode) return;
      setActiveSubjectToolContext(context ?? null);
      setActiveSubjectToolId(toolId);
    },
    [examLocked, focusMode],
  );

  // 兼容路由回退：历史状态传入 tutor / ai-tutor 自动落回学习书桌并打开苏格拉底导学工作区
  useEffect(() => {
    if (activeTab === "tutor" || activeTab === "ai-tutor") {
      onSelectTab("overview");
      if (examLocked) {
        toast.warning("限时测验进行中，交卷前 AI 助教已锁定。");
      } else {
        openGlobalAssistant({ mode: "socratic" });
      }
    }
  }, [activeTab, examLocked, onSelectTab]);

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

  const handleClearInitialAssignment = useCallback(() => {
    setPendingAssignmentId(null);
  }, []);

  const handleNavigateMistakes = useCallback(
    (filter?: MistakeNavigationFilter) => {
      if (
        filter &&
        (filter.subject ||
          filter.knowledgePoint ||
          filter.nodeId ||
          filter.textbookId ||
          filter.chapterId)
      ) {
        setPendingMistakeFilter(filter);
        setPendingMistakeMode("catalog");
      }
      onSelectTab("mistakes");
    },
    [onSelectTab],
  );

  const handleOpenTextbookFocus = useCallback(
    (target: TextbookFocusTarget) => {
      const textbookId = target.textbookId?.trim() || undefined;
      const chapterId = target.chapterId?.trim() || undefined;
      const pageNumber =
        typeof target.pageNumber === "number" &&
        Number.isFinite(target.pageNumber) &&
        target.pageNumber > 0
          ? Math.floor(target.pageNumber)
          : undefined;
      if (!textbookId && !chapterId && !pageNumber) {
        onSelectTab("textbooks");
        return;
      }
      localTextbookFocusNonceRef.current += 1;
      setLocalTextbookFocus({
        nonce: Date.now() * 1000 + localTextbookFocusNonceRef.current,
        role: "student",
        tab: "textbooks",
        textbookId,
        chapterId,
        pageNumber,
        entityType: "textbook",
        entityId: textbookId || chapterId,
        entityLabel: target.entityLabel?.trim() || undefined,
      });
      onSelectTab("textbooks");
    },
    [onSelectTab],
  );

  const effectiveTextbookEntityFocus =
    localTextbookFocus ??
    (pendingEntityFocus?.tab === "textbooks" ? pendingEntityFocus : null);

  const handleClearTextbookEntityFocus = useCallback(() => {
    setLocalTextbookFocus(null);
    if (pendingEntityFocus?.tab === "textbooks") {
      onClearEntityFocus?.();
    }
  }, [onClearEntityFocus, pendingEntityFocus?.tab]);

  const handleOpenMistakeReview = useCallback(() => {
    setPendingMistakeMode("review");
    onSelectTab("mistakes");
  }, [onSelectTab]);

  const handleOpenKnowledgeMastery = useCallback(() => {
    setPendingMistakeMode("knowledge");
    onSelectTab("mistakes");
  }, [onSelectTab]);

  const handleNavigateScheduleSection = useCallback(
    (section: StudentScheduleSection) => {
      setPendingScheduleSection({
        section,
        nonce: Date.now(),
      });
      onSelectTab("schedule");
    },
    [onSelectTab],
  );

  const handleClearScheduleSection = useCallback(() => {
    setPendingScheduleSection(null);
  }, []);

  const handleLaunchTutor = useCallback(
    (ctx?: TutorLaunchContext) => {
      if (examLocked) {
        toast.warning("限时测验进行中，交卷前 AI 助教已锁定。");
        return;
      }
      const enrichedCtx: TutorLaunchContext = {
        ...(ctx ?? {}),
        sourceTab: ctx?.sourceTab ?? normalizedTab,
        sourceLabel: ctx?.sourceLabel ?? activeTabLabel,
      };
      openGlobalAssistant({
        mode: "socratic",
        tutorContext: enrichedCtx,
        prompt: ctx?.prompt,
        autoSend: false,
      });
    },
    [activeTabLabel, examLocked, normalizedTab],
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

  const firstUnfinishedAssignment = useMemo(
    () =>
      effectiveAssignments.find(
        (asg) => asg.submissionStatus === "returned" || asg.submissionStatus === "pending",
      ) ?? null,
    [effectiveAssignments],
  );

  const studentPrimarySubject = hub?.enrolledClasses?.[0]?.subject ?? undefined;

  const studentCommandGroups = useMemo<ShellCommandGroup[]>(() => {
    const items: ShellCommandGroup["items"] = [
      {
        id: "student-continue-assignment",
        label: firstUnfinishedAssignment
          ? `继续作业：${firstUnfinishedAssignment.titleZh}`
          : "查看活页作业",
        description: firstUnfinishedAssignment
          ? firstUnfinishedAssignment.submissionStatus === "returned"
            ? "教师已退回待订正，立即进入修改"
            : "继续完成尚未提交的活页作业"
          : "前往活页作业列表查看待办与批改反馈",
        keywords: ["homework", "assignment", "作业", "继续", "未完成", "订正"],
        icon: <NotebookPen className="size-4" />,
        shortcut: "作业",
        onSelect: () => {
          if (firstUnfinishedAssignment) {
            handleOpenAssignment(firstUnfinishedAssignment.id);
          } else {
            onSelectTab("assignments");
          }
        },
      },
      {
        id: "student-mistake-review",
        label: "开始今日错题复习",
        description: "打开错题本与间隔复习卡片，巩固薄弱知识点",
        keywords: ["mistake", "review", "错题", "错题本", "复习", "巩固", "薄弱"],
        icon: <BookMarked className="size-4" />,
        shortcut: "错题",
        onSelect: handleOpenMistakeReview,
      },
      {
        id: "student-open-textbooks",
        label: "打开教材阅读台",
        description: "阅读班级电子教材、标注重点与同步查阅章节",
        keywords: ["textbook", "ebook", "book", "教材", "电子书", "阅读", "课本"],
        icon: <BookOpen className="size-4" />,
        shortcut: "教材",
        onSelect: () => onSelectTab("textbooks"),
      },
      {
        id: "student-open-schedule",
        label: "查看本周课表与班级公告",
        description: "直达五日课表、调代课提醒与最新班级公告通知",
        keywords: ["timetable", "schedule", "calendar", "announcement", "notice", "课表", "日程", "课程表", "公告", "通知"],
        icon: <CalendarDays className="size-4" />,
        shortcut: "课表",
        onSelect: () => onSelectTab("schedule"),
      },
      {
        id: "student-open-workflows",
        label: "管理定时学习提醒",
        description: "设置个人错题复盘与只读定时学习提醒计划",
        keywords: ["workflow", "reminder", "schedule", "定时", "提醒", "复盘", "伴学"],
        icon: <Bell className="size-4" />,
        shortcut: "提醒",
        onSelect: () => openAIAutomationHub({ section: "student-rhythm", isExamLocked: examLocked }),
      },
    ];

    if (!examLocked) {
      items.push({
        id: "student-socratic-tutor",
        label: "打开苏格拉底导学 / 拍题解题",
        description: "打开苏格拉底导学工作区，启发式讲题或拍照识题",
        keywords: ["tutor", "socratic", "ai", "photo", "苏格拉底", "导学", "拍题", "解题"],
        icon: <Sparkles className="size-4 text-marker" />,
        shortcut: "导学",
        onSelect: () =>
          handleLaunchTutor({
            sourceTab: normalizedTab,
            sourceLabel: activeTabLabel,
          }),
      });
    }

    const groups: ShellCommandGroup[] = [
      {
        id: "student-actions",
        heading: "学习快捷命令",
        items,
      },
    ];

    if (!examLocked) {
      groups.push(
        buildSubjectToolCommands({
          role: "student",
          subject: studentPrimarySubject,
          onOpenSubjectTool: setActiveSubjectToolId,
          groupId: "student-subject-tools",
        }),
      );
    }

    return groups;
  }, [
    activeTabLabel,
    examLocked,
    firstUnfinishedAssignment,
    handleLaunchTutor,
    handleOpenAssignment,
    handleOpenMistakeReview,
    normalizedTab,
    onSelectTab,
    studentPrimarySubject,
  ]);

  useEffect(() => {
    onCommandGroupsChange?.(studentCommandGroups);
  }, [onCommandGroupsChange, studentCommandGroups]);

  useEffect(() => {
    return () => {
      onCommandGroupsChange?.([]);
    };
  }, [onCommandGroupsChange]);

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
      onActionUpdated: (action: Parameters<typeof shouldRefreshOnAgentActionUpdate>[0]) => {
        if (shouldRefreshOnAgentActionUpdate(action)) {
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
      {/* 限时测验锁到期监听叶子组件（无 UI，仅在到期跳变时通知工作台） */}
      <TimedQuizLockMonitor
        assignments={effectiveAssignments}
        clockOffsetMs={clockOffsetMs}
        latestDeadlineMs={hasActiveTimedQuiz ? latestActiveDeadlineMs : null}
        onDeadlineExpired={handleTimedQuizDeadlineExpired}
      />

      {/* 限时测验防作弊锁定横幅（作业答题纸已自带统一横幅时避免重复堆叠，其余页签使用清晰纸面容器） */}
      {showWorkbenchExamBanner ? (
        <div
          role="alert"
          data-testid="student-exam-lock-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red/45 bg-paper px-4 py-3 text-sm text-ink shadow-sm"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <Lock className="mt-0.5 size-4 shrink-0 text-red" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 font-bold text-ink">
                <span>限时测验进行中，AI 导学与快捷搜题已锁定</span>
                <Badge variant="destructive" data-testid="student-exam-lock-badge" className="gap-1">
                  <Lock className="size-3" />
                  <span>测验防作弊锁已开启</span>
                </Badge>
              </div>
              <p className="text-xs text-ink-muted">
                交卷或测验倒计时结束后将自动恢复苏格拉底导学工作区与拍题功能，请专心作答。
              </p>
            </div>
          </div>
        </div>
      ) : null}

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

      <ErrorBoundary variant="section" scope="student-tab" resetKeys={[normalizedTab]}>
        <Suspense fallback={<StudentViewFallback />}>
        <Reveal key={normalizedTab} effect="soak" threshold={0.01} immediate>
          {normalizedTab === "assignments" ? (
            <StudentAssignmentsView
              assignments={effectiveAssignments}
              assignmentsLoaded={hubLoaded}
              userId={currentUserId}
              studentId={currentUserId}
              studentName={currentStudentName}
              initialAssignmentId={pendingAssignmentId}
              onClearInitialAssignment={handleClearInitialAssignment}
              pendingEntityFocus={pendingEntityFocus}
              onClearEntityFocus={onClearEntityFocus}
              onRefreshHub={handleRefreshAll}
              onNavigateTab={handleNavigateTab}
              onNavigateMistakes={handleNavigateMistakes}
              onLaunchTutor={handleLaunchTutor}
              onExamLockChange={setViewExamLocked}
              onExamBannerVisibleChange={setViewExamBannerVisible}
            />
          ) : normalizedTab === "mistakes" ? (
            <StudentMistakesView
              userId={currentUserId}
              studentId={currentUserId}
              studentName={currentStudentName}
              isExamLocked={examLocked}
              initialMode={pendingMistakeMode}
              onClearInitialMode={() => setPendingMistakeMode(undefined)}
              initialFilter={pendingMistakeFilter}
              onClearInitialFilter={() => setPendingMistakeFilter(null)}
              pendingAgentPrefill={pendingAgentPrefill}
              onClearPendingPrefill={onClearPendingPrefill}
              pendingEntityFocus={pendingEntityFocus}
              onClearEntityFocus={onClearEntityFocus}
              onLaunchTutor={handleLaunchTutor}
              onNavigateTab={handleNavigateTab}
              onOpenTextbook={handleOpenTextbookFocus}
              onOpenSubjectTool={examLocked || focusMode ? undefined : handleOpenSubjectTool}
              onRefreshHub={handleRefreshAll}
            />
          ) : normalizedTab === "textbooks" ? (
            <StudentTextbooksView
              userRole={workspace?.currentUser?.role}
              currentUserId={currentUserId}
              isExamLocked={examLocked}
              studentGradeLevel={hub?.enrolledClasses?.[0]?.gradeLevel ?? null}
              onLaunchTutor={handleLaunchTutor}
              pendingEntityFocus={effectiveTextbookEntityFocus}
              onClearEntityFocus={handleClearTextbookEntityFocus}
            />
          ) : normalizedTab === "schedule" ? (
            <StudentScheduleNoticesView
              timetable={hub?.timetable ?? []}
              announcements={effectiveAnnouncements}
              encouragements={encouragements}
              classId={currentClassId ?? hub?.enrolledClasses?.[0]?.id ?? null}
              isExamLocked={examLocked}
              notificationFocus={effectiveNotificationFocus}
              onClearNotificationFocus={handleClearFocus}
              sectionFocus={pendingScheduleSection}
              onClearSectionFocus={handleClearScheduleSection}
              pendingEntityFocus={pendingEntityFocus}
              onClearEntityFocus={onClearEntityFocus}
              onRefreshHub={handleRefreshAll}
            />
          ) : !hubLoaded && !hub ? (
            <StudentOverviewSkeleton />
          ) : (
            <StudentOverviewView
              workspace={workspace}
              hub={hub}
              encouragements={encouragements}
              focusMode={focusMode}
              isExamLocked={examLocked}
              onEnterFocusMode={() => handleSetFocusMode(true)}
              onOpenJoinClass={() => setJoinClassOpen(true)}
              onOpenWorkflows={() =>
                openAIAutomationHub({ section: "student-rhythm", isExamLocked: examLocked })
              }
              onOpenSubjectTools={
                examLocked || focusMode
                  ? undefined
                  : () => {
                      setActiveSubjectToolContext(null);
                      setActiveSubjectToolId("math-function-grapher");
                    }
              }
              onNavigateTab={handleNavigateTab}
              onNavigateScheduleSection={handleNavigateScheduleSection}
              onOpenAssignment={handleOpenAssignment}
              onOpenMistakeReview={handleOpenMistakeReview}
              onOpenKnowledgeMastery={handleOpenKnowledgeMastery}
              onLaunchTutor={handleLaunchTutor}
              onRefreshHub={handleRefreshAll}
            />
          )}
        </Reveal>
        </Suspense>
      </ErrorBoundary>

      {/* 全局加入班级邀请码弹窗 */}
      <JoinClassDialog
        open={joinClassOpen}
        initialCode={pendingJoinCode}
        onOpenChange={handleJoinClassOpenChange}
        onJoined={() => {
          clearPendingCodeFromBrowser("join");
          setPendingJoinCode(null);
          handleRefreshAll();
        }}
      />

      {/* 全学科互动教具全宽居中工作区（限时测验锁定或专注模式时禁止挂载） */}
      {subjectToolModalMounted ? (
        <Suspense fallback={null}>
          <LazySubjectToolWorkspaceModal
            activeToolId={subjectToolModalOpen ? activeSubjectToolId : null}
            onSelectToolId={(nextToolId) => {
              setActiveSubjectToolId(nextToolId);
              if (nextToolId === null) {
                setActiveSubjectToolContext(null);
              }
            }}
            role="student"
            subject={activeSubjectToolContext?.subject ?? studentPrimarySubject}
            title={activeSubjectToolContext?.title}
            testId="student-subject-tool-workspace-modal"
          />
        </Suspense>
      ) : null}
    </div>
  );
}
