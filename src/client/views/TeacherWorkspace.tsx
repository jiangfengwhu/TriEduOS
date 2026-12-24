import {
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  FileText,
  Megaphone,
  PlusCircle,
  RefreshCw,
  Upload,
  Users,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ClientAISettings, WorkspaceDashboardResponse } from "../../shared/types";
import { AIChatPanel } from "../components/AIChatPanel";
import { useI18n } from "../i18n/context";
import {
  createAnnouncement,
  createClass,
  rotateClassInviteCode,
  uploadStorageMaterial,
} from "../lib/api";

interface TeacherWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  onRefresh: () => Promise<void>;
}

export function TeacherWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  onRefresh,
}: TeacherWorkspaceProps) {
  const { t, pick } = useI18n();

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

  // R2 Material Upload State
  const [filename, setFilename] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  // Announcement Composer State
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [annAudience, setAnnAudience] = useState<"all" | "teachers" | "students" | "parents">("all");
  const [annPriority, setAnnPriority] = useState<"normal" | "important" | "urgent">("normal");
  const [publishing, setPublishing] = useState(false);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);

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
      setClassError(err instanceof Error ? err.message : "Failed to create class");
    } finally {
      setCreatingClass(false);
    }
  }

  async function handleRotateInviteCode(classId: string) {
    setRotatingClassId(classId);
    try {
      await rotateClassInviteCode(classId);
      await onRefresh();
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

  async function handleUploadMaterial(e: FormEvent) {
    e.preventDefault();
    if (!filename.trim() || !fileContent.trim()) return;
    setUploading(true);
    setUploadNotice(null);
    try {
      await uploadStorageMaterial({
        category: "lesson-materials",
        scopeId: dashboard.courses[0]?.id || "crs_math_8a",
        filename: filename.trim(),
        contentType: "text/markdown; charset=utf-8",
        content: fileContent.trim(),
      });
      setFilename("");
      setFileContent("");
      setUploadNotice(t.teacher.uploadSuccess);
      await onRefresh();
    } finally {
      setUploading(false);
    }
  }

  async function handlePublishAnnouncement(e: FormEvent) {
    e.preventDefault();
    if (!annTitle.trim() || !annBody.trim()) return;
    setPublishing(true);
    setPublishNotice(null);
    try {
      await createAnnouncement({
        titleZh: annTitle.trim(),
        titleEn: annTitle.trim(),
        bodyZh: annBody.trim(),
        bodyEn: annBody.trim(),
        audience: annAudience,
        priority: annPriority,
      });
      setAnnTitle("");
      setAnnBody("");
      setPublishNotice(t.common.success);
      await onRefresh();
    } finally {
      setPublishing(false);
    }
  }

  const stageLabel = (stage: "elementary" | "middle" | "high") => t.stages[stage];

  const attendanceLabel = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return t.common.statusPresent;
    if (status === "late") return t.common.statusLate;
    if (status === "absent") return t.common.statusAbsent;
    return t.common.statusExcused;
  };

  const priorityLabel = (priority: "normal" | "important" | "urgent") => {
    if (priority === "urgent") return t.common.priorityUrgent;
    if (priority === "important") return t.common.priorityImportant;
    return t.common.priorityNormal;
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-600 to-sky-600 p-6 text-white shadow-sm">
        <h1 className="text-2xl font-bold tracking-tight">{t.teacher.welcomeTitle}</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-indigo-100">{t.teacher.welcomeSubtitle}</p>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard label={t.teacher.statClasses} value={String(dashboard.stats.primaryCount)} />
          <StatCard label={t.teacher.statAssignments} value={String(dashboard.stats.secondaryCount)} />
          <StatCard label={t.teacher.statAttendance} value={dashboard.stats.tertiaryValue} />
          <StatCard label={t.teacher.statAnnouncements} value={String(dashboard.stats.quaternaryCount)} />
        </div>
      </section>

      {/* Overview */}
      {activeTab === "overview" && (
        <div className="grid gap-6 xl:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-4 flex items-center gap-2">
              <Users className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">{t.teacher.classesTitle}</h2>
            </div>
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
                  <span className="text-xs font-medium text-slate-600">
                    {cls.studentCount} {t.common.studentsUnit}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-4 flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">{t.teacher.gradingTitle}</h2>
            </div>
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
                    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                      {t.teacher.submittedProgress}: {asg.submittedCount ?? 0}/{asg.totalStudents ?? 40}
                    </span>
                  </div>
                </div>
              ))}
            </div>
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
      )}

      {/* Lesson Prep & R2 Storage */}
      {activeTab === "lesson-prep" && (
        <div className="grid gap-6 xl:grid-cols-5">
          <div className="xl:col-span-3">
            <AIChatPanel
              workspaceRole="teacher"
              aiSettings={aiSettings}
              title={t.teacher.lessonPrepTitle}
              subtitle={t.teacher.lessonPrepSubtitle}
            />
          </div>

          <div className="space-y-6 xl:col-span-2">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex items-center gap-2">
                <Upload className="h-5 w-5 text-indigo-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  {t.teacher.uploadMaterialTitle}
                </h2>
              </div>
              <form onSubmit={handleUploadMaterial} className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.filenameLabel}
                  </label>
                  <input
                    type="text"
                    value={filename}
                    onChange={(e) => setFilename(e.target.value)}
                    placeholder={t.teacher.filenamePlaceholder}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.contentLabel}
                  </label>
                  <textarea
                    rows={4}
                    value={fileContent}
                    onChange={(e) => setFileContent(e.target.value)}
                    placeholder={t.teacher.contentPlaceholder}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>
                {uploadNotice && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    {uploadNotice}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={uploading || !filename.trim() || !fileContent.trim()}
                  className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50"
                >
                  {uploading ? t.teacher.uploading : t.teacher.uploadButton}
                </button>
              </form>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-3 flex items-center gap-2">
                <BookOpen className="h-5 w-5 text-indigo-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  {t.teacher.materialsTitle}
                </h2>
              </div>
              <ul className="space-y-2.5">
                {dashboard.materials.map((mat) => (
                  <li
                    key={mat.key}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="h-4 w-4 shrink-0 text-indigo-500" />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-900">{mat.filename}</p>
                        <p className="truncate font-mono text-[11px] text-slate-400">{mat.key}</p>
                      </div>
                    </div>
                    <span className="shrink-0 text-slate-500">
                      {Math.max(1, Math.round(mat.size / 1024))} KB
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      )}

      {/* Classes & Attendance */}
      {activeTab === "classes" && (
        <div className="space-y-6">
          {/* Create Class Form */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-4 flex items-center gap-2">
              <PlusCircle className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {t.teacher.createClassTitle}
              </h2>
            </div>
            <form onSubmit={handleCreateClass} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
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
                      G{g}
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
                  {classError && <p className="text-xs font-medium text-rose-600">{classError}</p>}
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

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <h2 className="mb-4 text-base font-semibold text-slate-900">
                {t.teacher.classesTitle}
              </h2>
              {dashboard.classes.length === 0 ? (
                <p className="text-sm text-slate-500">{t.teacher.noClassesYet}</p>
              ) : (
                <div className="space-y-3">
                  {dashboard.classes.map((cls) => (
                    <div
                      key={cls.id}
                      className="space-y-2.5 rounded-xl border border-slate-100 bg-slate-50/70 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                              {stageLabel(cls.stage)} · G{cls.gradeLevel}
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

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <h2 className="mb-4 text-base font-semibold text-slate-900">
                {t.teacher.attendanceTitle}
              </h2>
              <div className="space-y-2.5">
                {dashboard.attendance.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-sm"
                  >
                    <div>
                      <p className="font-medium text-slate-900">
                        {pick(rec.studentName, rec.studentNameEn)}
                      </p>
                      <p className="text-xs text-slate-500">
                        {rec.recordDate} · {pick(rec.noteZh, rec.noteEn)}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        rec.status === "present"
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {attendanceLabel(rec.status)}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* Assignments & Grading */}
      {activeTab === "grading" && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <h2 className="mb-4 text-base font-semibold text-slate-900">{t.teacher.gradingTitle}</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {dashboard.assignments.map((asg) => (
              <div
                key={asg.id}
                className="rounded-xl border border-slate-200 bg-slate-50/50 p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold text-slate-900">{pick(asg.titleZh, asg.titleEn)}</h3>
                  <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                    {t.common.maxScore}: {asg.maxScore}
                  </span>
                </div>
                <p className="mt-1 text-xs font-medium text-indigo-600">
                  {pick(asg.courseNameZh, asg.courseNameEn)}
                </p>
                <p className="mt-2 text-sm text-slate-600">
                  {pick(asg.descriptionZh, asg.descriptionEn)}
                </p>
                <div className="mt-3 flex items-center justify-between border-t border-slate-200/70 pt-3 text-xs text-slate-500">
                  <span>
                    {t.common.dueDate}: {asg.dueAt.slice(0, 10)}
                  </span>
                  <span className="font-semibold text-emerald-700">
                    {t.teacher.submittedProgress}: {asg.submittedCount ?? 0}/{asg.totalStudents ?? 40}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Class Admin & Announcements */}
      {activeTab === "admin" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-4 flex items-center gap-2">
              <Megaphone className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {t.teacher.newAnnouncementTitle}
              </h2>
            </div>
            <form onSubmit={handlePublishAnnouncement} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.announcementTitleLabel}
                </label>
                <input
                  type="text"
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  placeholder={t.teacher.announcementTitlePlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.announcementBodyLabel}
                </label>
                <textarea
                  rows={4}
                  value={annBody}
                  onChange={(e) => setAnnBody(e.target.value)}
                  placeholder={t.teacher.announcementBodyPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.announcementAudienceLabel}
                  </label>
                  <select
                    value={annAudience}
                    onChange={(e) =>
                      setAnnAudience(e.target.value as "all" | "teachers" | "students" | "parents")
                    }
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                  >
                    <option value="all">{t.common.audienceAll}</option>
                    <option value="teachers">{t.common.audienceTeachers}</option>
                    <option value="students">{t.common.audienceStudents}</option>
                    <option value="parents">{t.common.audienceParents}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.announcementPriorityLabel}
                  </label>
                  <select
                    value={annPriority}
                    onChange={(e) =>
                      setAnnPriority(e.target.value as "normal" | "important" | "urgent")
                    }
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                  >
                    <option value="normal">{t.common.priorityNormal}</option>
                    <option value="important">{t.common.priorityImportant}</option>
                    <option value="urgent">{t.common.priorityUrgent}</option>
                  </select>
                </div>
              </div>
              {publishNotice && (
                <p className="text-xs font-medium text-emerald-700">{publishNotice}</p>
              )}
              <button
                type="submit"
                disabled={publishing || !annTitle.trim() || !annBody.trim()}
                className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50"
              >
                {publishing ? t.common.saving : t.teacher.publishAnnouncement}
              </button>
            </form>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h2 className="mb-4 text-base font-semibold text-slate-900">
              {t.teacher.recentAnnouncements}
            </h2>
            <div className="space-y-3">
              {dashboard.announcements.map((ann) => (
                <article
                  key={ann.id}
                  className="rounded-xl border border-slate-100 bg-slate-50/70 p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {pick(ann.titleZh, ann.titleEn)}
                    </h3>
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                      {priorityLabel(ann.priority)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                    {pick(ann.bodyZh, ann.bodyEn)}
                  </p>
                  <p className="mt-2 text-[11px] text-slate-400">
                    {pick(ann.authorName, ann.authorNameEn)} · {ann.publishedAt.slice(0, 10)}
                  </p>
                </article>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/15 px-4 py-3 backdrop-blur-xs">
      <p className="text-xs text-indigo-100">{label}</p>
      <p className="mt-1 text-2xl font-bold">{value}</p>
    </div>
  );
}
