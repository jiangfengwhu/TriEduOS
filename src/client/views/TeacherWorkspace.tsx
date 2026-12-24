import {
  ArrowRight,
  BarChart3,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  PlusCircle,
  RefreshCw,
  Sparkles,
  Users,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ClientAISettings, WorkspaceDashboardResponse } from "../../shared/types";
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
import { useI18n } from "../i18n/context";
import { createClass, rotateClassInviteCode } from "../lib/api";
import { formatGradeLevel } from "../lib/datetime";
import { getLocalizedErrorMessage } from "../lib/errors";

interface TeacherWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  onRefresh: () => Promise<void>;
  onChangeTab?: (tab: string) => void;
}

export function TeacherWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  onRefresh,
  onChangeTab,
}: TeacherWorkspaceProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const [lessonPrepLaunchContext, setLessonPrepLaunchContext] =
    useState<TextbookPrepLaunchPayload | null>(null);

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
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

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

  function handleCopyCode(code: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(code);
    }
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 1800);
  }

  const stageLabel = (stage: "elementary" | "middle" | "high") => t.stages[stage];

  const isOverview = activeTab === "overview";

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      {isOverview ? (
        <section className="rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-600 to-sky-600 p-5 text-white shadow-sm sm:p-6">
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{t.teacher.welcomeTitle}</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-indigo-100">{t.teacher.welcomeSubtitle}</p>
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
        </section>
      ) : (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-600 to-sky-600 px-5 py-3.5 text-white shadow-xs">
          <div className="min-w-0">
            <h1 className="text-base font-bold tracking-tight sm:text-lg">
              {t.teacher.welcomeTitle}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium tabular-nums">
            <span className="rounded-full bg-white/15 px-2.5 py-1">
              {t.teacher.statClasses}: {dashboard.stats.primaryCount}
            </span>
            <span className="rounded-full bg-white/15 px-2.5 py-1">
              {t.teacher.statAssignments}: {dashboard.stats.secondaryCount}
            </span>
            <span className="rounded-full bg-white/15 px-2.5 py-1">
              {t.teacher.statAttendance}: {dashboard.stats.tertiaryValue}
            </span>
          </div>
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
                    onClick={() => {
                      setGradingSubtab("assignments");
                      onChangeTab?.("grading");
                    }}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                  >
                    <span>{t.teacher.onboardingCreateAssignmentCta}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {dashboard.assignments.map((asg) => (
                    <div
                      key={asg.id}
                      className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5"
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
                        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 tabular-nums">
                          {t.teacher.submittedProgress}: {asg.submittedCount ?? 0}/
                          {asg.totalStudents ?? 40}
                        </span>
                      </div>
                    </div>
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
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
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
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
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
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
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

              {/* Managed Classes Grid */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                <h2 className="mb-4 text-base font-semibold text-slate-900">
                  {t.teacher.classesTitle}
                </h2>
                {dashboard.classes.length === 0 ? (
                  <p className="text-sm text-slate-500">{t.teacher.noClassesYet}</p>
                ) : (
                  <div className="grid gap-4 lg:grid-cols-2">
                    {dashboard.classes.map((cls) => (
                      <div
                        key={cls.id}
                        className="space-y-2.5 rounded-xl border border-slate-100 bg-slate-50/70 p-4"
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
                          <span className="shrink-0 text-sm font-semibold text-slate-700">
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
                                onClick={() => handleCopyCode(cls.inviteCode!)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-slate-600 hover:bg-slate-50"
                              >
                                <Copy className="h-3 w-3" />
                                <span>
                                  {copiedCode === cls.inviteCode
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
                      </div>
                    ))}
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
            />
          )}

          {classesSubtab === "timetable" && (
            <AttendanceTimetablePanel
              mode="timetable"
              classes={dashboard.classes}
              onRefreshDashboard={onRefresh}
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
            />
          )}

          {gradingSubtab === "gradebook" && <GradebookPanel classes={dashboard.classes} />}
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
