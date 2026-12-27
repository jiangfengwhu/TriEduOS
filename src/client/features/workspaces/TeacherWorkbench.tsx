import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { WorkspaceDashboardResponse } from "@shared/types";
import { Paper } from "@/components/ui/paper";
import { Skeleton } from "@/components/ui/skeleton";
import { TeacherOverviewView } from "@/features/teacher/TeacherOverviewView";
import type { TeacherTabId } from "@/features/teacher/shared";

const TeacherAttendanceTimetableView = lazy(() =>
  import("@/features/teacher/TeacherAttendanceTimetableView").then((m) => ({
    default: m.TeacherAttendanceTimetableView,
  })),
);
const TeacherAssignmentsView = lazy(() =>
  import("@/features/teacher/TeacherAssignmentsView").then((m) => ({
    default: m.TeacherAssignmentsView,
  })),
);
const TeacherClassesView = lazy(() =>
  import("@/features/teacher/TeacherClassesView").then((m) => ({
    default: m.TeacherClassesView,
  })),
);
const TeacherClassroomToolkit = lazy(() =>
  import("@/features/teacher/TeacherClassroomToolkit").then((m) => ({
    default: m.TeacherClassroomToolkit,
  })),
);
const TeacherClassroomToolkitSheet = lazy(() =>
  import("@/features/teacher/TeacherClassroomToolkit").then((m) => ({
    default: m.TeacherClassroomToolkitSheet,
  })),
);
const TeacherGradebookView = lazy(() =>
  import("@/features/teacher/TeacherGradebookView").then((m) => ({
    default: m.TeacherGradebookView,
  })),
);
const TeacherLessonPrepView = lazy(() =>
  import("@/features/teacher/TeacherLessonPrepView").then((m) => ({
    default: m.TeacherLessonPrepView,
  })),
);
const TeacherMessagesView = lazy(() =>
  import("@/features/teacher/TeacherMessagesView").then((m) => ({
    default: m.TeacherMessagesView,
  })),
);
const TeacherSystemSettingsView = lazy(() =>
  import("@/features/teacher/TeacherSystemSettingsView").then((m) => ({
    default: m.TeacherSystemSettingsView,
  })),
);

function TeacherViewFallback() {
  return (
    <Paper stock="paper" seed="teacher-tab-loading" className="w-full space-y-4 p-6">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </Paper>
  );
}

export interface TeacherWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onRefreshWorkspace?: () => void;
}

export function TeacherWorkbench({
  workspace,
  activeTab,
  onSelectTab,
  onRefreshWorkspace,
}: TeacherWorkbenchProps) {
  const classes = useMemo(() => workspace?.classes ?? [], [workspace?.classes]);
  const assignments = workspace?.assignments ?? [];
  const announcements = workspace?.announcements ?? [];

  const [selectedClassId, setSelectedClassId] = useState<string>(
    () => workspace?.defaultClassId || classes[0]?.id || "",
  );
  const [pendingGradingAssignmentId, setPendingGradingAssignmentId] = useState<string | null>(null);
  const [toolkitSheetOpen, setToolkitSheetOpen] = useState(false);

  useEffect(() => {
    if (!selectedClassId && (workspace?.defaultClassId || classes[0]?.id)) {
      setSelectedClassId(workspace?.defaultClassId || classes[0]?.id || "");
    }
  }, [classes, selectedClassId, workspace?.defaultClassId]);

  const handleNavigateTab = useCallback(
    (tab: TeacherTabId) => {
      onSelectTab(tab);
    },
    [onSelectTab],
  );

  const handleOpenGradingForAssignment = useCallback(
    (assignmentId: string, classId?: string) => {
      if (classId) setSelectedClassId(classId);
      setPendingGradingAssignmentId(assignmentId);
      onSelectTab("assignments");
    },
    [onSelectTab],
  );

  const effectiveClassId = selectedClassId || classes[0]?.id || "";
  const currentUserId = workspace?.currentUser?.id ?? "";

  return (
    <div
      className="flex w-full flex-col gap-6"
      data-testid="teacher-workbench"
      data-active-tab={activeTab}
      data-teacher-workbench="looseleaf-m2"
    >
      <Suspense fallback={<TeacherViewFallback />}>
        {activeTab === "classes" ? (
          <TeacherClassesView
            initialClasses={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
          />
        ) : activeTab === "lesson-prep" ? (
          <TeacherLessonPrepView
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
          />
        ) : activeTab === "assignments" ? (
          <TeacherAssignmentsView
            classes={classes}
            initialAssignments={assignments}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
            initialGradingAssignmentId={pendingGradingAssignmentId}
            onClearInitialGrading={() => setPendingGradingAssignmentId(null)}
          />
        ) : activeTab === "gradebook" ? (
          <TeacherGradebookView
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
          />
        ) : activeTab === "timetable" ? (
          <TeacherAttendanceTimetableView
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
          />
        ) : activeTab === "toolkit" ? (
          <TeacherClassroomToolkit
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
          />
        ) : activeTab === "messages" ? (
          <TeacherMessagesView
            classes={classes}
            initialAnnouncements={announcements}
            currentUserId={currentUserId}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
          />
        ) : activeTab === "system" ? (
          <TeacherSystemSettingsView
            userId={currentUserId || "teacher-local"}
            userRole={workspace?.currentUser?.role ?? "teacher"}
          />
        ) : (
          <TeacherOverviewView
            workspace={workspace}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            onNavigateTab={handleNavigateTab}
            onOpenGradingForAssignment={handleOpenGradingForAssignment}
            onOpenToolkitSheet={() => setToolkitSheetOpen(true)}
            onRefreshWorkspace={onRefreshWorkspace}
          />
        )}
      </Suspense>

      {/* 全局快捷课堂工具箱抽屉 */}
      {toolkitSheetOpen ? (
        <Suspense fallback={null}>
          <TeacherClassroomToolkitSheet
            open={toolkitSheetOpen}
            onOpenChange={setToolkitSheetOpen}
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
