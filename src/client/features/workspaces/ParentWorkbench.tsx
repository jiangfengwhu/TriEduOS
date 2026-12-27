import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { ShieldCheck, UserPlus, Users } from "lucide-react";
import type {
  HomeSchoolContactTeacher,
  LeaveRequest,
  LinkedChildSummary,
  ParentChildHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";
import {
  fetchParentChildHub,
  fetchParentLeaveRequests,
  fetchParentThreads,
  fetchParentUnreadSummary,
  listParentWeeklyReports,
  type ParentWeeklyReportWithChecklist,
} from "@/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { Skeleton } from "@/components/ui/skeleton";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ParentOverviewView } from "@/features/parent/ParentOverviewView";
import {
  LinkChildDialog,
  normalizeParentTab,
  ParentUnlinkedGuide,
  relationshipLabel,
  type ParentTabId,
} from "@/features/parent/shared";

const ParentMessagesView = lazy(() =>
  import("@/features/parent/ParentMessagesView").then((m) => ({ default: m.ParentMessagesView })),
);
const ParentTimetableNoticesView = lazy(() =>
  import("@/features/parent/ParentTimetableNoticesView").then((m) => ({
    default: m.ParentTimetableNoticesView,
  })),
);
const ParentWeeklyReportView = lazy(() =>
  import("@/features/parent/ParentWeeklyReportView").then((m) => ({
    default: m.ParentWeeklyReportView,
  })),
);

function ParentViewFallback() {
  return (
    <Paper stock="paper" seed="parent-tab-loading" className="w-full space-y-4 p-6">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </Paper>
  );
}

export interface ParentWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onRefreshWorkspace?: () => void;
}

export function ParentWorkbench({
  workspace,
  activeTab,
  onSelectTab,
  onRefreshWorkspace,
}: ParentWorkbenchProps) {
  const childrenList = useMemo<LinkedChildSummary[]>(() => {
    if (workspace?.linkedChildren && workspace.linkedChildren.length > 0) {
      return workspace.linkedChildren;
    }
    if (workspace?.childSummary) {
      return [
        {
          studentId: workspace.childSummary.studentId,
          displayName: workspace.childSummary.displayName,
          displayNameEn: workspace.childSummary.displayNameEn,
          relationship: "guardian",
          className: workspace.childSummary.className,
          classNameEn: workspace.childSummary.classNameEn,
          attendanceRate: workspace.childSummary.attendanceRate,
          completedAssignments: workspace.childSummary.completedAssignments,
          totalAssignments: workspace.childSummary.totalAssignments,
          averageScore: workspace.childSummary.averageScore,
        },
      ];
    }
    return [];
  }, [workspace?.childSummary, workspace?.linkedChildren]);

  const [selectedChildId, setSelectedChildId] = useState<string>(
    childrenList[0]?.studentId ?? "",
  );
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [unreadByChild, setUnreadByChild] = useState<Record<string, number>>({});
  const [hub, setHub] = useState<ParentChildHubResponse | null>(null);
  const [reports, setReports] = useState<ParentWeeklyReportWithChecklist[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [teachers, setTeachers] = useState<HomeSchoolContactTeacher[]>([]);

  const activeChild = useMemo<LinkedChildSummary | null>(() => {
    if (childrenList.length === 0) return null;
    return childrenList.find((c) => c.studentId === selectedChildId) ?? childrenList[0];
  }, [childrenList, selectedChildId]);

  const { tab: safeTab, degradedFromTextbooks } = useMemo(
    () => normalizeParentTab(activeTab),
    [activeTab],
  );

  // 家长端 textbooks 深链自动降级回伴学总览的安全守卫
  useEffect(() => {
    if (degradedFromTextbooks) {
      onSelectTab("overview");
    }
  }, [degradedFromTextbooks, onSelectTab]);

  const loadChildData = useCallback(async (studentId: string) => {
    if (!studentId) return;
    const [hubRes, reportsRes, leaveRes, threadsRes, unreadRes] = await Promise.allSettled([
      fetchParentChildHub(studentId),
      listParentWeeklyReports(studentId),
      fetchParentLeaveRequests(studentId),
      fetchParentThreads(studentId),
      fetchParentUnreadSummary(),
    ]);

    if (hubRes.status === "fulfilled") {
      setHub(hubRes.value);
    }
    if (reportsRes.status === "fulfilled") {
      setReports(reportsRes.value.reports ?? []);
    }
    if (leaveRes.status === "fulfilled") {
      setLeaveRequests(leaveRes.value.leaveRequests ?? []);
    }
    if (threadsRes.status === "fulfilled") {
      setTeachers(threadsRes.value.teachers ?? []);
    }
    if (unreadRes.status === "fulfilled") {
      setUnreadByChild(unreadRes.value.unreadByChild ?? {});
    }
  }, []);

  useEffect(() => {
    if (activeChild?.studentId) {
      void loadChildData(activeChild.studentId);
    }
  }, [activeChild?.studentId, loadChildData]);

  const handleRefreshAll = useCallback(() => {
    if (activeChild?.studentId) {
      void loadChildData(activeChild.studentId);
    }
    onRefreshWorkspace?.();
  }, [activeChild?.studentId, loadChildData, onRefreshWorkspace]);

  const handleNavigateTab = useCallback(
    (nextTab: ParentTabId) => {
      onSelectTab(nextTab);
    },
    [onSelectTab],
  );

  return (
    <div
      className="flex w-full flex-col gap-6"
      data-testid="parent-workbench"
      data-active-tab={safeTab}
      data-parent-workbench="looseleaf-m4"
    >
      {/* textbooks 深链安全降级提示 */}
      {degradedFromTextbooks ? (
        <Alert data-parent-textbooks-guard="degraded-to-overview">
          <ShieldCheck className="size-4" />
          <AlertTitle>已安全返回伴学手账总览</AlertTitle>
          <AlertDescription>
            电子教材阅读台默认归属学生与教师学习空间；为保持家长伴学视角简洁低焦虑，已自动为您切回伴学总览。
          </AlertDescription>
        </Alert>
      ) : null}

      {/* 未关联孩子时的温暖手账引导页（内置嵌入式上下文 AI 伴学向导） */}
      {!activeChild ? (
        <ParentUnlinkedGuide
          parentName={workspace?.currentUser.displayName ?? "家长"}
          schoolName={workspace?.school.name ?? "三元示范学校"}
          activeTab={safeTab}
          onOpenLinkDialog={() => setLinkDialogOpen(true)}
        />
      ) : (
        <>
          {/* 多子女伴学顶部切换器 */}
          <Paper
            stock="kraft"
            seed="parent-child-switcher"
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 print:hidden"
            data-testid="parent-child-switcher"
            data-parent-child-switcher="true"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5 text-sm font-bold text-ink">
                <Users className="size-4 text-green" />
                <span className="font-hand">伴学子女：</span>
              </div>

              <Tabs
                value={activeChild.studentId}
                onValueChange={(id) => setSelectedChildId(id)}
                className="max-w-full overflow-x-auto"
              >
                <TabsList>
                  {childrenList.map((child) => {
                    const unread = unreadByChild[child.studentId] ?? 0;
                    return (
                      <TabsTrigger
                        key={child.studentId}
                        value={child.studentId}
                        className="gap-2"
                      >
                        <span className="font-hand font-bold">{child.displayName}</span>
                        <span className="hidden text-xs text-ink-muted sm:inline">
                          {child.className || relationshipLabel(child.relationship)}
                        </span>
                        {unread > 0 ? (
                          <Stamp
                            text={`${unread}`}
                            shape="round"
                            ink="red"
                            w={22}
                            h={22}
                            tilt={0}
                            seed={`child-unread-${child.studentId}`}
                          />
                        ) : null}
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
              </Tabs>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="parent-link-child-button"
              onClick={() => setLinkDialogOpen(true)}
            >
              <UserPlus className="size-4" />
              <span>关联孩子</span>
            </Button>
          </Paper>

          {/* 4 大核心子场景分发 */}
          <Suspense fallback={<ParentViewFallback />}>
            {safeTab === "weekly-report" ? (
              <ParentWeeklyReportView
                activeChild={activeChild}
                reports={reports}
                onReportsChanged={setReports}
              />
            ) : safeTab === "timetable" ? (
              <ParentTimetableNoticesView
                activeChild={activeChild}
                hub={hub}
                leaveRequests={leaveRequests}
                onLeaveRequestsChanged={setLeaveRequests}
                onRefreshChildHub={handleRefreshAll}
              />
            ) : safeTab === "messages" ? (
              <ParentMessagesView
                activeChild={activeChild}
                currentUserId={workspace?.currentUser.id ?? ""}
                teachers={teachers}
                onRefreshThreads={handleRefreshAll}
              />
            ) : (
              <ParentOverviewView
                workspace={workspace}
                activeChild={activeChild}
                hub={hub}
                onNavigateTab={handleNavigateTab}
                onRefreshChildHub={handleRefreshAll}
              />
            )}
          </Suspense>
        </>
      )}

      {/* 关联孩子邀请码弹窗 */}
      <LinkChildDialog
        open={linkDialogOpen}
        onOpenChange={setLinkDialogOpen}
        onLinked={handleRefreshAll}
      />
    </div>
  );
}
