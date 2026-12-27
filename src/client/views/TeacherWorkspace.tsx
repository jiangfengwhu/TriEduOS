import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  Gauge,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  PlusCircle,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  User,
  UserCog,
  UserMinus,
  Users,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import type {
  AgentFocusedEntity,
  AuthUser,
  BatchImportClassStudentsResponse,
  BatchImportRowError,
  BatchParentLinksResponse,
  ClassStudentPreInvite,
  ClassStudentSummary,
  ClientAISettings,
  LessonPlanToAssignmentDraft,
  RemediationLessonContext,
  ParentLinkCodeInfo,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { useAgentContextBridge } from "../agent/useAgentContextBridge";
import { InlineContextualAgentBar } from "../components/agent/InlineContextualAgentBar";
import { FolderTab, IndexCard, Paper, Stamp, StickyNote } from "../components/looseleaf";
import { useWorkspaceFocusMode } from "../hooks/useWorkspaceFocusMode";
import {
  ClassCollaboratorsDrawer,
  EditClassModal,
  PromoteClassModal,
  roleBadgeLabel,
} from "../components/teacher/ClassLifecycleModals";
import {
  StudentPasswordResetModal,
  type StudentPasswordResetTarget,
} from "../components/teacher/StudentPasswordResetModal";
import { StudentProfile360Drawer } from "../components/teacher/StudentProfile360Drawer";
import {
  readStoredTeacherClassId,
  removeStoredTeacherClassId,
  resolvePreferredClassId,
  writeStoredTeacherClassId,
} from "../components/teacher/useSelectedClassId";
import type { TextbookPrepLaunchPayload } from "../components/textbooks/TextbookLibraryPanel";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { Dialog } from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { CardListSkeleton, ContentFadeIn, Skeleton } from "../components/ui/Skeleton";

const loadAnnouncementsPanel = () =>
  import("../components/teacher/AnnouncementsPanel").then((m) => ({
    default: m.AnnouncementsPanel,
  }));
const loadAssignmentsGradingPanel = () =>
  import("../components/teacher/AssignmentsGradingPanel").then((m) => ({
    default: m.AssignmentsGradingPanel,
  }));
const loadAttendanceTimetablePanel = () =>
  import("../components/teacher/AttendanceTimetablePanel").then((m) => ({
    default: m.AttendanceTimetablePanel,
  }));
const loadGradebookPanel = () =>
  import("../components/teacher/GradebookPanel").then((m) => ({
    default: m.GradebookPanel,
  }));
const loadLessonPrepStudio = () =>
  import("../components/teacher/LessonPrepStudio").then((m) => ({
    default: m.LessonPrepStudio,
  }));
const loadTeacherMessagesPanel = () =>
  import("../components/teacher/TeacherMessagesPanel").then((m) => ({
    default: m.TeacherMessagesPanel,
  }));
const loadTextbookLibraryPanel = () =>
  import("../components/textbooks/TextbookLibraryPanel").then((m) => ({
    default: m.TextbookLibraryPanel,
  }));
const loadAdminErrorDiagnosticsPanel = () =>
  import("../components/teacher/AdminErrorDiagnosticsPanel").then((m) => ({
    default: m.AdminErrorDiagnosticsPanel,
  }));
const loadAdminAIGovernancePanel = () =>
  import("../components/teacher/AdminAIGovernancePanel").then((m) => ({
    default: m.AdminAIGovernancePanel,
  }));
const loadRecycleBinPanel = () =>
  import("../components/teacher/RecycleBinPanel").then((m) => ({
    default: m.RecycleBinPanel,
  }));

const AnnouncementsPanel = lazy(loadAnnouncementsPanel);
const AssignmentsGradingPanel = lazy(loadAssignmentsGradingPanel);
const AttendanceTimetablePanel = lazy(loadAttendanceTimetablePanel);
const GradebookPanel = lazy(loadGradebookPanel);
const LessonPrepStudio = lazy(loadLessonPrepStudio);
const TeacherMessagesPanel = lazy(loadTeacherMessagesPanel);
const TextbookLibraryPanel = lazy(loadTextbookLibraryPanel);
const AdminErrorDiagnosticsPanel = lazy(loadAdminErrorDiagnosticsPanel);
const AdminAIGovernancePanel = lazy(loadAdminAIGovernancePanel);
const RecycleBinPanel = lazy(loadRecycleBinPanel);
import { useI18n } from "../i18n/context";
import { useIsSandbox } from "../context/SandboxContext";
import { SandboxWriteGuard } from "../components/SandboxWriteGuard";
import {
  batchGenerateClassParentLinks,
  createClass,
  createParentLinkCode,
  fetchClassInviteCode,
  importClassStudents,
  listClassPreInvites,
  listClassStudents,
  listParentLinkCodes,
  removeClassStudent,
  revokeClassPreInvite,
  rotateClassInviteCode,
  updateClassInviteCode,
} from "../lib/api";
import {
  archiveClass,
  canManageClassLifecycle,
  exportClassStudentsCsv,
  listClassesByStatus,
  restoreClass,
  triggerCsvDownload,
  type ClassLifecycleSummary,
  type ClassStatusFilter,
} from "../lib/class-lifecycle-api";
import { formatGradeLevel, formatLocalDateTime } from "../lib/datetime";
import { getLocalizedErrorMessage } from "../lib/errors";
import type { NotificationNavigationTarget } from "../lib/notification-router";
import { generateQrSvgData } from "../lib/qrcode";
import {
  localDatetimeInputToUtcIso,
  utcIsoToLocalDatetimeInput,
} from "../lib/invite-codes";
import type {
  DuplicateNameStrategy,
  ParsedRosterResult,
  ParsedWorkbook,
  RosterColumnMapping,
} from "../lib/roster-import";
import { resolveEffectiveFeatureRole, useFeatureFlags } from "../lib/featureFlags";
import { getSubmissionProgressClasses } from "../lib/ui-semantics";

interface TeacherWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  authUserRole?: AuthUser["role"];
  aiSettings: ClientAISettings;
  onSaveAISettings?: (next: ClientAISettings) => void;
  onOpenAIModal?: () => void;
  onRefresh: () => Promise<void>;
  onChangeTab?: (tab: string) => void;
  onUnreadChange?: (count: number) => void;
  notificationFocus?: (NotificationNavigationTarget & { seq: number }) | null;
  onConsumeNotificationFocus?: () => void;
}

export function TeacherWorkspace({
  activeTab,
  dashboard,
  authUserRole,
  aiSettings,
  onSaveAISettings,
  onOpenAIModal,
  onRefresh,
  onChangeTab,
  onUnreadChange,
  notificationFocus,
  onConsumeNotificationFocus,
}: TeacherWorkspaceProps) {
  const { locale, t, pick } = useI18n();
  const isSandbox = useIsSandbox();
  const isAdmin = authUserRole === "admin" || dashboard.currentUser.role === "admin";
  const featureFlags = useFeatureFlags(
    resolveEffectiveFeatureRole("teacher", authUserRole ?? dashboard.currentUser.role),
    dashboard.currentUser.id,
  );
  const [adminOpsMenuOpen, setAdminOpsMenuOpen] = useState(false);
  const confirm = useConfirm();
  const supportsFocusMode =
    activeTab === "lesson-prep" || activeTab === "grading" || activeTab === "textbooks";
  const {
    focusMode: teacherFocusMode,
    exitFocusMode: exitTeacherFocusMode,
    toggleFocusMode: toggleTeacherFocusMode,
  } = useWorkspaceFocusMode({ enabled: supportsFocusMode });
  const [showAllOverviewClasses, setShowAllOverviewClasses] = useState(false);
  const [lessonPrepLaunchContext, setLessonPrepLaunchContext] =
    useState<TextbookPrepLaunchPayload | null>(null);
  const [assignmentLaunchContext, setAssignmentLaunchContext] =
    useState<TextbookPrepLaunchPayload | null>(null);

  // Unified class context across all teacher panels (per-user persisted + authoritative defaultClassId fallback)
  const currentUserId = dashboard.currentUser.id;
  const [selectedClassId, setSelectedClassIdState] = useState<string>(() => {
    const stored = readStoredTeacherClassId(currentUserId);
    const resolved = resolvePreferredClassId({
      classes: dashboard.classes,
      preferredClassId: dashboard.defaultClassId,
      storedClassId: stored,
    });
    if (stored && stored !== resolved) {
      removeStoredTeacherClassId(currentUserId);
    }
    return resolved;
  });

  const setSelectedClassId = useCallback(
    (nextClassId: string) => {
      setSelectedClassIdState(nextClassId);
      if (nextClassId) {
        writeStoredTeacherClassId(currentUserId, nextClassId);
      } else {
        removeStoredTeacherClassId(currentUserId);
      }
    },
    [currentUserId],
  );

  const prevUserIdRef = useRef<string>(currentUserId);

  useEffect(() => {
    const userChanged = prevUserIdRef.current !== currentUserId;
    prevUserIdRef.current = currentUserId;

    if (dashboard.classes.length === 0) {
      if (selectedClassId) setSelectedClassIdState("");
      return;
    }

    const stored = readStoredTeacherClassId(currentUserId);
    const storedValid =
      Boolean(stored) && dashboard.classes.some((c) => c.id === stored && !c.archivedAt);
    if (stored && !storedValid) {
      removeStoredTeacherClassId(currentUserId);
    }

    const currentValid =
      !userChanged &&
      Boolean(selectedClassId) &&
      dashboard.classes.some((c) => c.id === selectedClassId && !c.archivedAt);

    if (!currentValid) {
      const resolved = resolvePreferredClassId({
        classes: dashboard.classes,
        preferredClassId: dashboard.defaultClassId,
        storedClassId: storedValid ? stored : "",
      });
      if (resolved !== selectedClassId) {
        setSelectedClassIdState(resolved);
      }
    }
  }, [currentUserId, dashboard.classes, dashboard.defaultClassId, selectedClassId]);

  // Cross-panel drilldown & quick actions
  const [gradingTarget, setGradingTarget] = useState<{
    assignmentId: string;
    studentId?: string;
  } | null>(null);
  const [remediationContext, setRemediationContext] = useState<RemediationLessonContext | null>(null);
  const [createAssignmentSignal, setCreateAssignmentSignal] = useState<number>(0);
  const [lessonPlanAssignmentDraft, setLessonPlanAssignmentDraft] =
    useState<LessonPlanToAssignmentDraft | null>(null);
  const [rosterProfile360Target, setRosterProfile360Target] = useState<{
    classId: string;
    studentId: string;
  } | null>(null);
  const [resetPasswordTarget, setResetPasswordTarget] =
    useState<StudentPasswordResetTarget | null>(null);

  // Class lifecycle & collaborators state
  const [classStatusFilter, setClassStatusFilter] = useState<ClassStatusFilter>("active");
  const [archivedClasses, setArchivedClasses] = useState<ClassLifecycleSummary[]>([]);
  const [loadingArchivedClasses, setLoadingArchivedClasses] = useState(false);
  const [editClassTarget, setEditClassTarget] = useState<ClassLifecycleSummary | null>(null);
  const [collabClassTarget, setCollabClassTarget] = useState<ClassLifecycleSummary | null>(null);
  const [promoteClassTarget, setPromoteClassTarget] = useState<ClassLifecycleSummary | null>(null);
  const [archivingClassId, setArchivingClassId] = useState<string | null>(null);
  const [restoringClassId, setRestoringClassId] = useState<string | null>(null);
  const [exportingClassId, setExportingClassId] = useState<string | null>(null);
  const [lifecycleNotice, setLifecycleNotice] = useState<string | null>(null);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);

  const loadArchivedClasses = useCallback(async () => {
    setLoadingArchivedClasses(true);
    setLifecycleError(null);
    try {
      const res = await listClassesByStatus("archived");
      setArchivedClasses(res.classes ?? []);
    } catch (err) {
      setLifecycleError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingArchivedClasses(false);
    }
  }, [t]);

  const handleArchiveClass = useCallback(
    async (cls: ClassLifecycleSummary) => {
      const classLabel = pick(cls.className, cls.classNameEn);
      const ok = await confirm({
        title: locale === "zh-CN" ? "归档班级" : "Archive Class",
        description:
          locale === "zh-CN"
            ? `确定要归档「${classLabel}」吗？归档后将自动停用邀请码并从活跃列表隐藏，历史作业、成绩与考勤记录保持只读完整可查。`
            : `Archive "${classLabel}"? Active invite codes will be deactivated and the class will move to the Archived view (read-only).`,
        confirmLabel: locale === "zh-CN" ? "确认归档" : "Archive",
        cancelLabel: t.confirm.cancel,
        variant: "danger",
      });
      if (!ok) return;
      setArchivingClassId(cls.id);
      setLifecycleError(null);
      setLifecycleNotice(null);
      try {
        await archiveClass(cls.id);
        setLifecycleNotice(
          locale === "zh-CN" ? `已归档班级「${classLabel}」。` : `Archived "${classLabel}".`,
        );
        await onRefresh();
        if (classStatusFilter === "archived") {
          await loadArchivedClasses();
        }
      } catch (err) {
        setLifecycleError(getLocalizedErrorMessage(err, t));
      } finally {
        setArchivingClassId(null);
      }
    },
    [classStatusFilter, confirm, loadArchivedClasses, locale, onRefresh, pick, t],
  );

  const handleRestoreClass = useCallback(
    async (cls: ClassLifecycleSummary) => {
      const classLabel = pick(cls.className, cls.classNameEn);
      setRestoringClassId(cls.id);
      setLifecycleError(null);
      setLifecycleNotice(null);
      try {
        await restoreClass(cls.id);
        setLifecycleNotice(
          locale === "zh-CN" ? `已恢复班级「${classLabel}」到活跃列表。` : `Restored "${classLabel}" to active classes.`,
        );
        await Promise.all([onRefresh(), loadArchivedClasses()]);
      } catch (err) {
        setLifecycleError(getLocalizedErrorMessage(err, t));
      } finally {
        setRestoringClassId(null);
      }
    },
    [loadArchivedClasses, locale, onRefresh, pick, t],
  );

  const handleExportRosterCsv = useCallback(
    async (cls: ClassLifecycleSummary) => {
      setExportingClassId(cls.id);
      setLifecycleError(null);
      try {
        const fallback = `${cls.className || cls.id}-roster.csv`;
        const { blob, filename } = await exportClassStudentsCsv(cls.id, fallback);
        triggerCsvDownload(blob, filename);
      } catch (err) {
        setLifecycleError(getLocalizedErrorMessage(err, t));
      } finally {
        setExportingClassId(null);
      }
    },
    [t],
  );

  const displayedClasses: ClassLifecycleSummary[] =
    classStatusFilter === "archived"
      ? archivedClasses
      : (dashboard.classes as ClassLifecycleSummary[]);

  // Collapsible header metrics state
  const [overviewStatsExpanded, setOverviewStatsExpanded] = useState<boolean>(false);
  const [subtabStatsExpanded, setSubtabStatsExpanded] = useState<boolean>(false);

  // Sub-tab state for Classes, Grading & Admin
  const [classesSubtab, setClassesSubtab] = useState<"roster" | "attendance" | "timetable">(
    "roster",
  );

  useEffect(() => {
    if (activeTab === "classes" && classesSubtab === "roster" && classStatusFilter === "archived") {
      void loadArchivedClasses();
    }
  }, [activeTab, classesSubtab, classStatusFilter, loadArchivedClasses]);
  const [attendanceQuickTarget, setAttendanceQuickTarget] = useState<{
    date: string;
    slotId: string;
  } | null>(null);
  const [gradingSubtab, setGradingSubtab] = useState<"assignments" | "gradebook">("assignments");
  const [adminSubtab, setAdminSubtab] = useState<
    "announcements" | "diagnostics" | "ai-governance"
  >("announcements");

  useEffect(() => {
    if (activeTab === "classes" && notificationFocus?.tab === "classes" && notificationFocus.classesSubtab) {
      setClassesSubtab(notificationFocus.classesSubtab);
      if (!notificationFocus.targetEntityId) {
        onConsumeNotificationFocus?.();
      }
    }
  }, [activeTab, notificationFocus, onConsumeNotificationFocus]);

  // Synchronize live class & focused business entity context to Global Agent Drawer
  const effectiveClassId = useMemo(
    () =>
      selectedClassId && dashboard.classes.some((c) => c.id === selectedClassId && !c.archivedAt)
        ? selectedClassId
        : resolvePreferredClassId({
            classes: dashboard.classes,
            preferredClassId: dashboard.defaultClassId,
          }),
    [dashboard.classes, dashboard.defaultClassId, selectedClassId],
  );

  const activeClassObj = useMemo(
    () => dashboard.classes.find((c) => c.id === effectiveClassId),
    [dashboard.classes, effectiveClassId],
  );

  const teacherAgentContext = useMemo(() => {
    const entities: AgentFocusedEntity[] = [];
    if (gradingTarget?.assignmentId) {
      const asg = dashboard.assignments.find((a) => a.id === gradingTarget.assignmentId);
      if (asg) {
        entities.push({
          type: "assignment",
          id: asg.id,
          label: pick(asg.titleZh, asg.titleEn),
          sublabel: pick(asg.courseNameZh, asg.courseNameEn),
        });
      }
    } else if (activeTab === "grading" && dashboard.assignments[0]) {
      const firstAsg = dashboard.assignments[0];
      entities.push({
        type: "assignment",
        id: firstAsg.id,
        label: pick(firstAsg.titleZh, firstAsg.titleEn),
        sublabel: pick(firstAsg.courseNameZh, firstAsg.courseNameEn),
      });
    }
    if (remediationContext?.topic) {
      entities.push({
        type: "lesson_plan",
        id: `remediation:${remediationContext.topic}`,
        label: remediationContext.topic,
      });
    }
    return {
      classId: activeClassObj?.id,
      className: activeClassObj
        ? pick(activeClassObj.className, activeClassObj.classNameEn)
        : undefined,
      entities,
      summary:
        activeTab === "classes"
          ? `当前子页：${classesSubtab}`
          : activeTab === "grading"
            ? `当前子页：${gradingSubtab}`
            : undefined,
    };
  }, [
    activeClassObj,
    activeTab,
    classesSubtab,
    dashboard.assignments,
    gradingSubtab,
    gradingTarget?.assignmentId,
    pick,
    remediationContext?.topic,
  ]);

  const handleTeacherWorkspaceAction = useCallback(
    (action: import("../lib/agent-store").AgentWorkspaceAction): boolean | void => {
      const formKey = action.targetFormKey?.trim();
      const targetTab = action.targetTab?.trim();
      const targetSubtab = action.targetSubtab?.trim();
      const draftClassId =
        typeof action.draftValues?.classId === "string" ? action.draftValues.classId.trim() : "";
      if (draftClassId && dashboard.classes.some((c) => c.id === draftClassId)) {
        setSelectedClassId(draftClassId);
      }

      if (action.type === "prefillForm") {
        if (formKey === "attendance" || formKey === "leave_review") {
          onChangeTab?.("classes");
          setClassesSubtab("attendance");
        } else if (formKey === "assignment") {
          onChangeTab?.("grading");
          setGradingSubtab("assignments");
        } else if (formKey === "announcement") {
          onChangeTab?.("admin");
          setAdminSubtab("announcements");
        } else if (formKey === "lesson_plan") {
          onChangeTab?.("lesson-prep");
        } else if (formKey === "home_school_message") {
          onChangeTab?.("messages");
        } else if (targetTab) {
          onChangeTab?.(targetTab);
        }
        // Return false so the target form panel receives and confirms delivery of the draft
        return false;
      }

      if (action.type === "focusEntity") {
        if (action.entity?.type === "student" && action.entity.id) {
          if (targetTab === "gradebook") {
            onChangeTab?.("grading");
            setGradingSubtab("gradebook");
          }
          const cid = draftClassId || effectiveClassId || "";
          if (cid) {
            setRosterProfile360Target({ classId: cid, studentId: action.entity.id });
            return true;
          }
        }
        if (action.entity?.type === "assignment" && action.entity.id) {
          setGradingTarget({ assignmentId: action.entity.id });
          onChangeTab?.("grading");
          setGradingSubtab("assignments");
          return true;
        }
        if (targetTab === "gradebook") {
          onChangeTab?.("grading");
          setGradingSubtab("gradebook");
          return false;
        }
        return false;
      }

      if (action.type === "navigate") {
        if (targetTab === "gradebook") {
          onChangeTab?.("grading");
          setGradingSubtab("gradebook");
          return true;
        }
        if (targetTab === "classes") {
          onChangeTab?.("classes");
          if (
            targetSubtab === "timetable" ||
            targetSubtab === "attendance" ||
            targetSubtab === "roster"
          ) {
            setClassesSubtab(targetSubtab);
          } else if (formKey === "attendance" || formKey === "leave_review") {
            setClassesSubtab("attendance");
          }
          return true;
        }
        if (targetTab === "grading") {
          onChangeTab?.("grading");
          if (targetSubtab === "gradebook") {
            setGradingSubtab("gradebook");
          } else {
            setGradingSubtab("assignments");
          }
          return true;
        }
        if (targetTab === "admin") {
          onChangeTab?.("admin");
          if (
            targetSubtab === "announcements" ||
            targetSubtab === "diagnostics" ||
            targetSubtab === "ai-governance"
          ) {
            setAdminSubtab(targetSubtab);
          } else {
            setAdminSubtab("announcements");
          }
          return true;
        }
        if (targetTab) {
          onChangeTab?.(targetTab);
          return true;
        }
      }
      return false;
    },
    [dashboard.classes, effectiveClassId, onChangeTab, setSelectedClassId],
  );

  useAgentContextBridge("teacher-workspace", teacherAgentContext, {
    onWorkspaceAction: handleTeacherWorkspaceAction,
  });

  // Create Class & Invite Code State
  const [createClassExpanded, setCreateClassExpanded] = useState(
    () => dashboard.classes.length === 0,
  );
  const [showEmptySamplePreview, setShowEmptySamplePreview] = useState(false);
  const [newClassName, setNewClassName] = useState("");
  const [newGradeLevel, setNewGradeLevel] = useState<number>(8);
  const [newSubject, setNewSubject] = useState("");
  const [newAcademicYear, setNewAcademicYear] = useState("2025-2026");
  const [creatingClass, setCreatingClass] = useState(false);
  const [classNotice, setClassNotice] = useState<string | null>(null);
  const [classError, setClassError] = useState<string | null>(null);
  const [rotatingClassId, setRotatingClassId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Expandable Student Roster & Per-Student Parent Link Code State
  const [expandedRosterClassIds, setExpandedRosterClassIds] = useState<Record<string, boolean>>({});
  const [rosterByClass, setRosterByClass] = useState<Record<string, ClassStudentSummary[]>>({});
  const [rosterLoadingByClass, setRosterLoadingByClass] = useState<Record<string, boolean>>({});
  const [rosterSearchByClass, setRosterSearchByClass] = useState<Record<string, string>>({});
  const [activeCodeStudentId, setActiveCodeStudentId] = useState<string | null>(null);
  const [parentCodesByStudent, setParentCodesByStudent] = useState<
    Record<string, ParentLinkCodeInfo[]>
  >({});
  const [codeLoadingStudentId, setCodeLoadingStudentId] = useState<string | null>(null);
  const [generatingCodeStudentId, setGeneratingCodeStudentId] = useState<string | null>(null);

  // Loop 7: Invite QR Modal, Invite Settings Popover, CSV Import Modal, Remove Student
  const [qrModalClass, setQrModalClass] = useState<{
    classId: string;
    className: string;
    code: string;
  } | null>(null);
  const [inviteSettingsClassId, setInviteSettingsClassId] = useState<string | null>(null);
  const [loadingInviteSettings, setLoadingInviteSettings] = useState(false);
  const [inviteActiveInput, setInviteActiveInput] = useState<boolean>(true);
  const [inviteMaxUsesInput, setInviteMaxUsesInput] = useState<string>("");
  const [inviteExpiresAtInput, setInviteExpiresAtInput] = useState<string>("");
  const [inviteUseCount, setInviteUseCount] = useState<number | null>(null);
  const [savingInviteSettings, setSavingInviteSettings] = useState(false);
  const [removingStudentKey, setRemovingStudentKey] = useState<string | null>(null);
  const [csvModalClassId, setCsvModalClassId] = useState<string | null>(null);
  const [csvText, setCsvText] = useState<string>("");
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [csvWorkbook, setCsvWorkbook] = useState<ParsedWorkbook | null>(null);
  const [csvSheetIndex, setCsvSheetIndex] = useState<number>(0);
  const [csvHeaderRowIndex, setCsvHeaderRowIndex] = useState<number | null>(null);
  const [csvColumnMapping, setCsvColumnMapping] = useState<RosterColumnMapping>({
    nameCol: -1,
    studentNoCol: -1,
    parentPhoneCol: -1,
    emailCol: -1,
  });
  const [csvDuplicateStrategy, setCsvDuplicateStrategy] = useState<DuplicateNameStrategy>("warn");
  const [csvParsedPreview, setCsvParsedPreview] = useState<ParsedRosterResult | null>(null);
  const [csvDragActive, setCsvDragActive] = useState(false);
  const [csvErrorExpanded, setCsvErrorExpanded] = useState(false);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvResult, setCsvResult] = useState<BatchImportClassStudentsResponse | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);

  // Pre-invites (unregistered students) & Batch Printable Parent Link Sheet
  const [preInvitesByClass, setPreInvitesByClass] = useState<
    Record<string, ClassStudentPreInvite[]>
  >({});
  const [revokingPreInviteId, setRevokingPreInviteId] = useState<string | null>(null);
  const [batchParentModalClass, setBatchParentModalClass] = useState<{
    classId: string;
    className: string;
  } | null>(null);
  const [batchParentMaxUses, setBatchParentMaxUses] = useState<number>(2);
  const [batchParentLoading, setBatchParentLoading] = useState(false);
  const [batchParentData, setBatchParentData] = useState<BatchParentLinksResponse | null>(null);
  const [batchParentError, setBatchParentError] = useState<string | null>(null);

  function buildJoinLink(code: string): string {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return `${origin}/?joinCode=${encodeURIComponent(code)}`;
  }

  function buildParentLinkUrl(code: string): string {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return `${origin}/?linkCode=${encodeURIComponent(code)}`;
  }

  async function handleToggleInviteSettings(classId: string) {
    if (inviteSettingsClassId === classId) {
      setInviteSettingsClassId(null);
      return;
    }
    setInviteSettingsClassId(classId);
    setLoadingInviteSettings(true);
    setInviteUseCount(null);
    setClassError(null);
    try {
      const { inviteCode: info } = await fetchClassInviteCode(classId);
      setInviteActiveInput(info.isActive ?? true);
      setInviteMaxUsesInput(info.maxUses != null ? String(info.maxUses) : "");
      setInviteExpiresAtInput(utcIsoToLocalDatetimeInput(info.expiresAt));
      setInviteUseCount(info.useCount ?? 0);
    } catch (err) {
      setInviteActiveInput(true);
      setInviteMaxUsesInput("");
      setInviteExpiresAtInput("");
      setInviteUseCount(0);
      setClassError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingInviteSettings(false);
    }
  }

  async function handleSaveInviteSettings(classId: string) {
    setSavingInviteSettings(true);
    setClassError(null);
    setClassNotice(null);
    try {
      const maxUsesParsed = inviteMaxUsesInput.trim()
        ? Number(inviteMaxUsesInput.trim())
        : null;
      const expiresAtParsed = localDatetimeInputToUtcIso(inviteExpiresAtInput);
      await updateClassInviteCode(classId, {
        isActive: inviteActiveInput,
        maxUses: maxUsesParsed,
        expiresAt: expiresAtParsed,
      });
      setInviteSettingsClassId(null);
      setClassNotice(t.loop7.inviteSettingsSaved);
      await onRefresh();
    } catch (err) {
      setClassError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingInviteSettings(false);
    }
  }

  async function handleRemoveStudent(classId: string, studentId: string, studentName: string) {
    const ok = await confirm({
      title: t.loop7.removeStudentTitle,
      description: `${studentName} — ${t.loop7.removeStudentDesc}`,
      variant: "danger",
    });
    if (!ok) return;
    const key = `${classId}:${studentId}`;
    setRemovingStudentKey(key);
    setClassError(null);
    setClassNotice(null);
    try {
      await removeClassStudent(classId, studentId);
      setRosterByClass((prev) => ({
        ...prev,
        [classId]: (prev[classId] ?? []).filter((s) => s.studentId !== studentId),
      }));
      setClassNotice(t.loop7.removeStudentSuccess);
      await onRefresh();
    } catch (err) {
      setClassError(getLocalizedErrorMessage(err, t));
    } finally {
      setRemovingStudentKey(null);
    }
  }

  function handleDownloadCsvTemplate() {
    const sample =
      "\uFEFF姓名,学号,家长手机号,邮箱\n张小明,20260101,13800138001,\n李小红,20260102,13800138002,xiaohong@school.edu\n";
    const blob = new Blob([sample], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "trieduos-class-students-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function recomputeRosterPreview(
    wb: ParsedWorkbook,
    sheetIdx: number,
    headerRowOverride: number | null,
    mappingOverride: Partial<RosterColumnMapping> | null,
    strategy: DuplicateNameStrategy,
  ) {
    const sheet = wb.sheets[sheetIdx] ?? wb.sheets[0];
    if (!sheet) {
      setCsvParsedPreview(null);
      return;
    }
    const { parseRosterSheet } = await import("../lib/roster-import");
    const parsed = parseRosterSheet(sheet.rows, {
      headerRowIndex: headerRowOverride,
      mapping: mappingOverride ?? undefined,
      mergeRanges: sheet.mergeRanges,
      duplicateNameStrategy: strategy,
      encoding: wb.encoding,
    });
    setCsvHeaderRowIndex(parsed.headerRowIndex);
    setCsvColumnMapping(parsed.mapping);
    setCsvParsedPreview(parsed);
  }

  async function handleRosterFileSelected(file: File) {
    setCsvError(null);
    setCsvResult(null);
    setCsvErrorExpanded(false);
    setCsvDuplicateStrategy("warn");
    const lowerName = file.name.toLowerCase();
    try {
      const {
        decodeTextBufferAuto,
        isLegacyXlsFile,
        parseCsvMatrix,
        parseWorkbookFromXlsxBuffer,
      } = await import("../lib/roster-import");
      if (isLegacyXlsFile(lowerName)) {
        setCsvError(t.loop7.rosterXlsUnsupported);
        setCsvFileName(null);
        setCsvWorkbook(null);
        setCsvParsedPreview(null);
        return;
      }
      const buffer = new Uint8Array(await file.arrayBuffer());
      let wb: ParsedWorkbook;
      if (lowerName.endsWith(".xlsx")) {
        wb = parseWorkbookFromXlsxBuffer(buffer);
      } else {
        const { text, encoding } = decodeTextBufferAuto(buffer);
        wb = {
          sheets: [
            {
              name: file.name,
              path: file.name,
              rows: parseCsvMatrix(text),
              mergeRanges: [],
            },
          ],
          encoding,
        };
      }
      setCsvFileName(file.name);
      setCsvWorkbook(wb);
      setCsvSheetIndex(0);
      await recomputeRosterPreview(wb, 0, null, null, "warn");
    } catch {
      setCsvError(t.loop7.csvEmptyError);
    }
  }

  async function handleRunCsvImport() {
    if (!csvModalClassId) return;
    const parsed =
      csvParsedPreview ??
      (await import("../lib/roster-import")).parseCsvRosterText(csvText, {
        duplicateNameStrategy: csvDuplicateStrategy,
      });

    if (parsed.duplicateNameWarnings.length > 0 && csvDuplicateStrategy === "warn") {
      setCsvError(t.errors.DUPLICATE_NAME_CONFIRM_REQUIRED);
      return;
    }

    const clientErrors: BatchImportRowError[] = parsed.invalidRows.map((inv) => ({
      row: inv.row,
      email: inv.email || inv.displayName || "",
      reason:
        inv.reason === "DUPLICATE_EMAIL"
          ? t.loop7.csvErrorDuplicateEmail
          : inv.reason === "INVALID_PHONE"
            ? t.errors.INVALID_PHONE
            : inv.reason === "DUPLICATE_STUDENT_NO"
              ? t.errors.DUPLICATE_STUDENT_NO
              : t.loop7.csvErrorInvalidEmail,
    }));

    if (parsed.items.length === 0) {
      if (clientErrors.length > 0) {
        setCsvResult({
          added: [],
          alreadyEnrolled: [],
          notFound: [],
          preInvited: [],
          errors: clientErrors,
          totalProcessed: clientErrors.length,
        });
        setCsvErrorExpanded(true);
      } else {
        setCsvError(t.loop7.csvEmptyError);
      }
      return;
    }

    setCsvImporting(true);
    setCsvError(null);
    setCsvResult(null);
    setCsvErrorExpanded(false);
    try {
      const res = await importClassStudents(csvModalClassId, { items: parsed.items });
      const mergedErrors = [...clientErrors, ...(res.errors ?? [])];
      setCsvResult({
        ...res,
        preInvited: res.preInvited ?? [],
        errors: mergedErrors,
      });
      if (mergedErrors.length > 0) {
        setCsvErrorExpanded(true);
      }
      const [rosterRes, preRes] = await Promise.all([
        listClassStudents(csvModalClassId),
        listClassPreInvites(csvModalClassId).catch(() => ({ preInvites: [] })),
      ]);
      setRosterByClass((prev) => ({ ...prev, [csvModalClassId]: rosterRes.students }));
      setPreInvitesByClass((prev) => ({ ...prev, [csvModalClassId]: preRes.preInvites }));
      await onRefresh();
    } catch (err) {
      setCsvError(getLocalizedErrorMessage(err, t));
    } finally {
      setCsvImporting(false);
    }
  }

  async function handleRevokePreInvite(classId: string, preInvite: ClassStudentPreInvite) {
    const ok = await confirm({
      title: t.loop7.preInviteRevokeTitle,
      description: `${preInvite.displayName ? `${preInvite.displayName} (${preInvite.email})` : preInvite.email} — ${t.loop7.preInviteRevokeDesc}`,
      variant: "danger",
    });
    if (!ok) return;
    setRevokingPreInviteId(preInvite.id);
    setClassError(null);
    try {
      await revokeClassPreInvite(classId, preInvite.id);
      setPreInvitesByClass((prev) => ({
        ...prev,
        [classId]: (prev[classId] ?? []).filter((item) => item.id !== preInvite.id),
      }));
      setClassNotice(t.loop7.preInviteRevokeBtn);
    } catch (err) {
      setClassError(getLocalizedErrorMessage(err, t));
    } finally {
      setRevokingPreInviteId(null);
    }
  }

  async function handleOpenBatchParentLinks(
    classId: string,
    className: string,
    maxUsesOverride?: number,
  ) {
    const targetMaxUses = maxUsesOverride ?? batchParentMaxUses;
    setBatchParentModalClass({ classId, className });
    setBatchParentLoading(true);
    setBatchParentError(null);
    try {
      const res = await batchGenerateClassParentLinks(classId, targetMaxUses);
      setBatchParentData(res);
    } catch (err) {
      setBatchParentError(getLocalizedErrorMessage(err, t));
    } finally {
      setBatchParentLoading(false);
    }
  }

  async function handleCreateClass(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!newClassName.trim()) return;
    setCreatingClass(true);
    setClassNotice(null);
    setClassError(null);
    try {
      await createClass({
        className: newClassName.trim(),
        gradeLevel: newGradeLevel,
        subject: newSubject.trim() || undefined,
        academicYear: newAcademicYear.trim() || "2025-2026",
      });
      setNewClassName("");
      setNewSubject("");
      setClassNotice(t.teacher.classCreatedSuccess);
      await onRefresh();
    } catch (err) {
      setClassError(getLocalizedErrorMessage(err, t));
    } finally {
      setCreatingClass(false);
    }
  }

  async function handleRotateInviteCode(classId: string) {
    const ok = await confirm({
      title: t.confirm.rotateInviteCodeTitle,
      description: t.confirm.rotateInviteCodeDesc,
      variant: "danger",
    });
    if (!ok) return;
    setRotatingClassId(classId);
    setClassError(null);
    try {
      await rotateClassInviteCode(classId);
      await onRefresh();
    } catch (err) {
      setClassError(getLocalizedErrorMessage(err, t));
    } finally {
      setRotatingClassId(null);
    }
  }

  function handleCopyText(text: string, key: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
    }
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  }

  async function handleToggleClassRoster(classId: string) {
    const nextOpen = !expandedRosterClassIds[classId];
    setExpandedRosterClassIds((prev) => ({ ...prev, [classId]: nextOpen }));
    if (nextOpen && !rosterByClass[classId] && !rosterLoadingByClass[classId]) {
      setRosterLoadingByClass((prev) => ({ ...prev, [classId]: true }));
      try {
        const [res, preRes] = await Promise.all([
          listClassStudents(classId),
          listClassPreInvites(classId).catch(() => ({ preInvites: [] })),
        ]);
        setRosterByClass((prev) => ({ ...prev, [classId]: res.students }));
        setPreInvitesByClass((prev) => ({ ...prev, [classId]: preRes.preInvites }));
      } catch (err) {
        setClassError(getLocalizedErrorMessage(err, t));
      } finally {
        setRosterLoadingByClass((prev) => ({ ...prev, [classId]: false }));
      }
    }
  }

  async function handleToggleStudentParentCode(studentId: string) {
    if (activeCodeStudentId === studentId) {
      setActiveCodeStudentId(null);
      return;
    }
    setActiveCodeStudentId(studentId);
    if (!parentCodesByStudent[studentId]) {
      setCodeLoadingStudentId(studentId);
      try {
        const res = await listParentLinkCodes(studentId);
        setParentCodesByStudent((prev) => ({ ...prev, [studentId]: res.linkCodes }));
      } catch (err) {
        setClassError(getLocalizedErrorMessage(err, t));
      } finally {
        setCodeLoadingStudentId((prev) => (prev === studentId ? null : prev));
      }
    }
  }

  async function handleGenerateParentCode(studentId: string) {
    setGeneratingCodeStudentId(studentId);
    setClassError(null);
    try {
      const res = await createParentLinkCode(studentId);
      setParentCodesByStudent((prev) => ({
        ...prev,
        [studentId]: [res.linkCode, ...(prev[studentId] ?? [])],
      }));
    } catch (err) {
      setClassError(getLocalizedErrorMessage(err, t));
    } finally {
      setGeneratingCodeStudentId((prev) => (prev === studentId ? null : prev));
    }
  }

  function handleQuickNewAssignment() {
    setGradingSubtab("assignments");
    setCreateAssignmentSignal((n) => n + 1);
    onChangeTab?.("grading");
  }

  function handleOpenAssignmentGrading(assignmentId: string, studentId?: string) {
    setGradingTarget({ assignmentId, studentId });
    setGradingSubtab("assignments");
    onChangeTab?.("grading");
  }

  const handleConsumeInitialTarget = useCallback(() => {
    setGradingTarget(null);
  }, []);

  function handleCreateRemediationLesson(
    input: RemediationLessonContext | string,
    classId?: string,
  ) {
    const normalized: RemediationLessonContext =
      typeof input === "string"
        ? { topic: input, classId }
        : { ...input, classId: input.classId || classId };
    if (normalized.classId) {
      setSelectedClassId(normalized.classId);
    }
    setRemediationContext(normalized);
    onChangeTab?.("lesson-prep");
  }

  function handleConvertLessonPlanToAssignment(draft: LessonPlanToAssignmentDraft) {
    if (draft.targetClassId) {
      setSelectedClassId(draft.targetClassId);
    }
    setLessonPlanAssignmentDraft(draft);
    setGradingSubtab("assignments");
    onChangeTab?.("grading");
  }

  async function handleGoToParentLinkCode(classId: string, studentId: string) {
    setClassesSubtab("roster");
    onChangeTab?.("classes");
    if (classId) {
      setExpandedRosterClassIds((prev) => ({ ...prev, [classId]: true }));
      if (!rosterByClass[classId] && !rosterLoadingByClass[classId]) {
        setRosterLoadingByClass((prev) => ({ ...prev, [classId]: true }));
        try {
          const res = await listClassStudents(classId);
          setRosterByClass((prev) => ({ ...prev, [classId]: res.students }));
        } catch (err) {
          setClassError(getLocalizedErrorMessage(err, t));
        } finally {
          setRosterLoadingByClass((prev) => ({ ...prev, [classId]: false }));
        }
      }
    }
    if (activeCodeStudentId !== studentId) {
      await handleToggleStudentParentCode(studentId);
    }
  }

  const stageLabel = (stage: "elementary" | "middle" | "high") => t.stages[stage];

  const isOverview = activeTab === "overview";
  const showExpandedStats = isOverview ? overviewStatsExpanded : subtabStatsExpanded;
  const subpageTitle =
    activeTab === "textbooks"
      ? t.nav.teacher.textbooks
      : activeTab === "lesson-prep"
        ? t.nav.teacher.lessonPrep
        : activeTab === "classes"
          ? t.nav.teacher.classes
          : activeTab === "grading"
            ? gradingSubtab === "gradebook"
              ? t.teacher.gbTitle
              : t.nav.teacher.grading
            : activeTab === "admin"
              ? t.nav.teacher.admin
              : activeTab === "messages"
                ? t.nav.teacher.messages
                : activeTab === "recycle-bin"
                  ? t.nav.teacher.recycleBin
                  : t.teacher.welcomeTitle;

  return (
    <div className="space-y-4">
      {/* Header Banner (Calm Deep Ocean Blue on Overview) / Slim Focus Strip / Single-Line Neutral Context Header (Sub-Pages) */}
      {teacherFocusMode ? (
        <section
          data-testid="teacher-focus-strip"
          aria-label={locale === "en" ? "Focus Mode Strip" : "专注模式状态栏"}
          className="ll-paper print-hidden flex flex-wrap items-center justify-between gap-2 px-4 py-2"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <Stamp tone="blue">
              {locale === "en" ? "Focus Mode" : "专注模式"}
            </Stamp>
            <h1 className="truncate text-sm font-bold tracking-tight text-[var(--ll-ink)]">
              {subpageTitle}
            </h1>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="hidden text-xs text-[var(--ll-ink-muted)] sm:inline">
              {locale === "en" ? "Press Esc to exit" : "按 Esc 快速退出"}
            </span>
            <button
              type="button"
              data-testid="teacher-focus-exit-btn"
              onClick={exitTeacherFocusMode}
              className="ll-pressable inline-flex items-center gap-1.5 rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] px-2.5 py-1 text-xs font-semibold text-[var(--ll-ink)] hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
            >
              <Minimize2 className="h-3.5 w-3.5" />
              <span>{locale === "en" ? "Exit Focus" : "退出专注"}</span>
            </button>
          </div>
        </section>
      ) : isOverview ? (
        <section
          data-testid="teacher-overview-header"
          className="rounded-[var(--ll-radius-paper)] border border-[var(--teacher-hero-border)] bg-[var(--role-primary)] bg-[image:var(--teacher-hero-bg)] px-5 py-4 text-white shadow-[var(--ll-shadow-paper)]"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <h1 className="text-lg font-bold tracking-tight sm:text-xl">
                {t.teacher.welcomeTitle}
              </h1>
              <p className="mt-1 max-w-2xl text-xs text-white/95 sm:text-sm">
                {t.teacher.welcomeSubtitle}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                aria-expanded={overviewStatsExpanded}
                onClick={() => setOverviewStatsExpanded((prev) => !prev)}
                className="ll-pressable inline-flex items-center gap-1 rounded-xl border border-white/20 bg-black/20 px-3 py-1.5 text-xs font-medium text-white hover:bg-black/30"
              >
                {overviewStatsExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
                <span>
                  {overviewStatsExpanded ? t.teacher.collapseStatsBtn : t.teacher.expandStatsBtn}
                </span>
              </button>
              <SandboxWriteGuard hint={t.auth.sandboxReadOnlyCreateAssignmentHint}>
                <button
                  type="button"
                  data-testid="teacher-hero-new-assignment-btn"
                  disabled={isSandbox}
                  aria-disabled={isSandbox || undefined}
                  onClick={handleQuickNewAssignment}
                  className={
                    isSandbox
                      ? "pointer-events-none inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-black/20 px-3.5 py-1.5 text-xs font-semibold text-white/65 select-none"
                      : "ll-pressable inline-flex items-center gap-1.5 rounded-xl border border-[var(--ll-border)] bg-[var(--ll-paper)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ll-ink)] shadow-[var(--ll-shadow-card)] hover:bg-[var(--ll-paper-elevated)]"
                  }
                >
                  {isSandbox ? (
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  <span>{isSandbox ? `+ ${t.teacher.quickNewAssignmentBtn}` : t.teacher.quickNewAssignmentBtn}</span>
                </button>
              </SandboxWriteGuard>
            </div>
          </div>
          {overviewStatsExpanded ? (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard label={t.teacher.statClasses} value={String(dashboard.stats.primaryCount)} />
              <StatCard
                label={t.teacher.statAssignments}
                value={String(dashboard.stats.secondaryCount)}
              />
              <StatCard label={t.teacher.statAttendance} value={dashboard.stats.tertiaryValue} />
              <StatCard
                label={t.teacher.statAnnouncements}
                value={String(dashboard.stats.quaternaryCount)}
              />
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-medium text-white tabular-nums">
              <span className="rounded-full border border-white/15 bg-black/20 px-2.5 py-0.5">
                {t.teacher.statClasses} {dashboard.stats.primaryCount}
              </span>
              <span className="rounded-full border border-white/15 bg-black/20 px-2.5 py-0.5">
                {t.teacher.statAssignments} {dashboard.stats.secondaryCount}
              </span>
              <span className="rounded-full border border-white/15 bg-black/20 px-2.5 py-0.5">
                {t.teacher.statAttendance} {dashboard.stats.tertiaryValue}
              </span>
              <span className="rounded-full border border-white/15 bg-black/20 px-2.5 py-0.5">
                {t.teacher.statAnnouncements} {dashboard.stats.quaternaryCount}
              </span>
            </div>
          )}
        </section>
      ) : (
        <section
          data-testid="teacher-subpage-header"
          className="ll-paper px-4 py-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <h1 className="truncate text-sm font-bold tracking-tight text-[var(--ll-ink)] sm:text-base">
                {subpageTitle}
              </h1>
              {activeClassObj && (
                <Stamp tone="ink" className="hidden sm:inline-flex">
                  {pick(activeClassObj.className, activeClassObj.classNameEn)}
                </Stamp>
              )}
            </div>
            <div className="flex items-center gap-2">
              {supportsFocusMode && (
                <button
                  type="button"
                  data-testid="teacher-focus-mode-toggle"
                  onClick={toggleTeacherFocusMode}
                  className="ll-pressable inline-flex items-center gap-1.5 rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] px-2.5 py-1 text-xs font-medium text-[var(--ll-ink-soft)] hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span>{locale === "en" ? "Focus Mode" : "专注模式"}</span>
                </button>
              )}
              <button
                type="button"
                aria-expanded={subtabStatsExpanded}
                onClick={() => setSubtabStatsExpanded((prev) => !prev)}
                className="ll-pressable inline-flex items-center gap-1 rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] px-2.5 py-1 text-xs font-medium text-[var(--ll-ink-soft)] hover:bg-[var(--ll-paper-2)] hover:text-[var(--ll-ink)]"
              >
                {subtabStatsExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">
                  {subtabStatsExpanded ? t.teacher.collapseStatsBtn : t.teacher.expandStatsBtn}
                </span>
              </button>
            </div>
          </div>
          {showExpandedStats && (
            <div className="mt-2.5 grid grid-cols-2 gap-2.5 border-t border-[var(--ll-border-subtle)] pt-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] px-3 py-2">
                <p className="text-xs text-[var(--ll-ink-muted)]">{t.teacher.statClasses}</p>
                <p className="mt-0.5 text-base font-bold text-[var(--ll-ink)] tabular-nums">
                  {dashboard.stats.primaryCount}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] px-3 py-2">
                <p className="text-xs text-[var(--ll-ink-muted)]">{t.teacher.statAssignments}</p>
                <p className="mt-0.5 text-base font-bold text-[var(--ll-ink)] tabular-nums">
                  {dashboard.stats.secondaryCount}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] px-3 py-2">
                <p className="text-xs text-[var(--ll-ink-muted)]">{t.teacher.statAttendance}</p>
                <p className="mt-0.5 text-base font-bold text-[var(--ll-stamp-green)] tabular-nums">
                  {dashboard.stats.tertiaryValue}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] px-3 py-2">
                <p className="text-xs text-[var(--ll-ink-muted)]">{t.teacher.statAnnouncements}</p>
                <p className="mt-0.5 text-base font-bold text-[var(--ll-ink)] tabular-nums">
                  {dashboard.stats.quaternaryCount}
                </p>
              </div>
            </div>
          )}
        </section>
      )}

      <ErrorBoundary key={activeTab} onReset={() => void onRefresh()}>
      <div className="k12-tab-enter">
      {/* Overview */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          {/* In-Place Contextual AI Diagnosis & Action Strip at Overview Visual Focal Point */}
          <InlineContextualAgentBar
            slotId="teacher-overview-ai"
            role="teacher"
            title={
              locale === "en"
                ? "AI Class Diagnosis & Action Suggestions"
                : "原位 AI 学情诊断与教学行动建议"
            }
            subtitle={
              locale === "en"
                ? "Expand generative diagnostic cards and confirm HITL teaching actions right here"
                : "紧贴学情概览视觉重心，点击直接就地展开诊断卡片与一键确认待办"
            }
            actions={[
              {
                id: "diagnose-class",
                label: locale === "en" ? "Diagnose Weak Points" : "诊断班级薄弱点",
                prompt:
                  locale === "en"
                    ? "Analyze recent assignment submissions and attendance for my active class, highlight key weak points, and propose 3 actionable next steps."
                    : "请结合当前班级的作业提交与考勤数据，诊断学情薄弱点并给出 3 条今天最优先的教学行动建议。",
              },
              {
                id: "grading-priority",
                label: locale === "en" ? "Today's Grading Priorities" : "生成今日批改与催交待办",
                prompt:
                  locale === "en"
                    ? "List which pending assignments need immediate grading or gentle submission reminders today."
                    : "请梳理当前待批改与待提交作业清单，并给出温和的催交提醒与批改优先级建议。",
              },
              {
                id: "weekly-brief",
                label: locale === "en" ? "Draft Class Brief" : "生成班级学情简报",
                prompt:
                  locale === "en"
                    ? "Draft a concise weekly class learning summary suitable for sharing with parents."
                    : "请结合当前班级近期作业与出勤情况，生成一份适合发给家长的简洁班级学情简报。",
              },
            ]}
            testId="teacher-overview-inline-ai"
          />

          {dashboard.classes.length === 0 && (
            <section className="space-y-4 rounded-2xl border border-[var(--role-border)] bg-[var(--role-soft)]/70 p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--role-primary)] text-white">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                      {t.teacher.onboardingTitle}
                    </h2>
                    <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                      {t.teacher.onboardingSubtitle}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="teacher-empty-try-exam-btn"
                    onClick={handleQuickNewAssignment}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <ClipboardCheck className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                    <span>{t.teacher.onboardingTryExamBtn}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="teacher-empty-sample-data-btn"
                    onClick={() => setShowEmptySamplePreview((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      {showEmptySamplePreview
                        ? t.teacher.onboardingHideSampleBtn
                        : t.teacher.onboardingSampleDataBtn}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setClassesSubtab("roster");
                      onChangeTab?.("classes");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <span>{t.teacher.onboardingCreateClassCta}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {showEmptySamplePreview && (
                <div
                  data-testid="teacher-empty-sample-preview"
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4"
                >
                  <p className="text-xs font-semibold text-[var(--ink-primary)]">
                    {t.teacher.onboardingSamplePreviewTitle}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {t.teacher.onboardingSamplePreviewSubtitle}
                  </p>
                  <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                    <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3">
                      <p className="text-xs font-semibold text-[var(--ink-primary)]">
                        {locale === "en" ? "Grade 9 Class 3 · Mathematics" : "九年级（3）班 · 数学"}
                      </p>
                      <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                        {locale === "en"
                          ? "36 students · Unit 21 Quadratic Equations Quiz (100 pts, 5 auto-split questions)"
                          : "36 名学生 · 第 21 章一元二次方程单元测试（100 分，已自动拆分为 5 道结构化题目）"}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3">
                      <p className="text-xs font-semibold text-[var(--ink-primary)]">
                        {locale === "en"
                          ? "Photo Homework AI Grading Sample"
                          : "拍照作业视觉 AI 批改样例"}
                      </p>
                      <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                        {locale === "en"
                          ? "Handwritten derivation recognized · Rubric-aligned score 88/100 · Feedback ready"
                          : "已识别手写演算步骤 · 分项量规对齐 88/100 分 · 已生成错因诊断与鼓励评语"}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Today's Teacher Desk Sticky Notes: Immediate High-Frequency Actions */}
          <div
            data-testid="teacher-desk-sticky-row"
            className="grid gap-4 md:grid-cols-3"
          >
            <StickyNote
              color="yellow"
              title={
                <span className="flex items-center justify-between gap-2">
                  <span>{locale === "en" ? "Today's Grading Queue" : "今日待批改作业"}</span>
                  <Stamp tone={dashboard.assignments.length > 0 ? "amber" : "green"}>
                    {dashboard.assignments.length}
                  </Stamp>
                </span>
              }
            >
              <p className="text-xs text-[var(--ll-ink-soft)]">
                {dashboard.assignments.length > 0
                  ? locale === "en"
                    ? `${dashboard.assignments.length} active assignment(s) ready for review and red-pen feedback.`
                    : `当前有 ${dashboard.assignments.length} 项作业待查看或红笔批改，点击直达分屏批改台。`
                  : locale === "en"
                    ? "All caught up! Create a new assignment whenever ready."
                    : "暂无待批作业，随时可以布置新作业。"}
              </p>
              <button
                type="button"
                onClick={() => {
                  setGradingSubtab("assignments");
                  onChangeTab?.("grading");
                }}
                className="ll-pressable mt-2.5 inline-flex items-center gap-1 rounded-lg border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ll-ink)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
              >
                <ClipboardCheck className="h-3.5 w-3.5 text-[var(--ll-pen)]" />
                <span>{locale === "en" ? "Open Grading Studio" : "进入批改台"}</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </StickyNote>

            <StickyNote
              color="blue"
              title={
                <span className="flex items-center justify-between gap-2">
                  <span>{locale === "en" ? "Lesson Prep Sheet" : "活页备课桌"}</span>
                  <Stamp tone="blue">
                    {activeClassObj
                      ? formatGradeLevel(activeClassObj.gradeLevel, locale)
                      : locale === "en"
                        ? "Ready"
                        : "就绪"}
                  </Stamp>
                </span>
              }
            >
              <p className="text-xs text-[var(--ll-ink-soft)]">
                {activeClassObj
                  ? locale === "en"
                    ? `Active class: ${pick(activeClassObj.className, activeClassObj.classNameEn)}. Open your looseleaf lesson canvas.`
                    : `当前默认班级：${pick(activeClassObj.className, activeClassObj.classNameEn)}，快速打开活页教案纸。`
                  : locale === "en"
                    ? "Draft structured or rich-text lesson plans with AI slash commands."
                    : "支持活页教案富文本写作、划词 AI 润色与教材错题引用。"}
              </p>
              <button
                type="button"
                onClick={() => onChangeTab?.("lesson-prep")}
                className="ll-pressable mt-2.5 inline-flex items-center gap-1 rounded-lg border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ll-ink)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--ll-pen)]" />
                <span>{locale === "en" ? "Start Lesson Prep" : "开始今日备课"}</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </StickyNote>

            <StickyNote
              color="green"
              title={
                <span className="flex items-center justify-between gap-2">
                  <span>{locale === "en" ? "Classroom & Schedule" : "进班上课与课表"}</span>
                  <Stamp tone="green">{dashboard.stats.tertiaryValue}</Stamp>
                </span>
              }
            >
              <p className="text-xs text-[var(--ll-ink-soft)]">
                {locale === "en"
                  ? "Jump into today's timetable, roll-call attendance, or classroom praise toolkit."
                  : "快速查看本周课表、进班点名考勤或打开课堂点名表扬工具箱。"}
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setClassesSubtab("timetable");
                    onChangeTab?.("classes");
                  }}
                  className="ll-pressable inline-flex items-center gap-1 rounded-lg border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ll-ink)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                >
                  <CalendarClock className="h-3.5 w-3.5 text-[var(--ll-stamp-green)]" />
                  <span>{t.teacher.subtabTimetable}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setClassesSubtab("attendance");
                    onChangeTab?.("classes");
                  }}
                  className="ll-pressable inline-flex items-center gap-1 rounded-lg border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ll-ink)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                >
                  <Calendar className="h-3.5 w-3.5 text-[var(--ll-pen)]" />
                  <span>{t.teacher.subtabAttendance}</span>
                </button>
              </div>
            </StickyNote>
          </div>

          <div className="grid gap-6 xl:grid-cols-2">
            <IndexCard
              ribbon="pen"
              ruled={false}
              header={
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-[var(--ll-pen)]" />
                    <h2 className="text-sm font-semibold text-[var(--ll-ink)] sm:text-base">
                      {t.teacher.classesTitle}
                    </h2>
                  </div>
                  <Stamp tone="blue" className="tabular-nums">
                    {dashboard.classes.length}
                  </Stamp>
                </div>
              }
            >
              {dashboard.classes.length === 0 ? (
                <EmptyState
                  illustration="schedule"
                  compact
                  title={t.teacher.noClassesYet}
                  action={
                    <button
                      type="button"
                      onClick={() => {
                        setClassesSubtab("roster");
                        onChangeTab?.("classes");
                      }}
                      className="ll-pressable inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)]"
                    >
                      <PlusCircle className="h-3.5 w-3.5" />
                      <span>{t.teacher.onboardingCreateClassCta}</span>
                    </button>
                  }
                />
              ) : (
                <div className="space-y-2.5">
                  {(showAllOverviewClasses ? dashboard.classes : dashboard.classes.slice(0, 3)).map((cls) => {
                    const isDefault = cls.id === effectiveClassId;
                    return (
                      <button
                        key={cls.id}
                        type="button"
                        onClick={() => {
                          setSelectedClassId(cls.id);
                          setClassesSubtab("roster");
                          onChangeTab?.("classes");
                        }}
                        className={`ll-pressable flex w-full items-center justify-between rounded-xl border p-3 text-left ${
                          isDefault
                            ? "border-[var(--role-border)] bg-[var(--role-soft)]/70"
                            : "border-[var(--ll-border-subtle)] bg-[var(--ll-paper-note)] hover:border-[var(--role-border)] hover:bg-[var(--ll-paper-elevated)]"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Stamp tone={isDefault ? "blue" : "ink"}>
                              {stageLabel(cls.stage)}
                            </Stamp>
                            <span className="truncate text-sm font-semibold text-[var(--ll-ink)]">
                              {pick(cls.className, cls.classNameEn)}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-[var(--ll-ink-muted)]">{cls.academicYear}</p>
                        </div>
                        <span className="shrink-0 text-xs font-semibold text-[var(--ll-ink-soft)] tabular-nums">
                          {cls.studentCount} {t.common.studentsUnit}
                        </span>
                      </button>
                    );
                  })}
                  {dashboard.classes.length > 3 && (
                    <button
                      type="button"
                      onClick={() => setShowAllOverviewClasses((v) => !v)}
                      className="ll-pressable w-full rounded-xl border border-[var(--ll-border)] bg-[var(--ll-paper-pad)] py-1.5 text-xs font-medium text-[var(--ll-ink-soft)] hover:bg-[var(--ll-paper-2)] hover:text-[var(--ll-ink)]"
                    >
                      {showAllOverviewClasses
                        ? locale === "en"
                          ? "Show fewer classes"
                          : "收起部分班级"
                        : locale === "en"
                          ? `Show all ${dashboard.classes.length} classes`
                          : `展开全部 ${dashboard.classes.length} 个班级`}
                    </button>
                  )}
                </div>
              )}
            </IndexCard>

            <Paper variant="ruled" elevation="card" className="p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ClipboardCheck className="h-4 w-4 text-[var(--ll-accent)]" />
                  <h2 className="text-sm font-semibold text-[var(--ll-ink)] sm:text-base">
                    {t.teacher.gradingTitle}
                  </h2>
                </div>
                <Stamp tone="amber" className="tabular-nums">
                  {dashboard.assignments.length}
                </Stamp>
              </div>
              {dashboard.assignments.length === 0 ? (
                <EmptyState
                  illustration="assignments"
                  compact
                  title={t.teacher.noAssignmentsYet}
                  action={
                    <button
                      type="button"
                      onClick={handleQuickNewAssignment}
                      className="ll-pressable inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3.5 py-2 text-xs font-semibold text-[var(--role-soft-ink)] hover:opacity-90"
                    >
                      <span>{t.teacher.onboardingCreateAssignmentCta}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  }
                />
              ) : (
                <div className="space-y-2.5">
                  {dashboard.assignments.map((asg) => (
                    <button
                      key={asg.id}
                      type="button"
                      onClick={() => handleOpenAssignmentGrading(asg.id)}
                      className="ll-pressable w-full rounded-xl border border-[var(--ll-border)] bg-[var(--ll-paper-elevated)]/95 p-3.5 text-left hover:border-[var(--role-border)] hover:bg-[var(--role-soft)]/45"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[var(--ll-ink)]">
                            {pick(asg.titleZh, asg.titleEn)}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-[var(--ll-ink-muted)]">
                            {pick(asg.courseNameZh, asg.courseNameEn)}
                          </p>
                        </div>
                        {(() => {
                          const submitted = asg.submittedCount ?? 0;
                          const total = asg.totalStudents ?? 0;
                          return (
                            <span
                              data-testid="assignment-submission-badge"
                              className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums ${getSubmissionProgressClasses(submitted, total)}`}
                            >
                              {t.teacher.submittedProgress}: {submitted}/{total}
                            </span>
                          );
                        })()}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </Paper>
          </div>
        </div>
      )}

      {/* Textbooks & Regional Curriculum Library */}
      {activeTab === "textbooks" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <TextbookLibraryPanel
            role="teacher"
            currentUserId={dashboard.currentUser.id}
            aiSettings={aiSettings}
            classes={dashboard.classes}
            onPrepLesson={(payload) => {
              setLessonPrepLaunchContext(payload);
              onChangeTab?.("lesson-prep");
            }}
            onAssignFromChapter={(payload) => {
              setAssignmentLaunchContext(payload);
              if (payload.classId) setSelectedClassId(payload.classId);
              setGradingSubtab("assignments");
              onChangeTab?.("grading");
            }}
          />
        </Suspense>
      )}

      {/* AI Lesson Prep Studio & Assistant */}
      {activeTab === "lesson-prep" && (
        <div className="space-y-4">
          <Suspense fallback={<CardListSkeleton count={3} />}>
            <LessonPrepStudio
              classes={dashboard.classes}
              materials={dashboard.materials}
              aiSettings={aiSettings}
              onSaveAISettings={onSaveAISettings}
              onOpenAIModal={onOpenAIModal}
              currentUserId={dashboard.currentUser.id}
              schoolId={dashboard.school.id}
              onRefreshDashboard={onRefresh}
              launchContext={lessonPrepLaunchContext}
              onConsumeLaunchContext={() => setLessonPrepLaunchContext(null)}
              selectedClassId={selectedClassId}
              onSelectClassId={setSelectedClassId}
              remediationContext={remediationContext}
              onConsumeRemediationContext={() => setRemediationContext(null)}
              onConvertToAssignment={handleConvertLessonPlanToAssignment}
            />
          </Suspense>
        </div>
      )}

      {/* Classes, Attendance & Timetable */}
      {activeTab === "classes" && (
        <div className="space-y-3">
          <InlineContextualAgentBar
            slotId="teacher-classes-ai"
            role="teacher"
            compact
            title={
              locale === "en"
                ? "Class Management AI Assistant"
                : "班级管理原位 AI 助手"
            }
            subtitle={
              locale === "en"
                ? "Draft class notices, summarize attendance trends, or plan parent outreach in place"
                : "就地起草班级通知、总结考勤与花名册状态，并支持一键确认执行"
            }
            actions={[
              {
                id: "class-notice",
                label: locale === "en" ? "Draft Class Notice" : "AI 起草班级通知",
                prompt:
                  locale === "en"
                    ? "Draft a clear, warm class announcement for parents covering upcoming schedule and study reminders."
                    : "请为当前班级起草一条清晰温和的班级通知，涵盖近期安排与家校配合提醒。",
              },
              {
                id: "attendance-review",
                label: locale === "en" ? "Attendance & Care Summary" : "考勤与关注学生简报",
                prompt:
                  locale === "en"
                    ? "Summarize recent class attendance and highlight students who may need a supportive check-in."
                    : "请汇总当前班级近期考勤情况，并指出需要温和关注跟进的学生与建议。",
              },
            ]}
            testId="teacher-classes-inline-ai"
          />

          {/* Sub-tab Switcher (Looseleaf Folder Tabs) */}
          <div className="ll-paper-pad inline-flex flex-wrap gap-1 rounded-xl border p-1 shadow-[var(--ll-shadow-card)]">
            <FolderTab
              active={classesSubtab === "roster"}
              icon={<Users className="h-3.5 w-3.5" />}
              onClick={() => setClassesSubtab("roster")}
            >
              {t.teacher.subtabClassesRoster}
            </FolderTab>
            <FolderTab
              active={classesSubtab === "attendance"}
              icon={<Calendar className="h-3.5 w-3.5" />}
              onClick={() => setClassesSubtab("attendance")}
              onMouseEnter={() => void loadAttendanceTimetablePanel()}
              onFocus={() => void loadAttendanceTimetablePanel()}
            >
              {t.teacher.subtabAttendance}
            </FolderTab>
            <FolderTab
              active={classesSubtab === "timetable"}
              icon={<CalendarClock className="h-3.5 w-3.5" />}
              onClick={() => setClassesSubtab("timetable")}
              onMouseEnter={() => void loadAttendanceTimetablePanel()}
              onFocus={() => void loadAttendanceTimetablePanel()}
            >
              {t.teacher.subtabTimetable}
            </FolderTab>
          </div>

          {classesSubtab === "roster" && (() => {
            const hasActiveClasses = dashboard.classes.length > 0;
            const showCreateClassForm = createClassExpanded || !hasActiveClasses;
            return (
            <div className="space-y-6">
              {/* Collapsible Create Class Form (default collapsed when active classes exist) */}
              {showCreateClassForm && (
              <section
                data-testid="create-class-form-panel"
                className="min-w-0 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs"
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <PlusCircle className="h-5 w-5 text-[var(--role-primary)]" />
                    <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                      {t.teacher.createClassTitle}
                    </h2>
                  </div>
                  {hasActiveClasses && (
                    <button
                      type="button"
                      onClick={() => setCreateClassExpanded(false)}
                      aria-label={t.common.closeDialog}
                      className="rounded-lg p-1 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <form
                  onSubmit={handleCreateClass}
                  className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
                >
                  <div className="min-w-0 lg:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.classNameLabel}
                    </label>
                    <input
                      type="text"
                      required
                      value={newClassName}
                      onChange={(e) => setNewClassName(e.target.value)}
                      placeholder={t.teacher.classNamePlaceholder}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.gradeLevelLabel}
                    </label>
                    <select
                      value={newGradeLevel}
                      onChange={(e) => setNewGradeLevel(Number(e.target.value))}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
                    >
                      {Array.from({ length: 12 }, (_, idx) => idx + 1).map((g) => (
                        <option key={g} value={g}>
                          {formatGradeLevel(g, locale)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.subjectLabel}
                    </label>
                    <input
                      type="text"
                      value={newSubject}
                      onChange={(e) => setNewSubject(e.target.value)}
                      placeholder={t.teacher.subjectPlaceholder}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.academicYearLabel}
                    </label>
                    <input
                      type="text"
                      value={newAcademicYear}
                      onChange={(e) => setNewAcademicYear(e.target.value)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2 lg:col-span-5">
                    <div>
                      {classNotice && (
                        <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                          <CheckCircle2 className="h-4 w-4" />
                          {classNotice}
                        </p>
                      )}
                      {classError && (
                        <p className="text-xs font-medium text-rose-600">{classError}</p>
                      )}
                    </div>
                    <button
                      type="submit"
                      disabled={creatingClass || !newClassName.trim()}
                      className="rounded-xl bg-[var(--role-primary)] px-4 py-2 text-sm font-medium text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                    >
                      {creatingClass ? t.teacher.creatingClass : t.teacher.createClassButton}
                    </button>
                  </div>
                </form>
              </section>
              )}

              {/* Managed Classes Grid with Expandable Student Roster & Parent Link Codes */}
              <section className="k12-card-surface min-w-0 rounded-2xl p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                      {t.teacher.classesTitle}
                    </h2>
                    {lifecycleNotice && (
                      <p className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--tone-success-ink)]">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>{lifecycleNotice}</span>
                      </p>
                    )}
                    {lifecycleError && (
                      <p className="mt-1 text-xs font-medium text-[var(--tone-danger-ink)]">{lifecycleError}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {hasActiveClasses && (
                      <button
                        type="button"
                        data-testid="toggle-create-class-btn"
                        aria-expanded={showCreateClassForm}
                        onClick={() => setCreateClassExpanded((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90"
                      >
                        <PlusCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {showCreateClassForm
                            ? locale === "zh-CN"
                              ? "收起建班表单"
                              : "Hide Form"
                            : t.teacher.createClassTitle}
                        </span>
                      </button>
                    )}
                    <div
                      role="tablist"
                      aria-label={locale === "zh-CN" ? "班级状态筛选" : "Class status filter"}
                      className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-1 text-xs"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={classStatusFilter === "active"}
                        onClick={() => setClassStatusFilter("active")}
                        className={`rounded-lg px-3 py-1.5 font-medium transition ${
                          classStatusFilter === "active"
                            ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {locale === "zh-CN" ? `活跃班级 (${dashboard.classes.length})` : `Active (${dashboard.classes.length})`}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={classStatusFilter === "archived"}
                        onClick={() => setClassStatusFilter("archived")}
                        className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-medium transition ${
                          classStatusFilter === "archived"
                            ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        <Archive className="h-3.5 w-3.5" />
                        <span>
                          {locale === "zh-CN" ? "已归档班级" : "Archived"}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
                {classStatusFilter === "archived" && loadingArchivedClasses ? (
                  <CardListSkeleton count={2} className="py-2" />
                ) : displayedClasses.length === 0 ? (
                  <p className="text-sm text-[var(--ink-muted)]">
                    {classStatusFilter === "archived"
                      ? locale === "zh-CN"
                        ? "暂无已归档班级。"
                        : "No archived classes."
                      : t.teacher.noClassesYet}
                  </p>
                ) : (
                  <div className="grid gap-4 xl:grid-cols-2">
                    {displayedClasses.map((cls) => {
                      const isArchived = Boolean(cls.archivedAt);
                      const canManage = canManageClassLifecycle(
                        cls,
                        dashboard.currentUser.id,
                        isAdmin,
                      );
                      const collabCount = cls.teachers?.length ?? 0;
                      const isRosterOpen = Boolean(expandedRosterClassIds[cls.id]);
                      const roster = rosterByClass[cls.id] ?? [];
                      const isRosterLoading = Boolean(rosterLoadingByClass[cls.id]);
                      const searchQuery = (rosterSearchByClass[cls.id] ?? "").trim().toLowerCase();
                      const filteredRoster = searchQuery
                        ? roster.filter((stu) => {
                            const name = pick(stu.displayName, stu.displayNameEn).toLowerCase();
                            return (
                              name.includes(searchQuery) ||
                              stu.displayName.toLowerCase().includes(searchQuery) ||
                              stu.email.toLowerCase().includes(searchQuery)
                            );
                          })
                        : roster;

                      return (
                        <div
                          key={cls.id}
                          className={`min-w-0 space-y-2.5 rounded-xl border p-4 transition ${
                            isArchived
                              ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]"
                              : "border-[var(--surface-border)] bg-[var(--surface-muted)]/60"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-full bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--role-soft-ink)]">
                                  {stageLabel(cls.stage)} · {formatGradeLevel(cls.gradeLevel, locale)}
                                </span>
                                {cls.subject && (
                                  <span className="rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-xs text-[var(--ink-secondary)]">
                                    {cls.subject}
                                  </span>
                                )}
                                {cls.myRole && (
                                  <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                                    {roleBadgeLabel(cls.myRole, locale)}
                                  </span>
                                )}
                                {collabCount > 1 && (
                                  <span className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-medium text-[var(--role-soft-ink)] tabular-nums">
                                    {locale === "zh-CN" ? `${collabCount} 位协同教师` : `${collabCount} teachers`}
                                  </span>
                                )}
                              </div>
                              <p className="mt-1.5 font-semibold text-[var(--ink-primary)]">
                                {pick(cls.className, cls.classNameEn)}
                              </p>
                              <p className="text-xs text-[var(--ink-muted)]">{cls.academicYear}</p>
                            </div>
                            <span className="shrink-0 text-sm font-semibold text-[var(--ink-secondary)] tabular-nums">
                              {cls.studentCount} {t.common.studentsUnit}
                            </span>
                          </div>

                          {isArchived && (
                            <div
                              role="status"
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
                            >
                              <span className="inline-flex items-center gap-1.5 font-medium">
                                <Archive className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                                <span>
                                  {locale === "zh-CN"
                                    ? "已归档 · 历史数据只读保留，已停用邀请码入班"
                                    : "Archived · Read-only history; invite enrollment disabled"}
                                </span>
                              </span>
                              {canManage && (
                                <button
                                  type="button"
                                  disabled={restoringClassId === cls.id}
                                  onClick={() => void handleRestoreClass(cls)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                                >
                                  <ArchiveRestore className="h-3.5 w-3.5" />
                                  <span>
                                    {restoringClassId === cls.id
                                      ? locale === "zh-CN"
                                        ? "恢复中..."
                                        : "Restoring..."
                                      : locale === "zh-CN"
                                        ? "恢复班级"
                                        : "Restore"}
                                  </span>
                                </button>
                              )}
                            </div>
                          )}

                          {/* Class Lifecycle & Collaborator Action Toolbar */}
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <button
                              type="button"
                              onClick={() => setCollabClassTarget(cls)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                            >
                              <UserCog className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                              <span>{locale === "zh-CN" ? "协作者" : "Collaborators"}</span>
                            </button>
                            {!isArchived && canManage && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setEditClassTarget(cls)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                                >
                                  <Pencil className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                                  <span>{locale === "zh-CN" ? "编辑" : "Edit"}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPromoteClassTarget(cls)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 font-medium text-[var(--role-soft-ink)] hover:opacity-90"
                                >
                                  <ArrowUpRight className="h-3.5 w-3.5" />
                                  <span>{locale === "zh-CN" ? "一键升班" : "Promote"}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={archivingClassId === cls.id}
                                  onClick={() => void handleArchiveClass(cls)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 font-medium text-[var(--ink-secondary)] transition hover:border-[var(--tone-warning-border)] hover:bg-[var(--tone-warning-bg)] hover:text-[var(--tone-warning-ink)] disabled:opacity-50"
                                >
                                  <Archive className="h-3.5 w-3.5" />
                                  <span>
                                    {archivingClassId === cls.id
                                      ? locale === "zh-CN"
                                        ? "归档中..."
                                        : "Archiving..."
                                      : locale === "zh-CN"
                                        ? "归档"
                                        : "Archive"}
                                  </span>
                                </button>
                              </>
                            )}
                          </div>

                          {!isArchived && cls.inviteCode && (
                            <div className="space-y-2 border-t border-[var(--surface-border-subtle)] pt-2.5 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="text-[var(--ink-muted)]">{t.teacher.inviteCodeLabel}:</span>
                                  <code className="rounded bg-[var(--role-soft)] px-2 py-0.5 font-mono font-bold text-[var(--role-soft-ink)]">
                                    {cls.inviteCode}
                                  </code>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleCopyText(cls.inviteCode!, `class-${cls.id}`)
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                                  >
                                    <Copy className="h-3 w-3" />
                                    <span>
                                      {copiedKey === `class-${cls.id}`
                                        ? t.teacher.copied
                                        : t.teacher.copyCode}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleCopyText(
                                        buildJoinLink(cls.inviteCode!),
                                        `link-${cls.id}`,
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                                  >
                                    <Link2 className="h-3 w-3" />
                                    <span>
                                      {copiedKey === `link-${cls.id}`
                                        ? t.loop7.joinLinkCopied
                                        : t.loop7.copyJoinLink}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setQrModalClass({
                                        classId: cls.id,
                                        className: pick(cls.className, cls.classNameEn),
                                        code: cls.inviteCode!,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-[var(--role-soft-ink)] hover:opacity-90"
                                  >
                                    <QrCode className="h-3 w-3" />
                                    <span>{t.loop7.showQrBtn}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleToggleInviteSettings(cls.id)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                                    title={t.loop7.inviteSettingsBtn}
                                  >
                                    <Settings2 className="h-3 w-3" />
                                    <span>{t.loop7.inviteSettingsBtn}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={rotatingClassId === cls.id}
                                    onClick={() => void handleRotateInviteCode(cls.id)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-[var(--role-soft-ink)] hover:opacity-90 disabled:opacity-50"
                                  >
                                    <RefreshCw
                                      className={`h-3 w-3 ${rotatingClassId === cls.id ? "animate-spin" : ""}`}
                                    />
                                    <span>
                                      {rotatingClassId === cls.id
                                        ? t.teacher.rotatingCode
                                        : t.teacher.rotateCode}
                                    </span>
                                  </button>
                                </div>
                              </div>
                              {inviteSettingsClassId === cls.id && (
                                <div className="space-y-2 border-t border-[var(--surface-border-subtle)] pt-2">
                                  {loadingInviteSettings ? (
                                    <div className="flex items-center gap-2 py-2 text-xs text-[var(--ink-muted)]">
                                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--role-primary)]" />
                                      <span>{t.loop7.inviteSettingsLoading}</span>
                                    </div>
                                  ) : (
                                    <>
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)]">
                                          <input
                                            type="checkbox"
                                            checked={inviteActiveInput}
                                            onChange={(e) => setInviteActiveInput(e.target.checked)}
                                            className="h-3.5 w-3.5 rounded border-[var(--surface-border)] text-[var(--role-primary)]"
                                          />
                                          <span>{t.loop7.inviteActiveLabel}</span>
                                        </label>
                                        {inviteUseCount !== null && (
                                          <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
                                            {t.loop7.inviteUseCountLabel.replace("{count}", String(inviteUseCount))}
                                          </span>
                                        )}
                                      </div>
                                      <div className="grid gap-2 sm:grid-cols-2">
                                        <div>
                                          <label className="mb-0.5 block text-xs text-[var(--ink-muted)]">
                                            {t.loop7.inviteMaxUsesLabel}
                                          </label>
                                          <input
                                            type="number"
                                            min={1}
                                            max={500}
                                            value={inviteMaxUsesInput}
                                            onChange={(e) => setInviteMaxUsesInput(e.target.value)}
                                            placeholder={t.loop7.inviteMaxUsesPlaceholder}
                                            className="w-full rounded-lg border border-[var(--surface-border)] px-2.5 py-1 text-xs"
                                          />
                                        </div>
                                        <div>
                                          <label className="mb-0.5 block text-xs text-[var(--ink-muted)]">
                                            {t.loop7.inviteExpiresAtLabel}
                                          </label>
                                          <input
                                            type="datetime-local"
                                            value={inviteExpiresAtInput}
                                            onChange={(e) => setInviteExpiresAtInput(e.target.value)}
                                            className="w-full rounded-lg border border-[var(--surface-border)] px-2.5 py-1 text-xs"
                                          />
                                        </div>
                                      </div>
                                    </>
                                  )}
                                  <div className="flex justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setInviteSettingsClassId(null)}
                                      className="rounded-lg border border-[var(--surface-border)] px-2.5 py-1 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                                    >
                                      {t.confirm.cancel}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={savingInviteSettings || loadingInviteSettings}
                                      onClick={() => void handleSaveInviteSettings(cls.id)}
                                      className="rounded-lg bg-[var(--role-primary)] px-3 py-1 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                                    >
                                      {t.loop7.inviteSaveSettings}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Expandable Student Roster Toggle */}
                          <div className="border-t border-[var(--surface-border)] pt-2">
                            <button
                              type="button"
                              onClick={() => void handleToggleClassRoster(cls.id)}
                              className="inline-flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)]/70"
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <Users className="h-3.5 w-3.5" />
                                <span>{t.teacher.rosterToggleBtn}</span>
                                <span className="rounded-full bg-[var(--role-soft)] px-1.5 py-0.5 text-xs font-bold text-[var(--role-soft-ink)] tabular-nums">
                                  {cls.studentCount}
                                </span>
                              </span>
                              {isRosterOpen ? (
                                <ChevronUp className="h-4 w-4" />
                              ) : (
                                <ChevronDown className="h-4 w-4" />
                              )}
                            </button>

                            {isRosterOpen && (
                              <div className="mt-2 space-y-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <div className="relative flex-1 min-w-[160px]">
                                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                                    <input
                                      type="text"
                                      value={rosterSearchByClass[cls.id] ?? ""}
                                      onChange={(e) =>
                                        setRosterSearchByClass((prev) => ({
                                          ...prev,
                                          [cls.id]: e.target.value,
                                        }))
                                      }
                                      placeholder={t.teacher.rosterSearchPlaceholder}
                                      className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] py-1.5 pr-3 pl-8 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    disabled={isArchived}
                                    onClick={() => {
                                      setCsvModalClassId(cls.id);
                                      setCsvText("");
                                      setCsvFileName(null);
                                      setCsvParsedPreview(null);
                                      setCsvResult(null);
                                      setCsvError(null);
                                      setCsvErrorExpanded(false);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--role-soft-ink)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                                  >
                                    <Upload className="h-3.5 w-3.5" />
                                    <span>{t.loop7.csvImportBtn}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={exportingClassId === cls.id}
                                    onClick={() => void handleExportRosterCsv(cls)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                    <span>
                                      {exportingClassId === cls.id
                                        ? locale === "zh-CN"
                                          ? "导出中..."
                                          : "Exporting..."
                                        : locale === "zh-CN"
                                          ? "导出 CSV"
                                          : "Export CSV"}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleOpenBatchParentLinks(
                                        cls.id,
                                        pick(cls.className, cls.classNameEn),
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                                  >
                                    <Printer className="h-3.5 w-3.5" />
                                    <span>{t.loop7.batchParentInvitesBtn}</span>
                                  </button>
                                </div>

                                {isRosterLoading ? (
                                  <CardListSkeleton count={3} className="py-2" />
                                ) : (
                                  <ContentFadeIn className="space-y-3">
                                  {filteredRoster.length === 0 ? (
                                  <p className="py-3 text-center text-xs text-[var(--ink-muted)]">
                                    {t.teacher.rosterEmpty}
                                  </p>
                                ) : (
                                  <div className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
                                    {filteredRoster.map((stu) => {
                                      const studentName = pick(stu.displayName, stu.displayNameEn);
                                      const isCodeOpen = activeCodeStudentId === stu.studentId;
                                      const codes = parentCodesByStudent[stu.studentId] ?? [];
                                      const activeCode = codes.find((c) => !c.isUsed);
                                      const isCodeLoading = codeLoadingStudentId === stu.studentId;
                                      const isGenerating =
                                        generatingCodeStudentId === stu.studentId;

                                      return (
                                        <div
                                          key={stu.studentId}
                                          className="rounded-lg border border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/70 p-2.5"
                                        >
                                          <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="min-w-0">
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setRosterProfile360Target({
                                                    classId: cls.id,
                                                    studentId: stu.studentId,
                                                  })
                                                }
                                                className="inline-flex items-center gap-1 truncate text-left text-xs font-semibold text-[var(--ink-primary)] hover:text-[var(--role-primary)] hover:underline"
                                                title={
                                                  locale === "zh-CN"
                                                    ? "查看学生 360° 档案"
                                                    : "Open 360° student profile"
                                                }
                                              >
                                                <User className="h-3 w-3 shrink-0 text-[var(--role-primary)]" />
                                                <span className="truncate">{studentName}</span>
                                              </button>
                                              <p className="truncate text-xs text-[var(--ink-muted)]">
                                                {stu.email}
                                              </p>
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  void handleToggleStudentParentCode(stu.studentId)
                                                }
                                                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition ${
                                                  isCodeOpen
                                                    ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                                    : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                                                }`}
                                              >
                                                <KeyRound className="h-3 w-3" />
                                                <span>{t.teacher.rosterParentCodeBtn}</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setResetPasswordTarget({
                                                    studentId: stu.studentId,
                                                    displayName: stu.displayName,
                                                    displayNameEn: stu.displayNameEn,
                                                    email: stu.email,
                                                  })
                                                }
                                                className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50/70 px-2 py-1 text-xs font-medium text-amber-800 transition hover:bg-amber-100"
                                              >
                                                <KeyRound className="h-3 w-3" />
                                                <span>{t.teacher.rosterResetPasswordBtn}</span>
                                              </button>
                                              <button
                                                type="button"
                                                disabled={
                                                  isArchived ||
                                                  removingStudentKey ===
                                                    `${cls.id}:${stu.studentId}`
                                                }
                                                onClick={() =>
                                                  void handleRemoveStudent(
                                                    cls.id,
                                                    stu.studentId,
                                                    studentName,
                                                  )
                                                }
                                                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-45"
                                              >
                                                <UserMinus className="h-3 w-3" />
                                                <span>{t.loop7.removeStudentBtn}</span>
                                              </button>
                                            </div>
                                          </div>

                                          {isCodeOpen && (
                                            <div className="mt-2 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] p-2.5 text-xs">
                                              {isCodeLoading ? (
                                                <div className="space-y-1.5 py-1" aria-busy="true">
                                                  <Skeleton className="h-4 w-28" />
                                                  <Skeleton className="h-3 w-40" />
                                                </div>
                                              ) : activeCode ? (
                                                <div className="space-y-2">
                                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                      <code className="rounded bg-[var(--role-soft)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--role-soft-ink)]">
                                                        {activeCode.code}
                                                      </code>
                                                      {typeof activeCode.maxUses === "number" &&
                                                        activeCode.maxUses > 1 && (
                                                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 tabular-nums">
                                                            {t.loop7.batchParentRemainingLabel
                                                              .replace(
                                                                "{remaining}",
                                                                String(
                                                                  activeCode.remainingUses ??
                                                                    Math.max(0, activeCode.maxUses - (activeCode.useCount ?? 0)),
                                                                ),
                                                              )
                                                              .replace(
                                                                "{max}",
                                                                String(activeCode.maxUses),
                                                              )}
                                                          </span>
                                                        )}
                                                      <span className="text-xs text-[var(--ink-muted)]">
                                                        {formatLocalDateTime(
                                                          activeCode.expiresAt,
                                                          locale,
                                                        )}
                                                      </span>
                                                    </div>
                                                    <button
                                                      type="button"
                                                      disabled={isGenerating}
                                                      onClick={() =>
                                                        void handleGenerateParentCode(stu.studentId)
                                                      }
                                                      className="inline-flex items-center gap-1 rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-medium text-[var(--role-soft-ink)] hover:opacity-90 disabled:opacity-50"
                                                    >
                                                      <RefreshCw
                                                        className={`h-3 w-3 ${isGenerating ? "animate-spin" : ""}`}
                                                      />
                                                      <span>{t.teacher.rosterGenerateCodeBtn}</span>
                                                    </button>
                                                  </div>
                                                  <div className="flex flex-wrap items-center gap-1.5">
                                                    <button
                                                      type="button"
                                                      onClick={() =>
                                                        handleCopyText(
                                                          activeCode.code,
                                                          `pcode-${stu.studentId}`,
                                                        )
                                                      }
                                                      className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] px-2 py-1 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                                                    >
                                                      <Copy className="h-3 w-3" />
                                                      <span>
                                                        {copiedKey === `pcode-${stu.studentId}`
                                                          ? t.teacher.copied
                                                          : t.teacher.copyCode}
                                                      </span>
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        const inviteText =
                                                          t.teacher.rosterInviteTemplate
                                                            .replace("{student}", studentName)
                                                            .replace("{code}", activeCode.code);
                                                        handleCopyText(
                                                          inviteText,
                                                          `pinvite-${stu.studentId}`,
                                                        );
                                                      }}
                                                      className="inline-flex items-center gap-1 rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-xs font-medium text-[var(--role-soft-ink)] hover:opacity-90"
                                                    >
                                                      <Copy className="h-3 w-3" />
                                                      <span>
                                                        {copiedKey === `pinvite-${stu.studentId}`
                                                          ? t.teacher.copied
                                                          : t.teacher.rosterCopyInviteBtn}
                                                      </span>
                                                    </button>
                                                  </div>
                                                </div>
                                              ) : (
                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                  <span className="text-[var(--ink-muted)]">
                                                    {t.teacher.rosterNoActiveCode}
                                                  </span>
                                                  <button
                                                    type="button"
                                                    disabled={isGenerating}
                                                    onClick={() =>
                                                      void handleGenerateParentCode(stu.studentId)
                                                    }
                                                    className="inline-flex items-center gap-1 rounded-md bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                                                  >
                                                    {isGenerating && (
                                                      <Loader2 className="h-3 w-3 animate-spin" />
                                                    )}
                                                    <span>{t.teacher.rosterGenerateCodeBtn}</span>
                                                  </button>
                                                </div>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}

                                {(preInvitesByClass[cls.id]?.length ?? 0) > 0 && (
                                  <div className="space-y-2 border-t border-[var(--surface-border)] pt-2.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                                        <Clock className="h-3.5 w-3.5" />
                                        <span>{t.loop7.preInvitesTitle}</span>
                                        <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-xs font-bold text-amber-800 tabular-nums">
                                          {preInvitesByClass[cls.id].length}
                                        </span>
                                      </div>
                                    </div>
                                    <p className="text-xs text-[var(--ink-muted)]">
                                      {t.loop7.preInvitesEmpty}
                                    </p>
                                    <div className="space-y-1.5">
                                      {preInvitesByClass[cls.id].map((item) => (
                                        <div
                                          key={item.id}
                                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200/70 bg-amber-50/40 px-2.5 py-2 text-xs"
                                        >
                                          <div className="min-w-0">
                                            <p className="truncate font-semibold text-[var(--ink-primary)]">
                                              {item.displayName || item.email}
                                            </p>
                                            <p className="truncate text-xs text-[var(--ink-muted)]">
                                              {item.email}
                                            </p>
                                          </div>
                                          <div className="flex items-center gap-1.5">
                                            <button
                                              type="button"
                                              onClick={() => {
                                                const link = cls.inviteCode
                                                  ? buildJoinLink(cls.inviteCode)
                                                  : typeof window !== "undefined"
                                                    ? window.location.origin
                                                    : "";
                                                const reminder = t.loop7.preInviteReminderTemplate
                                                  .replace(
                                                    "{className}",
                                                    pick(cls.className, cls.classNameEn),
                                                  )
                                                  .replace("{email}", item.email)
                                                  .replace("{link}", link);
                                                handleCopyText(reminder, `pre-${item.id}`);
                                              }}
                                              className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                                            >
                                              <Copy className="h-3 w-3" />
                                              <span>
                                                {copiedKey === `pre-${item.id}`
                                                  ? t.teacher.copied
                                                  : t.loop7.preInviteCopyReminder}
                                              </span>
                                            </button>
                                            <button
                                              type="button"
                                              disabled={revokingPreInviteId === item.id}
                                              onClick={() => void handleRevokePreInvite(cls.id, item)}
                                              className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                            >
                                              <Trash2 className="h-3 w-3" />
                                              <span>{t.loop7.preInviteRevokeBtn}</span>
                                            </button>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}
                                </ContentFadeIn>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
            );
          })()}

          {classesSubtab === "attendance" && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AttendanceTimetablePanel
                mode="attendance"
                classes={dashboard.classes}
                onRefreshDashboard={onRefresh}
                selectedClassId={selectedClassId}
                onSelectClassId={setSelectedClassId}
                focusLeaveRequestId={
                  notificationFocus?.tab === "classes" && notificationFocus.classesSubtab === "attendance"
                    ? notificationFocus.targetEntityId
                    : null
                }
                onConsumeFocusLeaveRequest={onConsumeNotificationFocus}
                initialAttendanceDate={attendanceQuickTarget?.date ?? null}
                initialTimetableSlotId={attendanceQuickTarget?.slotId ?? null}
                onConsumeAttendanceTarget={() => setAttendanceQuickTarget(null)}
              />
            </Suspense>
          )}

          {classesSubtab === "timetable" && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AttendanceTimetablePanel
                mode="timetable"
                classes={dashboard.classes}
                onRefreshDashboard={onRefresh}
                selectedClassId={selectedClassId}
                onSelectClassId={setSelectedClassId}
                onOpenAttendanceForSlot={({ classId, date, slotId }) => {
                  setSelectedClassId(classId);
                  setAttendanceQuickTarget({ date, slotId });
                  setClassesSubtab("attendance");
                }}
                onOpenLessonPrepForSlot={({ classId, subject }) => {
                  setSelectedClassId(classId);
                  setRemediationContext({ topic: subject, classId });
                  onChangeTab?.("lesson-prep");
                }}
              />
            </Suspense>
          )}
        </div>
      )}

      {/* Assignments, AI Grading & Gradebook */}
      {activeTab === "grading" && (
        <div className="space-y-3">
          <div className="ll-paper-pad inline-flex flex-wrap gap-1 rounded-xl border p-1 shadow-[var(--ll-shadow-card)]">
            <FolderTab
              active={gradingSubtab === "assignments"}
              icon={<ClipboardCheck className="h-3.5 w-3.5" />}
              onClick={() => setGradingSubtab("assignments")}
              onMouseEnter={() => void loadAssignmentsGradingPanel()}
              onFocus={() => void loadAssignmentsGradingPanel()}
            >
              {t.teacher.subtabAssignments}
            </FolderTab>
            <FolderTab
              active={gradingSubtab === "gradebook"}
              icon={<BarChart3 className="h-3.5 w-3.5" />}
              onClick={() => setGradingSubtab("gradebook")}
              onMouseEnter={() => void loadGradebookPanel()}
              onFocus={() => void loadGradebookPanel()}
            >
              {t.teacher.subtabGradebook}
            </FolderTab>
          </div>

          {gradingSubtab === "assignments" && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AssignmentsGradingPanel
                classes={dashboard.classes}
                materials={dashboard.materials}
                aiSettings={aiSettings}
                onSaveAISettings={onSaveAISettings}
                onOpenAIModal={onOpenAIModal}
                onRefreshDashboard={onRefresh}
                selectedClassId={selectedClassId}
                onSelectClassId={setSelectedClassId}
                initialAssignmentId={gradingTarget?.assignmentId}
                initialStudentId={gradingTarget?.studentId}
                onConsumeInitialTarget={handleConsumeInitialTarget}
                openCreateDrawerSignal={createAssignmentSignal}
                launchContext={assignmentLaunchContext}
                onConsumeLaunchContext={() => setAssignmentLaunchContext(null)}
                lessonPlanDraft={lessonPlanAssignmentDraft}
                onConsumeLessonPlanDraft={() => setLessonPlanAssignmentDraft(null)}
                currentUserId={dashboard.currentUser.id}
                schoolId={dashboard.school.id}
                currentUserRole={dashboard.currentUser.role}
              />
            </Suspense>
          )}

          {gradingSubtab === "gradebook" && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <GradebookPanel
                classes={dashboard.classes}
                selectedClassId={selectedClassId}
                onSelectClassId={setSelectedClassId}
                onOpenAssignmentGrading={handleOpenAssignmentGrading}
                onCreateRemediationLesson={handleCreateRemediationLesson}
                onCreateRemediationAssignment={handleConvertLessonPlanToAssignment}
                onGoToParentLinkCode={(studentId) =>
                  void handleGoToParentLinkCode(selectedClassId, studentId)
                }
              />
            </Suspense>
          )}
        </div>
      )}

      {/* Class Admin & Announcements (plus Admin-only Error Diagnostics / AI Governance) */}
      {activeTab === "admin" && (
        <div className="space-y-3">
          {isAdmin && featureFlags.enableInlineAdminOps && (
            <div className="inline-flex flex-wrap gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-1 shadow-2xs">
              <button
                type="button"
                data-testid="teacher-admin-subtab-announcements"
                onClick={() => setAdminSubtab("announcements")}
                onMouseEnter={() => void loadAnnouncementsPanel()}
                onFocus={() => void loadAnnouncementsPanel()}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  adminSubtab === "announcements"
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>{locale === "en" ? "Announcements" : "通知公告"}</span>
              </button>
              <button
                type="button"
                data-testid="teacher-admin-subtab-diagnostics"
                onClick={() => setAdminSubtab("diagnostics")}
                onMouseEnter={() => void loadAdminErrorDiagnosticsPanel()}
                onFocus={() => void loadAdminErrorDiagnosticsPanel()}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  adminSubtab === "diagnostics"
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>{locale === "en" ? "Error Diagnostics" : "异常诊断"}</span>
              </button>
              <button
                type="button"
                data-testid="teacher-admin-subtab-ai-governance"
                onClick={() => setAdminSubtab("ai-governance")}
                onMouseEnter={() => void loadAdminAIGovernancePanel()}
                onFocus={() => void loadAdminAIGovernancePanel()}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  adminSubtab === "ai-governance"
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <Gauge className="h-3.5 w-3.5" />
                <span>{t.aiGovernance.subtabLabel}</span>
              </button>
            </div>
          )}

          {isAdmin && !featureFlags.enableInlineAdminOps && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {adminSubtab !== "announcements" ? (
                <button
                  type="button"
                  data-testid="admin-ops-back-announcements"
                  onClick={() => {
                    setAdminSubtab("announcements");
                    setAdminOpsMenuOpen(false);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  <span>{locale === "en" ? "Back to Announcements" : "返回通知公告"}</span>
                </button>
              ) : (
                <div />
              )}

              <div className="relative">
                <button
                  type="button"
                  data-testid="admin-ops-dropdown-trigger"
                  aria-expanded={adminOpsMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => setAdminOpsMenuOpen((open) => !open)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] shadow-2xs transition hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <ShieldAlert className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                  <span>{locale === "en" ? "Advanced / Ops Tools" : "高级 / 运维工具"}</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${adminOpsMenuOpen ? "rotate-180" : ""}`}
                  />
                </button>

                {adminOpsMenuOpen && (
                  <div
                    role="menu"
                    data-testid="admin-ops-dropdown-menu"
                    className="absolute right-0 z-30 mt-1.5 w-52 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] p-1 text-xs shadow-lg"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="admin-ops-menu-diagnostics"
                      onClick={() => {
                        setAdminSubtab("diagnostics");
                        setAdminOpsMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-medium transition ${
                        adminSubtab === "diagnostics"
                          ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                          : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>{locale === "en" ? "Error Diagnostics" : "异常诊断"}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="admin-ops-menu-ai-governance"
                      onClick={() => {
                        setAdminSubtab("ai-governance");
                        setAdminOpsMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left font-medium transition ${
                        adminSubtab === "ai-governance"
                          ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                          : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <Gauge className="h-3.5 w-3.5" />
                      <span>{t.aiGovernance.subtabLabel}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {(!isAdmin || adminSubtab === "announcements") && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AnnouncementsPanel
                classes={dashboard.classes}
                initialAnnouncements={dashboard.announcements}
                onRefreshDashboard={onRefresh}
                aiSettings={aiSettings}
                currentUserId={dashboard.currentUser.id}
                schoolId={dashboard.school.id}
              />
            </Suspense>
          )}

          {isAdmin && adminSubtab === "diagnostics" && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AdminErrorDiagnosticsPanel isAdmin={isAdmin} />
            </Suspense>
          )}

          {isAdmin && adminSubtab === "ai-governance" && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AdminAIGovernancePanel isAdmin={isAdmin} />
            </Suspense>
          )}
        </div>
      )}

      {/* Home-School Messages (Phase 4) */}
      {activeTab === "messages" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <TeacherMessagesPanel
            classes={dashboard.classes}
            currentUserId={dashboard.currentUser.id}
            aiSettings={aiSettings}
            selectedClassId={selectedClassId}
            onSelectClassId={setSelectedClassId}
            onUnreadChange={onUnreadChange}
          />
        </Suspense>
      )}

      {/* Teaching Asset Recycle Bin */}
      {activeTab === "recycle-bin" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <RecycleBinPanel isAdmin={isAdmin} onDataChanged={onRefresh} />
        </Suspense>
      )}
      </div>
      </ErrorBoundary>

      {/* QR Code Classroom Projection Modal (Shared Dialog) */}
      <Dialog
        open={Boolean(qrModalClass)}
        onClose={() => setQrModalClass(null)}
        ariaLabel={t.loop7.qrModalTitle}
        maxWidthClassName="max-w-md"
      >
        {qrModalClass && (
          <div className="p-6 text-center">
            <div className="flex items-start justify-between gap-2 text-left">
              <div>
                <h3 className="text-base font-bold text-[var(--ink-primary)]">{t.loop7.qrModalTitle}</h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  {qrModalClass.className} · {t.loop7.qrModalSubtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrModalClass(null)}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                aria-label={t.common.closeDialog}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {(() => {
              const joinUrl = buildJoinLink(qrModalClass.code);
              const qr = generateQrSvgData(joinUrl, 4);
              return (
                <div className="mt-5 flex flex-col items-center">
                  <div className="rounded-2xl border-2 border-[var(--role-border)] bg-[var(--surface-card)] p-4 shadow-sm">
                    <svg
                      viewBox={qr.viewBox}
                      className="h-60 w-60"
                      shapeRendering="crispEdges"
                      aria-label={qrModalClass.code}
                    >
                      <rect width={qr.size} height={qr.size} fill="#ffffff" />
                      <path d={qr.pathD} fill="#0f172a" />
                    </svg>
                  </div>
                  <p className="mt-3 text-xs text-[var(--ink-muted)]">{t.loop7.qrFullscreenHint}</p>
                  <code className="mt-2 rounded-xl bg-[var(--role-soft)] px-4 py-2 font-mono text-2xl font-extrabold tracking-widest text-[var(--role-soft-ink)]">
                    {qrModalClass.code}
                  </code>
                  <p className="mt-2 max-w-full truncate text-xs text-[var(--ink-muted)]">{joinUrl}</p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopyText(joinUrl, `modal-link-${qrModalClass.classId}`)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)]"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      <span>
                        {copiedKey === `modal-link-${qrModalClass.classId}`
                          ? t.loop7.joinLinkCopied
                          : t.loop7.copyJoinLink}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setQrModalClass(null)}
                      className="rounded-xl border border-[var(--surface-border)] px-4 py-2 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                    >
                      {t.common.closeDialog}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </Dialog>

      {/* CSV / Excel Batch Import Students Modal (Shared Dialog) */}
      <Dialog
        open={Boolean(csvModalClassId)}
        onClose={() => setCsvModalClassId(null)}
        ariaLabel={t.loop7.csvImportTitle}
        maxWidthClassName="max-w-xl"
      >
        {csvModalClassId && (
          <div className="max-h-[85vh] overflow-y-auto p-6">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[var(--ink-primary)]">{t.loop7.csvImportTitle}</h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{t.loop7.csvImportSubtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setCsvModalClassId(null)}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                aria-label={t.common.closeDialog}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[var(--ink-muted)]">{t.loop7.csvUploadHint}</span>
              <button
                type="button"
                onClick={handleDownloadCsvTemplate}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t.loop7.csvDownloadTemplate}</span>
              </button>
            </div>

            {/* Drag & Drop / Click File Upload Zone (.csv / .xlsx) */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setCsvDragActive(true);
              }}
              onDragLeave={() => setCsvDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setCsvDragActive(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void handleRosterFileSelected(file);
              }}
              onClick={() => csvFileInputRef.current?.click()}
              className={`mt-2.5 flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-4 text-center transition ${
                csvDragActive
                  ? "border-[var(--role-primary)] bg-[var(--role-soft)]/60"
                  : "border-[var(--surface-border)] bg-[var(--surface-muted)] hover:border-[var(--role-border)]"
              }`}
            >
              <FileSpreadsheet className="h-6 w-6 text-[var(--role-primary)]" />
              <p className="text-xs font-semibold text-[var(--ink-primary)]">
                {csvFileName ? csvFileName : t.loop7.csvUploadFileBtn}
              </p>
              {csvParsedPreview && (
                <p className="text-xs text-[var(--ink-secondary)]">
                  {t.loop7.csvUploadParsedSummary
                    .replace("{total}", String(csvParsedPreview.totalRows))
                    .replace("{valid}", String(csvParsedPreview.items.length))
                    .replace("{invalid}", String(csvParsedPreview.invalidRows.length))}
                  {csvParsedPreview.encoding
                    ? ` · ${t.loop7.rosterEncodingDetected.replace("{encoding}", csvParsedPreview.encoding.toUpperCase())}`
                    : ""}
                </p>
              )}
              <input
                ref={csvFileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleRosterFileSelected(file);
                  e.target.value = "";
                }}
              />
            </div>

            {csvFileName && (
              <div className="mt-1.5 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setCsvFileName(null);
                    setCsvWorkbook(null);
                    setCsvParsedPreview(null);
                    setCsvDuplicateStrategy("warn");
                  }}
                  className="text-xs font-medium text-[var(--role-primary)] hover:underline"
                >
                  {t.common.dismiss}
                </button>
              </div>
            )}

            {/* Interactive Worksheet, Header Row & Column Mapping Preview */}
            {csvWorkbook && csvParsedPreview && (
              <div
                data-testid="roster-mapping-panel"
                className="mt-3 space-y-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 text-xs"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {csvWorkbook.sheets.length > 1 && (
                    <label className="space-y-1">
                      <span className="block text-xs font-medium text-[var(--ink-secondary)]">
                        {t.loop7.rosterSheetLabel}
                      </span>
                      <select
                        data-testid="roster-sheet-select"
                        value={csvSheetIndex}
                        onChange={(e) => {
                          const nextIdx = Number(e.target.value);
                          setCsvSheetIndex(nextIdx);
                          setCsvDuplicateStrategy("warn");
                          void recomputeRosterPreview(csvWorkbook, nextIdx, null, null, "warn");
                        }}
                        className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                      >
                        {csvWorkbook.sheets.map((s, idx) => (
                          <option key={`${s.name}-${idx}`} value={idx}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  <label className="space-y-1">
                    <span className="block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.loop7.rosterHeaderRowLabel}
                    </span>
                    <select
                      data-testid="roster-header-row-select"
                      value={csvHeaderRowIndex ?? -1}
                      onChange={(e) => {
                        const nextHeader = Number(e.target.value);
                        setCsvHeaderRowIndex(nextHeader);
                        void recomputeRosterPreview(
                          csvWorkbook,
                          csvSheetIndex,
                          nextHeader,
                          null,
                          csvDuplicateStrategy,
                        );
                      }}
                      className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                    >
                      <option value={-1}>{t.loop7.rosterColUnmapped}</option>
                      {(csvWorkbook.sheets[csvSheetIndex]?.rows ?? []).slice(0, 10).map((row, idx) => (
                        <option key={idx} value={idx}>
                          #{idx + 1}: {row.filter(Boolean).slice(0, 4).join(" / ") || "(空行)"}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div>
                  <p className="mb-1.5 text-xs font-semibold text-[var(--ink-primary)]">
                    {t.loop7.rosterColumnMappingTitle}
                  </p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(
                      [
                        { key: "nameCol" as const, label: t.loop7.rosterColName },
                        { key: "studentNoCol" as const, label: t.loop7.rosterColStudentNo },
                        { key: "parentPhoneCol" as const, label: t.loop7.rosterColParentPhone },
                        { key: "emailCol" as const, label: t.loop7.rosterColEmail },
                      ] as const
                    ).map((field) => {
                      const colCount = Math.max(
                        csvParsedPreview.headers.length,
                        ...(csvWorkbook.sheets[csvSheetIndex]?.rows ?? [])
                          .slice(0, 10)
                          .map((r) => r.length),
                      );
                      return (
                        <label key={field.key} className="space-y-1">
                          <span className="block text-xs font-medium text-[var(--ink-secondary)]">
                            {field.label}
                          </span>
                          <select
                            data-testid={`roster-map-${field.key}`}
                            value={csvColumnMapping[field.key]}
                            onChange={(e) => {
                              const nextMapping: RosterColumnMapping = {
                                ...csvColumnMapping,
                                [field.key]: Number(e.target.value),
                              };
                              setCsvColumnMapping(nextMapping);
                              void recomputeRosterPreview(
                                csvWorkbook,
                                csvSheetIndex,
                                csvHeaderRowIndex,
                                nextMapping,
                                csvDuplicateStrategy,
                              );
                            }}
                            className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                          >
                            <option value={-1}>{t.loop7.rosterColUnmapped}</option>
                            {Array.from({ length: colCount }, (_, colIdx) => (
                              <option key={colIdx} value={colIdx}>
                                Col {colIdx + 1}
                                {csvParsedPreview.headers[colIdx]
                                  ? ` (${csvParsedPreview.headers[colIdx]})`
                                  : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {csvParsedPreview.items.length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
                        <tr>
                          <th className="px-2 py-1 font-medium">{t.loop7.rosterColName}</th>
                          <th className="px-2 py-1 font-medium">{t.loop7.rosterColStudentNo}</th>
                          <th className="px-2 py-1 font-medium">{t.loop7.rosterColParentPhone}</th>
                          <th className="px-2 py-1 font-medium">{t.loop7.rosterColEmail}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--surface-border)] text-[var(--ink-primary)]">
                        {csvParsedPreview.items.slice(0, 5).map((item, idx) => (
                          <tr key={`${item.row ?? idx}-${idx}`}>
                            <td className="px-2 py-1 font-medium">{item.displayName || "—"}</td>
                            <td className="px-2 py-1 font-mono">{item.studentNo || "—"}</td>
                            <td className="px-2 py-1 font-mono">{item.parentPhone || "—"}</td>
                            <td className="px-2 py-1 font-mono">{item.email || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {csvParsedPreview.duplicateNameWarnings.length > 0 && (
                  <div
                    role="alert"
                    data-testid="roster-duplicate-name-warning"
                    className="rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-2.5 text-xs text-[var(--tone-warning-ink)]"
                  >
                    <p className="font-semibold">
                      {t.loop7.rosterDuplicateNameWarningTitle.replace(
                        "{count}",
                        String(csvParsedPreview.duplicateNameWarnings.length),
                      )}
                    </p>
                    <p className="mt-0.5 opacity-90">{t.loop7.rosterDuplicateNameWarningDesc}</p>
                    <p className="mt-1 font-mono text-xs">
                      {csvParsedPreview.duplicateNameWarnings
                        .map((w) => `${w.displayName} (#${w.rows.join(", #")})`)
                        .join(" · ")}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setCsvDuplicateStrategy("skip");
                          setCsvError(null);
                          void recomputeRosterPreview(
                            csvWorkbook,
                            csvSheetIndex,
                            csvHeaderRowIndex,
                            csvColumnMapping,
                            "skip",
                          );
                        }}
                        className={`rounded-md border px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          csvDuplicateStrategy === "skip"
                            ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white"
                            : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)]"
                        }`}
                      >
                        {t.loop7.rosterDuplicateStrategySkip}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCsvDuplicateStrategy("create");
                          setCsvError(null);
                          void recomputeRosterPreview(
                            csvWorkbook,
                            csvSheetIndex,
                            csvHeaderRowIndex,
                            csvColumnMapping,
                            "create",
                          );
                        }}
                        className={`rounded-md border px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          csvDuplicateStrategy === "create"
                            ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white"
                            : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)]"
                        }`}
                      >
                        {t.loop7.rosterDuplicateStrategyCreate}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <textarea
              rows={5}
              value={csvText}
              onChange={(e) => {
                setCsvText(e.target.value);
                if (csvFileName) {
                  setCsvFileName(null);
                  setCsvParsedPreview(null);
                }
              }}
              placeholder={t.loop7.csvPastePlaceholder}
              className="mt-2.5 w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 font-mono text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
            {csvError && <p className="mt-2 text-xs font-medium text-rose-600">{csvError}</p>}
            {csvResult && (
              <div className="mt-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 text-xs sm:grid-cols-4">
                  <div className="rounded-lg bg-emerald-50 p-2 text-center">
                    <p className="font-bold text-emerald-700 tabular-nums">
                      {csvResult.added.length}
                    </p>
                    <p className="text-xs text-emerald-600">{t.loop7.csvResultEnrolled}</p>
                  </div>
                  <div className="rounded-lg bg-sky-50 p-2 text-center">
                    <p className="font-bold text-sky-700 tabular-nums">
                      {csvResult.alreadyEnrolled.length}
                    </p>
                    <p className="text-xs text-sky-600">{t.loop7.csvResultAlready}</p>
                  </div>
                  <div className="rounded-lg bg-amber-50 p-2 text-center">
                    <p className="font-bold text-amber-700 tabular-nums">
                      {(csvResult.preInvited ?? []).length}
                    </p>
                    <p className="text-xs text-amber-700">{t.loop7.csvResultPreInvited}</p>
                  </div>
                  <div className="rounded-lg bg-rose-50 p-2 text-center">
                    <p className="font-bold text-rose-700 tabular-nums">
                      {(csvResult.errors ?? []).length}
                    </p>
                    <p className="text-xs text-rose-600">{t.loop7.csvResultErrors}</p>
                  </div>
                </div>

                {(csvResult.errors ?? []).length > 0 && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setCsvErrorExpanded((v) => !v)}
                        className="inline-flex items-center gap-1 font-semibold text-rose-800 hover:underline"
                      >
                        {csvErrorExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {t.loop7.csvErrorDetailsToggle} ({(csvResult.errors ?? []).length})
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const text = (csvResult.errors ?? [])
                            .map((err) => `Row ${err.row}: ${err.email || "(empty)"} - ${err.reason}`)
                            .join("\n");
                          handleCopyText(text, "csv-errors");
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                      >
                        <Copy className="h-3 w-3" />
                        <span>
                          {copiedKey === "csv-errors"
                            ? t.teacher.copied
                            : t.loop7.csvCopyErrorDetails}
                        </span>
                      </button>
                    </div>
                    {csvErrorExpanded && (
                      <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto font-mono text-xs text-rose-800">
                        {(csvResult.errors ?? []).map((err, idx) => (
                          <li key={`${err.row}-${err.email}-${idx}`}>
                            #{err.row} · {err.email || "(empty)"} — {err.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCsvModalClassId(null)}
                className="rounded-xl border border-[var(--surface-border)] px-4 py-2 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="button"
                disabled={
                  csvImporting ||
                  (!csvText.trim() && !csvParsedPreview) ||
                  Boolean(
                    csvParsedPreview &&
                      csvParsedPreview.duplicateNameWarnings.length > 0 &&
                      csvDuplicateStrategy === "warn",
                  )
                }
                onClick={() => void handleRunCsvImport()}
                className="rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                {csvImporting ? t.loop7.csvImporting : t.loop7.csvParseAndImport}
              </button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Batch Parent Link Codes & Printable A4 QR Invite Sheet Modal */}
      <Dialog
        open={Boolean(batchParentModalClass)}
        onClose={() => setBatchParentModalClass(null)}
        ariaLabel={t.loop7.batchParentInvitesTitle}
        maxWidthClassName="max-w-4xl"
      >
        {batchParentModalClass && (
          <div className="flex max-h-[88vh] flex-col">
            <style>{`
              @media print {
                body * { visibility: hidden !important; }
                #triedu-parent-invite-print-sheet,
                #triedu-parent-invite-print-sheet * { visibility: visible !important; }
                #triedu-parent-invite-print-sheet {
                  position: fixed !important;
                  inset: 0 !important;
                  width: 100% !important;
                  max-height: none !important;
                  overflow: visible !important;
                  background: #ffffff !important;
                  padding: 12mm !important;
                  display: grid !important;
                  grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
                  gap: 10mm !important;
                  align-content: start !important;
                }
                .triedu-print-invite-card {
                  break-inside: avoid !important;
                  page-break-inside: avoid !important;
                  border: 1px solid #cbd5e1 !important;
                  background: #ffffff !important;
                  color: #0f172a !important;
                }
              }
            `}</style>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--surface-border)] p-5">
              <div>
                <h3 className="text-base font-bold text-[var(--ink-primary)]">
                  {t.loop7.batchParentInvitesTitle} · {batchParentModalClass.className}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  {t.loop7.batchParentInvitesSubtitle}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--ink-secondary)]">
                  <span>{t.loop7.batchParentMaxUsesLabel}</span>
                  <select
                    value={batchParentMaxUses}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setBatchParentMaxUses(next);
                      void handleOpenBatchParentLinks(
                        batchParentModalClass.classId,
                        batchParentModalClass.className,
                        next,
                      );
                    }}
                    className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                  >
                    {[1, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={batchParentLoading || !batchParentData || batchParentData.items.length === 0}
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>{t.loop7.batchParentPrintBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBatchParentModalClass(null)}
                  className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                  aria-label={t.common.closeDialog}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {batchParentLoading ? (
                <CardListSkeleton count={4} />
              ) : batchParentError ? (
                <p className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs font-medium text-rose-700">
                  {batchParentError}
                </p>
              ) : !batchParentData || batchParentData.items.length === 0 ? (
                <EmptyState
                  illustration="schedule"
                  compact
                  title={t.teacher.rosterEmpty}
                />
              ) : (
                <ContentFadeIn>
                  <div
                    id="triedu-parent-invite-print-sheet"
                    className="grid gap-4 sm:grid-cols-2"
                  >
                    {batchParentData.items.map((item) => {
                      const linkUrl = buildParentLinkUrl(item.code);
                      const qr = generateQrSvgData(linkUrl, 3);
                      const studentDisplay = pick(item.displayName, item.displayNameEn);
                      return (
                        <div
                          key={item.studentId}
                          className="triedu-print-invite-card flex items-center gap-3.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4"
                        >
                          <div className="shrink-0 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5">
                            <svg
                              viewBox={qr.viewBox}
                              className="h-24 w-24"
                              shapeRendering="crispEdges"
                              aria-label={item.code}
                            >
                              <rect width={qr.size} height={qr.size} fill="#ffffff" />
                              <path d={qr.pathD} fill="#0f172a" />
                            </svg>
                          </div>
                          <div className="min-w-0 flex-1 space-y-1 text-xs">
                            <p className="text-xs font-medium text-[var(--ink-muted)]">
                              {batchParentData.className}
                            </p>
                            <div className="flex items-center gap-1.5">
                              <p className="truncate text-sm font-bold text-[var(--ink-primary)]">
                                {studentDisplay}
                              </p>
                              {item.accountStatus === "unclaimed" && (
                                <span className="shrink-0 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--tone-warning-ink)] print:hidden">
                                  {t.loop7.rosterUnclaimedBadge}
                                </span>
                              )}
                            </div>
                            <code className="inline-block rounded-md bg-[var(--role-soft)] px-2 py-0.5 font-mono text-sm font-extrabold tracking-wider text-[var(--role-soft-ink)]">
                              {item.code}
                            </code>
                            <p className="text-xs text-[var(--ink-secondary)]">
                              {t.loop7.batchParentRemainingLabel
                                .replace("{remaining}", String(item.remainingUses))
                                .replace("{max}", String(item.maxUses))}
                            </p>
                            <p className="text-xs text-[var(--ink-muted)]">
                              {t.loop7.batchParentExpiresLabel}:{" "}
                              {formatLocalDateTime(item.expiresAt, locale)}
                            </p>
                            <p className="text-xs text-[var(--ink-muted)]">
                              {t.loop7.batchParentCardHint}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </ContentFadeIn>
              )}
            </div>
          </div>
        )}
      </Dialog>

      {/* Student 360° Profile Drawer (opened from Class Roster) */}
      <StudentProfile360Drawer
        open={Boolean(rosterProfile360Target)}
        classId={rosterProfile360Target?.classId ?? null}
        studentId={rosterProfile360Target?.studentId ?? null}
        locale={locale}
        onClose={() => setRosterProfile360Target(null)}
        onGoToParentLinkCode={(studentId) => {
          const clsId = rosterProfile360Target?.classId ?? selectedClassId;
          setRosterProfile360Target(null);
          void handleGoToParentLinkCode(clsId, studentId);
        }}
        onCreateRemediationAssignment={(draft) => {
          setRosterProfile360Target(null);
          handleConvertLessonPlanToAssignment(draft);
        }}
      />

      {/* Delegated Student Password Reset Modal */}
      <StudentPasswordResetModal
        open={Boolean(resetPasswordTarget)}
        student={resetPasswordTarget}
        onClose={() => setResetPasswordTarget(null)}
      />

      {/* Class Lifecycle & Collaborator Governance Modals/Drawer */}
      <EditClassModal
        open={Boolean(editClassTarget)}
        locale={locale}
        target={editClassTarget}
        onClose={() => setEditClassTarget(null)}
        onSaved={async () => {
          setLifecycleNotice(
            locale === "zh-CN" ? "班级信息已更新。" : "Class details updated.",
          );
          await onRefresh();
        }}
      />

      <ClassCollaboratorsDrawer
        open={Boolean(collabClassTarget)}
        locale={locale}
        target={collabClassTarget}
        canManage={
          collabClassTarget
            ? canManageClassLifecycle(collabClassTarget, dashboard.currentUser.id, isAdmin)
            : false
        }
        onClose={() => setCollabClassTarget(null)}
        onChanged={async () => {
          await onRefresh();
          if (classStatusFilter === "archived") {
            await loadArchivedClasses();
          }
        }}
      />

      <PromoteClassModal
        open={Boolean(promoteClassTarget)}
        locale={locale}
        target={promoteClassTarget}
        onClose={() => setPromoteClassTarget(null)}
        onPromoted={async (result) => {
          setLifecycleNotice(
            locale === "zh-CN"
              ? `升班成功：已创建「${result.class.className}」，复制 ${result.copiedStudents} 名学生与 ${result.copiedStudyGroups} 个学习小组。`
              : `Promoted into "${result.class.className}" with ${result.copiedStudents} students and ${result.copiedStudyGroups} study groups.`,
          );
          await onRefresh();
          if (classStatusFilter === "archived") {
            await loadArchivedClasses();
          }
        }}
      />
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-white/15 bg-black/20 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs font-medium text-white/95">{label}</p>
      <p className="mt-1 text-2xl font-bold text-white tabular-nums">{value}</p>
    </div>
  );
}
