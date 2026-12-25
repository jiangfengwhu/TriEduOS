import {
  ArrowRight,
  BarChart3,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Copy,
  Download,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  PlusCircle,
  QrCode,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Upload,
  User,
  UserMinus,
  Users,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type SubmitEvent } from "react";
import type {
  AgentFocusedEntity,
  AuthUser,
  BatchImportClassStudentsResponse,
  ClassStudentSummary,
  ClientAISettings,
  LessonPlanToAssignmentDraft,
  ParentLinkCodeInfo,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { useAgentContextBridge } from "../agent/useAgentContextBridge";
import { AgentQuickLaunchCard } from "../components/agent/AgentQuickLaunchCard";
import {
  StudentPasswordResetModal,
  type StudentPasswordResetTarget,
} from "../components/teacher/StudentPasswordResetModal";
import { StudentProfile360Drawer } from "../components/teacher/StudentProfile360Drawer";
import type { TextbookPrepLaunchPayload } from "../components/textbooks/TextbookLibraryPanel";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { CardListSkeleton, Skeleton } from "../components/ui/Skeleton";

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

const AnnouncementsPanel = lazy(loadAnnouncementsPanel);
const AssignmentsGradingPanel = lazy(loadAssignmentsGradingPanel);
const AttendanceTimetablePanel = lazy(loadAttendanceTimetablePanel);
const GradebookPanel = lazy(loadGradebookPanel);
const LessonPrepStudio = lazy(loadLessonPrepStudio);
const TeacherMessagesPanel = lazy(loadTeacherMessagesPanel);
const TextbookLibraryPanel = lazy(loadTextbookLibraryPanel);
const AdminErrorDiagnosticsPanel = lazy(loadAdminErrorDiagnosticsPanel);
import { useI18n } from "../i18n/context";
import {
  createClass,
  createParentLinkCode,
  importClassStudents,
  listClassStudents,
  listParentLinkCodes,
  removeClassStudent,
  rotateClassInviteCode,
  updateClassInviteCode,
} from "../lib/api";
import { formatGradeLevel, formatLocalDateTime } from "../lib/datetime";
import { getLocalizedErrorMessage } from "../lib/errors";
import type { NotificationNavigationTarget } from "../lib/notification-router";
import { generateQrSvgData } from "../lib/qrcode";
import { getSubmissionProgressClasses } from "../lib/ui-semantics";

interface TeacherWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  authUserRole?: AuthUser["role"];
  aiSettings: ClientAISettings;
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
  onRefresh,
  onChangeTab,
  onUnreadChange,
  notificationFocus,
  onConsumeNotificationFocus,
}: TeacherWorkspaceProps) {
  const { locale, t, pick } = useI18n();
  const isAdmin = authUserRole === "admin" || dashboard.currentUser.role === "admin";
  const confirm = useConfirm();
  const [lessonPrepLaunchContext, setLessonPrepLaunchContext] =
    useState<TextbookPrepLaunchPayload | null>(null);
  const [assignmentLaunchContext, setAssignmentLaunchContext] =
    useState<TextbookPrepLaunchPayload | null>(null);

  // Unified class context across all teacher panels
  const [selectedClassId, setSelectedClassId] = useState<string>(dashboard.classes[0]?.id ?? "");

  useEffect(() => {
    if (dashboard.classes.length === 0) {
      if (selectedClassId) setSelectedClassId("");
      return;
    }
    if (!selectedClassId || !dashboard.classes.some((c) => c.id === selectedClassId)) {
      setSelectedClassId(dashboard.classes[0].id);
    }
  }, [dashboard.classes, selectedClassId]);

  // Cross-panel drilldown & quick actions
  const [gradingTarget, setGradingTarget] = useState<{
    assignmentId: string;
    studentId?: string;
  } | null>(null);
  const [remediationContext, setRemediationContext] = useState<{
    topic: string;
    classId?: string;
  } | null>(null);
  const [createAssignmentSignal, setCreateAssignmentSignal] = useState<number>(0);
  const [lessonPlanAssignmentDraft, setLessonPlanAssignmentDraft] =
    useState<LessonPlanToAssignmentDraft | null>(null);
  const [rosterProfile360Target, setRosterProfile360Target] = useState<{
    classId: string;
    studentId: string;
  } | null>(null);
  const [resetPasswordTarget, setResetPasswordTarget] =
    useState<StudentPasswordResetTarget | null>(null);

  // Collapsible header metrics state
  const [overviewStatsExpanded, setOverviewStatsExpanded] = useState<boolean>(true);
  const [subtabStatsExpanded, setSubtabStatsExpanded] = useState<boolean>(false);

  // Sub-tab state for Classes, Grading & Admin
  const [classesSubtab, setClassesSubtab] = useState<"roster" | "attendance" | "timetable">(
    "roster",
  );
  const [gradingSubtab, setGradingSubtab] = useState<"assignments" | "gradebook">("assignments");
  const [adminSubtab, setAdminSubtab] = useState<"announcements" | "diagnostics">("announcements");

  useEffect(() => {
    if (activeTab === "classes" && notificationFocus?.tab === "classes" && notificationFocus.classesSubtab) {
      setClassesSubtab(notificationFocus.classesSubtab);
      if (!notificationFocus.targetEntityId) {
        onConsumeNotificationFocus?.();
      }
    }
  }, [activeTab, notificationFocus, onConsumeNotificationFocus]);

  // Synchronize live class & focused business entity context to Global Agent Drawer
  const activeClassObj = useMemo(
    () => dashboard.classes.find((c) => c.id === selectedClassId) ?? dashboard.classes[0],
    [dashboard.classes, selectedClassId],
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
          const cid = draftClassId || selectedClassId || dashboard.classes[0]?.id || "";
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
        if (
          targetTab === "classes" &&
          (formKey === "attendance" || formKey === "leave_review")
        ) {
          onChangeTab?.("classes");
          setClassesSubtab("attendance");
          return true;
        }
        if (targetTab === "grading") {
          onChangeTab?.("grading");
          setGradingSubtab("assignments");
          return true;
        }
        if (targetTab === "admin") {
          onChangeTab?.("admin");
          setAdminSubtab("announcements");
          return true;
        }
        if (targetTab) {
          onChangeTab?.(targetTab);
          return true;
        }
      }
      return false;
    },
    [dashboard.classes, onChangeTab, selectedClassId],
  );

  useAgentContextBridge("teacher-workspace", teacherAgentContext, {
    onWorkspaceAction: handleTeacherWorkspaceAction,
  });

  // Create Class & Invite Code State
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
  const [inviteActiveInput, setInviteActiveInput] = useState<boolean>(true);
  const [inviteMaxUsesInput, setInviteMaxUsesInput] = useState<string>("");
  const [inviteExpiresAtInput, setInviteExpiresAtInput] = useState<string>("");
  const [savingInviteSettings, setSavingInviteSettings] = useState(false);
  const [removingStudentKey, setRemovingStudentKey] = useState<string | null>(null);
  const [csvModalClassId, setCsvModalClassId] = useState<string | null>(null);
  const [csvText, setCsvText] = useState<string>("");
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvResult, setCsvResult] = useState<BatchImportClassStudentsResponse | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);

  function buildJoinLink(code: string): string {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return `${origin}/?joinCode=${encodeURIComponent(code)}`;
  }

  async function handleSaveInviteSettings(classId: string) {
    setSavingInviteSettings(true);
    setClassError(null);
    setClassNotice(null);
    try {
      const maxUsesParsed = inviteMaxUsesInput.trim()
        ? Number(inviteMaxUsesInput.trim())
        : null;
      const expiresAtParsed = inviteExpiresAtInput.trim()
        ? new Date(inviteExpiresAtInput.trim()).toISOString()
        : null;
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
    const sample = "email\nstudent@trieduos.demo\nstudent2@trieduos.demo\n";
    const blob = new Blob([sample], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "trieduos-class-students-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleRunCsvImport() {
    if (!csvModalClassId) return;
    const emails = csvText
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.includes("@"));
    if (emails.length === 0) {
      setCsvError(t.loop7.csvEmptyError);
      return;
    }
    setCsvImporting(true);
    setCsvError(null);
    setCsvResult(null);
    try {
      const res = await importClassStudents(csvModalClassId, { emails });
      setCsvResult(res);
      const rosterRes = await listClassStudents(csvModalClassId);
      setRosterByClass((prev) => ({ ...prev, [csvModalClassId]: rosterRes.students }));
      await onRefresh();
    } catch (err) {
      setCsvError(getLocalizedErrorMessage(err, t));
    } finally {
      setCsvImporting(false);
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
        const res = await listClassStudents(classId);
        setRosterByClass((prev) => ({ ...prev, [classId]: res.students }));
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

  function handleCreateRemediationLesson(topic: string, classId: string) {
    setSelectedClassId(classId);
    setRemediationContext({ topic, classId });
    onChangeTab?.("lesson-prep");
  }

  function handleConvertLessonPlanToAssignment(draft: LessonPlanToAssignmentDraft) {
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
                : t.teacher.welcomeTitle;

  return (
    <div className="space-y-4">
      {/* Header Banner (Calm Deep Ocean Blue on Overview) / Single-Line Neutral Slate Context Header (Sub-Pages) */}
      {isOverview ? (
        <section
          data-testid="teacher-overview-header"
          className="rounded-2xl border border-[var(--teacher-hero-border)] bg-[var(--role-primary)] bg-[image:var(--teacher-hero-bg)] px-5 py-4 text-white shadow-sm"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <h1 className="text-lg font-bold tracking-tight sm:text-xl">
                {t.teacher.welcomeTitle}
              </h1>
              <p className="mt-1 max-w-2xl text-xs text-white/90 sm:text-sm">
                {t.teacher.welcomeSubtitle}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                aria-expanded={overviewStatsExpanded}
                onClick={() => setOverviewStatsExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-xl bg-slate-950/25 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-950/35"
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
              <button
                type="button"
                onClick={handleQuickNewAssignment}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-1.5 text-xs font-semibold text-[var(--role-primary)] shadow-2xs transition hover:bg-[var(--role-soft)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t.teacher.quickNewAssignmentBtn}</span>
              </button>
            </div>
          </div>
          {overviewStatsExpanded && (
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
          )}
        </section>
      ) : (
        <section
          data-testid="teacher-subpage-header"
          className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 shadow-2xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-3">
              <h1 className="truncate text-sm font-bold tracking-tight text-[var(--ink-primary)] sm:text-base">
                {subpageTitle}
              </h1>
              <div className="hidden h-4 w-px bg-[var(--surface-border)] md:block" />
              <div className="hidden flex-wrap items-center gap-1.5 text-[11px] font-medium tabular-nums md:flex">
                <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-0.5 text-[var(--ink-secondary)]">
                  {t.teacher.statClasses} {dashboard.stats.primaryCount}
                </span>
                <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-0.5 text-[var(--ink-secondary)]">
                  {t.teacher.statAssignments} {dashboard.stats.secondaryCount}
                </span>
                <span className="rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2.5 py-0.5 text-[var(--tone-success-ink)]">
                  {t.teacher.statAttendance} {dashboard.stats.tertiaryValue}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-expanded={subtabStatsExpanded}
                onClick={() => setSubtabStatsExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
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
            <div className="mt-2.5 grid grid-cols-2 gap-2.5 border-t border-[var(--surface-border)] pt-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2">
                <p className="text-[11px] text-[var(--ink-muted)]">{t.teacher.statClasses}</p>
                <p className="mt-0.5 text-base font-bold text-[var(--ink-primary)] tabular-nums">
                  {dashboard.stats.primaryCount}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2">
                <p className="text-[11px] text-[var(--ink-muted)]">{t.teacher.statAssignments}</p>
                <p className="mt-0.5 text-base font-bold text-[var(--ink-primary)] tabular-nums">
                  {dashboard.stats.secondaryCount}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2">
                <p className="text-[11px] text-[var(--ink-muted)]">{t.teacher.statAttendance}</p>
                <p className="mt-0.5 text-base font-bold text-[var(--tone-success-ink)] tabular-nums">
                  {dashboard.stats.tertiaryValue}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2">
                <p className="text-[11px] text-[var(--ink-muted)]">{t.teacher.statAnnouncements}</p>
                <p className="mt-0.5 text-base font-bold text-[var(--ink-primary)] tabular-nums">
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
          {dashboard.classes.length === 0 && (
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-indigo-200 bg-indigo-50/70 p-5 shadow-2xs">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    {t.teacher.onboardingTitle}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">{t.teacher.onboardingSubtitle}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setClassesSubtab("roster");
                  onChangeTab?.("classes");
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-indigo-700"
              >
                <span>{t.teacher.onboardingCreateClassCta}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </section>
          )}

          <div className="grid gap-6 xl:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <Users className="h-5 w-5 text-indigo-600" />
                <h2 className="text-base font-semibold text-slate-900">{t.teacher.classesTitle}</h2>
              </div>
              {dashboard.classes.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center">
                  <p className="text-sm text-slate-500">{t.teacher.noClassesYet}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setClassesSubtab("roster");
                      onChangeTab?.("classes");
                    }}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700"
                  >
                    <PlusCircle className="h-3.5 w-3.5" />
                    <span>{t.teacher.onboardingCreateClassCta}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {dashboard.classes.map((cls) => (
                    <div
                      key={cls.id}
                      className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 p-3.5"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                            {stageLabel(cls.stage)}
                          </span>
                          <span className="text-sm font-semibold text-slate-900">
                            {pick(cls.className, cls.classNameEn)}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-500">{cls.academicYear}</p>
                      </div>
                      <span className="text-xs font-medium text-slate-600 tabular-nums">
                        {cls.studentCount} {t.common.studentsUnit}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <ClipboardCheck className="h-5 w-5 text-indigo-600" />
                <h2 className="text-base font-semibold text-slate-900">{t.teacher.gradingTitle}</h2>
              </div>
              {dashboard.assignments.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center">
                  <p className="text-sm text-slate-500">{t.teacher.noAssignmentsYet}</p>
                  <button
                    type="button"
                    onClick={handleQuickNewAssignment}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                  >
                    <span>{t.teacher.onboardingCreateAssignmentCta}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {dashboard.assignments.map((asg) => (
                    <button
                      key={asg.id}
                      type="button"
                      onClick={() => handleOpenAssignmentGrading(asg.id)}
                      className="w-full rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-left transition hover:border-indigo-200 hover:bg-indigo-50/40"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            {pick(asg.titleZh, asg.titleEn)}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500">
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
            </section>

            <div className="xl:col-span-2">
              <AgentQuickLaunchCard
                role="teacher"
                title={t.teacher.lessonPrepTitle}
                subtitle={t.teacher.lessonPrepSubtitle}
                quickPrompts={[t.ai.quickPromptTeacher1, t.ai.quickPromptTeacher2]}
                testId="teacher-overview-agent-quick-launch"
              />
            </div>
          </div>
        </div>
      )}

      {/* Textbooks & Regional Curriculum Library */}
      {activeTab === "textbooks" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <TextbookLibraryPanel
            role="teacher"
            currentUserId={dashboard.currentUser.id}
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
        <div className="space-y-6">
          <Suspense fallback={<CardListSkeleton count={3} />}>
            <LessonPrepStudio
              classes={dashboard.classes}
              materials={dashboard.materials}
              aiSettings={aiSettings}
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
          <AgentQuickLaunchCard
            role="teacher"
            title={t.teacher.lessonPrepTitle}
            subtitle={t.teacher.lessonPrepSubtitle}
            quickPrompts={[t.ai.quickPromptTeacher1, t.ai.quickPromptTeacher2]}
            testId="teacher-lesson-prep-agent-quick-launch"
          />
        </div>
      )}

      {/* Classes, Attendance & Timetable */}
      {activeTab === "classes" && (
        <div className="space-y-3">
          {/* Sub-tab Switcher */}
          <div className="inline-flex flex-wrap gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-1 shadow-2xs">
            <button
              type="button"
              onClick={() => setClassesSubtab("roster")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                classesSubtab === "roster"
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabClassesRoster}</span>
            </button>
            <button
              type="button"
              onClick={() => setClassesSubtab("attendance")}
              onMouseEnter={() => void loadAttendanceTimetablePanel()}
              onFocus={() => void loadAttendanceTimetablePanel()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                classesSubtab === "attendance"
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabAttendance}</span>
            </button>
            <button
              type="button"
              onClick={() => setClassesSubtab("timetable")}
              onMouseEnter={() => void loadAttendanceTimetablePanel()}
              onFocus={() => void loadAttendanceTimetablePanel()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                classesSubtab === "timetable"
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <CalendarClock className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabTimetable}</span>
            </button>
          </div>

          {classesSubtab === "roster" && (
            <div className="space-y-6">
              {/* Create Class Form */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                <div className="mb-4 flex items-center gap-2">
                  <PlusCircle className="h-5 w-5 text-indigo-600" />
                  <h2 className="text-base font-semibold text-slate-900">
                    {t.teacher.createClassTitle}
                  </h2>
                </div>
                <form
                  onSubmit={handleCreateClass}
                  className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
                >
                  <div className="lg:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      {t.teacher.classNameLabel}
                    </label>
                    <input
                      type="text"
                      required
                      value={newClassName}
                      onChange={(e) => setNewClassName(e.target.value)}
                      placeholder={t.teacher.classNamePlaceholder}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      {t.teacher.gradeLevelLabel}
                    </label>
                    <select
                      value={newGradeLevel}
                      onChange={(e) => setNewGradeLevel(Number(e.target.value))}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                    >
                      {Array.from({ length: 12 }, (_, idx) => idx + 1).map((g) => (
                        <option key={g} value={g}>
                          {formatGradeLevel(g, locale)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      {t.teacher.subjectLabel}
                    </label>
                    <input
                      type="text"
                      value={newSubject}
                      onChange={(e) => setNewSubject(e.target.value)}
                      placeholder={t.teacher.subjectPlaceholder}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      {t.teacher.academicYearLabel}
                    </label>
                    <input
                      type="text"
                      value={newAcademicYear}
                      onChange={(e) => setNewAcademicYear(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                      className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {creatingClass ? t.teacher.creatingClass : t.teacher.createClassButton}
                    </button>
                  </div>
                </form>
              </section>

              {/* Managed Classes Grid with Expandable Student Roster & Parent Link Codes */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                <h2 className="mb-4 text-base font-semibold text-slate-900">
                  {t.teacher.classesTitle}
                </h2>
                {dashboard.classes.length === 0 ? (
                  <p className="text-sm text-slate-500">{t.teacher.noClassesYet}</p>
                ) : (
                  <div className="grid gap-4 lg:grid-cols-2">
                    {dashboard.classes.map((cls) => {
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
                          className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                                  {stageLabel(cls.stage)} · {formatGradeLevel(cls.gradeLevel, locale)}
                                </span>
                                {cls.subject && (
                                  <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-xs text-slate-700">
                                    {cls.subject}
                                  </span>
                                )}
                              </div>
                              <p className="mt-1.5 font-semibold text-slate-900">
                                {pick(cls.className, cls.classNameEn)}
                              </p>
                              <p className="text-xs text-slate-500">{cls.academicYear}</p>
                            </div>
                            <span className="shrink-0 text-sm font-semibold text-slate-700 tabular-nums">
                              {cls.studentCount} {t.common.studentsUnit}
                            </span>
                          </div>

                          {cls.inviteCode && (
                            <div className="space-y-2 rounded-lg border border-indigo-100 bg-white px-3 py-2 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="text-slate-500">{t.teacher.inviteCodeLabel}:</span>
                                  <code className="rounded bg-indigo-50 px-2 py-0.5 font-mono font-bold text-indigo-700">
                                    {cls.inviteCode}
                                  </code>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleCopyText(cls.inviteCode!, `class-${cls.id}`)
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-slate-600 hover:bg-slate-50"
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
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-slate-600 hover:bg-slate-50"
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
                                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/60 px-2 py-1 text-indigo-700 hover:bg-indigo-100"
                                  >
                                    <QrCode className="h-3 w-3" />
                                    <span>{t.loop7.showQrBtn}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (inviteSettingsClassId === cls.id) {
                                        setInviteSettingsClassId(null);
                                      } else {
                                        setInviteSettingsClassId(cls.id);
                                        setInviteActiveInput(true);
                                        setInviteMaxUsesInput("");
                                        setInviteExpiresAtInput("");
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-slate-600 hover:bg-slate-50"
                                    title={t.loop7.inviteSettingsBtn}
                                  >
                                    <Settings2 className="h-3 w-3" />
                                    <span>{t.loop7.inviteSettingsBtn}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={rotatingClassId === cls.id}
                                    onClick={() => void handleRotateInviteCode(cls.id)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/50 px-2 py-1 text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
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
                                <div className="space-y-2 border-t border-slate-100 pt-2">
                                  <label className="flex items-center gap-2 text-xs text-slate-700">
                                    <input
                                      type="checkbox"
                                      checked={inviteActiveInput}
                                      onChange={(e) => setInviteActiveInput(e.target.checked)}
                                      className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                                    />
                                    <span>{t.loop7.inviteActiveLabel}</span>
                                  </label>
                                  <div className="grid gap-2 sm:grid-cols-2">
                                    <div>
                                      <label className="mb-0.5 block text-[11px] text-slate-500">
                                        {t.loop7.inviteMaxUsesLabel}
                                      </label>
                                      <input
                                        type="number"
                                        min={1}
                                        max={500}
                                        value={inviteMaxUsesInput}
                                        onChange={(e) => setInviteMaxUsesInput(e.target.value)}
                                        placeholder={t.loop7.inviteMaxUsesPlaceholder}
                                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1 text-xs"
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-0.5 block text-[11px] text-slate-500">
                                        {t.loop7.inviteExpiresAtLabel}
                                      </label>
                                      <input
                                        type="datetime-local"
                                        value={inviteExpiresAtInput}
                                        onChange={(e) => setInviteExpiresAtInput(e.target.value)}
                                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1 text-xs"
                                      />
                                    </div>
                                  </div>
                                  <div className="flex justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setInviteSettingsClassId(null)}
                                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
                                    >
                                      {t.confirm.cancel}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={savingInviteSettings}
                                      onClick={() => void handleSaveInviteSettings(cls.id)}
                                      className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                                    >
                                      {t.loop7.inviteSaveSettings}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Expandable Student Roster Toggle */}
                          <div className="border-t border-slate-200/70 pt-2">
                            <button
                              type="button"
                              onClick={() => void handleToggleClassRoster(cls.id)}
                              className="inline-flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-50/70"
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <Users className="h-3.5 w-3.5" />
                                <span>{t.teacher.rosterToggleBtn}</span>
                                <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 tabular-nums">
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
                              <div className="mt-2 space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <div className="relative flex-1 min-w-[160px]">
                                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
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
                                      className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-800 focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCsvModalClassId(cls.id);
                                      setCsvText("");
                                      setCsvResult(null);
                                      setCsvError(null);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                                  >
                                    <Upload className="h-3.5 w-3.5" />
                                    <span>{t.loop7.csvImportBtn}</span>
                                  </button>
                                </div>

                                {isRosterLoading ? (
                                  <CardListSkeleton count={3} className="py-2" />
                                ) : filteredRoster.length === 0 ? (
                                  <p className="py-3 text-center text-xs text-slate-500">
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
                                          className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5"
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
                                                className="inline-flex items-center gap-1 truncate text-left text-xs font-semibold text-slate-900 hover:text-indigo-700 hover:underline"
                                                title={
                                                  locale === "zh-CN"
                                                    ? "查看学生 360° 档案"
                                                    : "Open 360° student profile"
                                                }
                                              >
                                                <User className="h-3 w-3 shrink-0 text-indigo-500" />
                                                <span className="truncate">{studentName}</span>
                                              </button>
                                              <p className="truncate text-[11px] text-slate-500">
                                                {stu.email}
                                              </p>
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  void handleToggleStudentParentCode(stu.studentId)
                                                }
                                                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                                                  isCodeOpen
                                                    ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                                                    : "border-slate-200 bg-white text-slate-700 hover:border-indigo-200 hover:text-indigo-700"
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
                                                className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50/70 px-2 py-1 text-[11px] font-medium text-amber-800 transition hover:bg-amber-100"
                                              >
                                                <KeyRound className="h-3 w-3" />
                                                <span>{t.teacher.rosterResetPasswordBtn}</span>
                                              </button>
                                              <button
                                                type="button"
                                                disabled={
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
                                                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                              >
                                                <UserMinus className="h-3 w-3" />
                                                <span>{t.loop7.removeStudentBtn}</span>
                                              </button>
                                            </div>
                                          </div>

                                          {isCodeOpen && (
                                            <div className="mt-2 rounded-lg border border-indigo-100 bg-white p-2.5 text-xs">
                                              {isCodeLoading ? (
                                                <div className="space-y-1.5 py-1" aria-busy="true">
                                                  <Skeleton className="h-4 w-28" />
                                                  <Skeleton className="h-3 w-40" />
                                                </div>
                                              ) : activeCode ? (
                                                <div className="space-y-2">
                                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <div className="flex items-center gap-2">
                                                      <code className="rounded bg-indigo-50 px-2 py-0.5 font-mono text-xs font-bold text-indigo-700">
                                                        {activeCode.code}
                                                      </code>
                                                      <span className="text-[11px] text-slate-400">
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
                                                      className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50/50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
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
                                                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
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
                                                      className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100"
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
                                                  <span className="text-slate-500">
                                                    {t.teacher.rosterNoActiveCode}
                                                  </span>
                                                  <button
                                                    type="button"
                                                    disabled={isGenerating}
                                                    onClick={() =>
                                                      void handleGenerateParentCode(stu.studentId)
                                                    }
                                                    className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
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
          )}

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
              />
            </Suspense>
          )}
        </div>
      )}

      {/* Assignments, AI Grading & Gradebook */}
      {activeTab === "grading" && (
        <div className="space-y-3">
          <div className="inline-flex flex-wrap gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-1 shadow-2xs">
            <button
              type="button"
              onClick={() => setGradingSubtab("assignments")}
              onMouseEnter={() => void loadAssignmentsGradingPanel()}
              onFocus={() => void loadAssignmentsGradingPanel()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                gradingSubtab === "assignments"
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabAssignments}</span>
            </button>
            <button
              type="button"
              onClick={() => setGradingSubtab("gradebook")}
              onMouseEnter={() => void loadGradebookPanel()}
              onFocus={() => void loadGradebookPanel()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                gradingSubtab === "gradebook"
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabGradebook}</span>
            </button>
          </div>

          {gradingSubtab === "assignments" && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AssignmentsGradingPanel
                classes={dashboard.classes}
                materials={dashboard.materials}
                aiSettings={aiSettings}
                onRefreshDashboard={onRefresh}
                selectedClassId={selectedClassId}
                onSelectClassId={setSelectedClassId}
                initialAssignmentId={gradingTarget?.assignmentId}
                initialStudentId={gradingTarget?.studentId}
                onConsumeInitialTarget={() => setGradingTarget(null)}
                openCreateDrawerSignal={createAssignmentSignal}
                launchContext={assignmentLaunchContext}
                onConsumeLaunchContext={() => setAssignmentLaunchContext(null)}
                lessonPlanDraft={lessonPlanAssignmentDraft}
                onConsumeLessonPlanDraft={() => setLessonPlanAssignmentDraft(null)}
                currentUserId={dashboard.currentUser.id}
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

      {/* Class Admin & Announcements (plus Admin-only Error Diagnostics) */}
      {activeTab === "admin" && (
        <div className="space-y-3">
          {isAdmin && (
            <div className="inline-flex flex-wrap gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-1 shadow-2xs">
              <button
                type="button"
                data-testid="teacher-admin-subtab-announcements"
                onClick={() => setAdminSubtab("announcements")}
                onMouseEnter={() => void loadAnnouncementsPanel()}
                onFocus={() => void loadAnnouncementsPanel()}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                  adminSubtab === "announcements"
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-100"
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
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                  adminSubtab === "diagnostics"
                    ? "bg-[var(--role-primary)] text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>{locale === "en" ? "Error Diagnostics" : "异常诊断"}</span>
              </button>
            </div>
          )}

          {(!isAdmin || adminSubtab === "announcements") && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AnnouncementsPanel
                classes={dashboard.classes}
                initialAnnouncements={dashboard.announcements}
                onRefreshDashboard={onRefresh}
              />
            </Suspense>
          )}

          {isAdmin && adminSubtab === "diagnostics" && (
            <Suspense fallback={<CardListSkeleton count={3} />}>
              <AdminErrorDiagnosticsPanel isAdmin={isAdmin} />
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
      </div>
      </ErrorBoundary>

      {/* QR Code Classroom Projection Modal */}
      {qrModalClass && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-2xl">
            <div className="flex items-start justify-between gap-2 text-left">
              <div>
                <h3 className="text-base font-bold text-slate-900">{t.loop7.qrModalTitle}</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {qrModalClass.className} · {t.loop7.qrModalSubtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrModalClass(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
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
                  <div className="rounded-2xl border-2 border-indigo-100 bg-white p-4 shadow-sm">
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
                  <p className="mt-3 text-xs text-slate-500">{t.loop7.qrFullscreenHint}</p>
                  <code className="mt-2 rounded-xl bg-indigo-50 px-4 py-2 font-mono text-2xl font-extrabold tracking-widest text-indigo-700">
                    {qrModalClass.code}
                  </code>
                  <p className="mt-2 max-w-full truncate text-[11px] text-slate-400">{joinUrl}</p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopyText(joinUrl, `modal-link-${qrModalClass.classId}`)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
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
                      className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      {t.common.closeDialog}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* CSV Batch Import Students Modal */}
      {csvModalClassId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">{t.loop7.csvImportTitle}</h3>
                <p className="mt-0.5 text-xs text-slate-500">{t.loop7.csvImportSubtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setCsvModalClassId(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label={t.common.closeDialog}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                onClick={handleDownloadCsvTemplate}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t.loop7.csvDownloadTemplate}</span>
              </button>
            </div>
            <textarea
              rows={6}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={t.loop7.csvPastePlaceholder}
              className="mt-2 w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800 focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            />
            {csvError && <p className="mt-2 text-xs font-medium text-rose-600">{csvError}</p>}
            {csvResult && (
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="rounded-lg bg-emerald-50 p-2 text-center">
                  <p className="font-bold text-emerald-700 tabular-nums">
                    {csvResult.added.length}
                  </p>
                  <p className="text-[11px] text-emerald-600">{t.loop7.csvResultEnrolled}</p>
                </div>
                <div className="rounded-lg bg-sky-50 p-2 text-center">
                  <p className="font-bold text-sky-700 tabular-nums">
                    {csvResult.alreadyEnrolled.length}
                  </p>
                  <p className="text-[11px] text-sky-600">{t.loop7.csvResultAlready}</p>
                </div>
                <div className="rounded-lg bg-amber-50 p-2 text-center">
                  <p className="font-bold text-amber-700 tabular-nums">
                    {csvResult.notFound.length}
                  </p>
                  <p className="text-[11px] text-amber-600">{t.loop7.csvResultNotFound}</p>
                </div>
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCsvModalClassId(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="button"
                disabled={csvImporting || !csvText.trim()}
                onClick={() => void handleRunCsvImport()}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {csvImporting ? t.loop7.csvImporting : t.loop7.csvParseAndImport}
              </button>
            </div>
          </div>
        </div>
      )}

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
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-white/15 bg-slate-950/25 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs font-medium text-white/95">{label}</p>
      <p className="mt-1 text-2xl font-bold text-white tabular-nums">{value}</p>
    </div>
  );
}
