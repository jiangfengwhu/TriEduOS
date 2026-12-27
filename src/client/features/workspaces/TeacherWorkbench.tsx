import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkspaceDashboardResponse } from "@shared/types";
import { TeacherAttendanceTimetableView } from "@/features/teacher/TeacherAttendanceTimetableView";
import { TeacherAssignmentsView } from "@/features/teacher/TeacherAssignmentsView";
import { TeacherClassesView } from "@/features/teacher/TeacherClassesView";
import {
  TeacherClassroomToolkit,
  TeacherClassroomToolkitSheet,
} from "@/features/teacher/TeacherClassroomToolkit";
import { TeacherGradebookView } from "@/features/teacher/TeacherGradebookView";
import { TeacherLessonPrepView } from "@/features/teacher/TeacherLessonPrepView";
import { TeacherMessagesView } from "@/features/teacher/TeacherMessagesView";
import { TeacherOverviewView } from "@/features/teacher/TeacherOverviewView";
import { TeacherSystemSettingsView } from "@/features/teacher/TeacherSystemSettingsView";
import type { TeacherTabId } from "@/features/teacher/shared";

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

  return (
    <div
      className="flex w-full flex-col gap-6"
      data-testid="teacher-workbench"
      data-active-tab={activeTab}
      data-teacher-workbench="looseleaf-m2"
    >
      {activeTab === "classes" ? (
        <TeacherClassesView
          initialClasses={classes}
          selectedClassId={effectiveClassId}
          onSelectClassId={setSelectedClassId}
          onRefreshWorkspace={onRefreshWorkspace}
        />
      ) : activeTab === "lesson-prep" ? (
        <TeacherLessonPrepView
          classes={classes}
          selectedClassId={effectiveClassId}
          onSelectClassId={setSelectedClassId}
        />
      ) : activeTab === "assignments" ? (
        <TeacherAssignmentsView
          classes={classes}
          initialAssignments={assignments}
          selectedClassId={effectiveClassId}
          onSelectClassId={setSelectedClassId}
          initialGradingAssignmentId={pendingGradingAssignmentId}
          onClearInitialGrading={() => setPendingGradingAssignmentId(null)}
        />
      ) : activeTab === "gradebook" ? (
        <TeacherGradebookView
          classes={classes}
          selectedClassId={effectiveClassId}
          onSelectClassId={setSelectedClassId}
        />
      ) : activeTab === "timetable" ? (
        <TeacherAttendanceTimetableView
          classes={classes}
          selectedClassId={effectiveClassId}
          onSelectClassId={setSelectedClassId}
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
          currentUserId={workspace?.currentUser?.id ?? ""}
          selectedClassId={effectiveClassId}
          onSelectClassId={setSelectedClassId}
        />
      ) : activeTab === "system" ? (
        <TeacherSystemSettingsView
          userId={workspace?.currentUser?.id ?? "teacher-local"}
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
        />
      )}

      {/* 全局快捷课堂工具箱抽屉 */}
      <TeacherClassroomToolkitSheet
        open={toolkitSheetOpen}
        onOpenChange={setToolkitSheetOpen}
        classes={classes}
        selectedClassId={effectiveClassId}
        onSelectClassId={setSelectedClassId}
      />
    </div>
  );
}
