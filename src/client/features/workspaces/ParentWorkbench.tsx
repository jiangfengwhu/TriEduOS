import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { useRegisterAssistantContext } from "@/features/agent/GlobalAssistantContext";
import { ParentOverviewView } from "@/features/parent/ParentOverviewView";
import {
  handleParentAgentCardAction,
  LinkChildDialog,
  normalizeParentTab,
  PARENT_COLD_START_QUICK_PROMPTS,
  ParentUnlinkedGuide,
  relationshipLabel,
  shouldRefreshOnParentActionUpdate,
  type ParentTabId,
} from "@/features/parent/shared";
import { scopeParentHubForChild } from "@/lib/parent-hub";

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
  const [dataStudentId, setDataStudentId] = useState<string>("");
  const [loadingChildData, setLoadingChildData] = useState<boolean>(false);
  const [hub, setHub] = useState<ParentChildHubResponse | null>(null);
  const [reports, setReports] = useState<ParentWeeklyReportWithChecklist[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [teachers, setTeachers] = useState<HomeSchoolContactTeacher[]>([]);

  const activeChild = useMemo<LinkedChildSummary | null>(() => {
    if (childrenList.length === 0) return null;
    return childrenList.find((c) => c.studentId === selectedChildId) ?? childrenList[0];
  }, [childrenList, selectedChildId]);

  const activeStudentId = activeChild?.studentId ?? "";
  const requestSeqRef = useRef<number>(0);
  const activeStudentIdRef = useRef<string>(activeStudentId);

  const isCurrentChildData = Boolean(activeStudentId) && dataStudentId === activeStudentId;
  const scopedHub = isCurrentChildData ? scopeParentHubForChild(hub, activeStudentId) : null;
  const scopedReports = isCurrentChildData ? reports : [];
  const scopedLeaveRequests = isCurrentChildData ? leaveRequests : [];
  const scopedTeachers = isCurrentChildData ? teachers : [];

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

  const loadChildData = useCallback(
    async (studentId: string, options?: { resetBeforeLoad?: boolean }) => {
      if (!studentId) return;
      const resetBeforeLoad = options?.resetBeforeLoad ?? false;
      const seq = ++requestSeqRef.current;
      activeStudentIdRef.current = studentId;

      if (resetBeforeLoad) {
        setDataStudentId(studentId);
        setHub(null);
        setReports([]);
        setLeaveRequests([]);
        setTeachers([]);
        setLoadingChildData(true);
      }

      const [hubRes, reportsRes, leaveRes, threadsRes, unreadRes] = await Promise.allSettled([
        fetchParentChildHub(studentId),
        listParentWeeklyReports(studentId),
        fetchParentLeaveRequests(studentId),
        fetchParentThreads(studentId),
        fetchParentUnreadSummary(),
      ]);

      // 严格丢弃已过期或已切换子女的晚到异步响应，杜绝跨子女状态覆盖
      if (seq !== requestSeqRef.current || studentId !== activeStudentIdRef.current) {
        return;
      }

      setDataStudentId(studentId);

      if (hubRes.status === "fulfilled") {
        setHub(scopeParentHubForChild(hubRes.value, studentId));
      } else if (resetBeforeLoad) {
        setHub(null);
      }

      if (reportsRes.status === "fulfilled") {
        setReports(reportsRes.value.reports ?? []);
      } else if (resetBeforeLoad) {
        setReports([]);
      }

      if (leaveRes.status === "fulfilled") {
        setLeaveRequests(leaveRes.value.leaveRequests ?? []);
      } else if (resetBeforeLoad) {
        setLeaveRequests([]);
      }

      if (threadsRes.status === "fulfilled") {
        setTeachers(threadsRes.value.teachers ?? []);
      } else if (resetBeforeLoad) {
        setTeachers([]);
      }

      if (unreadRes.status === "fulfilled") {
        setUnreadByChild(unreadRes.value.unreadByChild ?? {});
      }

      setLoadingChildData(false);
    },
    [],
  );

  useEffect(() => {
    activeStudentIdRef.current = activeStudentId;
    if (!activeStudentId) {
      requestSeqRef.current += 1;
      setDataStudentId("");
      setHub(null);
      setReports([]);
      setLeaveRequests([]);
      setTeachers([]);
      setLoadingChildData(false);
      return;
    }

    void loadChildData(activeStudentId, { resetBeforeLoad: true });

    return () => {
      requestSeqRef.current += 1;
    };
  }, [activeStudentId, loadChildData]);

  const handleSelectChild = useCallback(
    (nextStudentId: string) => {
      setSelectedChildId(nextStudentId);
      if (nextStudentId && nextStudentId !== activeStudentIdRef.current) {
        requestSeqRef.current += 1;
        activeStudentIdRef.current = nextStudentId;
        setDataStudentId(nextStudentId);
        setHub(null);
        setReports([]);
        setLeaveRequests([]);
        setTeachers([]);
        setLoadingChildData(true);
      }
    },
    [],
  );

  const handleReportsChanged = useCallback(
    (nextReports: ParentWeeklyReportWithChecklist[]) => {
      if (activeStudentId && activeStudentIdRef.current === activeStudentId) {
        setReports(nextReports);
      }
    },
    [activeStudentId],
  );

  const handleLeaveRequestsChanged = useCallback(
    (nextLeaveRequests: LeaveRequest[]) => {
      if (activeStudentId && activeStudentIdRef.current === activeStudentId) {
        setLeaveRequests(nextLeaveRequests);
      }
    },
    [activeStudentId],
  );

  const handleRefreshAll = useCallback(() => {
    if (activeStudentId) {
      void loadChildData(activeStudentId, { resetBeforeLoad: false });
    }
    onRefreshWorkspace?.();
  }, [activeStudentId, loadChildData, onRefreshWorkspace]);

  const handleNavigateTab = useCallback(
    (nextTab: ParentTabId) => {
      onSelectTab(nextTab);
    },
    [onSelectTab],
  );

  const parentAssistantContext = useMemo(
    () => ({
      studentId: activeChild?.studentId ?? null,
      studentName: activeChild?.displayName ?? null,
      classNameLabel: activeChild?.className || undefined,
      entities: activeChild
        ? [
            {
              type: "student" as const,
              id: activeChild.studentId,
              label: activeChild.displayName,
              sublabel: activeChild.className || relationshipLabel(activeChild.relationship),
            },
          ]
        : [],
      contextSummary: activeChild
        ? `当前伴学子女：${activeChild.displayName}（${activeChild.className || relationshipLabel(activeChild.relationship)}）`
        : `${workspace?.school.name ?? "三元示范学校"} · ${workspace?.currentUser.displayName ?? "家长"}（尚未关联孩子账号，可先咨询亲子绑定方式或温暖伴学指南）`,
      quickPrompts: !activeChild ? [...PARENT_COLD_START_QUICK_PROMPTS] : undefined,
      onCardAction: (
        card: Parameters<typeof handleParentAgentCardAction>[0],
        action: Parameters<typeof handleParentAgentCardAction>[1],
      ) => handleParentAgentCardAction(card, action, handleNavigateTab),
      onActionUpdated: (action: Parameters<typeof shouldRefreshOnParentActionUpdate>[0]) => {
        if (shouldRefreshOnParentActionUpdate(action)) {
          handleRefreshAll();
        }
      },
    }),
    [
      activeChild,
      handleNavigateTab,
      handleRefreshAll,
      workspace?.currentUser.displayName,
      workspace?.school.name,
    ],
  );
  useRegisterAssistantContext(parentAssistantContext, "workbench");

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
          userId={workspace?.currentUser?.id ?? null}
          onNavigateTab={handleNavigateTab}
          onRefreshWorkspace={handleRefreshAll}
          onOpenLinkDialog={() => setLinkDialogOpen(true)}
        />
      ) : (
        <>
          {/* 多子女伴学顶部切换器（>=2 名子女保留完整切换条；单子女瘦身为轻量单行信息条释放首屏空间） */}
          {childrenList.length > 1 ? (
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
                  onValueChange={handleSelectChild}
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
          ) : (
            <div
              className="-mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line-soft/70 pb-2 text-xs text-ink-muted print:hidden"
              data-testid="parent-single-child-bar"
              data-parent-single-child-bar="true"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Users className="size-3.5 shrink-0 text-green" />
                <span className="font-hand text-sm font-bold text-ink">
                  {activeChild.displayName}
                </span>
                <span className="truncate text-ink-muted">
                  {activeChild.className || relationshipLabel(activeChild.relationship)}
                </span>
                {(unreadByChild[activeChild.studentId] ?? 0) > 0 ? (
                  <Stamp
                    text={`${unreadByChild[activeChild.studentId]}`}
                    shape="round"
                    ink="red"
                    w={20}
                    h={20}
                    tilt={0}
                    seed={`child-unread-${activeChild.studentId}`}
                  />
                ) : null}
              </div>

              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs text-ink-muted hover:text-ink"
                data-testid="parent-link-child-button"
                onClick={() => setLinkDialogOpen(true)}
              >
                <UserPlus className="size-3.5" />
                <span>关联孩子</span>
              </Button>
            </div>
          )}

          {/* 4 大核心子场景分发（按 activeChild.studentId 严格隔离实例生命周期） */}
          <Suspense fallback={<ParentViewFallback />}>
            {loadingChildData && !scopedHub ? (
              <ParentViewFallback />
            ) : safeTab === "weekly-report" ? (
              <ParentWeeklyReportView
                key={activeChild.studentId}
                activeChild={activeChild}
                reports={scopedReports}
                onReportsChanged={handleReportsChanged}
              />
            ) : safeTab === "timetable" ? (
              <ParentTimetableNoticesView
                key={activeChild.studentId}
                activeChild={activeChild}
                hub={scopedHub}
                leaveRequests={scopedLeaveRequests}
                onLeaveRequestsChanged={handleLeaveRequestsChanged}
                onRefreshChildHub={handleRefreshAll}
              />
            ) : safeTab === "messages" ? (
              <ParentMessagesView
                key={activeChild.studentId}
                activeChild={activeChild}
                currentUserId={workspace?.currentUser.id ?? ""}
                teachers={scopedTeachers}
                onRefreshThreads={handleRefreshAll}
              />
            ) : (
              <ParentOverviewView
                key={activeChild.studentId}
                workspace={workspace}
                activeChild={activeChild}
                hub={scopedHub}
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
