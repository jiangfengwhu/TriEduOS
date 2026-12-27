import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Bell, Heart } from "lucide-react";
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
import {
  StudentOverviewView,
  type StudentNotificationFocus,
} from "@/features/student/StudentOverviewView";
import {
  handleStudentAgentCardAction,
  JoinClassDialog,
  shouldRefreshOnStudentActionUpdate,
  type StudentTabId,
  type TutorLaunchContext,
} from "@/features/student/shared";

const StudentAssignmentsView = lazy(() =>
  import("@/features/student/StudentAssignmentsView").then((m) => ({
    default: m.StudentAssignmentsView,
  })),
);
const StudentKnowledgeGraphView = lazy(() =>
  import("@/features/student/StudentKnowledgeGraphView").then((m) => ({
    default: m.StudentKnowledgeGraphView,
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
  const [pendingMistakeMode, setPendingMistakeMode] = useState<"catalog" | "review" | undefined>(
    undefined,
  );
  const [tutorLaunchCtx, setTutorLaunchCtx] = useState<TutorLaunchContext | null>(null);
  const [joinClassOpen, setJoinClassOpen] = useState(false);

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

  const handleNavigateTab = useCallback(
    (tab: StudentTabId) => {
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

  const handleLaunchTutor = useCallback(
    (ctx?: TutorLaunchContext) => {
      if (ctx) setTutorLaunchCtx(ctx);
      onSelectTab("tutor");
    },
    [onSelectTab],
  );

  const handleRefreshAll = useCallback(() => {
    void loadStudentData();
    onRefreshWorkspace?.();
  }, [loadStudentData, onRefreshWorkspace]);

  const encouragementNotifications = useMemo(
    () =>
      unreadNotifications.filter(
        (n) => !n.isRead && n.category === "message" && n.targetView === "overview",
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
      onSelectTab("overview");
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
      className="flex w-full flex-col gap-6"
      data-testid="student-workbench"
      data-active-tab={activeTab}
      data-student-workbench="looseleaf-m3"
    >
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
        {activeTab === "assignments" ? (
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
          />
        ) : activeTab === "mistakes" ? (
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
        ) : activeTab === "knowledge-graph" ? (
          <StudentKnowledgeGraphView
            userId={currentUserId}
            studentId={currentUserId}
            studentName={currentStudentName}
            onNavigateMistakes={() => onSelectTab("mistakes")}
            onLaunchTutor={handleLaunchTutor}
            onNavigateTab={handleNavigateTab}
            onRefreshHub={handleRefreshAll}
          />
        ) : activeTab === "tutor" ? (
          <StudentTutorView
            launchContext={tutorLaunchCtx}
            onClearLaunchContext={() => setTutorLaunchCtx(null)}
          />
        ) : activeTab === "textbooks" ? (
          <StudentTextbooksView />
        ) : activeTab === "schedule" ? (
          <StudentScheduleNoticesView
            timetable={hub?.timetable ?? []}
            announcements={effectiveAnnouncements}
            encouragements={encouragements}
            onOpenJoinClass={() => setJoinClassOpen(true)}
            onOpenSettings={() => openAISettingsModal("personal")}
            onRefreshHub={handleRefreshAll}
          />
        ) : (
          <StudentOverviewView
            workspace={workspace}
            hub={hub}
            encouragements={encouragements}
            notificationFocus={effectiveNotificationFocus}
            onClearNotificationFocus={handleClearFocus}
            onNavigateTab={handleNavigateTab}
            onOpenAssignment={handleOpenAssignment}
            onOpenMistakeReview={handleOpenMistakeReview}
            onLaunchTutor={handleLaunchTutor}
            onOpenJoinClass={() => setJoinClassOpen(true)}
            onOpenSettings={() => openAISettingsModal("personal")}
            onRefreshHub={handleRefreshAll}
          />
        )}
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
