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
  KeyRound,
  Loader2,
  Plus,
  PlusCircle,
  RefreshCw,
  Search,
  Sparkles,
  Users,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type {
  ClassStudentSummary,
  ClientAISettings,
  ParentLinkCodeInfo,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { AIChatPanel } from "../components/AIChatPanel";
import { AnnouncementsPanel } from "../components/teacher/AnnouncementsPanel";
import { AssignmentsGradingPanel } from "../components/teacher/AssignmentsGradingPanel";
import { AttendanceTimetablePanel } from "../components/teacher/AttendanceTimetablePanel";
import { GradebookPanel } from "../components/teacher/GradebookPanel";
import { LessonPrepStudio } from "../components/teacher/LessonPrepStudio";
import { TeacherMessagesPanel } from "../components/teacher/TeacherMessagesPanel";
import {
  TextbookLibraryPanel,
  type TextbookPrepLaunchPayload,
} from "../components/textbooks/TextbookLibraryPanel";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { CardListSkeleton, Skeleton } from "../components/ui/Skeleton";
import { useI18n } from "../i18n/context";
import {
  createClass,
  createParentLinkCode,
  listClassStudents,
  listParentLinkCodes,
  rotateClassInviteCode,
} from "../lib/api";
import { formatGradeLevel, formatLocalDateTime } from "../lib/datetime";
import { getLocalizedErrorMessage } from "../lib/errors";

interface TeacherWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  onRefresh: () => Promise<void>;
  onChangeTab?: (tab: string) => void;
  onUnreadChange?: (count: number) => void;
}

export function TeacherWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  onRefresh,
  onChangeTab,
  onUnreadChange,
}: TeacherWorkspaceProps) {
  const { locale, t, pick } = useI18n();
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

  // Collapsible header metrics state
  const [overviewStatsExpanded, setOverviewStatsExpanded] = useState<boolean>(true);
  const [subtabStatsExpanded, setSubtabStatsExpanded] = useState<boolean>(false);

  // Sub-tab state for Classes & Grading
  const [classesSubtab, setClassesSubtab] = useState<"roster" | "attendance" | "timetable">(
    "roster",
  );
  const [gradingSubtab, setGradingSubtab] = useState<"assignments" | "gradebook">("assignments");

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

  async function handleCreateClass(e: FormEvent) {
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

  const stageLabel = (stage: "elementary" | "middle" | "high") => t.stages[stage];

  const isOverview = activeTab === "overview";
  const showExpandedStats = isOverview ? overviewStatsExpanded : subtabStatsExpanded;

  return (
    <div className="space-y-5">
      {/* Header Banner / Compact Collapsible Toolbar */}
      {isOverview ? (
        <section className="rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-600 to-sky-600 p-5 text-white shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
                {t.teacher.welcomeTitle}
              </h1>
              <p className="mt-1 max-w-2xl text-sm text-indigo-100">{t.teacher.welcomeSubtitle}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setOverviewStatsExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-xl bg-white/15 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-white/25"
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
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-1.5 text-xs font-semibold text-indigo-700 shadow-2xs transition hover:bg-indigo-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t.teacher.quickNewAssignmentBtn}</span>
              </button>
            </div>
          </div>
          {overviewStatsExpanded && (
            <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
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
        <section className="rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-600 to-sky-600 px-4 py-2.5 text-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-3">
              <h1 className="truncate text-sm font-bold tracking-tight sm:text-base">
                {t.teacher.welcomeTitle}
              </h1>
              <div className="hidden flex-wrap items-center gap-1.5 text-[11px] font-medium tabular-nums md:flex">
                <span className="rounded-full bg-white/15 px-2.5 py-0.5">
                  {t.teacher.statClasses}: {dashboard.stats.primaryCount}
                </span>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5">
                  {t.teacher.statAssignments}: {dashboard.stats.secondaryCount}
                </span>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5">
                  {t.teacher.statAttendance}: {dashboard.stats.tertiaryValue}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSubtabStatsExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-white/25"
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
              {activeTab !== "grading" && (
                <button
                  type="button"
                  onClick={handleQuickNewAssignment}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-white px-3 py-1 text-xs font-semibold text-indigo-700 shadow-2xs transition hover:bg-indigo-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t.teacher.quickNewAssignmentBtn}</span>
                </button>
              )}
            </div>
          </div>
          {showExpandedStats && (
            <div className="mt-3 grid grid-cols-2 gap-2.5 border-t border-white/15 pt-3 sm:grid-cols-4">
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
      )}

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
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 tabular-nums">
                          {t.teacher.submittedProgress}: {asg.submittedCount ?? 0}/
                          {asg.totalStudents ?? 40}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <div className="xl:col-span-2">
              <AIChatPanel
                workspaceRole="teacher"
                aiSettings={aiSettings}
                title={t.teacher.lessonPrepTitle}
                subtitle={t.teacher.lessonPrepSubtitle}
              />
            </div>
          </div>
        </div>
      )}

      {/* Textbooks & Regional Curriculum Library */}
      {activeTab === "textbooks" && (
        <TextbookLibraryPanel
          role="teacher"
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
      )}

      {/* AI Lesson Prep Studio & Assistant */}
      {activeTab === "lesson-prep" && (
        <div className="space-y-6">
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
          />
          <AIChatPanel
            workspaceRole="teacher"
            aiSettings={aiSettings}
            title={t.teacher.lessonPrepTitle}
            subtitle={t.teacher.lessonPrepSubtitle}
          />
        </div>
      )}

      {/* Classes, Attendance & Timetable */}
      {activeTab === "classes" && (
        <div className="space-y-5">
          {/* Sub-tab Switcher */}
          <div className="inline-flex flex-wrap gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-2xs">
            <button
              type="button"
              onClick={() => setClassesSubtab("roster")}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                classesSubtab === "roster"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabClassesRoster}</span>
            </button>
            <button
              type="button"
              onClick={() => setClassesSubtab("attendance")}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                classesSubtab === "attendance"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabAttendance}</span>
            </button>
            <button
              type="button"
              onClick={() => setClassesSubtab("timetable")}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                classesSubtab === "timetable"
                  ? "bg-indigo-600 text-white shadow-2xs"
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
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-100 bg-white px-3 py-2 text-xs">
                              <div className="flex items-center gap-2">
                                <span className="text-slate-500">{t.teacher.inviteCodeLabel}:</span>
                                <code className="rounded bg-indigo-50 px-2 py-0.5 font-mono font-bold text-indigo-700">
                                  {cls.inviteCode}
                                </code>
                              </div>
                              <div className="flex items-center gap-1.5">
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
                                <div className="relative">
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
                                              <p className="truncate text-xs font-semibold text-slate-900">
                                                {studentName}
                                              </p>
                                              <p className="truncate text-[11px] text-slate-500">
                                                {stu.email}
                                              </p>
                                            </div>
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
            <AttendanceTimetablePanel
              mode="attendance"
              classes={dashboard.classes}
              onRefreshDashboard={onRefresh}
              selectedClassId={selectedClassId}
              onSelectClassId={setSelectedClassId}
            />
          )}

          {classesSubtab === "timetable" && (
            <AttendanceTimetablePanel
              mode="timetable"
              classes={dashboard.classes}
              onRefreshDashboard={onRefresh}
              selectedClassId={selectedClassId}
              onSelectClassId={setSelectedClassId}
            />
          )}
        </div>
      )}

      {/* Assignments, AI Grading & Gradebook */}
      {activeTab === "grading" && (
        <div className="space-y-5">
          <div className="inline-flex flex-wrap gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-2xs">
            <button
              type="button"
              onClick={() => setGradingSubtab("assignments")}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                gradingSubtab === "assignments"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabAssignments}</span>
            </button>
            <button
              type="button"
              onClick={() => setGradingSubtab("gradebook")}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                gradingSubtab === "gradebook"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              <span>{t.teacher.subtabGradebook}</span>
            </button>
          </div>

          {gradingSubtab === "assignments" && (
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
            />
          )}

          {gradingSubtab === "gradebook" && (
            <GradebookPanel
              classes={dashboard.classes}
              selectedClassId={selectedClassId}
              onSelectClassId={setSelectedClassId}
              onOpenAssignmentGrading={handleOpenAssignmentGrading}
              onCreateRemediationLesson={handleCreateRemediationLesson}
            />
          )}
        </div>
      )}

      {/* Class Admin & Announcements */}
      {activeTab === "admin" && (
        <AnnouncementsPanel
          classes={dashboard.classes}
          initialAnnouncements={dashboard.announcements}
          onRefreshDashboard={onRefresh}
        />
      )}

      {/* Home-School Messages (Phase 4) */}
      {activeTab === "messages" && (
        <TeacherMessagesPanel
          classes={dashboard.classes}
          currentUserId={dashboard.currentUser.id}
          selectedClassId={selectedClassId}
          onSelectClassId={setSelectedClassId}
          onUnreadChange={onUnreadChange}
        />
      )}
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/15 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs text-indigo-100">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums">{value}</p>
    </div>
  );
}
