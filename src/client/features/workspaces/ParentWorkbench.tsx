import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  BellRing,
  BookOpenCheck,
  CalendarHeart,
  FileSpreadsheet,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import type {
  HomeSchoolContactTeacher,
  LeaveRequest,
  LinkedChildSummary,
  ParentChildAssignmentItem,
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
import { useI18nNamespace } from "@/core";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { Reveal } from "@/components/ui/reveal";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Skeleton } from "@/components/ui/skeleton";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRegisterAssistantContext } from "@/features/agent/GlobalAssistantContext";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import type { ShellCommandGroup } from "@/features/shell/AppShell";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import { ParentOverviewView } from "@/features/parent/ParentOverviewView";
import {
  handleParentAgentCardAction,
  InlineLinkChildForm,
  ManageChildRelationshipPopover,
  normalizeParentTab,
  PARENT_COLD_START_QUICK_PROMPTS,
  PARENT_UNLINKED_LINK_CODE_INPUT_ID,
  ParentReadonlyTextbooksDrawer,
  ParentUnlinkedGuide,
  relationshipLabel,
  type ParentTabId,
} from "@/features/parent/shared";
import type {
  ParentMessagesSection,
  ParentMessagesSectionRequest,
} from "@/features/parent/ParentMessagesView";
import type {
  ParentTimetableSection,
  ParentTimetableSectionRequest,
} from "@/features/parent/ParentTimetableNoticesView";
import { shouldRefreshOnAgentActionUpdate } from "@/features/shared/workbench-primitives";
import { buildSubjectToolCommands } from "@/features/subject-tools/command-palette";
import type { SubjectToolId } from "@/features/subject-tools/types";
import {
  buildParentDynamicQuickPrompts,
  normalizePercentage0To100,
  scopeParentHubForChild,
} from "@/lib/parent-hub";

export const ALL_CHILDREN_TAB_VALUE = "__all__";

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
const LazySubjectToolWorkspaceModal = lazy(() =>
  import("@/features/subject-tools/SubjectToolWorkspaceModal").then((m) => ({
    default: m.SubjectToolWorkspaceModal,
  })),
);
const TutorReviewGuardrailWorkspace = lazy(() =>
  import("@/features/tutor-review/TutorReviewGuardrailWorkspace").then((m) => ({
    default: m.TutorReviewGuardrailWorkspace,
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

export type ParentDataSlice = "hub" | "reports" | "leaveRequests" | "threads" | "unreadSummary";

interface SliceLoadingState {
  hub: boolean;
  reports: boolean;
  leaveRequests: boolean;
  threads: boolean;
}

const INITIAL_SLICE_LOADING: SliceLoadingState = {
  hub: false,
  reports: false,
  leaveRequests: false,
  threads: false,
};

export interface ParentSliceErrorState {
  hub: string | null;
  reports: string | null;
  leaveRequests: string | null;
  threads: string | null;
}

const INITIAL_SLICE_ERRORS: ParentSliceErrorState = {
  hub: null,
  reports: null,
  leaveRequests: null,
  threads: null,
};

const SLICE_ERROR_MESSAGES: Record<keyof ParentSliceErrorState, string> = {
  hub: "孩子近期伴学概况加载失败，可能是网络波动所致，请点击重新加载。",
  reports: "成长周报列表加载失败，可能是网络波动所致，请点击重新加载。",
  leaveRequests: "请假记录加载失败，可能是网络波动所致，请点击重新加载。",
  threads: "家校沟通联系人加载失败，可能是网络波动所致，请点击重新加载。",
};

export function getRequiredSlicesForParentTab(tab: ParentTabId): readonly ParentDataSlice[] {
  switch (tab) {
    case "weekly-report":
      return ["reports"];
    case "timetable":
      return ["hub", "leaveRequests"];
    case "messages":
      return ["threads", "hub", "unreadSummary"];
    case "overview":
    default:
      return ["hub", "unreadSummary"];
  }
}

export interface ParentNotificationFocus {
  targetEntityId: string | null;
  category?: string | null;
  section?: ParentMessagesSection | null;
  childStudentId?: string | null;
  nonce: number;
}

/**
 * 判断子女切换时是否应保留待执行的家校信箱目标分栏：
 * 仅当存在匹配当前子女（或未指定特定子女）的待执行深链聚焦时保留，
 * 避免跨子女点击公告/家长会通知时被切子女副作用抹除目标分栏。
 */
export function shouldPreservePendingMessagesSectionOnChildChange(
  activeStudentId: string,
  options: {
    notificationFocus?: ParentNotificationFocus | null;
    pendingEntityFocus?: PendingEntityFocus | null;
    pendingAgentPrefill?: PendingAgentPrefill | null;
  },
): boolean {
  const normalizedActiveId = activeStudentId.trim();
  const { notificationFocus, pendingEntityFocus, pendingAgentPrefill } = options;

  if (notificationFocus) {
    const targetChildId = (notificationFocus.childStudentId ?? "").trim();
    const matchesChild = !targetChildId || targetChildId === normalizedActiveId;
    const category = (notificationFocus.category ?? "").trim().toLowerCase();
    const targetsMessagesSection =
      notificationFocus.section === "notices" ||
      notificationFocus.section === "letters" ||
      notificationFocus.section === "conference" ||
      category === "announcement" ||
      category === "notice" ||
      category === "conference" ||
      category === "parent_conference";
    if (matchesChild && targetsMessagesSection) {
      return true;
    }
  }

  if (pendingEntityFocus) {
    const targetChildId = (
      pendingEntityFocus.childStudentId ||
      pendingEntityFocus.studentId ||
      ""
    ).trim();
    const matchesChild = !targetChildId || targetChildId === normalizedActiveId;
    const entityType = (pendingEntityFocus.entityType ?? "").trim().toLowerCase();
    if (
      matchesChild &&
      (entityType === "announcement" ||
        entityType === "notice" ||
        entityType === "conference" ||
        entityType === "parent_conference")
    ) {
      return true;
    }
  }

  if (pendingAgentPrefill?.formKey === "announcement_ack") {
    const targetChildId = (pendingAgentPrefill.studentId ?? "").trim();
    if (!targetChildId || targetChildId === normalizedActiveId) {
      return true;
    }
  }

  return false;
}

export interface ParentWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onRefreshWorkspace?: () => void;
  onCommandGroupsChange?: (groups: ShellCommandGroup[]) => void;
  focusedChildStudentId?: { studentId: string; nonce: number } | null;
  notificationFocus?: ParentNotificationFocus | null;
  onClearNotificationFocus?: () => void;
  onRefreshBadges?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
}

export function ParentWorkbench({
  workspace,
  activeTab,
  onSelectTab,
  onRefreshWorkspace,
  onCommandGroupsChange,
  focusedChildStudentId,
  notificationFocus,
  onClearNotificationFocus,
  onRefreshBadges,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: ParentWorkbenchProps) {
  const { tn } = useI18nNamespace("parent");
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
  const [inlineLinkChildOpen, setInlineLinkChildOpen] = useState(false);
  const [ackedNoticeIdsByChild, setAckedNoticeIdsByChild] = useState<
    Record<string, Record<string, boolean>>
  >({});
  const [unreadByChild, setUnreadByChild] = useState<Record<string, number>>({});
  const [dataStudentId, setDataStudentId] = useState<string>("");
  const [loadingSlices, setLoadingSlices] = useState<SliceLoadingState>(INITIAL_SLICE_LOADING);
  const [sliceErrors, setSliceErrors] = useState<ParentSliceErrorState>(INITIAL_SLICE_ERRORS);
  const [hub, setHub] = useState<ParentChildHubResponse | null>(null);
  const [reports, setReports] = useState<ParentWeeklyReportWithChecklist[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [teachers, setTeachers] = useState<HomeSchoolContactTeacher[]>([]);

  const isAllChildrenView =
    childrenList.length > 1 && selectedChildId === ALL_CHILDREN_TAB_VALUE;

  const activeChild = useMemo<LinkedChildSummary | null>(() => {
    if (childrenList.length === 0 || isAllChildrenView) return null;
    return childrenList.find((c) => c.studentId === selectedChildId) ?? childrenList[0];
  }, [childrenList, isAllChildrenView, selectedChildId]);

  const totalUnreadAllChildren = useMemo(
    () =>
      childrenList.reduce((acc, child) => acc + (unreadByChild[child.studentId] ?? 0), 0),
    [childrenList, unreadByChild],
  );

  const activeStudentId = activeChild?.studentId ?? "";
  const requestSeqRef = useRef<number>(0);
  const activeStudentIdRef = useRef<string>(activeStudentId);
  const sliceSeqRef = useRef<Record<ParentDataSlice, number>>({
    hub: 0,
    reports: 0,
    leaveRequests: 0,
    threads: 0,
    unreadSummary: 0,
  });
  const loadedSlicesRef = useRef<Set<ParentDataSlice>>(new Set());
  const inFlightSlicesRef = useRef<Set<ParentDataSlice>>(new Set());

  const isCurrentChildData = Boolean(activeStudentId) && dataStudentId === activeStudentId;
  const scopedHub = isCurrentChildData ? scopeParentHubForChild(hub, activeStudentId) : null;
  const scopedReports = isCurrentChildData ? reports : [];
  const scopedLeaveRequests = isCurrentChildData ? leaveRequests : [];
  const scopedTeachers = isCurrentChildData ? teachers : [];

  const { tab: safeTab } = useMemo(
    () =>
      normalizeParentTab(activeTab, {
        userId: workspace?.currentUser?.id,
      }),
    [activeTab, workspace?.currentUser?.id],
  );

  const [pendingTimetableSection, setPendingTimetableSection] =
    useState<ParentTimetableSectionRequest | null>(null);
  const [pendingMessagesSection, setPendingMessagesSection] =
    useState<ParentMessagesSectionRequest | null>(null);
  const [textbooksDrawerOpen, setTextbooksDrawerOpen] = useState(false);
  const [textbooksSubjectHint, setTextbooksSubjectHint] = useState<string | null>(null);
  const [activeSubjectToolId, setActiveSubjectToolId] = useState<SubjectToolId | null>(null);
  const [tutorReviewOpen, setTutorReviewOpen] = useState(false);
  const sectionNonceRef = useRef(0);

  const pendingFocusContextRef = useRef({
    notificationFocus,
    pendingEntityFocus,
    pendingAgentPrefill,
  });
  pendingFocusContextRef.current = {
    notificationFocus,
    pendingEntityFocus,
    pendingAgentPrefill,
  };

  // 多子女切换时同步重置分段跳转请求、内联关联表单与只读教材弹窗状态；
  // 若存在匹配当前子女的待执行深链聚焦，则保留 pendingMessagesSection 防止跨子女点击公告时被抹除。
  useEffect(() => {
    setPendingTimetableSection(null);
    if (
      !shouldPreservePendingMessagesSectionOnChildChange(
        activeStudentId,
        pendingFocusContextRef.current,
      )
    ) {
      setPendingMessagesSection(null);
    }
    setInlineLinkChildOpen(false);
    setTextbooksDrawerOpen(false);
    setTextbooksSubjectHint(null);
  }, [activeStudentId]);

  // 识别教材/通知/家长会类 notificationFocus 自动路由或拉起宽幅只读教材弹窗
  useEffect(() => {
    if (!activeChild || !notificationFocus) return;
    const targetChildId = (notificationFocus.childStudentId ?? "").trim();
    if (targetChildId && targetChildId !== activeChild.studentId) return;
    const category = (notificationFocus.category ?? "").trim().toLowerCase();
    if (category === "textbook" || category === "chapter" || category === "courseware") {
      setTextbooksSubjectHint(null);
      setTextbooksDrawerOpen(true);
      return;
    }
    if (
      notificationFocus.section === "notices" ||
      category === "announcement" ||
      category === "notice"
    ) {
      sectionNonceRef.current += 1;
      setPendingMessagesSection({
        section: "notices",
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
      });
      if (safeTab !== "messages") {
        onSelectTab("messages");
      }
      return;
    }
    if (
      notificationFocus.section === "conference" ||
      category === "conference" ||
      category === "parent_conference"
    ) {
      sectionNonceRef.current += 1;
      setPendingMessagesSection({
        section: "conference",
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
      });
      if (safeTab !== "messages") {
        onSelectTab("messages");
      }
      return;
    }
    if (notificationFocus.section === "letters") {
      sectionNonceRef.current += 1;
      setPendingMessagesSection({
        section: "letters",
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
      });
      if (safeTab !== "messages") {
        onSelectTab("messages");
      }
    }
  }, [activeChild, notificationFocus, onSelectTab, safeTab]);

  useEffect(() => {
    if (!activeChild || !pendingEntityFocus) return;
    const targetStudentId = (
      pendingEntityFocus.childStudentId ||
      pendingEntityFocus.studentId ||
      ""
    ).trim();
    if (targetStudentId && targetStudentId !== activeChild.studentId) return;
    const entityType = (pendingEntityFocus.entityType ?? "").trim().toLowerCase();
    if (
      Boolean(pendingEntityFocus.textbookId) ||
      entityType === "textbook" ||
      entityType === "chapter" ||
      entityType === "courseware"
    ) {
      setTextbooksSubjectHint(null);
      setTextbooksDrawerOpen(true);
      return;
    }
    if (entityType === "announcement" || entityType === "notice") {
      sectionNonceRef.current += 1;
      setPendingMessagesSection({
        section: "notices",
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
      });
      if (safeTab !== "messages") {
        onSelectTab("messages");
      }
      return;
    }
    if (entityType === "conference" || entityType === "parent_conference") {
      sectionNonceRef.current += 1;
      setPendingMessagesSection({
        section: "conference",
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
      });
      if (safeTab !== "messages") {
        onSelectTab("messages");
      }
    }
  }, [activeChild, onSelectTab, pendingEntityFocus, safeTab]);

  useEffect(() => {
    if (!activeChild || !pendingAgentPrefill) return;
    if (pendingAgentPrefill.formKey === "announcement_ack") {
      sectionNonceRef.current += 1;
      setPendingMessagesSection({
        section: "notices",
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
      });
      if (safeTab !== "messages") {
        onSelectTab("messages");
      }
    }
  }, [activeChild, onSelectTab, pendingAgentPrefill, safeTab]);

  const isStaleChildRequest = useCallback(
    (seq: number, studentId: string): boolean =>
      seq !== requestSeqRef.current || studentId !== activeStudentIdRef.current,
    [],
  );

  const loadHub = useCallback(
    async (studentId: string, options?: { background?: boolean }) => {
      if (!studentId) return;
      const background = options?.background ?? false;
      const seq = requestSeqRef.current;
      const sliceSeq = ++sliceSeqRef.current.hub;
      inFlightSlicesRef.current.add("hub");

      setSliceErrors((prev) => (prev.hub ? { ...prev, hub: null } : prev));
      if (!background) {
        setLoadingSlices((prev) => (prev.hub ? prev : { ...prev, hub: true }));
      }

      try {
        const hubValue = await fetchParentChildHub(studentId);
        // 严格丢弃已过期或已切换子女的晚到异步响应，杜绝跨子女状态覆盖
        if (isStaleChildRequest(seq, studentId) || sliceSeq !== sliceSeqRef.current.hub) {
          return;
        }
        setDataStudentId(studentId);
        setHub(scopeParentHubForChild(hubValue, studentId));
        setSliceErrors((prev) => (prev.hub ? { ...prev, hub: null } : prev));
        loadedSlicesRef.current.add("hub");
      } catch {
        if (!isStaleChildRequest(seq, studentId) && sliceSeq === sliceSeqRef.current.hub) {
          setSliceErrors((prev) => ({ ...prev, hub: SLICE_ERROR_MESSAGES.hub }));
          if (!background) {
            setHub(null);
          }
        }
      } finally {
        if (!isStaleChildRequest(seq, studentId) && sliceSeq === sliceSeqRef.current.hub) {
          inFlightSlicesRef.current.delete("hub");
          setLoadingSlices((prev) => (prev.hub ? { ...prev, hub: false } : prev));
        }
      }
    },
    [isStaleChildRequest],
  );

  const loadReports = useCallback(
    async (studentId: string, options?: { background?: boolean }) => {
      if (!studentId) return;
      const background = options?.background ?? false;
      const seq = requestSeqRef.current;
      const sliceSeq = ++sliceSeqRef.current.reports;
      inFlightSlicesRef.current.add("reports");

      setSliceErrors((prev) => (prev.reports ? { ...prev, reports: null } : prev));
      if (!background) {
        setLoadingSlices((prev) => (prev.reports ? prev : { ...prev, reports: true }));
      }

      try {
        const res = await listParentWeeklyReports(studentId);
        if (isStaleChildRequest(seq, studentId) || sliceSeq !== sliceSeqRef.current.reports) {
          return;
        }
        setDataStudentId(studentId);
        setReports(res.reports ?? []);
        setSliceErrors((prev) => (prev.reports ? { ...prev, reports: null } : prev));
        loadedSlicesRef.current.add("reports");
      } catch {
        if (!isStaleChildRequest(seq, studentId) && sliceSeq === sliceSeqRef.current.reports) {
          setSliceErrors((prev) => ({ ...prev, reports: SLICE_ERROR_MESSAGES.reports }));
          if (!background) {
            setReports([]);
          }
        }
      } finally {
        if (!isStaleChildRequest(seq, studentId) && sliceSeq === sliceSeqRef.current.reports) {
          inFlightSlicesRef.current.delete("reports");
          setLoadingSlices((prev) => (prev.reports ? { ...prev, reports: false } : prev));
        }
      }
    },
    [isStaleChildRequest],
  );

  const loadLeaveRequests = useCallback(
    async (studentId: string, options?: { background?: boolean }) => {
      if (!studentId) return;
      const background = options?.background ?? false;
      const seq = requestSeqRef.current;
      const sliceSeq = ++sliceSeqRef.current.leaveRequests;
      inFlightSlicesRef.current.add("leaveRequests");

      setSliceErrors((prev) => (prev.leaveRequests ? { ...prev, leaveRequests: null } : prev));
      if (!background) {
        setLoadingSlices((prev) => (prev.leaveRequests ? prev : { ...prev, leaveRequests: true }));
      }

      try {
        const res = await fetchParentLeaveRequests(studentId);
        if (isStaleChildRequest(seq, studentId) || sliceSeq !== sliceSeqRef.current.leaveRequests) {
          return;
        }
        setDataStudentId(studentId);
        setLeaveRequests(res.leaveRequests ?? []);
        setSliceErrors((prev) => (prev.leaveRequests ? { ...prev, leaveRequests: null } : prev));
        loadedSlicesRef.current.add("leaveRequests");
      } catch {
        if (
          !isStaleChildRequest(seq, studentId) &&
          sliceSeq === sliceSeqRef.current.leaveRequests
        ) {
          setSliceErrors((prev) => ({
            ...prev,
            leaveRequests: SLICE_ERROR_MESSAGES.leaveRequests,
          }));
          if (!background) {
            setLeaveRequests([]);
          }
        }
      } finally {
        if (
          !isStaleChildRequest(seq, studentId) &&
          sliceSeq === sliceSeqRef.current.leaveRequests
        ) {
          inFlightSlicesRef.current.delete("leaveRequests");
          setLoadingSlices((prev) =>
            prev.leaveRequests ? { ...prev, leaveRequests: false } : prev,
          );
        }
      }
    },
    [isStaleChildRequest],
  );

  const loadThreads = useCallback(
    async (studentId: string, options?: { background?: boolean }) => {
      if (!studentId) return;
      const background = options?.background ?? false;
      const seq = requestSeqRef.current;
      const sliceSeq = ++sliceSeqRef.current.threads;
      inFlightSlicesRef.current.add("threads");

      setSliceErrors((prev) => (prev.threads ? { ...prev, threads: null } : prev));
      if (!background) {
        setLoadingSlices((prev) => (prev.threads ? prev : { ...prev, threads: true }));
      }

      try {
        const res = await fetchParentThreads(studentId);
        if (isStaleChildRequest(seq, studentId) || sliceSeq !== sliceSeqRef.current.threads) {
          return;
        }
        setDataStudentId(studentId);
        setTeachers(res.teachers ?? []);
        setSliceErrors((prev) => (prev.threads ? { ...prev, threads: null } : prev));
        loadedSlicesRef.current.add("threads");
      } catch {
        if (!isStaleChildRequest(seq, studentId) && sliceSeq === sliceSeqRef.current.threads) {
          setSliceErrors((prev) => ({ ...prev, threads: SLICE_ERROR_MESSAGES.threads }));
          if (!background) {
            setTeachers([]);
          }
        }
      } finally {
        if (!isStaleChildRequest(seq, studentId) && sliceSeq === sliceSeqRef.current.threads) {
          inFlightSlicesRef.current.delete("threads");
          setLoadingSlices((prev) => (prev.threads ? { ...prev, threads: false } : prev));
        }
      }
    },
    [isStaleChildRequest],
  );

  const loadUnreadSummary = useCallback(async () => {
    const seq = requestSeqRef.current;
    const sliceSeq = ++sliceSeqRef.current.unreadSummary;
    inFlightSlicesRef.current.add("unreadSummary");

    try {
      const res = await fetchParentUnreadSummary();
      if (seq !== requestSeqRef.current || sliceSeq !== sliceSeqRef.current.unreadSummary) {
        return;
      }
      setUnreadByChild(res.unreadByChild ?? {});
      loadedSlicesRef.current.add("unreadSummary");
    } catch {
      // keep existing unread badges on transient failure
    } finally {
      if (seq === requestSeqRef.current && sliceSeq === sliceSeqRef.current.unreadSummary) {
        inFlightSlicesRef.current.delete("unreadSummary");
      }
    }
  }, []);

  const ensureTabSlicesLoaded = useCallback(
    (
      studentId: string,
      tab: ParentTabId,
      options?: { force?: boolean; background?: boolean },
    ) => {
      if (!studentId) return;
      const force = options?.force ?? false;
      const background = options?.background ?? false;
      const requiredSlices = getRequiredSlicesForParentTab(tab);

      for (const slice of requiredSlices) {
        if (!force && (loadedSlicesRef.current.has(slice) || inFlightSlicesRef.current.has(slice))) {
          continue;
        }
        if (slice === "hub") {
          void loadHub(studentId, { background });
        } else if (slice === "reports") {
          void loadReports(studentId, { background });
        } else if (slice === "leaveRequests") {
          void loadLeaveRequests(studentId, { background });
        } else if (slice === "threads") {
          void loadThreads(studentId, { background });
        } else if (slice === "unreadSummary") {
          void loadUnreadSummary();
        }
      }
    },
    [loadHub, loadLeaveRequests, loadReports, loadThreads, loadUnreadSummary],
  );

  // 切换或清空子女时，递增会话序号并清空切片缓存与旧子女状态
  useEffect(() => {
    const inFlightSlices = inFlightSlicesRef.current;
    activeStudentIdRef.current = activeStudentId;
    requestSeqRef.current += 1;
    loadedSlicesRef.current.clear();
    inFlightSlices.clear();

    if (!activeStudentId) {
      setDataStudentId("");
      setHub(null);
      setReports([]);
      setLeaveRequests([]);
      setTeachers([]);
      setLoadingSlices(INITIAL_SLICE_LOADING);
      setSliceErrors(INITIAL_SLICE_ERRORS);
      return;
    }

    setDataStudentId(activeStudentId);
    setHub(null);
    setReports([]);
    setLeaveRequests([]);
    setTeachers([]);
    setLoadingSlices(INITIAL_SLICE_LOADING);
    setSliceErrors(INITIAL_SLICE_ERRORS);

    return () => {
      requestSeqRef.current += 1;
      inFlightSlices.clear();
    };
  }, [activeStudentId]);

  // 仅按当前激活页签按需加载缺失切片
  useEffect(() => {
    if (!activeStudentId) return;
    ensureTabSlicesLoaded(activeStudentId, safeTab);
  }, [activeStudentId, ensureTabSlicesLoaded, safeTab]);

  const handleSelectChild = useCallback((nextStudentId: string) => {
    setSelectedChildId(nextStudentId);
    if (nextStudentId === ALL_CHILDREN_TAB_VALUE) {
      requestSeqRef.current += 1;
      activeStudentIdRef.current = "";
      loadedSlicesRef.current.clear();
      inFlightSlicesRef.current.clear();
      return;
    }
    if (nextStudentId && nextStudentId !== activeStudentIdRef.current) {
      requestSeqRef.current += 1;
      activeStudentIdRef.current = nextStudentId;
      loadedSlicesRef.current.clear();
      inFlightSlicesRef.current.clear();
      setDataStudentId(nextStudentId);
      setHub(null);
      setReports([]);
      setLeaveRequests([]);
      setTeachers([]);
      setLoadingSlices(INITIAL_SLICE_LOADING);
      setSliceErrors(INITIAL_SLICE_ERRORS);
    }
  }, []);

  // 来自顶栏通知收件箱或 Cmd+K 全局搜索的子女上下文深链同步
  useEffect(() => {
    const targetId = focusedChildStudentId?.studentId?.trim();
    if (!targetId) return;
    if (childrenList.some((c) => c.studentId === targetId)) {
      handleSelectChild(targetId);
    }
  }, [childrenList, focusedChildStudentId, handleSelectChild]);

  // 来自 Agent 预填或实体聚焦的子女上下文校验与切换（绝不切向未关联子女）
  useEffect(() => {
    if (!pendingAgentPrefill && !pendingEntityFocus) return;
    const rawDraftStudentId =
      typeof pendingAgentPrefill?.draftParams?.studentId === "string"
        ? pendingAgentPrefill.draftParams.studentId
        : typeof pendingAgentPrefill?.draftParams?.childStudentId === "string"
          ? pendingAgentPrefill.draftParams.childStudentId
          : undefined;
    const targetChildId = (
      pendingEntityFocus?.childStudentId ||
      pendingEntityFocus?.studentId ||
      pendingAgentPrefill?.studentId ||
      rawDraftStudentId ||
      ""
    ).trim();

    if (targetChildId) {
      if (childrenList.some((c) => c.studentId === targetChildId)) {
        if (selectedChildId !== targetChildId) {
          handleSelectChild(targetChildId);
        }
      }
      return;
    }

    if (isAllChildrenView && childrenList[0]?.studentId) {
      handleSelectChild(childrenList[0].studentId);
    }
  }, [
    childrenList,
    handleSelectChild,
    isAllChildrenView,
    pendingAgentPrefill,
    pendingEntityFocus,
    selectedChildId,
  ]);

  // 订阅 Agent 域级刷新事件，仅按变更域静默刷新当前子女受影响的切片
  useAgentWorkspaceRefresh(
    ["attendance", "leaves", "announcements", "assignments", "messages", "notifications"],
    (detail) => {
      const domains = detail.domains;
      if (activeStudentId) {
        if (
          domains.includes("attendance") ||
          domains.includes("announcements") ||
          domains.includes("assignments") ||
          domains.includes("leaves")
        ) {
          void loadHub(activeStudentId, { background: true });
        }
        if (domains.includes("leaves")) {
          void loadLeaveRequests(activeStudentId, { background: true });
        }
        if (domains.includes("messages")) {
          void loadThreads(activeStudentId, { background: true });
        }
      }
      if (domains.includes("messages") || domains.includes("notifications")) {
        void loadUnreadSummary();
        onRefreshBadges?.();
      }
    },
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

  const handleRefreshHub = useCallback(() => {
    if (!activeStudentId) return;
    void loadHub(activeStudentId, { background: true });
    onRefreshBadges?.();
  }, [activeStudentId, loadHub, onRefreshBadges]);

  const handleRetryHub = useCallback(() => {
    if (!activeStudentId) return;
    loadedSlicesRef.current.delete("hub");
    void loadHub(activeStudentId, { background: false });
  }, [activeStudentId, loadHub]);

  const handleRetryReports = useCallback(() => {
    if (!activeStudentId) return;
    loadedSlicesRef.current.delete("reports");
    void loadReports(activeStudentId, { background: false });
  }, [activeStudentId, loadReports]);

  const handleRetryLeaveRequests = useCallback(() => {
    if (!activeStudentId) return;
    loadedSlicesRef.current.delete("leaveRequests");
    void loadLeaveRequests(activeStudentId, { background: false });
  }, [activeStudentId, loadLeaveRequests]);

  const handleRetryThreads = useCallback(() => {
    if (!activeStudentId) return;
    loadedSlicesRef.current.delete("threads");
    void loadThreads(activeStudentId, { background: false });
  }, [activeStudentId, loadThreads]);

  const handleRefreshThreads = useCallback(() => {
    if (!activeStudentId) return;
    void loadThreads(activeStudentId, { background: true });
    void loadUnreadSummary();
  }, [activeStudentId, loadThreads, loadUnreadSummary]);

  const handleRefreshAll = useCallback(() => {
    if (activeStudentId) {
      loadedSlicesRef.current.clear();
      ensureTabSlicesLoaded(activeStudentId, safeTab, { force: true, background: true });
    }
    onRefreshWorkspace?.();
  }, [activeStudentId, ensureTabSlicesLoaded, onRefreshWorkspace, safeTab]);

  const activeSharedAckedNoticeIds = useMemo(
    () => (activeStudentId ? ackedNoticeIdsByChild[activeStudentId] ?? {} : {}),
    [ackedNoticeIdsByChild, activeStudentId],
  );

  const handleMarkAckedNoticeIds = useCallback(
    (ids: string[]) => {
      if (!activeStudentId || ids.length === 0) return;
      setAckedNoticeIdsByChild((prev) => {
        const current = prev[activeStudentId] ?? {};
        const nextChildMap = { ...current };
        for (const id of ids) nextChildMap[id] = true;
        return { ...prev, [activeStudentId]: nextChildMap };
      });
    },
    [activeStudentId],
  );

  const handleChildUnlinked = useCallback(
    (unlinkedStudentId: string) => {
      const remaining = childrenList.filter((c) => c.studentId !== unlinkedStudentId);
      setSelectedChildId(remaining[0]?.studentId ?? "");
      loadedSlicesRef.current.clear();
      onRefreshWorkspace?.();
    },
    [childrenList, onRefreshWorkspace],
  );

  const isActiveTabLoading = useMemo(() => {
    if (safeTab === "weekly-report") {
      return loadingSlices.reports;
    }
    if (safeTab === "timetable") {
      return (loadingSlices.hub && !scopedHub) || loadingSlices.leaveRequests;
    }
    if (safeTab === "messages") {
      return loadingSlices.threads;
    }
    return loadingSlices.hub && !scopedHub;
  }, [
    loadingSlices.hub,
    loadingSlices.leaveRequests,
    loadingSlices.reports,
    loadingSlices.threads,
    safeTab,
    scopedHub,
  ]);

  const handleNavigateTab = useCallback(
    (nextTab: ParentTabId) => {
      onSelectTab(nextTab);
    },
    [onSelectTab],
  );

  const handleNavigateTimetableSection = useCallback(
    (section: ParentTimetableSection, options?: { openLeaveDialog?: boolean }) => {
      sectionNonceRef.current += 1;
      setPendingTimetableSection({
        section,
        openLeaveDialog: options?.openLeaveDialog,
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
      });
      onSelectTab("timetable");
    },
    [onSelectTab],
  );

  const handleClearPendingTimetableSection = useCallback(() => {
    setPendingTimetableSection(null);
  }, []);

  const handleNavigateMessagesSection = useCallback(
    (section: ParentMessagesSection) => {
      sectionNonceRef.current += 1;
      setPendingMessagesSection({
        section,
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
      });
      onSelectTab("messages");
    },
    [onSelectTab],
  );

  const handleClearPendingMessagesSection = useCallback(() => {
    setPendingMessagesSection(null);
  }, []);

  const handleAskTeacherAboutHomework = useCallback(
    (assignment: ParentChildAssignmentItem) => {
      if (!activeChild) return;
      sectionNonceRef.current += 1;
      const subjectName = assignment.courseNameZh || assignment.className || "本学科";
      const title = assignment.titleZh || assignment.titleEn || "这份作业";
      const draft = `老师您好，我是${activeChild.displayName}的家长，想向您咨询一下${subjectName}作业《${title}》的完成要求，感谢您！`;
      setPendingMessagesSection({
        section: "letters",
        nonce: Date.now() * 1000 + (sectionNonceRef.current % 1000),
        subjectHint: subjectName,
        classId: assignment.classId ?? null,
        draftText: draft,
      });
      onSelectTab("messages");
    },
    [activeChild, onSelectTab],
  );

  const parentCommandGroups = useMemo<ShellCommandGroup[]>(() => {
    if (childrenList.length === 0) {
      return [
        {
          id: "parent-actions",
          heading: "家校伴学快捷动作",
          items: [
            {
              id: "parent-link-child",
              label: "关联孩子账号",
              description: "在主工作区直接输入学生绑定码或学籍信息，开启伴学手账与成长周报",
              keywords: ["link", "child", "绑定", "关联", "孩子"],
              icon: <UserPlus className="size-4 text-green" />,
              shortcut: "绑定",
              onSelect: () => {
                if (typeof document !== "undefined") {
                  const input = document.getElementById(PARENT_UNLINKED_LINK_CODE_INPUT_ID);
                  if (input instanceof HTMLElement) {
                    input.focus();
                  }
                }
              },
            },
          ],
        },
      ];
    }

    const actionsGroup: ShellCommandGroup = {
      id: "parent-actions",
      heading: "家校伴学快捷动作",
      items: [
        {
          id: "parent-unread-notices",
          label:
            totalUnreadAllChildren > 0
              ? `查看 / 签收未读通知（${totalUnreadAllChildren} 条）`
              : "查看班级通知与回执",
          description: "直达家校沟通中心，阅读最新班级公告并完成签收确认",
          keywords: ["notice", "announcement", "ack", "通知", "公告", "签收", "未读"],
          icon: <BellRing className="size-4 text-marker" />,
          shortcut: "通知",
          onSelect: () => handleNavigateMessagesSection("notices"),
        },
        {
          id: "parent-request-leave",
          label: "发起孩子请假申请 / 查看课表",
          description: "前往课表与请假页展开内联请假表单并提交班主任审批",
          keywords: ["leave", "absence", "timetable", "schedule", "attendance", "请假", "病假", "事假", "申请", "课表", "日程", "考勤"],
          icon: <CalendarHeart className="size-4 text-ink-you" />,
          shortcut: "请假",
          onSelect: () => handleNavigateTimetableSection("schedule", { openLeaveDialog: true }),
        },
        {
          id: "parent-contact-teacher",
          label: "联系任课老师 / 发送家校消息",
          description: "直达家校书信，向班主任或任课老师留言沟通",
          keywords: ["message", "teacher", "letter", "contact", "联系", "老师", "私信", "消息", "书信", "家校", "家校沟通"],
          icon: <MessageSquare className="size-4 text-ink-you" />,
          shortcut: "书信",
          onSelect: () => handleNavigateMessagesSection("letters"),
        },
        {
          id: "parent-weekly-report",
          label: "查看本周成长周报",
          description: "查阅学习亮点、出勤与作业表现及居家鼓励建议",
          keywords: ["weekly", "report", "grade", "score", "周报", "成长", "学习报告", "成绩", "分数"],
          icon: <FileSpreadsheet className="size-4 text-green" />,
          shortcut: "周报",
          onSelect: () => onSelectTab("weekly-report"),
        },
        {
          id: "parent-child-mistakes",
          label: "查看孩子错题本与巩固复习",
          description: "前往伴学手账错题巩固区，查看孩子近期错题并打印错题巩固卷",
          keywords: ["mistake", "wrong", "review", "practice", "错题", "错题本", "复习", "巩固", "薄弱"],
          icon: <BookOpenCheck className="size-4 text-marker" />,
          shortcut: "错题",
          onSelect: () => onSelectTab("overview"),
        },
        {
          id: "parent-readonly-textbooks",
          label: "打开课本原文只读参考",
          description: "按需核对孩子当前学科教材目录与电子课本原文",
          keywords: ["textbook", "ebook", "book", "pdf", "教材", "电子书", "课本", "原文", "只读"],
          icon: <BookOpenCheck className="size-4 text-ink-you" />,
          shortcut: "教材",
          onSelect: () => {
            setTextbooksSubjectHint(null);
            setTextbooksDrawerOpen(true);
          },
        },
        {
          id: "parent-conference-booking",
          label: "预约家长会 / 家校面谈",
          description: "直达家校信箱家长会预约区，选择时段并与班主任一对一沟通",
          keywords: ["conference", "meeting", "booking", "communication", "家长会", "预约", "面谈", "家校沟通", "沟通"],
          icon: <CalendarHeart className="size-4 text-green" />,
          shortcut: "家长会",
          onSelect: () => handleNavigateMessagesSection("conference"),
        },
        {
          id: "parent-tutor-review-guardrail",
          label: "打开 AI 伴学审计与安全护栏",
          description: "查看孩子近 7 日 AI 伴学记录、高频卡点知识点，并审阅签收安全护栏告警",
          keywords: ["tutor", "review", "guardrail", "safety", "ai", "伴学", "审计", "护栏", "安全", "告警"],
          icon: <ShieldCheck className="size-4 text-green" />,
          shortcut: "护栏审计",
          onSelect: () => setTutorReviewOpen(true),
        },
      ],
    };

    const subjectToolsGroup = buildSubjectToolCommands({
      role: "parent",
      onOpenSubjectTool: setActiveSubjectToolId,
      groupId: "parent-subject-tools",
      heading: "内置学科工具与仿真实验",
    });

    const groups: ShellCommandGroup[] = [actionsGroup, subjectToolsGroup];

    if (childrenList.length > 1) {
      groups.push({
        id: "parent-children",
        heading: "切换伴学子女",
        items: [
          {
            id: "parent-switch-all-children",
            label: "切换至「全部孩子」聚合总览",
            description: `同屏查看 ${childrenList.length} 名子女的伴学动态与未读提醒`,
            keywords: ["all", "children", "全部孩子", "切换", "多子女"],
            icon: <Users className="size-4 text-green" />,
            shortcut: isAllChildrenView ? "当前" : undefined,
            onSelect: () => {
              setSelectedChildId(ALL_CHILDREN_TAB_VALUE);
              onSelectTab("overview");
            },
          },
          ...childrenList.slice(0, 3).map((child) => ({
            id: `parent-switch-child-${child.studentId}`,
            label: `切换孩子：${child.displayName}`,
            description: child.className || relationshipLabel(child.relationship),
            keywords: ["child", "switch", "切换", "孩子", child.displayName, child.className || ""],
            icon: <Users className="size-4" />,
            shortcut: !isAllChildrenView && activeChild?.studentId === child.studentId ? "当前" : undefined,
            onSelect: () => {
              setSelectedChildId(child.studentId);
            },
          })),
        ],
      });
    }

    return groups;
  }, [
    activeChild?.studentId,
    childrenList,
    handleNavigateMessagesSection,
    handleNavigateTimetableSection,
    isAllChildrenView,
    onSelectTab,
    totalUnreadAllChildren,
  ]);

  useEffect(() => {
    onCommandGroupsChange?.(parentCommandGroups);
  }, [onCommandGroupsChange, parentCommandGroups]);

  useEffect(() => {
    return () => {
      onCommandGroupsChange?.([]);
    };
  }, [onCommandGroupsChange]);

  const activeChildClassId = activeChild
    ? (scopedHub?.enrolledClasses?.[0]?.id ?? null)
    : null;

  const parentAssistantContext = useMemo(
    () => ({
      studentId: activeChild?.studentId ?? null,
      studentName: activeChild?.displayName ?? null,
      classId: activeChildClassId,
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
        : isAllChildrenView
          ? `当前视角：全部孩子聚合总览（共 ${childrenList.length} 名子女：${childrenList.map((c) => c.displayName).join("、")}）`
          : `${workspace?.school.name ?? "三元示范学校"} · ${workspace?.currentUser.displayName ?? "家长"}（尚未关联孩子账号，可先咨询亲子绑定方式或温暖伴学指南）`,
      quickPrompts:
        childrenList.length === 0
          ? [...PARENT_COLD_START_QUICK_PROMPTS]
          : buildParentDynamicQuickPrompts({
              activeChild,
              tab: safeTab,
              hub: scopedHub,
            }),
      onCardAction: (
        card: Parameters<typeof handleParentAgentCardAction>[0],
        action: Parameters<typeof handleParentAgentCardAction>[1],
      ) =>
        handleParentAgentCardAction(card, action, handleNavigateTab, {
          userId: workspace?.currentUser?.id,
        }),
      onActionUpdated: (action: Parameters<typeof shouldRefreshOnAgentActionUpdate>[0]) => {
        if (shouldRefreshOnAgentActionUpdate(action)) {
          handleRefreshAll();
        }
      },
    }),
    [
      activeChild,
      activeChildClassId,
      childrenList,
      handleNavigateTab,
      handleRefreshAll,
      isAllChildrenView,
      safeTab,
      scopedHub,
      workspace?.currentUser?.id,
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
      {/* 未关联孩子时的温暖手账引导页（主工作区直嵌绑定表单 + 嵌入式上下文 AI 伴学向导） */}
      {childrenList.length === 0 ? (
        <ParentUnlinkedGuide
          parentName={workspace?.currentUser.displayName ?? "家长"}
          schoolName={workspace?.school.name ?? "三元示范学校"}
          activeTab={safeTab}
          userId={workspace?.currentUser?.id ?? null}
          onNavigateTab={handleNavigateTab}
          onRefreshWorkspace={handleRefreshAll}
        />
      ) : (
        <>
          {/* 多子女伴学顶部切换器（>=2 名子女保留完整切换条并置顶「全部孩子」入口；单子女瘦身为轻量单行信息条释放首屏空间） */}
          {childrenList.length > 1 ? (
            <Paper
              stock="kraft"
              seed="parent-child-switcher"
              className="flex items-center justify-between gap-2 px-3 py-2 sm:flex-wrap sm:gap-3 sm:px-4 sm:py-3 print:hidden"
              data-testid="parent-child-switcher"
              data-parent-child-switcher="true"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
                <div className="hidden shrink-0 items-center gap-1.5 text-sm font-bold text-ink sm:flex">
                  <Users className="size-4 text-green" />
                  <span className="font-hand">伴学子女：</span>
                </div>

                <ScrollCueContainer direction="horizontal" className="min-w-0 max-w-full flex-1">
                  <Tabs
                    value={isAllChildrenView ? ALL_CHILDREN_TAB_VALUE : activeChild?.studentId ?? ""}
                    onValueChange={handleSelectChild}
                    className="w-max"
                  >
                    <TabsList>
                      <TabsTrigger
                        value={ALL_CHILDREN_TAB_VALUE}
                        data-testid="parent-child-tab-all"
                        className="gap-1.5 whitespace-nowrap"
                      >
                        <span className="font-hand font-bold">全部孩子</span>
                        {totalUnreadAllChildren > 0 ? (
                          <Stamp
                            text={`${totalUnreadAllChildren}`}
                            shape="round"
                            ink="red"
                            w={20}
                            h={20}
                            tilt={0}
                            seed="child-unread-all"
                          />
                        ) : null}
                      </TabsTrigger>
                      {childrenList.map((child) => {
                        const unread = unreadByChild[child.studentId] ?? 0;
                        return (
                          <TabsTrigger
                            key={child.studentId}
                            value={child.studentId}
                            className="gap-1.5 whitespace-nowrap sm:gap-2"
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
                </ScrollCueContainer>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-h-9 shrink-0 whitespace-nowrap sm:min-h-0"
                  data-testid="parent-tutor-review-button"
                  onClick={() => setTutorReviewOpen(true)}
                >
                  <ShieldCheck className="size-4 text-green" />
                  <span>AI 伴学审计</span>
                </Button>
                {activeChild ? (
                  <ManageChildRelationshipPopover
                    child={activeChild}
                    onUpdated={handleRefreshAll}
                    onUnlinked={handleChildUnlinked}
                  />
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant={inlineLinkChildOpen ? "secondary" : "outline"}
                  aria-expanded={inlineLinkChildOpen}
                  className="min-h-9 shrink-0 whitespace-nowrap sm:min-h-0"
                  data-testid="parent-link-child-button"
                  onClick={() => setInlineLinkChildOpen((prev) => !prev)}
                >
                  <UserPlus className="size-4" />
                  <span>关联孩子</span>
                </Button>
              </div>
            </Paper>
          ) : activeChild ? (
            <div
              className="ll-desk-paper-tray -mb-2 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs text-ink-muted print:hidden"
              data-testid="parent-single-child-bar"
              data-parent-single-child-bar="true"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Users className="size-3.5 shrink-0 text-green" />
                <span className="font-hand text-sm font-bold text-ink whitespace-nowrap">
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

              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="min-h-9 px-2.5 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-7 sm:px-2"
                  data-testid="parent-tutor-review-button"
                  onClick={() => setTutorReviewOpen(true)}
                >
                  <ShieldCheck className="size-3.5 text-green" />
                  <span>AI 伴学审计</span>
                </Button>
                <ManageChildRelationshipPopover
                  child={activeChild}
                  triggerClassName="min-h-9 px-2.5 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-7 sm:px-2"
                  onUpdated={handleRefreshAll}
                  onUnlinked={handleChildUnlinked}
                />
                <Button
                  type="button"
                  size="sm"
                  variant={inlineLinkChildOpen ? "secondary" : "ghost"}
                  aria-expanded={inlineLinkChildOpen}
                  className="min-h-9 px-2.5 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-7 sm:px-2"
                  data-testid="parent-link-child-button"
                  onClick={() => setInlineLinkChildOpen((prev) => !prev)}
                >
                  <UserPlus className="size-3.5" />
                  <span>{tn("workbench.linkChild", "关联孩子")}</span>
                </Button>
              </div>
            </div>
          ) : null}

          {/* 已关联家长的内联新增孩子绑定卡片（位于主工作区，不弹阻塞模态框） */}
          {inlineLinkChildOpen ? (
            <Paper
              stock="paper"
              seed="parent-inline-link-child-card"
              data-testid="parent-inline-link-child-card"
              className="space-y-3 border border-line bg-paper p-4 sm:p-5 print:hidden"
            >
              <div className="space-y-0.5">
                <h3 className="font-hand text-lg font-bold text-ink">
                  {tn("workbench.linkAnotherChild", "关联另一位孩子")}
                </h3>
                <p className="text-xs text-ink-muted">
                  {tn(
                    "workbench.linkAnotherChildDesc",
                    "输入班主任提供的学生绑定码或学籍信息，即可在同一伴学手账中切换查看多位孩子。",
                  )}
                </p>
              </div>
              <InlineLinkChildForm
                testId="parent-inline-link-form"
                onLinked={() => {
                  setInlineLinkChildOpen(false);
                  handleRefreshAll();
                }}
                onCancel={() => setInlineLinkChildOpen(false)}
              />
            </Paper>
          ) : null}

          {/* 多子女「全部孩子」聚合对比总览 */}
          {isAllChildrenView ? (
            <Paper
              stock="paper"
              rules="none"
              seed="parent-all-children-overview"
              data-testid="parent-all-children-overview"
              className="@container space-y-5 p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
                    <Users className="size-5 text-green" />
                    <span>全部孩子伴学总览</span>
                  </h2>
                  <p className="text-sm text-ink-soft">
                    横向查看 {childrenList.length} 位孩子的近期出勤、作业进度与未读消息，点击任意卡片进入详情手账
                  </p>
                </div>
                {totalUnreadAllChildren > 0 ? (
                  <Badge variant="secondary" className="ll-num tabular-nums">
                    合计 {totalUnreadAllChildren} 条未读提醒
                  </Badge>
                ) : (
                  <Badge variant="outline">全部家校消息已读</Badge>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 @[560px]:grid-cols-2 @[860px]:grid-cols-3">
                {childrenList.map((child) => {
                  const unread = unreadByChild[child.studentId] ?? 0;
                  const attRate = normalizePercentage0To100(child.attendanceRate, null);
                  const totalAsg = child.totalAssignments ?? 0;
                  const completedAsg = child.completedAssignments ?? 0;
                  const asgPct =
                    totalAsg > 0 ? Math.round((completedAsg / totalAsg) * 100) : 100;
                  return (
                    <IndexCard
                      key={child.studentId}
                      seed={`parent-all-child-${child.studentId}`}
                      rules="none"
                      hole
                      className="flex flex-col justify-between"
                      data-testid={`parent-all-child-card-${child.studentId}`}
                    >
                      <IndexCardHeader>
                        <IndexCardTitle className="flex flex-wrap items-center justify-between gap-2 text-base font-bold text-ink">
                          <span className="font-hand text-lg whitespace-nowrap">
                            {child.displayName}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline" className="text-xs">
                              {child.className || relationshipLabel(child.relationship)}
                            </Badge>
                            {unread > 0 ? (
                              <Badge variant="secondary" className="ll-num text-xs tabular-nums">
                                {unread} 未读
                              </Badge>
                            ) : null}
                          </div>
                        </IndexCardTitle>
                      </IndexCardHeader>
                      <IndexCardContent className="space-y-3 text-xs">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-ink-soft">
                            <span className="flex items-center gap-1">
                              <BookOpenCheck className="size-3.5 text-ink-you" />
                              <span>作业完成</span>
                            </span>
                            <span className="ll-num font-bold tabular-nums text-ink">
                              {completedAsg}/{totalAsg} ({asgPct}%)
                            </span>
                          </div>
                          <Progress value={asgPct} aria-label={`${child.displayName} 作业进度`} />
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-ink-soft">
                            <span className="flex items-center gap-1">
                              <CalendarHeart className="size-3.5 text-green" />
                              <span>近期出勤</span>
                            </span>
                            <span className="ll-num font-bold tabular-nums text-ink">
                              {attRate !== null ? `${attRate}%` : "—"}
                            </span>
                          </div>
                          <Progress
                            value={attRate ?? 0}
                            aria-label={`${child.displayName} 出勤率`}
                          />
                        </div>
                      </IndexCardContent>
                      <IndexCardFooter className="flex items-center justify-end pt-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid={`parent-all-child-enter-${child.studentId}`}
                          onClick={() => handleSelectChild(child.studentId)}
                        >
                          <span>查看 {child.displayName} 手账</span>
                          <ArrowRight className="size-3.5" />
                        </Button>
                      </IndexCardFooter>
                    </IndexCard>
                  );
                })}
              </div>
            </Paper>
          ) : activeChild ? (
            /* 4 大核心子场景分发（按 activeChild.studentId 严格隔离实例生命周期） */
            <ErrorBoundary
              variant="section"
              scope="parent-tab"
              resetKeys={[safeTab, activeChild.studentId]}
            >
              <Suspense fallback={<ParentViewFallback />}>
              {isActiveTabLoading ? (
                <ParentViewFallback />
              ) : (
                <Reveal key={`${activeChild.studentId}-${safeTab}`} effect="soak" threshold={0.01} immediate>
                  {safeTab === "weekly-report" ? (
                    <ParentWeeklyReportView
                      key={activeChild.studentId}
                      activeChild={activeChild}
                      classId={activeChildClassId}
                      reports={scopedReports}
                      reportsError={sliceErrors.reports}
                      onRetryReports={handleRetryReports}
                      onReportsChanged={handleReportsChanged}
                      notificationFocus={notificationFocus}
                      onClearNotificationFocus={onClearNotificationFocus}
                    />
                  ) : safeTab === "timetable" ? (
                    <div className="flex flex-col gap-4">
                      {sliceErrors.hub ? (
                        <Alert
                          variant="destructive"
                          seed={`parent-timetable-hub-error-${activeChild.studentId}`}
                          data-testid="parent-timetable-hub-error-alert"
                          className="print:hidden"
                        >
                          <AlertCircle className="size-4" />
                          <AlertTitle>课表与班级通知暂时未能加载</AlertTitle>
                          <AlertDescription className="flex w-full flex-wrap items-center justify-between gap-3">
                            <span>{sliceErrors.hub}</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid="parent-timetable-hub-retry-btn"
                              onClick={handleRetryHub}
                            >
                              <RefreshCw className="size-3.5" />
                              <span>重新加载</span>
                            </Button>
                          </AlertDescription>
                        </Alert>
                      ) : null}
                      {sliceErrors.leaveRequests ? (
                        <Alert
                          variant="destructive"
                          seed={`parent-leave-requests-error-${activeChild.studentId}`}
                          data-testid="parent-leave-requests-error-alert"
                          className="print:hidden"
                        >
                          <AlertCircle className="size-4" />
                          <AlertTitle>请假记录暂时未能加载</AlertTitle>
                          <AlertDescription className="flex w-full flex-wrap items-center justify-between gap-3">
                            <span>{sliceErrors.leaveRequests}</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid="parent-leave-requests-retry-btn"
                              onClick={handleRetryLeaveRequests}
                            >
                              <RefreshCw className="size-3.5" />
                              <span>重新加载</span>
                            </Button>
                          </AlertDescription>
                        </Alert>
                      ) : null}
                      <ParentTimetableNoticesView
                        key={activeChild.studentId}
                        activeChild={activeChild}
                        hub={scopedHub}
                        leaveRequests={scopedLeaveRequests}
                        leaveRequestsLoading={loadingSlices.leaveRequests}
                        onLeaveRequestsChanged={handleLeaveRequestsChanged}
                        onRefreshChildHub={handleRefreshHub}
                        sharedAckedNoticeIds={activeSharedAckedNoticeIds}
                        onMarkAckedNoticeIds={handleMarkAckedNoticeIds}
                        requestedSection={pendingTimetableSection}
                        onClearRequestedSection={handleClearPendingTimetableSection}
                        notificationFocus={notificationFocus}
                        onClearNotificationFocus={onClearNotificationFocus}
                        pendingAgentPrefill={pendingAgentPrefill}
                        onClearPendingPrefill={onClearPendingPrefill}
                        pendingEntityFocus={pendingEntityFocus}
                        onClearEntityFocus={onClearEntityFocus}
                      />
                    </div>
                  ) : safeTab === "messages" ? (
                    <div className="flex flex-col gap-4">
                      {sliceErrors.threads ? (
                        <Alert
                          variant="destructive"
                          seed={`parent-threads-error-${activeChild.studentId}`}
                          data-testid="parent-threads-error-alert"
                          className="print:hidden"
                        >
                          <AlertCircle className="size-4" />
                          <AlertTitle>家校沟通联系人暂时未能加载</AlertTitle>
                          <AlertDescription className="flex w-full flex-wrap items-center justify-between gap-3">
                            <span>{sliceErrors.threads}</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid="parent-threads-retry-btn"
                              onClick={handleRetryThreads}
                            >
                              <RefreshCw className="size-3.5" />
                              <span>重新加载</span>
                            </Button>
                          </AlertDescription>
                        </Alert>
                      ) : null}
                      <ParentMessagesView
                        key={activeChild.studentId}
                        activeChild={activeChild}
                        currentUserId={workspace?.currentUser.id ?? ""}
                        teachers={scopedTeachers}
                        hub={scopedHub}
                        onRefreshThreads={handleRefreshThreads}
                        onRefreshChildHub={handleRefreshHub}
                        sharedAckedNoticeIds={activeSharedAckedNoticeIds}
                        onMarkAckedNoticeIds={handleMarkAckedNoticeIds}
                        requestedSection={pendingMessagesSection}
                        onClearRequestedSection={handleClearPendingMessagesSection}
                        notificationFocus={notificationFocus}
                        onClearNotificationFocus={onClearNotificationFocus}
                        pendingAgentPrefill={pendingAgentPrefill}
                        onClearPendingPrefill={onClearPendingPrefill}
                        pendingEntityFocus={pendingEntityFocus}
                        onClearEntityFocus={onClearEntityFocus}
                      />
                    </div>
                  ) : (
                    <ParentOverviewView
                      key={activeChild.studentId}
                      workspace={workspace}
                      activeChild={activeChild}
                      hub={scopedHub}
                      hubError={sliceErrors.hub}
                      onRetryHub={handleRetryHub}
                      onNavigateTab={handleNavigateTab}
                      onNavigateTimetableSection={handleNavigateTimetableSection}
                      onNavigateMessagesSection={handleNavigateMessagesSection}
                      onAskTeacherAboutHomework={handleAskTeacherAboutHomework}
                      onOpenSubjectTools={() => setActiveSubjectToolId("math-function-grapher")}
                      onRefreshChildHub={handleRefreshHub}
                      sharedAckedNoticeIds={activeSharedAckedNoticeIds}
                      onMarkAckedNoticeIds={handleMarkAckedNoticeIds}
                      notificationFocus={notificationFocus}
                      onClearNotificationFocus={onClearNotificationFocus}
                    />
                  )}
                </Reveal>
              )}
              </Suspense>
            </ErrorBoundary>
          ) : null}
        </>
      )}

      {/* 工作台级只读教材弹窗（响应历史 textbooks 深链与教材类通知/AI 引用） */}
      {activeChild ? (
        <ParentReadonlyTextbooksDrawer
          open={textbooksDrawerOpen}
          onOpenChange={setTextbooksDrawerOpen}
          activeChild={activeChild}
          subjectHint={textbooksSubjectHint}
          notificationFocus={notificationFocus}
          onClearNotificationFocus={onClearNotificationFocus}
          pendingEntityFocus={pendingEntityFocus}
          onClearEntityFocus={onClearEntityFocus}
        />
      ) : null}

      {/* 家长端伴学全学科教具居中工作台弹窗（按需懒加载） */}
      {activeSubjectToolId !== null ? (
        <Suspense fallback={null}>
          <LazySubjectToolWorkspaceModal
            activeToolId={activeSubjectToolId}
            onSelectToolId={setActiveSubjectToolId}
            role="parent"
            testId="parent-subject-tool-workspace-modal"
          />
        </Suspense>
      ) : null}

      {/* 家长端 AI 伴学审计与安全护栏主工作区二级视图（复用绑定子女切换器） */}
      <WorkspacePageView
        open={tutorReviewOpen}
        onClose={() => setTutorReviewOpen(false)}
        subviewId="tutor-review"
        testId="parent-tutor-review-workspace"
        breadcrumbLabel="AI 伴学审计与护栏"
        title="孩子 AI 伴学审计与安全护栏"
        description="透明查看已绑定孩子的近 7 日 AI 伴学汇总、只读对话记录并一键签收安全护栏提醒。"
        icon={<ShieldCheck className="size-5 text-green" />}
      >
        <Suspense fallback={<ParentViewFallback />}>
          <TutorReviewGuardrailWorkspace
            role="parent"
            studentId={(activeChild ?? childrenList[0])?.studentId ?? ""}
            studentName={(activeChild ?? childrenList[0])?.displayName ?? ""}
            students={childrenList.map((child) => ({
              studentId: child.studentId,
              displayName: child.displayName,
              subtitle: child.className || relationshipLabel(child.relationship),
            }))}
            onSelectStudentId={(nextId) => {
              setSelectedChildId(nextId);
            }}
            onOpenDirectMessages={() => {
              setTutorReviewOpen(false);
              onSelectTab("messages");
            }}
          />
        </Suspense>
      </WorkspacePageView>
    </div>
  );
}
