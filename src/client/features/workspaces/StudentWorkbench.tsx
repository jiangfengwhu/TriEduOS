import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Bell, Heart, Lock, Plus, Settings2, Sparkles } from "lucide-react";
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
import { Skeleton } from "@/components/ui/skeleton";
import { useRegisterAssistantContext } from "@/features/agent/GlobalAssistantContext";
import { StudentOverviewView } from "@/features/student/StudentOverviewView";
import {
  handleStudentAgentCardAction,
  JoinClassDialog,
  shouldRefreshOnStudentActionUpdate,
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
const StudentTutorDrawer = lazy(() =>
  import("@/features/student/StudentTutorDrawer").then((m) => ({
    default: m.StudentTutorDrawer,
  })),
);

const TAB_LABELS: Record<string, string> = {
  overview: "学习书桌",
  assignments: "活页作业",
  mistakes: "错题与学情",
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

export interface StudentWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onRefreshWorkspace?: () => void;
  notificationFocus?: StudentNotificationFocus | null;
  onClearNotificationFocus?: () => void;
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
  const [tutorDrawerOpen, setTutorDrawerOpen] = useState(false);
  const [tutorLaunchCtx, setTutorLaunchCtx] = useState<TutorLaunchContext | null>(null);
  const [activeTutorSessionId, setActiveTutorSessionId] = useState<string | null>(null);
  const [examLocked, setExamLocked] = useState(false);
  const [joinClassOpen, setJoinClassOpen] = useState(false);

  // 兼容路由回退：历史状态传入 knowledge-graph 落到 mistakes 的知识掌握子页签；传入 tutor 自动打开统一助教抽屉
  useEffect(() => {
    if (activeTab === "knowledge-graph") {
      setPendingMistakeMode("knowledge");
      onSelectTab("mistakes");
    } else if (activeTab === "tutor") {
      if (!examLocked) {
        setTutorDrawerOpen(true);
      }
      onSelectTab("overview");
    }
  }, [activeTab, examLocked, onSelectTab]);

  // 定时测验防作弊锁激活时立即关闭助教抽屉
  useEffect(() => {
    if (examLocked && tutorDrawerOpen) {
      setTutorDrawerOpen(false);
    }
  }, [examLocked, tutorDrawerOpen]);

  // 离开作业页时释放局部测验锁状态
  useEffect(() => {
    if (activeTab !== "assignments" && examLocked) {
      setExamLocked(false);
    }
  }, [activeTab, examLocked]);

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

  const effectiveAssignments = useMemo(() => {
    if (hub?.assignments && hub.assignments.length > 0) return hub.assignments;
    return fallbackAssignmentsFromWorkspace(workspace);
  }, [hub?.assignments, workspace]);

  const effectiveAnnouncements = useMemo(() => {
    if (hub?.announcements && hub.announcements.length > 0) return hub.announcements;
    return workspace?.announcements ?? [];
  }, [hub?.announcements, workspace?.announcements]);

  const normalizedTab =
    activeTab === "knowledge-graph"
      ? "mistakes"
      : activeTab === "tutor"
        ? "overview"
        : activeTab;
  const activeTabLabel = TAB_LABELS[normalizedTab] ?? "学习书桌";

  const handleNavigateTab = useCallback(
    (tab: StudentTabId) => {
      if (tab === "knowledge-graph") {
        setPendingMistakeMode("knowledge");
        onSelectTab("mistakes");
        return;
      }
      if (tab === "tutor") {
        if (!examLocked) {
          setTutorDrawerOpen(true);
        }
        return;
      }
      onSelectTab(tab);
    },
    [examLocked, onSelectTab],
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
      setTutorDrawerOpen(true);
    },
    [activeTabLabel, examLocked, normalizedTab],
  );

  const handleRefreshAll = useCallback(() => {
    void loadStudentData();
    onRefreshWorkspace?.();
  }, [loadStudentData, onRefreshWorkspace]);

  const encouragementNotifications = useMemo(
    () =>
      unreadNotifications.filter(
        (n) =>
          !n.isRead &&
          n.category === "message" &&
          (n.targetView === "overview" || n.targetView === "schedule"),
      ),
    [unreadNotifications],
  );

  const effectiveNotificationFocus = localNotificationFocus ?? notificationFocus ?? null;

  const handleOpenEncouragementNotification = useCallback(
    (notif: NotificationItem) => {
      setUnreadNotifications((prev) => prev.filter((item) => item.id !== notif.id));
      void markNotificationReadApi(notif.id).catch(() => {});
      void fetchStudentEncouragements()
        .then((res) => setEncouragements(res))
        .catch(() => {});
      onSelectTab("schedule");
      setLocalNotificationFocus({
        targetEntityId: notif.targetEntityId ?? null,
        category: notif.category,
        nonce: Date.now(),
      });
    },
    [onSelectTab],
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
      data-student-workbench="looseleaf-m3"
    >
      {/* 学生端统一固定快捷操作栏：单一入口承载苏格拉底助教、加入班级与个人 AI 配置 */}
      <Paper
        stock="slip"
        seed="student-workbench-utility-bar"
        data-testid="student-workbench-utility-bar"
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <Badge variant="outline">{className}</Badge>
          <span>当前：{activeTabLabel}</span>
          {examLocked ? (
            <Badge variant="destructive" className="gap-1">
              <Lock className="size-3" />
              <span>测验防作弊锁已开启</span>
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={examLocked ? "outline" : "default"}
            disabled={examLocked}
            data-testid="student-tutor-trigger"
            onClick={() => handleLaunchTutor()}
          >
            {examLocked ? <Lock className="size-4" /> : <Sparkles className="size-4" />}
            <span>{examLocked ? "测验中助教已锁" : "苏格拉底助教"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="student-workbench-join-class-btn"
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
            onClick={() => openAISettingsModal("personal")}
          >
            <Settings2 className="size-4" />
            <span>个人 AI 配置</span>
          </Button>
        </div>
      </Paper>

      {encouragementNotifications.length > 0 ? (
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
                  <Heart className="size-3 text-red" />
                  <span>新鼓励提醒</span>
                </Badge>
                <span className="truncate text-sm font-bold text-ink">
                  {encouragementNotifications[0].title}
                </span>
              </div>
              <p className="truncate text-xs text-ink-muted">
                {encouragementNotifications[0].body}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="student-notification-jump-btn"
            onClick={() => handleOpenEncouragementNotification(encouragementNotifications[0])}
          >
            定位查看鼓励
          </Button>
        </Paper>
      ) : null}

      <Suspense fallback={<StudentViewFallback />}>
        {normalizedTab === "assignments" ? (
          <StudentAssignmentsView
            assignments={effectiveAssignments}
            userId={currentUserId}
            studentId={currentUserId}
            studentName={currentStudentName}
            initialAssignmentId={pendingAssignmentId}
            onClearInitialAssignment={() => setPendingAssignmentId(null)}
            onRefreshHub={handleRefreshAll}
            onNavigateTab={handleNavigateTab}
            onNavigateMistakes={() => onSelectTab("mistakes")}
            onLaunchTutor={handleLaunchTutor}
            onExamLockChange={setExamLocked}
          />
        ) : normalizedTab === "mistakes" ? (
          <StudentMistakesView
            userId={currentUserId}
            studentId={currentUserId}
            studentName={currentStudentName}
            initialMode={pendingMistakeMode}
            onClearInitialMode={() => setPendingMistakeMode(undefined)}
            onLaunchTutor={handleLaunchTutor}
            onNavigateTab={handleNavigateTab}
            onRefreshHub={handleRefreshAll}
          />
        ) : normalizedTab === "textbooks" ? (
          <StudentTextbooksView onLaunchTutor={handleLaunchTutor} />
        ) : normalizedTab === "schedule" ? (
          <StudentScheduleNoticesView
            timetable={hub?.timetable ?? []}
            announcements={effectiveAnnouncements}
            encouragements={encouragements}
            notificationFocus={effectiveNotificationFocus}
            onClearNotificationFocus={handleClearFocus}
            onRefreshHub={handleRefreshAll}
          />
        ) : (
          <StudentOverviewView
            workspace={workspace}
            hub={hub}
            encouragements={encouragements}
            onNavigateTab={handleNavigateTab}
            onOpenAssignment={handleOpenAssignment}
            onOpenMistakeReview={handleOpenMistakeReview}
            onOpenKnowledgeMastery={handleOpenKnowledgeMastery}
            onLaunchTutor={handleLaunchTutor}
          />
        )}
      </Suspense>

      {/* 统一上下文感知持久化苏格拉底助教抽屉 */}
      {tutorDrawerOpen ? (
        <Suspense fallback={null}>
          <StudentTutorDrawer
            open={tutorDrawerOpen}
            onOpenChange={setTutorDrawerOpen}
            activeTab={normalizedTab}
            activeTabLabel={activeTabLabel}
            examLocked={examLocked}
            launchContext={tutorLaunchCtx}
            onClearLaunchContext={() => setTutorLaunchCtx(null)}
            activeSessionId={activeTutorSessionId}
            onActiveSessionChange={setActiveTutorSessionId}
          />
        </Suspense>
      ) : null}

      {/* 全局加入班级邀请码弹窗 */}
      <JoinClassDialog
        open={joinClassOpen}
        onOpenChange={setJoinClassOpen}
        onJoined={handleRefreshAll}
      />
    </div>
  );
}
