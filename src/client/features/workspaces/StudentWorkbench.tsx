import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type {
  StudentAssignmentDetail,
  StudentEncouragementsResponse,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";
import { fetchStudentEncouragements, fetchStudentHub } from "@/api";
import { Paper } from "@/components/ui/paper";
import { Skeleton } from "@/components/ui/skeleton";
import { StudentOverviewView } from "@/features/student/StudentOverviewView";
import {
  JoinClassDialog,
  StudentSettingsDialog,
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
}: StudentWorkbenchProps) {
  const [hub, setHub] = useState<StudentHubResponse | null>(null);
  const [encouragements, setEncouragements] = useState<StudentEncouragementsResponse | null>(null);
  const [pendingAssignmentId, setPendingAssignmentId] = useState<string | null>(null);
  const [pendingMistakeMode, setPendingMistakeMode] = useState<"catalog" | "review" | undefined>(
    undefined,
  );
  const [tutorLaunchCtx, setTutorLaunchCtx] = useState<TutorLaunchContext | null>(null);
  const [joinClassOpen, setJoinClassOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const loadStudentData = useCallback(async () => {
    const [hubRes, encRes] = await Promise.allSettled([
      fetchStudentHub(),
      fetchStudentEncouragements(),
    ]);
    if (hubRes.status === "fulfilled") {
      setHub(hubRes.value);
    }
    if (encRes.status === "fulfilled") {
      setEncouragements(encRes.value);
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

  const currentUserId = workspace?.currentUser?.id ?? null;
  const currentStudentName = workspace?.currentUser?.displayName ?? null;

  return (
    <div
      className="flex w-full flex-col gap-6"
      data-testid="student-workbench"
      data-active-tab={activeTab}
      data-student-workbench="looseleaf-m3"
    >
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
            onOpenSettings={() => setSettingsOpen(true)}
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
            onLaunchTutor={handleLaunchTutor}
            onOpenJoinClass={() => setJoinClassOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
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

      {/* 全局个人 BYOK AI 配置弹窗 */}
      <StudentSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        userId={workspace?.currentUser?.id ?? "student-local"}
      />
    </div>
  );
}
