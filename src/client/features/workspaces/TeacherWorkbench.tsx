import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookPlus,
  CalendarClock,
  CalendarPlus,
  ClipboardCheck,
  Clock,
  FileSpreadsheet,
  Layers,
  Plus,
  School,
  Sparkles,
  UserSearch,
} from "lucide-react";
import type {
  ClassStudentSummary,
  LessonPlanToAssignmentDraft,
  RemediationLessonContext,
  SchoolClassSummary,
  WorkspaceDashboardResponse,
} from "@shared/types";
import { listClassStudents } from "@/api";
import {
  getTeacherTabAccessForClassRole,
  groupTeacherClassesByRole,
  isSubstituteClassRole,
  isTeacherCommandAllowedForClassRole,
} from "@/lib/class-role-capabilities";
import { normalizeRemediationContext } from "@/lib/remediation-context";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import {
  AGENT_WORKSPACE_ACTION_EVENT,
  useRegisterAssistantContext,
  type AgentWorkspaceActionEventDetail,
} from "@/features/agent/GlobalAssistantContext";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import type { ShellCommandGroup } from "@/features/shell/AppShell";
import { TeacherOverviewView } from "@/features/teacher/TeacherOverviewView";
import {
  ClassContextBar,
  formatShortDate,
  handleTeacherAgentCardAction,
  shouldRefreshOnAgentActionUpdate,
  type TeacherTabId,
} from "@/features/teacher/shared";
import { parseHandoverEntityId } from "@/features/teacher/SubstituteHandoverPackSheet";
import { SubstituteAccessGuardPanel } from "@/features/teacher/SubstituteAccessGuardPanel";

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
const TeacherRecycleBinSheet = lazy(() =>
  import("@/features/teacher/TeacherRecycleBinSheet").then((m) => ({
    default: m.TeacherRecycleBinSheet,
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
const TeacherAgentWorkflowsSheet = lazy(() =>
  import("@/features/teacher/TeacherAgentWorkflowsPanel").then((m) => ({
    default: m.TeacherAgentWorkflowsSheet,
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

  const normalizedTab =
    rawTab === "grading"
      ? "assignments"
      : rawTab === "admin" || rawTab === "communication"
        ? "messages"
        : rawTab === "textbooks"
          ? "lesson-prep"
          : rawTab === "attendance" ||
              rawTab === "classes:attendance" ||
              rawTab === "classes:timetable"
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
    };
  }

  return null;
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
  const [pendingLessonPrepAction, setPendingLessonPrepAction] = useState<"open-textbooks" | null>(
    null,
  );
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
  const [workflowsSheetOpen, setWorkflowsSheetOpen] = useState(false);
  const [recycleBinSheetOpen, setRecycleBinSheetOpen] = useState(false);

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

  // Lightweight cached roster index for ⌘K student search (fetched once per class, never per keystroke)
  const studentCacheRef = useRef<Map<string, ClassStudentSummary[]>>(new Map());
  const [indexedStudents, setIndexedStudents] = useState<ClassStudentSummary[]>([]);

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

  useEffect(() => {
    if (!effectiveClassId) {
      setIndexedStudents([]);
      return;
    }
    const cached = studentCacheRef.current.get(effectiveClassId);
    if (cached) {
      setIndexedStudents(cached);
      return;
    }
    let cancelled = false;
    void listClassStudents(effectiveClassId)
      .then((res) => {
        if (cancelled) return;
        const list = res.students ?? [];
        studentCacheRef.current.set(effectiveClassId, list);
        setIndexedStudents(list);
      })
      .catch(() => {
        if (!cancelled) setIndexedStudents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveClassId]);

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
      if (resolved.formKey === "recycle_bin" && !isAdmin) {
        setRecycleBinSheetOpen(true);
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
  }, [isAdmin, onSelectTab]);

  const commandGroups = useMemo<ShellCommandGroup[]>(() => {
    const rawQuickActionItems: ShellCommandGroup["items"] = [
      {
        id: "action-upload-textbook",
        label: "上传校本 PDF / 管理班级教材",
        description: "直达备课教材管理面板，上传校本 PDF 建书、识别扫描件并绑定班级",
        keywords: ["textbook", "pdf", "ocr", "校本", "教材", "上传", "绑定", "扫描"],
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
        id: "action-timetable-slot",
        label: "新增排课 / 登记调代课",
        description: "直达五日周课表并打开排课与定向调代课面板",
        keywords: ["timetable", "schedule", "override", "排课", "调代课", "停课"],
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
        keywords: ["leave", "approval", "请假", "审批", "待审"],
        icon: <Clock className="size-4" />,
        shortcut: "考勤",
        onSelect: () => {
          setPendingTimetableAction("view-leaves");
          onSelectTab("timetable");
        },
      },
      {
        id: "action-create-study-group",
        label: "新建分层小组",
        description: "打开班级花名册分层编组面板，显式勾选小组成员",
        keywords: ["group", "study group", "分层", "小组", "编组"],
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
        description: "随手翻牌抽签、讨论倒计时、即席分组与完整名单表扬印章",
        keywords: ["toolkit", "picker", "timer", "praise", "课堂工具", "点名", "抽签", "倒计时", "表扬"],
        icon: <Sparkles className="size-4" />,
        shortcut: "课堂",
        onSelect: () => {
          setToolkitSheetOpen(true);
        },
      },
      {
        id: "action-agent-workflows",
        label: "定时教务自动化工作流",
        description: "启停每日作业催交汇总、每周班级薄弱点简报与手动立即触发",
        keywords: ["workflow", "automation", "schedule", "定时", "自动化", "工作流", "催交", "简报"],
        icon: <CalendarClock className="size-4" />,
        shortcut: "自动化",
        onSelect: () => {
          setWorkflowsSheetOpen(true);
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
      items: classes.map((cls) => {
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

    const studentGroup: ShellCommandGroup = {
      id: "teacher-students",
      heading: "本班学生直达",
      items: indexedStudents.slice(0, 40).map((stu) => ({
        id: `student-${stu.studentId}`,
        label: stu.displayName,
        description: stu.studentNo ? `学号 ${stu.studentNo}` : stu.email || "在籍学生",
        keywords: ["学生", "花名册", stu.displayName, stu.studentNo || "", stu.email || ""],
        icon: <UserSearch className="size-4" />,
        shortcut: "花名册",
        onSelect: () => {
          setPendingStudentSearch(stu.displayName);
          onSelectTab("classes");
        },
      })),
    };

    const visibleAssignments = isSubstituteClass
      ? assignments.filter((asg) => asg.status !== "draft")
      : assignments;
    const assignmentGroup: ShellCommandGroup = {
      id: "teacher-assignments",
      heading: isSubstituteClass ? "已发布作业（只读查看）" : "作业直达批改",
      items: visibleAssignments.slice(0, 20).map((asg) => ({
        id: `assignment-${asg.id}`,
        label: asg.titleZh,
        description: `截止 ${formatShortDate(asg.dueAt)} · 满分 ${asg.maxScore ?? 100}`,
        keywords: ["作业", isSubstituteClass ? "只读" : "批改", asg.titleZh, asg.titleEn || "", asg.status],
        icon: <ClipboardCheck className="size-4" />,
        shortcut: isSubstituteClass ? "只读" : "批改",
        onSelect: () => {
          if (isSubstituteClass) {
            onSelectTab("assignments");
            return;
          }
          handleOpenGradingForAssignment(asg.id, asg.classId);
        },
      })),
    };

    return [quickActionGroup, classSwitchGroup, studentGroup, assignmentGroup].filter(
      (g) => g.items.length > 0,
    );
  }, [
    activeClass,
    activeClassRole,
    assignments,
    classes,
    effectiveClassId,
    handleOpenGradingForAssignment,
    handleOpenSubstituteAttendance,
    handleOpenSubstituteHandover,
    indexedStudents,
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
        className="h-7 flex-1 gap-1.5 px-2.5 text-xs sm:flex-none"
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
        className="h-7 flex-1 gap-1.5 px-2.5 text-xs sm:flex-none"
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
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="teacher-toolkit-trigger"
                  className="h-8 gap-1.5 px-2.5 text-xs"
                  aria-label="课堂工具箱"
                  onClick={() => setToolkitSheetOpen(true)}
                >
                  <Sparkles className="size-3.5 shrink-0" />
                  <span className="hidden sm:inline">课堂工具箱</span>
                  <span className="sm:hidden">工具</span>
                </Button>
                {!isSubstituteClass ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="teacher-workflows-trigger"
                    className="h-8 gap-1.5 px-2 text-xs sm:px-2.5"
                    aria-label="定时自动化工作流"
                    title="定时自动化工作流"
                    onClick={() => setWorkflowsSheetOpen(true)}
                  >
                    <CalendarClock className="size-3.5 shrink-0" />
                    <span className="hidden lg:inline">定时自动化工作流</span>
                  </Button>
                ) : null}
              </>
            }
          />
        </div>
      ) : null}

      <Suspense fallback={<TeacherViewFallback />}>
        <Reveal key={activeTab} effect="soak" threshold={0.01}>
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
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
            initialSearchQuery={pendingStudentSearch}
            initialAction={pendingClassesAction}
            onClearInitialAction={() => {
              setPendingClassesAction(null);
              setPendingStudentSearch(null);
            }}
            onCreateTargetedAssignment={handleDeliverAssignmentDraft}
            onMessageStudent={handleOpenDirectMessageForStudent}
          />
        ) : activeTab === "lesson-prep" ? (
          <TeacherLessonPrepView
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            currentUserId={currentUserId}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
            initialLibraryTab={pendingLessonPrepAction === "open-textbooks" ? "textbook" : null}
            onClearInitialLibraryTab={() => setPendingLessonPrepAction(null)}
            onCreateAssignmentFromPlan={handleDeliverAssignmentDraft}
            pendingRemediationContext={pendingRemediationContext}
            onClearPendingRemediationContext={() => setPendingRemediationContext(null)}
            pendingAgentPrefill={
              pendingAgentPrefill?.formKey === "lesson_plan" ? pendingAgentPrefill : null
            }
            onClearPendingPrefill={onClearPendingPrefill}
            pendingEntityFocus={
              pendingEntityFocus?.tab === "lesson-prep" || Boolean(pendingEntityFocus?.textbookId)
                ? pendingEntityFocus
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
            schoolId={workspace?.school?.id}
            onNavigateTab={handleNavigateTab}
            onRefreshWorkspace={onRefreshWorkspace}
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
              pendingEntityFocus?.tab === "assignments" ? pendingEntityFocus : null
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
              pendingEntityFocus?.tab === "timetable" ? pendingEntityFocus : null
            }
            onClearEntityFocus={onClearEntityFocus}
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
            initialStudentId={pendingMessageStudentId}
            initialParentId={pendingMessageParentId}
            onClearInitialStudentId={() => {
              setPendingMessageStudentId(null);
              setPendingMessageParentId(null);
            }}
            pendingAgentPrefill={
              pendingAgentPrefill &&
              (pendingAgentPrefill.formKey === "announcement" ||
                pendingAgentPrefill.formKey === "home_school_message")
                ? pendingAgentPrefill
                : null
            }
            onClearPendingPrefill={onClearPendingPrefill}
            pendingEntityFocus={
              pendingEntityFocus?.tab === "messages" ? pendingEntityFocus : null
            }
            onClearEntityFocus={onClearEntityFocus}
          />
        ) : activeTab === "system" && isAdmin ? (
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
        </Reveal>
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

      {/* 教师端定时教务自动化工作流抽屉 */}
      {workflowsSheetOpen ? (
        <Suspense fallback={null}>
          <TeacherAgentWorkflowsSheet
            open={workflowsSheetOpen}
            onOpenChange={setWorkflowsSheetOpen}
            classes={classes}
            selectedClassId={effectiveClassId}
            onSelectClassId={setSelectedClassId}
            onRefreshWorkspace={onRefreshWorkspace}
          />
        </Suspense>
      ) : null}

      {/* 全局回收站兜底抽屉（供 HITL / 快捷入口唤起） */}
      {recycleBinSheetOpen ? (
        <Suspense fallback={null}>
          <TeacherRecycleBinSheet
            open={recycleBinSheetOpen}
            onOpenChange={setRecycleBinSheetOpen}
            onRestored={onRefreshWorkspace}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
