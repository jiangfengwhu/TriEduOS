import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookPlus,
  CalendarClock,
  CalendarPlus,
  ClipboardCheck,
  Clock,
  FilePlus2,
  FileSpreadsheet,
  Layers,
  Megaphone,
  MessageSquare,
  Plus,
  School,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  LessonPlanToAssignmentDraft,
  RemediationLessonContext,
  SchoolClassSummary,
  WorkspaceDashboardResponse,
} from "@shared/types";
import {
  getTeacherTabAccessForClassRole,
  groupTeacherClassesByRole,
  isSubstituteClassRole,
  isTeacherCommandAllowedForClassRole,
} from "@/lib/class-role-capabilities";
import { normalizeRemediationContext } from "@/lib/remediation-context";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { useLazyOverlayMount } from "@/hooks/use-lazy-overlay-mount";
import { toast } from "@/components/ui/sonner";
import {
  AGENT_WORKSPACE_ACTION_EVENT,
  useRegisterAssistantContext,
  type AgentWorkspaceActionEventDetail,
} from "@/features/agent/GlobalAssistantContext";
import { openAIAutomationHub } from "@/features/shell/ai-automation-hub-events";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import type { ShellCommandGroup } from "@/features/shell/AppShell";
import { TeacherOverviewView } from "@/features/teacher/TeacherOverviewView";
import {
  OPEN_SCHOOL_BILLING_EVENT,
  type SchoolBillingTargetSubTab,
} from "@/lib/errors";
import type {
  GovernanceSubView,
  SystemSettingsNavigationTarget,
} from "@/features/teacher/TeacherSystemSettingsView";
import type { RecycleBinFilterType } from "@/features/teacher/TeacherRecycleBinPanel";
import {
  ClassContextBar,
  handleTeacherAgentCardAction,
  type TeacherTabId,
} from "@/features/teacher/shared";
import { shouldRefreshOnAgentActionUpdate } from "@/features/shared/workbench-primitives";
import { parseHandoverEntityId } from "@/features/teacher/SubstituteHandoverPackSheet";
import { SubstituteAccessGuardPanel } from "@/features/teacher/SubstituteAccessGuardPanel";
import { buildSubjectToolCommands } from "@/features/subject-tools/command-palette";
import type { SubjectToolId } from "@/features/subject-tools/types";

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
const TeacherClassroomToolkitSheet = lazy(() =>
  import("@/features/teacher/TeacherClassroomToolkit").then((m) => ({
    default: m.TeacherClassroomToolkitSheet,
  })),
);
const TeacherRecycleBinPanel = lazy(() =>
  import("@/features/teacher/TeacherRecycleBinPanel").then((m) => ({
    default: m.TeacherRecycleBinPanel,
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
const TutorReviewGuardrailWorkspace = lazy(() =>
  import("@/features/tutor-review/TutorReviewGuardrailWorkspace").then((m) => ({
    default: m.TutorReviewGuardrailWorkspace,
  })),
);

export interface TeacherPrefillRouteResolution {
  tab: TeacherTabId;
  classId?: string;
  assignmentId?: string;
  studentId?: string;
  textbookId?: string;
  chapterId?: string;
  pageNumber?: number;
  subtab?: string;
  assignmentsAction?: "create-assignment";
  gradebookAction?: "open-weights";
  timetableAction?: "open-slot" | "view-leaves" | "open-attendance";
  lessonPrepAction?: "open-textbooks";
  handoverOverrideId?: string;
  formKey?: string;
}

const VALID_TEACHER_ROUTE_TABS: ReadonlySet<TeacherTabId> = new Set<TeacherTabId>([
  "overview",
  "classes",
  "lesson-prep",
  "assignments",
  "gradebook",
  "timetable",
  "toolkit",
  "messages",
  "system",
]);

/**
 * 解析教师端跨页预填与导航路由，确保 gradebook_weights、question_bank_collect、
 * comment_template 等 HITL 草稿与卡片动作准确落位到新版 Looseleaf 教师端目标页签。
 */
export function resolveTeacherPrefillRoute(
  payload?: Record<string, unknown> | null,
): TeacherPrefillRouteResolution | null {
  if (!payload || typeof payload !== "object") return null;

  const rawFormKey =
    typeof payload.formKey === "string"
      ? payload.formKey.trim()
      : typeof payload.targetFormKey === "string"
        ? payload.targetFormKey.trim()
        : "";
  const rawTab = typeof payload.tab === "string" ? payload.tab.trim() : "";
  const draftParams =
    payload.draftParams && typeof payload.draftParams === "object" && !Array.isArray(payload.draftParams)
      ? (payload.draftParams as Record<string, unknown>)
      : null;

  const extractString = (key: string): string | undefined => {
    const direct = payload[key];
    if (typeof direct === "string" && direct.trim()) return direct.trim();
    const nested = draftParams?.[key];
    if (typeof nested === "string" && nested.trim()) return nested.trim();
    return undefined;
  };

  const classId = extractString("classId");
  const assignmentId = extractString("assignmentId");
  const studentId = extractString("studentId");
  const textbookId = extractString("textbookId");
  const chapterId = extractString("chapterId");
  const subtab = extractString("subtab");
  const rawPage = payload.pageNumber ?? draftParams?.pageNumber;
  const parsedPage =
    typeof rawPage === "number" ? rawPage : typeof rawPage === "string" ? Number(rawPage) : NaN;
  const pageNumber = Number.isFinite(parsedPage) && parsedPage > 0 ? Math.floor(parsedPage) : undefined;
  const fineGrainedFields = {
    ...(studentId ? { studentId } : {}),
    ...(textbookId ? { textbookId } : {}),
    ...(chapterId ? { chapterId } : {}),
    ...(pageNumber ? { pageNumber } : {}),
    ...(subtab ? { subtab } : {}),
  };
  const entityId = extractString("entityId");
  const parsedHandover = parseHandoverEntityId(entityId);
  if (parsedHandover) {
    return {
      tab: "timetable",
      classId: parsedHandover.classId ?? classId,
      handoverOverrideId: parsedHandover.overrideId,
      formKey: rawFormKey || undefined,
    };
  }

  switch (rawFormKey) {
    case "gradebook_weights":
      return { tab: "gradebook", classId, gradebookAction: "open-weights", formKey: rawFormKey };
    case "question_bank_collect":
    case "comment_template":
      return { tab: "assignments", classId, assignmentId, formKey: rawFormKey };
    case "assignment":
      return {
        tab: "assignments",
        classId,
        assignmentId,
        assignmentsAction: assignmentId ? undefined : "create-assignment",
        formKey: rawFormKey,
      };
    case "lesson_plan":
      return { tab: "lesson-prep", classId, formKey: rawFormKey, ...fineGrainedFields };
    case "announcement":
    case "home_school_message":
      return { tab: "messages", classId, formKey: rawFormKey, ...fineGrainedFields };
    case "leave_review":
      return { tab: "timetable", classId, timetableAction: "view-leaves", formKey: rawFormKey };
    case "attendance":
      return { tab: "timetable", classId, timetableAction: "open-attendance", formKey: rawFormKey };
    case "recycle_bin":
      return { tab: "system", classId, formKey: rawFormKey };
    default:
      break;
  }

  const isClassesTimetableSubtab =
    rawTab === "classes" && (subtab === "timetable" || subtab === "attendance");
  const resolvedSubtab =
    subtab ??
    (rawTab === "classes:timetable"
      ? "timetable"
      : rawTab === "classes:attendance" || rawTab === "attendance"
        ? "attendance"
        : undefined);

  const normalizedTab =
    rawTab === "grading"
      ? "assignments"
      : rawTab === "admin" || rawTab === "communication"
        ? "messages"
        : rawTab === "textbooks"
          ? "lesson-prep"
          : rawTab === "attendance" ||
              rawTab === "classes:attendance" ||
              rawTab === "classes:timetable" ||
              isClassesTimetableSubtab
            ? "timetable"
            : rawTab;

  if (VALID_TEACHER_ROUTE_TABS.has(normalizedTab as TeacherTabId)) {
    return {
      tab: normalizedTab as TeacherTabId,
      classId,
      assignmentId,
      lessonPrepAction: rawTab === "textbooks" || Boolean(textbookId) ? "open-textbooks" : undefined,
      formKey: rawFormKey || undefined,
      ...fineGrainedFields,
      ...(resolvedSubtab ? { subtab: resolvedSubtab } : {}),
    };
  }

  return null;
}

/**
 * 归一化教师端实体聚焦载荷的 tab 与 subtab，确保历史/分离形式的
 * { tab: "classes", subtab: "timetable" | "attendance" } 与冒号别名均准确透传至目标视图。
 */
export function normalizeTeacherEntityFocus(
  focus?: PendingEntityFocus | null,
): PendingEntityFocus | null {
  if (!focus) return null;
  const rawTab = focus.tab.trim();
  const rawSubtab = focus.subtab?.trim();
  if (rawTab === "classes" && (rawSubtab === "timetable" || rawSubtab === "attendance")) {
    return { ...focus, tab: "timetable", subtab: rawSubtab };
  }
  if (rawTab === "classes:timetable") {
    return { ...focus, tab: "timetable", subtab: rawSubtab || "timetable" };
  }
  if (rawTab === "classes:attendance" || rawTab === "attendance") {
    return { ...focus, tab: "timetable", subtab: rawSubtab || "attendance" };
  }
  if (rawTab === "grading") {
    return { ...focus, tab: "assignments" };
  }
  if (rawTab === "admin" || rawTab === "communication") {
    return { ...focus, tab: "messages" };
  }
  if (rawTab === "textbooks") {
    return { ...focus, tab: "lesson-prep" };
  }
  return focus;
}

function TeacherViewFallback() {
  return (
    <Paper stock="paper" seed="teacher-tab-loading" className="w-full space-y-4 p-6">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </Paper>
  );
}

/**
 * 构建教师端全局命令面板（⌘K）的「内置学科工具与仿真实验」快捷命令分组，
 * 支持按 Ptable / Desmos / GeoGebra / PhET 及全学科中英文别名检索并直达全部 10 款站内学科工具。
 */
export function buildTeacherSubjectToolCommands(options: {
  subject?: string | null;
  onOpenSubjectTool: (toolId: SubjectToolId) => void;
}): ShellCommandGroup {
  return buildSubjectToolCommands({
    role: "teacher",
    subject: options.subject,
    onOpenSubjectTool: options.onOpenSubjectTool,
    groupId: "teacher-subject-tools",
    heading: "内置学科工具与仿真实验",
  });
}

export interface TeacherWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onRefreshWorkspace?: () => void;
  onCommandGroupsChange?: (groups: ShellCommandGroup[]) => void;
  onActiveClassRoleChange?: (role: SchoolClassSummary["myRole"] | null) => void;
  openToolkitNonce?: number;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: (nonce?: number) => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: (nonce?: number) => void;
}

export function TeacherWorkbench({
  workspace,
  activeTab,
  onSelectTab,
  onRefreshWorkspace,
  onCommandGroupsChange,
  onActiveClassRoleChange,
  openToolkitNonce = 0,
  pendingAgentPrefill = null,
  onClearPendingPrefill,
  pendingEntityFocus = null,
  onClearEntityFocus,
}: TeacherWorkbenchProps) {
  const classes = useMemo(() => workspace?.classes ?? [], [workspace?.classes]);
  const assignments = useMemo(() => workspace?.assignments ?? [], [workspace?.assignments]);
  const announcements = workspace?.announcements ?? [];
  const isAdmin = workspace?.currentUser?.role === "admin";

  useAgentWorkspaceRefresh(["classes"], () => {
    onRefreshWorkspace?.();
  });

  const [selectedClassId, setSelectedClassId] = useState<string>(
    () => workspace?.defaultClassId || classes[0]?.id || "",
  );
  const [pendingGradingAssignmentId, setPendingGradingAssignmentId] = useState<string | null>(null);
  const [pendingGradingStudentId, setPendingGradingStudentId] = useState<string | null>(null);
  const [gradingReturnTab, setGradingReturnTab] = useState<TeacherTabId | null>(null);
  const [pendingAssignmentsAction, setPendingAssignmentsAction] = useState<"create-assignment" | null>(
    null,
  );
  const [pendingTimetableAction, setPendingTimetableAction] = useState<
    "open-slot" | "view-leaves" | "open-attendance" | "open-handover" | null
  >(null);
  const [pendingLessonPrepAction, setPendingLessonPrepAction] = useState<
    "open-textbooks" | "create-lesson-plan" | null
  >(null);
  const [pendingMessagesAction, setPendingMessagesAction] = useState<
    "create-announcement" | "send-parent-message" | null
  >(null);
  const [pendingGradebookAction, setPendingGradebookAction] = useState<"open-weights" | null>(null);
  const [pendingAssignmentDraft, setPendingAssignmentDraft] =
    useState<LessonPlanToAssignmentDraft | null>(null);
  const [pendingRemediationContext, setPendingRemediationContext] =
    useState<RemediationLessonContext | null>(null);
  const [pendingMessageStudentId, setPendingMessageStudentId] = useState<string | null>(null);
  const [pendingMessageParentId, setPendingMessageParentId] = useState<string | null>(null);
  const [pendingHandoverOverrideId, setPendingHandoverOverrideId] = useState<string | null>(null);
  const [pendingClassesAction, setPendingClassesAction] = useState<"create-study-group" | null>(null);
  const [pendingStudentSearch, setPendingStudentSearch] = useState<string | null>(null);
  const [toolkitSheetOpen, setToolkitSheetOpen] = useState(false);
  const [activeSubjectToolId, setActiveSubjectToolId] = useState<SubjectToolId | null>(null);
  const toolkitSheetMounted = useLazyOverlayMount(
    toolkitSheetOpen || activeSubjectToolId !== null,
  );
  const [recycleBinOpen, setRecycleBinOpen] = useState(false);
  const [recycleBinFilter, setRecycleBinFilter] = useState<RecycleBinFilterType>("all");
  const [tutorReviewOpen, setTutorReviewOpen] = useState(false);
  const [pendingSystemTarget, setPendingSystemTarget] =
    useState<SystemSettingsNavigationTarget | null>(null);
  const systemNavigationNonceRef = useRef(0);

  const handleOpenSchoolBilling = useCallback(
    (subTab: GovernanceSubView = "plans") => {
      if (!isAdmin) return;
      systemNavigationNonceRef.current += 1;
      setPendingSystemTarget({
        tab: "governance",
        governanceSubTab: subTab,
        nonce: systemNavigationNonceRef.current,
      });
      onSelectTab("system");
    },
    [isAdmin, onSelectTab],
  );

  useEffect(() => {
    if (!isAdmin || typeof window === "undefined") return;
    const onOpenBillingEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ subTab?: SchoolBillingTargetSubTab }>).detail;
      handleOpenSchoolBilling(detail?.subTab === "expansions" ? "expansions" : "plans");
    };
    window.addEventListener(OPEN_SCHOOL_BILLING_EVENT, onOpenBillingEvent);
    return () => {
      window.removeEventListener(OPEN_SCHOOL_BILLING_EVENT, onOpenBillingEvent);
    };
  }, [handleOpenSchoolBilling, isAdmin]);

  const handleOpenSubjectToolFromCommand = useCallback((toolId: SubjectToolId) => {
    setToolkitSheetOpen(false);
    setActiveSubjectToolId(toolId);
  }, []);

  // 页面路由/工作台标签切换时自动关闭课堂工具箱与学科教具弹窗，避免遮挡新页面
  const prevActiveTabRef = useRef(activeTab);
  useEffect(() => {
    if (prevActiveTabRef.current !== activeTab) {
      prevActiveTabRef.current = activeTab;
      setToolkitSheetOpen(false);
      setActiveSubjectToolId(null);
    }
  }, [activeTab]);

  const handleOpenRecycleBin = useCallback((defaultFilter: RecycleBinFilterType = "all") => {
    setRecycleBinFilter(defaultFilter);
    setRecycleBinOpen(true);
  }, []);

  // Open toolkit drawer when triggered via legacy deep-link / bookmark fallback
  useEffect(() => {
    if (openToolkitNonce > 0) {
      setToolkitSheetOpen(true);
    }
  }, [openToolkitNonce]);

  // 根据类型化预填/深链聚焦自动切换目标班级
  useEffect(() => {
    const prefillClassId =
      typeof pendingAgentPrefill?.draftParams?.classId === "string"
        ? pendingAgentPrefill.draftParams.classId.trim()
        : "";
    const focusClassId = pendingEntityFocus?.classId?.trim() || "";
    const targetClassId = prefillClassId || focusClassId;
    if (targetClassId && classes.some((cls) => cls.id === targetClassId)) {
      setSelectedClassId(targetClassId);
    }
  }, [classes, pendingAgentPrefill, pendingEntityFocus]);

  // Smooth fallback if activeTab directly receives legacy "toolkit", "textbooks", or non-admin "system"
  useEffect(() => {
    if (activeTab === "toolkit") {
      setToolkitSheetOpen(true);
      onSelectTab("overview");
    } else if (activeTab === "textbooks") {
      setPendingLessonPrepAction("open-textbooks");
      onSelectTab("lesson-prep");
    } else if (activeTab === "system" && !isAdmin && workspace) {
      onSelectTab("overview");
    }
  }, [activeTab, isAdmin, onSelectTab, workspace]);

  useEffect(() => {
    if (!selectedClassId && (workspace?.defaultClassId || classes[0]?.id)) {
      setSelectedClassId(workspace?.defaultClassId || classes[0]?.id || "");
    }
  }, [classes, selectedClassId, workspace?.defaultClassId]);

  const effectiveClassId = selectedClassId || classes[0]?.id || "";
  const activeClass = useMemo(
    () => classes.find((c) => c.id === effectiveClassId) ?? classes[0] ?? null,
    [classes, effectiveClassId],
  );
  const activeClassRole = activeClass?.myRole ?? null;
  const isSubstituteClass = isSubstituteClassRole(activeClassRole);
  const firstTeachingClass = useMemo(
    () => groupTeacherClassesByRole(classes).teachingClasses[0] ?? null,
    [classes],
  );
  const activeTabAccess = useMemo(
    () => getTeacherTabAccessForClassRole(activeClassRole, activeTab),
    [activeClassRole, activeTab],
  );
  const currentUserId = workspace?.currentUser?.id ?? "";
  const normalizedEntityFocus = useMemo(
    () => normalizeTeacherEntityFocus(pendingEntityFocus),
    [pendingEntityFocus],
  );

  useEffect(() => {
    onActiveClassRoleChange?.(activeClassRole);
  }, [activeClassRole, onActiveClassRoleChange]);

  useEffect(() => {
    return () => {
      onActiveClassRoleChange?.(null);
    };
  }, [onActiveClassRoleChange]);

  const handleOpenSubstituteHandover = useCallback(() => {
    setPendingTimetableAction("open-handover");
    onSelectTab("timetable");
  }, [onSelectTab]);

  const handleOpenSubstituteAttendance = useCallback(() => {
    setPendingTimetableAction("open-attendance");
    onSelectTab("timetable");
  }, [onSelectTab]);

  const handleSwitchToFirstTeachingClass = useCallback(() => {
    if (!firstTeachingClass) return;
    setSelectedClassId(firstTeachingClass.id);
    toast.success(`已切回我的任教班级：${firstTeachingClass.className}`);
  }, [firstTeachingClass]);

  const handleNavigateTab = useCallback(
    (tab: TeacherTabId) => {
      onSelectTab(tab);
    },
    [onSelectTab],
  );

  const handleOpenGradingForAssignment = useCallback(
    (
      assignmentId: string,
      classId?: string,
      options?: { studentId?: string; returnTab?: TeacherTabId },
    ) => {
      if (classId) setSelectedClassId(classId);
      setPendingGradingAssignmentId(assignmentId);
      setPendingGradingStudentId(options?.studentId ?? null);
      setGradingReturnTab(options?.returnTab ?? null);
      onSelectTab("assignments");
    },
    [onSelectTab],
  );

  const handleOpenGradingCellFromGradebook = useCallback(
    (assignmentId: string, studentId: string, classId?: string) => {
      handleOpenGradingForAssignment(assignmentId, classId ?? effectiveClassId, {
        studentId,
        returnTab: "gradebook",
      });
    },
    [effectiveClassId, handleOpenGradingForAssignment],
  );

  const handleReturnFromGrading = useCallback(() => {
    const target = gradingReturnTab;
    setGradingReturnTab(null);
    setPendingGradingAssignmentId(null);
    setPendingGradingStudentId(null);
    if (target) {
      onSelectTab(target);
    }
  }, [gradingReturnTab, onSelectTab]);

  const handleDeliverAssignmentDraft = useCallback(
    (draft: LessonPlanToAssignmentDraft) => {
      if (draft.targetClassId) {
        setSelectedClassId(draft.targetClassId);
      }
      setPendingAssignmentDraft(draft);
      onSelectTab("assignments");
    },
    [onSelectTab],
  );

  const handleDeliverRemediationContext = useCallback(
    (ctx: RemediationLessonContext) => {
      const normalized = normalizeRemediationContext(ctx);
      if (normalized.classId) {
        setSelectedClassId(normalized.classId);
      }
      setPendingRemediationContext(normalized);
      onSelectTab("lesson-prep");
    },
    [onSelectTab],
  );

  const handleOpenDirectMessageForStudent = useCallback(
    (studentId: string, classId?: string, parentId?: string) => {
      if (classId) {
        setSelectedClassId(classId);
      }
      setPendingMessageStudentId(studentId);
      setPendingMessageParentId(parentId ?? null);
      onSelectTab("messages");
    },
    [onSelectTab],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleTeacherWorkspaceEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<AgentWorkspaceActionEventDetail>).detail;
      if (!detail || !detail.payload) return;
      if (detail.role && detail.role !== "teacher") return;

      const resolved = resolveTeacherPrefillRoute(detail.payload);
      if (!resolved) return;

      if (resolved.classId) {
        setSelectedClassId(resolved.classId);
      }
      if (resolved.assignmentId) {
        setPendingGradingAssignmentId(resolved.assignmentId);
      }
      if (resolved.assignmentsAction) {
        setPendingAssignmentsAction(resolved.assignmentsAction);
      }
      if (resolved.gradebookAction) {
        setPendingGradebookAction(resolved.gradebookAction);
      }
      if (resolved.timetableAction) {
        setPendingTimetableAction(resolved.timetableAction);
      }
      if (resolved.lessonPrepAction) {
        setPendingLessonPrepAction(resolved.lessonPrepAction);
      }
      if (resolved.handoverOverrideId) {
        setPendingHandoverOverrideId(resolved.handoverOverrideId);
      }
      if (resolved.formKey === "recycle_bin") {
        handleOpenRecycleBin("all");
        return;
      }
      if (resolved.tab === "toolkit") {
        setToolkitSheetOpen(true);
        return;
      }
      onSelectTab(resolved.tab);
    };

    window.addEventListener(AGENT_WORKSPACE_ACTION_EVENT, handleTeacherWorkspaceEvent);
    return () => {
      window.removeEventListener(AGENT_WORKSPACE_ACTION_EVENT, handleTeacherWorkspaceEvent);
    };
  }, [handleOpenRecycleBin, onSelectTab]);

  const commandGroups = useMemo<ShellCommandGroup[]>(() => {
    const rawQuickActionItems: ShellCommandGroup["items"] = [
      {
        id: "action-upload-textbook",
        label: "上传校本 PDF / 管理班级教材",
        description: "直达备课教材管理面板，上传校本 PDF 建书、识别扫描件并绑定班级",
        keywords: ["textbook", "ebook", "book", "pdf", "ocr", "校本", "教材", "电子书", "课本", "上传", "绑定", "扫描"],
        icon: <BookPlus className="size-4" />,
        shortcut: "教材",
        onSelect: () => {
          setPendingLessonPrepAction("open-textbooks");
          onSelectTab("lesson-prep");
        },
      },
      {
        id: "action-create-assignment",
        label: "新建作业 / 发布作业",
        description: "打开统一作业发布抽屉（支持题库选题与 AI 试卷解析）",
        keywords: ["assignment", "homework", "布置作业", "新建作业", "发布作业"],
        icon: <Plus className="size-4" />,
        shortcut: "作业",
        onSelect: () => {
          setPendingAssignmentsAction("create-assignment");
          onSelectTab("assignments");
        },
      },
      {
        id: "action-open-gradebook",
        label: "查看成绩册与分数分析",
        description: "直达教务成绩册，查看班级均分、加权总评与学生单科成绩",
        keywords: ["grade", "grades", "gradebook", "score", "成绩", "成绩册", "分数", "均分", "排名", "学情"],
        icon: <FileSpreadsheet className="size-4" />,
        shortcut: "成绩",
        onSelect: () => {
          onSelectTab("gradebook");
        },
      },
      {
        id: "action-open-attendance",
        label: "课堂点名与考勤管理",
        description: "直达课表与考勤台，快速开展今日点名、出勤统计与缺勤记录",
        keywords: ["attendance", "roll call", "checkin", "leave", "考勤", "点名", "出勤", "缺勤", "请假"],
        icon: <ClipboardCheck className="size-4" />,
        shortcut: "考勤",
        onSelect: () => {
          setPendingTimetableAction("open-attendance");
          onSelectTab("timetable");
        },
      },
      {
        id: "action-create-announcement",
        label: "发布班级公告",
        description: "直达家校沟通公告区并打开公告创作表单，支持附带收集表与定时发布",
        keywords: ["announcement", "notice", "publish", "公告", "发布", "通知", "班级公告"],
        icon: <Megaphone className="size-4" />,
        shortcut: "公告",
        onSelect: () => {
          setPendingMessagesAction("create-announcement");
          onSelectTab("messages");
        },
      },
      {
        id: "action-send-parent-message",
        label: "发送家长消息 / 家校沟通",
        description: "直达家校书信联系人检索区，快速定位家长并发送私信或安排家长会",
        keywords: ["message", "parent", "dm", "letter", "conference", "家长", "私信", "消息", "书信", "联系", "家长会", "家校沟通"],
        icon: <MessageSquare className="size-4" />,
        shortcut: "私信",
        onSelect: () => {
          setPendingMessagesAction("send-parent-message");
          onSelectTab("messages");
        },
      },
      {
        id: "action-create-lesson-plan",
        label: "新建教案",
        description: "直达活页备课编辑画布并初始化空白教案，支持 AI 辅助生成",
        keywords: ["lesson", "plan", "prep", "create", "教案", "备课", "新建教案", "活页教案"],
        icon: <FilePlus2 className="size-4" />,
        shortcut: "教案",
        onSelect: () => {
          setPendingLessonPrepAction("create-lesson-plan");
          onSelectTab("lesson-prep");
        },
      },
      {
        id: "action-timetable-slot",
        label: "新增排课 / 登记调代课",
        description: "直达五日周课表并打开排课与定向调代课面板",
        keywords: ["timetable", "schedule", "override", "课表", "日程", "排课", "调代课", "停课"],
        icon: <CalendarPlus className="size-4" />,
        shortcut: "课表",
        onSelect: () => {
          setPendingTimetableAction("open-slot");
          onSelectTab("timetable");
        },
      },
      {
        id: "action-pending-leaves",
        label: "查看待审请假",
        description: "直达家长请假审批队列，支持单点生效与批量审批",
        keywords: ["leave", "approval", "attendance", "请假", "审批", "待审", "考勤"],
        icon: <Clock className="size-4" />,
        shortcut: "考勤",
        onSelect: () => {
          setPendingTimetableAction("view-leaves");
          onSelectTab("timetable");
        },
      },
      {
        id: "action-create-study-group",
        label: "查看班级花名册 / 新建分层小组",
        description: "打开班级花名册与分层编组面板，查找学生档案或显式勾选小组成员",
        keywords: ["group", "study group", "student", "roster", "分层", "小组", "编组", "花名册", "学生", "档案"],
        icon: <Layers className="size-4" />,
        shortcut: "花名册",
        onSelect: () => {
          setPendingClassesAction("create-study-group");
          onSelectTab("classes");
        },
      },
      {
        id: "action-classroom-toolkit",
        label: "打开课堂工具箱抽屉",
        description: "随手翻牌抽签、讨论倒计时、即席分组、表扬印章与内置学科教具（Ptable / Desmos / GeoGebra / PhET）",
        keywords: [
          "toolkit",
          "toolbox",
          "classroom",
          "picker",
          "timer",
          "praise",
          "课堂工具箱",
          "课堂工具",
          "学科工具",
          "教具",
          "点名",
          "抽签",
          "倒计时",
          "表扬",
        ],
        icon: <Sparkles className="size-4" />,
        shortcut: "课堂",
        onSelect: () => {
          setActiveSubjectToolId(null);
          setToolkitSheetOpen(true);
        },
      },
      {
        id: "action-agent-workflows",
        label: "定时教务自动化工作流",
        description: "在宽幅「AI 自动化与指令中心」中启停定时汇总与管理自动化计划",
        keywords: ["workflow", "automation", "schedule", "定时", "自动化", "工作流", "催交", "简报"],
        icon: <CalendarClock className="size-4" />,
        shortcut: "自动化",
        onSelect: () => {
          openAIAutomationHub({ section: "automation" });
        },
      },
      {
        id: "action-recycle-bin",
        label: "打开教务回收站",
        description: "在主工作区二级视图中按分类筛查并一键恢复误删的教案、作业与班级公告",
        keywords: ["recycle", "trash", "restore", "回收站", "恢复", "误删"],
        icon: <Trash2 className="size-4" />,
        shortcut: "回收站",
        onSelect: () => {
          handleOpenRecycleBin("all");
        },
      },
      {
        id: "action-tutor-review-guardrail",
        label: "打开 AI 伴学审计与安全护栏",
        description: "只读审阅班级学生 AI 助教对话、7 日卡点汇总并签收安全护栏告警",
        keywords: ["tutor", "review", "guardrail", "safety", "ai", "伴学", "审计", "护栏", "安全", "告警"],
        icon: <ShieldCheck className="size-4 text-ink-you" />,
        shortcut: "护栏审计",
        onSelect: () => {
          setTutorReviewOpen(true);
        },
      },
    ];

    const filteredQuickActions = rawQuickActionItems.filter((item) =>
      isTeacherCommandAllowedForClassRole(activeClassRole, item.id),
    );
    if (isSubstituteClass && activeClass) {
      filteredQuickActions.unshift(
        {
          id: "action-substitute-handover",
          label: `打开今日交接包（${activeClass.className}）`,
          description: "查看原任教师留存的教学交接包、教案与课堂备注",
          keywords: ["handover", "substitute", "交接包", "代课", activeClass.className],
          icon: <BookPlus className="size-4" />,
          shortcut: "交接包",
          onSelect: handleOpenSubstituteHandover,
        },
        {
          id: "action-substitute-attendance",
          label: `前往课表与点名考勤（${activeClass.className}）`,
          description: "打开代课班级今日点名考勤台",
          keywords: ["attendance", "roll call", "点名", "考勤", "代课", activeClass.className],
          icon: <Clock className="size-4" />,
          shortcut: "点名",
          onSelect: handleOpenSubstituteAttendance,
        },
      );
    }

    const quickActionGroup: ShellCommandGroup = {
      id: "teacher-actions",
      heading:
        isSubstituteClass && activeClass
          ? `高频教务快捷动作（今日代课：${activeClass.className}）`
          : "高频教务快捷动作",
      items: filteredQuickActions,
    };

    const classSwitchGroup: ShellCommandGroup = {
      id: "teacher-classes",
      heading: "切换授课班级",
      items: classes.slice(0, 3).map((cls) => {
        const clsIsSub = isSubstituteClassRole(cls.myRole);
        return {
          id: `switch-class-${cls.id}`,
          label: clsIsSub ? `[今日代课] ${cls.className}` : cls.className,
          description: `${clsIsSub ? "临时授信代课 · " : ""}${cls.subject || "综合"} · ${cls.studentCount} 人`,
          keywords: [
            "班级",
            "切换",
            clsIsSub ? "代课" : "任教",
            cls.className,
            cls.subject || "",
            cls.classNameEn || "",
          ],
          icon: <School className="size-4" />,
          shortcut: cls.id === effectiveClassId ? "当前" : clsIsSub ? "代课" : undefined,
          onSelect: () => {
            setSelectedClassId(cls.id);
            toast.success(`已切换当前班级：${cls.className}`);
          },
        };
      }),
    };

    const subjectToolsGroup = buildTeacherSubjectToolCommands({
      subject: activeClass?.subject,
      onOpenSubjectTool: handleOpenSubjectToolFromCommand,
    });

    // 全量学生与作业检索统一交由 ShellCommandPalette 的服务端跨实体搜索承担，
    // 避免空态 ⌘K 平铺数十条静态实体列表。
    return [quickActionGroup, subjectToolsGroup, classSwitchGroup].filter((g) => g.items.length > 0);
  }, [
    activeClass,
    activeClassRole,
    classes,
    effectiveClassId,
    handleOpenRecycleBin,
    handleOpenSubjectToolFromCommand,
    handleOpenSubstituteAttendance,
    handleOpenSubstituteHandover,
    isSubstituteClass,
    onSelectTab,
  ]);

  useEffect(() => {
    onCommandGroupsChange?.(commandGroups);
  }, [commandGroups, onCommandGroupsChange]);

  useEffect(() => {
    return () => {
      onCommandGroupsChange?.([]);
    };
  }, [onCommandGroupsChange]);

  const teacherAssistantContext = useMemo(
    () => ({
      classId: effectiveClassId || null,
      classNameLabel: activeClass?.className,
      classes,
      onSelectClassId: setSelectedClassId,
      onRefreshWorkspace,
      entities: activeClass
        ? [
            {
              type: "class" as const,
              id: activeClass.id,
              label: activeClass.className,
              sublabel: activeClass.subject || undefined,
            },
          ]
        : [],
      contextSummary: activeClass
        ? `${activeClass.className}（${activeClass.studentCount} 人）· 共 ${assignments.length} 份作业`
        : `${workspace?.school.name ?? "三元示范学校"} · 教师工作台`,
      onCardAction: (card: Parameters<typeof handleTeacherAgentCardAction>[0], action: Parameters<typeof handleTeacherAgentCardAction>[1]) =>
        handleTeacherAgentCardAction(card, action, handleNavigateTab, handleOpenGradingForAssignment),
      onActionUpdated: (action: Parameters<typeof shouldRefreshOnAgentActionUpdate>[0]) => {
        if (shouldRefreshOnAgentActionUpdate(action)) {
          onRefreshWorkspace?.();
        }
      },
    }),
    [
      activeClass,
      assignments.length,
      classes,
      effectiveClassId,
      handleNavigateTab,
      handleOpenGradingForAssignment,
      onRefreshWorkspace,
      workspace?.school.name,
    ],
  );
  useRegisterAssistantContext(teacherAssistantContext, "workbench");

  const showGlobalClassBar = !(activeTab === "system" && isAdmin);
  const showAssignmentsGradebookSwitch =
    activeTab === "assignments" || activeTab === "gradebook";

  const assignmentsGradebookSwitcher = showAssignmentsGradebookSwitch ? (
    <div
      className="inline-flex w-full items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/70 p-0.5 print:hidden sm:w-auto"
      data-testid="teacher-assignments-gradebook-switcher"
      role="tablist"
      aria-label="作业批改与教务成绩册切换"
    >
      <Button
        type="button"
        size="sm"
        variant={activeTab === "assignments" ? "default" : "ghost"}
        data-testid="teacher-subnav-assignments"
        className="min-h-9 flex-1 gap-1.5 px-2.5 text-xs sm:min-h-0 sm:h-7 sm:flex-none"
        onClick={() => onSelectTab("assignments")}
      >
        <ClipboardCheck className="size-3.5" />
        <span>{isSubstituteClass ? "已发布作业（只读）" : "作业与红笔批改"}</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant={activeTab === "gradebook" ? "default" : "ghost"}
        data-testid="teacher-subnav-gradebook"
        className="min-h-9 flex-1 gap-1.5 px-2.5 text-xs sm:min-h-0 sm:h-7 sm:flex-none"
        onClick={() => onSelectTab("gradebook")}
      >
        <FileSpreadsheet className="size-3.5" />
        <span>{isSubstituteClass ? "教务成绩册（受限）" : "教务成绩册"}</span>
      </Button>
    </div>
  ) : null;

  return (
    <div
      className="flex w-full flex-col gap-3 sm:gap-5"
      data-testid="teacher-workbench"
      data-active-tab={activeTab}
      data-teacher-workbench="looseleaf-m2"
    >
      {showGlobalClassBar ? (
        <div className="print:hidden" data-testid="teacher-global-class-bar">
          <ClassContextBar
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            middle={assignmentsGradebookSwitcher}
            extra={
              <div className="grid w-full grid-cols-2 gap-2.5 sm:flex sm:w-auto sm:items-center sm:gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="teacher-tutor-review-trigger"
                  className="min-h-11 gap-1.5 px-3 text-sm sm:min-h-0 sm:h-8 sm:px-2.5 sm:text-xs"
                  aria-label="AI 伴学审计与安全护栏"
                  onClick={() => setTutorReviewOpen(true)}
                >
                  <ShieldCheck className="size-3.5 shrink-0 text-blue" />
                  <span className="hidden sm:inline">AI 伴学审计</span>
                  <span className="sm:hidden">审计</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="teacher-toolkit-trigger"
                  className="min-h-11 gap-1.5 px-3 text-sm sm:min-h-0 sm:h-8 sm:px-2.5 sm:text-xs"
                  aria-label="课堂工具箱"
                  onClick={() => setToolkitSheetOpen(true)}
                >
                  <Sparkles className="size-3.5 shrink-0" />
                  <span className="hidden sm:inline">课堂工具箱</span>
                  <span className="sm:hidden">工具</span>
                </Button>
              </div>
            }
          />
        </div>
      ) : null}

      <ErrorBoundary variant="section" scope="teacher-tab" resetKeys={[activeTab]}>
        <Suspense fallback={<TeacherViewFallback />}>
        <Reveal key={activeTab} effect="soak" threshold={0.01} immediate>
        {activeTabAccess.level === "restricted" && activeClass ? (
          <SubstituteAccessGuardPanel
            activeClass={activeClass}
            blockedTab={activeTab}
            reason={activeTabAccess.reason}
            firstTeachingClass={firstTeachingClass}
            onOpenHandoverPack={handleOpenSubstituteHandover}
            onOpenAttendance={handleOpenSubstituteAttendance}
            onSwitchToTeachingClass={firstTeachingClass ? handleSwitchToFirstTeachingClass : undefined}
          />
        ) : activeTab === "classes" ? (
          <TeacherClassesView
            initialClasses={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            currentUserRole={workspace?.currentUser?.role}
            onNavigateTab={handleNavigateTab}
            onOpenSchoolBilling={isAdmin ? () => handleOpenSchoolBilling("plans") : undefined}
            onRefreshWorkspace={onRefreshWorkspace}
            initialSearchQuery={pendingStudentSearch}
            initialAction={pendingClassesAction}
            onClearInitialAction={() => {
              setPendingClassesAction(null);
              setPendingStudentSearch(null);
            }}
            onCreateTargetedAssignment={handleDeliverAssignmentDraft}
            onMessageStudent={handleOpenDirectMessageForStudent}
            pendingEntityFocus={
              normalizedEntityFocus?.tab === "classes" ? normalizedEntityFocus : null
            }
            onClearEntityFocus={onClearEntityFocus}
          />
        ) : activeTab === "lesson-prep" ? (
          <TeacherLessonPrepView
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
            onOpenRecycleBin={handleOpenRecycleBin}
            initialLibraryTab={pendingLessonPrepAction === "open-textbooks" ? "textbook" : null}
            onClearInitialLibraryTab={() => setPendingLessonPrepAction(null)}
            initialAction={pendingLessonPrepAction}
            onClearInitialAction={() => setPendingLessonPrepAction(null)}
            onCreateAssignmentFromPlan={handleDeliverAssignmentDraft}
            pendingRemediationContext={pendingRemediationContext}
            onClearPendingRemediationContext={() => setPendingRemediationContext(null)}
            pendingAgentPrefill={
              pendingAgentPrefill?.formKey === "lesson_plan" ? pendingAgentPrefill : null
            }
            onClearPendingPrefill={onClearPendingPrefill}
            pendingEntityFocus={
              normalizedEntityFocus?.tab === "lesson-prep" ||
              Boolean(normalizedEntityFocus?.textbookId)
                ? normalizedEntityFocus
                : null
            }
            onClearEntityFocus={onClearEntityFocus}
          />
        ) : activeTab === "assignments" ? (
          <TeacherAssignmentsView
            classes={classes}
            initialAssignments={assignments}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            currentUserRole={workspace?.currentUser?.role}
            schoolId={workspace?.school?.id}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
            onOpenRecycleBin={handleOpenRecycleBin}
            initialGradingAssignmentId={pendingGradingAssignmentId}
            initialGradingStudentId={pendingGradingStudentId}
            gradingReturnTab={gradingReturnTab}
            onReturnFromGrading={handleReturnFromGrading}
            onClearInitialGrading={() => {
              setPendingGradingAssignmentId(null);
              setPendingGradingStudentId(null);
            }}
            initialAction={pendingAssignmentsAction}
            onClearInitialAction={() => setPendingAssignmentsAction(null)}
            pendingAssignmentDraft={pendingAssignmentDraft}
            onClearPendingAssignmentDraft={() => setPendingAssignmentDraft(null)}
            onStartRemediationLesson={handleDeliverRemediationContext}
            pendingAgentPrefill={
              pendingAgentPrefill &&
              (pendingAgentPrefill.formKey === "assignment" ||
                pendingAgentPrefill.formKey === "question_bank_collect" ||
                pendingAgentPrefill.formKey === "comment_template")
                ? pendingAgentPrefill
                : null
            }
            onClearPendingPrefill={onClearPendingPrefill}
            pendingEntityFocus={
              normalizedEntityFocus?.tab === "assignments" ? normalizedEntityFocus : null
            }
            onClearEntityFocus={onClearEntityFocus}
          />
        ) : activeTab === "gradebook" ? (
          <TeacherGradebookView
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onOpenGradingCell={handleOpenGradingCellFromGradebook}
            onRefreshWorkspace={onRefreshWorkspace}
            initialAction={pendingGradebookAction}
            onClearInitialAction={() => setPendingGradebookAction(null)}
            onStartRemediationLesson={handleDeliverRemediationContext}
            pendingAgentPrefill={
              pendingAgentPrefill?.formKey === "gradebook_weights" ? pendingAgentPrefill : null
            }
            onClearPendingPrefill={onClearPendingPrefill}
            pendingEntityFocus={
              normalizedEntityFocus?.tab === "gradebook" ? normalizedEntityFocus : null
            }
            onClearEntityFocus={onClearEntityFocus}
          />
        ) : activeTab === "timetable" ? (
          <TeacherAttendanceTimetableView
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
            initialAction={pendingTimetableAction}
            onClearInitialAction={() => setPendingTimetableAction(null)}
            initialHandoverOverrideId={pendingHandoverOverrideId}
            onClearInitialHandover={() => setPendingHandoverOverrideId(null)}
            onOpenClassroomToolkit={() => setToolkitSheetOpen(true)}
            pendingAgentPrefill={
              pendingAgentPrefill &&
              (pendingAgentPrefill.formKey === "attendance" ||
                pendingAgentPrefill.formKey === "leave_review")
                ? pendingAgentPrefill
                : null
            }
            onClearPendingPrefill={onClearPendingPrefill}
            pendingEntityFocus={
              normalizedEntityFocus?.tab === "timetable" ? normalizedEntityFocus : null
            }
            onClearEntityFocus={onClearEntityFocus}
          />
        ) : activeTab === "messages" ? (
          <TeacherMessagesView
            classes={classes}
            initialAnnouncements={announcements}
            currentUserId={currentUserId}
            isAdmin={isAdmin}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
            onOpenRecycleBin={handleOpenRecycleBin}
            initialStudentId={pendingMessageStudentId}
            initialParentId={pendingMessageParentId}
            onClearInitialStudentId={() => {
              setPendingMessageStudentId(null);
              setPendingMessageParentId(null);
            }}
            initialAction={pendingMessagesAction}
            onClearInitialAction={() => setPendingMessagesAction(null)}
            pendingAgentPrefill={
              pendingAgentPrefill &&
              (pendingAgentPrefill.formKey === "announcement" ||
                pendingAgentPrefill.formKey === "home_school_message")
                ? pendingAgentPrefill
                : null
            }
            onClearPendingPrefill={onClearPendingPrefill}
            pendingEntityFocus={
              normalizedEntityFocus?.tab === "messages" ? normalizedEntityFocus : null
            }
            onClearEntityFocus={onClearEntityFocus}
          />
        ) : activeTab === "system" && isAdmin ? (
          <TeacherSystemSettingsView
            userId={currentUserId || "teacher-local"}
            userRole={workspace?.currentUser?.role ?? "teacher"}
            pendingNavigationTarget={pendingSystemTarget}
            onClearNavigationTarget={() => setPendingSystemTarget(null)}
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
        </Reveal>
        </Suspense>
      </ErrorBoundary>

      {/* 全局快捷课堂工具箱与学科教具工作台（单层互斥弹窗） */}
      {toolkitSheetMounted ? (
        <Suspense fallback={null}>
          <TeacherClassroomToolkitSheet
            open={toolkitSheetOpen}
            onOpenChange={setToolkitSheetOpen}
            activeSubjectToolId={activeSubjectToolId}
            onActiveSubjectToolIdChange={setActiveSubjectToolId}
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
          />
        </Suspense>
      ) : null}

      {/* 全局唯一教务回收站主工作区二级视图（普通教师与管理员共用） */}
      <WorkspacePageView
        open={recycleBinOpen}
        onClose={() => setRecycleBinOpen(false)}
        subviewId="recycle-bin"
        testId="teacher-recycle-bin-workspace"
        breadcrumbLabel="教务回收站"
        title="教务回收站"
        description={
          isAdmin
            ? "误删的教案、作业、班级公告、班级与教材文档均可在此按分类筛查、一键恢复或清理过期项。"
            : "误删的教案、作业、班级公告、班级与教材文档均可在此按分类筛查或一键恢复。"
        }
        icon={<Trash2 className="size-5 text-ink-you" />}
      >
        <Suspense fallback={<TeacherViewFallback />}>
          <TeacherRecycleBinPanel
            defaultEntityType={recycleBinFilter}
            active={recycleBinOpen}
            canPurgeExpired={isAdmin}
            onRestored={onRefreshWorkspace}
          />
        </Suspense>
      </WorkspacePageView>

      {/* 全局唯一 AI 伴学审计与安全护栏主工作区二级视图 */}
      <WorkspacePageView
        open={tutorReviewOpen}
        onClose={() => setTutorReviewOpen(false)}
        subviewId="tutor-review"
        testId="teacher-tutor-review-workspace"
        breadcrumbLabel="AI 伴学审计与护栏"
        title="AI 伴学审计与安全护栏"
        description="只读审阅授课班级学生的 AI 助教对话记录、高频卡点知识点，并及时签收安全护栏告警。"
        icon={<ShieldCheck className="size-5 text-blue" />}
      >
        <Suspense fallback={<TeacherViewFallback />}>
          <TutorReviewGuardrailWorkspace
            role="teacher"
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            onDraftRemedialLesson={(ctx) => {
              setTutorReviewOpen(false);
              handleDeliverRemediationContext({
                topic: `${ctx.subject} · ${ctx.knowledgePoint} 补救教案`,
                subject: ctx.subject,
                classId: effectiveClassId || undefined,
                knowledgePoints: [ctx.knowledgePoint],
                sourceLabel: ctx.sourceHint,
              });
            }}
            onOpenDirectMessages={(ctx) => {
              setTutorReviewOpen(false);
              handleOpenDirectMessageForStudent(ctx.studentId, effectiveClassId || undefined);
            }}
          />
        </Suspense>
      </WorkspacePageView>
    </div>
  );
}
