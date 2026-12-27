import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  StudentAssignmentDetail,
  StudentEncouragementsResponse,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";
import { fetchStudentEncouragements, fetchStudentHub } from "@/api";
import { StudentAssignmentsView } from "@/features/student/StudentAssignmentsView";
import { StudentKnowledgeGraphView } from "@/features/student/StudentKnowledgeGraphView";
import { StudentMistakesView } from "@/features/student/StudentMistakesView";
import { StudentOverviewView } from "@/features/student/StudentOverviewView";
import { StudentScheduleNoticesView } from "@/features/student/StudentScheduleNoticesView";
import { StudentTextbooksView } from "@/features/student/StudentTextbooksView";
import { StudentTutorView } from "@/features/student/StudentTutorView";
import {
  JoinClassDialog,
  StudentSettingsDialog,
  type StudentTabId,
  type TutorLaunchContext,
} from "@/features/student/shared";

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

  return (
    <div
      className="flex w-full flex-col gap-6"
      data-testid="student-workbench"
      data-active-tab={activeTab}
      data-student-workbench="looseleaf-m3"
    >
      {activeTab === "assignments" ? (
        <StudentAssignmentsView
          assignments={effectiveAssignments}
          initialAssignmentId={pendingAssignmentId}
          onClearInitialAssignment={() => setPendingAssignmentId(null)}
          onRefreshHub={handleRefreshAll}
          onNavigateMistakes={() => onSelectTab("mistakes")}
        />
      ) : activeTab === "mistakes" ? (
        <StudentMistakesView
          initialMode={pendingMistakeMode}
          onClearInitialMode={() => setPendingMistakeMode(undefined)}
          onLaunchTutor={handleLaunchTutor}
        />
      ) : activeTab === "knowledge-graph" ? (
        <StudentKnowledgeGraphView
          onNavigateMistakes={() => onSelectTab("mistakes")}
          onLaunchTutor={handleLaunchTutor}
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
